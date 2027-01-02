import { captureScreen, citedSource, readingContext, routeQuestion, localSkill, parseSkill, saveNote } from "./agent-skills.mjs";
import { documentChat, loadLibrary } from "./pdf/library.mjs";
import { index, retrieve, warmLibrary } from "./knowledge.mjs";
import { computed, onUnmounted, reactive, ref } from "vue";
import { readAnswer } from "./read-answer.mjs";

const KEY_NAME = "pdf-reader-deepseek-key";
const PROMPT_NAME = "pdf-reader-global-prompt";

function readPreference(storage, key, limit) {
  try { return (window[storage].getItem(key) || "").slice(0, limit); }
  catch { return ""; }
}

function writePreference(storage, key, value) {
  try {
    if (value) window[storage].setItem(key, value);
    else window[storage].removeItem(key);
  } catch {}
}

export function useReaderChat({ showChat, focus, scroll, configureKey, ...tools }) {
  const key = ref(readPreference("sessionStorage", KEY_NAME, 300));
  const globalPrompt = ref(readPreference("localStorage", PROMPT_NAME, 6000));
  const serverKey = ref(false);
  const modelAvailable = ref(false);
  const hasKey = computed(() => Boolean(key.value || serverKey.value));
  const thread = ref(null);
  const sessions = new Map();
  const question = computed({
    get: () => thread.value?.question ?? "",
    set: value => { if (thread.value) thread.value.question = value; },
  });
  const busy = computed(() => Boolean(thread.value?.controller));
  const error = computed(() => thread.value?.error);
  const status = computed(() => thread.value?.status || "");
  const messages = computed(() => thread.value?.messages || []);
  const folders = ref({});
  const onImport = event => void index(event.detail).catch(() => {});
  window.addEventListener("library-import", onImport);
  onUnmounted(() => window.removeEventListener("library-import", onImport));
  void warmLibrary().catch(() => {});
  let loadingConfig;

  function refreshConfig() {
    loadingConfig ??= fetch("/api/config")
      .then(async (response) => {
        if (!response.ok) throw new Error("Invalid configuration");
        const config = await response.json();
        serverKey.value = Boolean(config.configured);
        modelAvailable.value = Boolean(config.modelAvailable);
      })
      .catch(() => { serverKey.value = modelAvailable.value = false; })
      .finally(() => { loadingConfig = undefined; });
    return loadingConfig;
  }

  function saveSettings(settings) {
    key.value = settings.key;
    globalPrompt.value = settings.prompt;
    writePreference("sessionStorage", KEY_NAME, key.value);
    writePreference("localStorage", PROMPT_NAME, globalPrompt.value);
    if (thread.value?.waitingForKey && hasKey.value) {
      thread.value.waitingForKey = false;
      thread.value.error = null;
      focus();
    }
  }

  function refreshFolders() {
    void loadLibrary().then(data => { folders.value = data.names; }).catch(() => {});
  }

  function showError(session, text, action, label = "重试") {
    session.error = { text, action, label };
    if (thread.value === session) scroll(true);
  }

  function applyView(session, view) {
    Object.assign(session, {
      chatId: view.active.id, revision: view.revision, scope: view.active.scope, archives: view.archives,
      messages: view.active.turns.flatMap((turn, i) => [
        { id: i * 2, role: "user", content: turn.question, page: turn.page, image: turn.image },
        { id: i * 2 + 1, role: "assistant", content: turn.answer, finished: true,
          incomplete: turn.incomplete, sources: turn.sources, destinations: turn.destinations },
      ]),
    });
    if (thread.value === session) scroll(true);
  }

  async function sync(session, change) {
    if (session.saving) return;
    session.saving = true;
    session.error = null;
    try {
      const view = await documentChat(session.id, change);
      applyView(session, view);
      session.unsaved = false;
      session.error = null;
      if (["archive", "clear", "restore"].includes(change?.action)) {
        session.draft = null;
        session.question = session.status = "";
      }
    } catch (exception) {
      session.unsaved = change?.action === "append" || session.unsaved;
      if (exception.status === 409) {
        showError(session, "其他窗口已更新对话。重新加载将舍弃本窗口未保存的回答。", () => sync(session), "重新加载");
      } else {
        showError(session, change ? "未能保存对话，请重试。" : "未能加载对话。", () => sync(session, change));
      }
    } finally { session.saving = false; }
  }

  function createSession(id, documentName) {
    const session = reactive({ id, documentName, messages: [], archives: [], scope: "folder",
      status: "", question: "", draft: null, error: null });
    sessions.set(id, session);
    return session;
  }

  async function resumeChat(entry) {
    const { id, name } = entry.document;
    const session = sessions.get(id);
    if (session?.saving || session?.unsaved || session?.controller) {
      if (!entry.archived && session.chatId === entry.id) return;
      throw new Error("这份文件的对话正在生成或等待保存，请稍后再试。");
    }
    if (entry.archived && (session?.question || session?.draft)) {
      throw new Error("请先处理这份文件中尚未发送的草稿，再恢复归档。");
    }
    const change = entry.archived ? { action: "restore", target: entry.id, revision: entry.revision } : undefined;
    const view = await documentChat(id, change);
    if (view.active.id !== entry.id) throw new Error("对话已变更，请刷新列表。");
    const target = session || createSession(id, name);
    applyView(target, view);
    target.error = null;
    target.status = "";
  }

  function openChat(id, documentName) {
    if (!id) {
      thread.value = null;
      return;
    }
    if (!sessions.has(id)) {
      void sync(createSession(id, documentName));
    }
    thread.value = sessions.get(id);
    refreshFolders();
    scroll(true);
  }

  function closeChat(id) {
    const session = sessions.get(id);
    if (!session) return;
    if (session.unsaved) return false;
    if (session.saving || session.controller) {
      showError(session, "请先等待回答保存或停止生成，再关闭文件。");
      return false;
    }
    sessions.delete(id);
    return true;
  }

  function manage(action, target) {
    const session = thread.value;
    if (!session || session.saving || session.controller || session.unsaved) return;
    if (["clear", "delete"].includes(action) && !window.confirm("永久删除这段对话和其中的截图？此操作无法撤销。")) return;
    void sync(session, { revision: session.revision, action, target });
  }

  function removeDraft() {
    if (!thread.value) return;
    thread.value.draft = null;
  }

  async function selectRegion(rectangle, capture) {
    const session = thread.value;
    if (!session) return;
    showChat();
    const draft = reactive({ page: rectangle.page, image: "", anchor: { x: rectangle.x, y: rectangle.y, height: rectangle.height } });
    session.draft = draft;
    try {
      draft.image = await capture();
      if (session === thread.value && session.draft === draft && matchMedia("(min-width: 741px)").matches) focus();
    } catch {
      draft.failed = true;
    }
  }

  async function send() {
    const session = thread.value;
    if (!session || session.controller || session.saving || session.unsaved || session.revision == null) return;
    const draft = session.draft;
    const prompt = session.question.trim();
    if (thread.value !== session || session.controller || session.saving || (draft ? !draft.image : !prompt)) return;
    const recent = session.messages.slice(-24);
    const history = readingContext(recent);
    const { skill: matched, query, contextual } = routeQuestion(prompt, history);
    const disabledResearch = session.scope === "off" && !prompt.startsWith("/") && ["精读", "核证"].includes(matched?.name);
    const skill = disabledResearch ? null : matched;
    if (skill?.name === "来源") {
      try {
        const source = citedSource(session.messages, skill.value);
        session.question = "";
        session.error = null;
        await tools.openSource(source);
      } catch (error) {
        showError(session, error.message);
      }
      return;
    }
    const step = skill?.name === "电脑" && /^(点击|上滚|下滚)\s+\d/.test(skill.value);
    const screen = skill?.name === "浏览器" || (skill?.name === "电脑" && !step);
    const research = ["精读", "核证"].includes(skill?.name);
    if (skill?.name === "精读" && !skill.value) skill.value = "研究问题、核心方法、关键实验、结论与限制";
    if (research && session.scope === "off") return showError(session, "请先启用知识库检索，再使用精读或核证。");
    const needsModel = !skill || screen || research || skill.name === "拟批注";
    if (skill && !skill.value) return showError(session, "请在技能后输入任务内容。");
    if (needsModel && (!modelAvailable.value || !hasKey.value)) await refreshConfig();
    if (session !== thread.value || session.controller || session.saving) return;
    if (needsModel && !modelAvailable.value) return showError(session, "本机模型服务未就绪，请检查启动窗口后重试。", send);
    if (needsModel && !hasKey.value) {
      session.waitingForKey = true;
      showError(session, "请在设置中配置 DeepSeek API 密钥。", configureKey, "打开设置");
      configureKey();
      return;
    }
    if (screen && draft) return showError(session, "请先移除文档选区，再使用屏幕共享。");
    if (screen && !window.confirm("请选择不含敏感信息的画面。将向 DeepSeek 发送单帧截图和本次问题，截图不存入对话。")) return;
    const workspace = tools.workspace();
    if (skill && workspace.active !== session.id) return showError(session, "请等待文档加载完成。");
    const notePage = skill?.page ?? draft?.page ?? workspace.page;
    if (skill?.page != null && (notePage < 1 || notePage > workspace.total || (draft && draft.page !== notePage))) {
      return showError(session, "请检查批注页码和选区是否一致，且页码在文档范围内。");
    }
    session.error = session.draft = null;
    session.question = "";
    const controller = new AbortController();
    session.controller = controller;
    session.executing = Boolean(step);
    session.status = step ? "请在 3 秒内切换到目标窗口。" :
      skill ? "正在使用技能 · " + skill.name : "正在检索资料…";
    const user = { id: crypto.randomUUID(), role: "user", content: prompt || "请解释这处选区",
      image: draft?.image, page: draft?.page };
    const assistant = reactive({ id: crypto.randomUUID(), role: "assistant", content: "", finished: false });
    const selection = draft || recent.findLast(message => message.image && !parseSkill(message.content));
    session.messages.push(user, assistant);
    scroll(true);

    try {
      const local = skill && !needsModel ? await localSkill(skill, tools, draft, controller.signal) : null;
      if (step && !local) throw new Error("请输入动作和两个 0 到 999 之间的坐标。");
      let result = local;
      let hits = local?.hits || [];
      if (local) {
        session.status = "已处理 · " + skill.name;
      } else {
        const screenImage = screen ? await captureScreen(skill.name, controller.signal) : null;
        const searchText = query || skill?.value || session.documentName.replace(/\.[^.]+$/, "");
        if (!screen) {
          const scope = skill && skill.name !== "核证" && session.scope !== "off" ? "file" : session.scope;
          const references = contextual && skill?.name === "核证" ? recent.at(-1)?.destinations : undefined;
          const retrieved = await retrieve(session.id, scope, searchText, controller.signal,
            research ? undefined : skill ? notePage : draft?.page,
            status => { session.status = status; }, skill?.name, references);
          if (research && !retrieved.hits.length) throw new Error("未检索到可用原文，请检查范围和文档文字层。");
          hits = retrieved.hits;
          session.status = scope === "off" ? "已关闭知识库检索" :
            retrieved.method + " · 检索到 " + hits.length + " 个片段" + (retrieved.skipped ? " · " + retrieved.skipped + " 份资料未提取到文字" : "");
        }
        controller.signal.throwIfAborted();
        const image = screenImage ? { page: 1, image: screenImage } : skill ? draft : selection;
        const headers = { "Content-Type": "application/json" };
        if (key.value) headers.Authorization = "Bearer " + key.value;
        const response = await fetch("/api/answer", {
          method: "POST", headers, signal: controller.signal,
          body: JSON.stringify({ page: image?.page, image: image?.image, previousImage: !draft && !!image && !skill,
            history: screen ? [] : history, prompt: skill?.value || user.content, skill: skill?.name || "阅读",
            globalPrompt: screen ? "" : globalPrompt.value,
            passages: hits.map(hit => hit.source + "\n" + hit.passage) }),
        });
        const retrievalStatus = session.status;
        result = await readAnswer(response, (content) => {
          if (!assistant.content) session.status = (skill?.name || "阅读") + " · 正在回答…";
          if (thread.value === session) scroll();
          assistant.content = content;
        });
        session.status = (skill?.name || "阅读") + " · " + retrievalStatus;
        if (skill?.name === "拟批注") {
          if (!result.incomplete && thread.value === session &&
              window.confirm("将以下批注写入第 " + notePage + " 页？\n\n" + result.output)) {
            result = await saveNote(tools.writeNote, session.id, notePage, result.output, draft);
          } else result.output = "批注草稿（尚未写入）\n\n" + result.output;
        }
        if (screen) session.status = "已完成单帧分析，屏幕共享已结束。";
      }
      assistant.sources = hits.map(hit => hit.source);
      assistant.destinations = hits.map(hit => ({ id: hit.id, page: hit.page || 1 }));
      Object.assign(assistant, { content: result.output, finished: true, incomplete: result.incomplete });
      session.controller = null;
      await sync(session, { revision: session.revision, action: "append", turn: {
        question: user.content, answer: result.output, image: draft?.image, page: draft?.page,
        incomplete: Boolean(result.incomplete), sources: assistant.sources, destinations: assistant.destinations,
      } });
    } catch (exception) {
      session.messages.splice(-2);
      session.question = prompt;
      session.draft ??= draft;
      session.status = "";
      if (!controller.signal.aborted) {
        const text = exception.name === "NotAllowedError" ? "未获共享权限，已取消分析。" : exception.message;
        showError(session, text || "回答失败，请重试。", skill ? undefined : send);
      }
    } finally {
      session.controller = null;
      session.executing = false;
    }
  }

  void refreshConfig();
  return {
    key, globalPrompt, serverKey, hasKey, thread, question, messages, busy, error, status, folders,
    saveSettings, openChat, resumeChat, closeChat, manage, refreshFolders, selectRegion, removeDraft, send,
    stop: () => thread.value?.controller?.abort(),
    reset: () => sessions.forEach(session => session.controller?.abort()),
  };
}
