import { captureScreen, citedSource, readingContext, desktopAction, localSkill, parseSkill, saveNote } from "./agent-skills.mjs";
import { mergeSources, runAgent } from "./agent-runner.mjs";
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
          skills: turn.skills, incomplete: turn.incomplete, sources: turn.sources, destinations: turn.destinations },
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
    const command = parseSkill(prompt);
    if (command?.name === "精读" && !command.value) command.value = "研究问题、核心方法、关键实验、结论与限制";
    if (command && !command.value) return showError(session, "请在技能后输入任务内容。");
    const needsModel = !command || ["精读", "核证", "拟批注", "浏览器"].includes(command.name) ||
      (command.name === "电脑" && !/^(点击|上滚|下滚)\s+\d/.test(command.value));
    if (needsModel && (!modelAvailable.value || !hasKey.value)) await refreshConfig();
    if (session !== thread.value || session.controller || session.saving) return;
    if (needsModel && !modelAvailable.value) return showError(session, "本机模型服务未就绪，请检查启动窗口后重试。", send);
    if (needsModel && !hasKey.value) {
      session.waitingForKey = true;
      showError(session, "请在设置中配置 DeepSeek API 密钥。", configureKey, "打开设置");
      configureKey();
      return;
    }
    if (tools.workspace().active !== session.id) return showError(session, "请等待文档加载完成。");
    session.error = session.draft = null;
    session.question = "";
    const controller = new AbortController();
    const { signal } = controller;
    session.controller = controller;
    const user = { id: crypto.randomUUID(), role: "user", content: prompt || "请解释这处选区",
      image: draft?.image, page: draft?.page };
    const assistant = reactive({ id: crypto.randomUUID(), role: "assistant", content: "", finished: false, skills: [] });
    const selection = draft || recent.findLast(message => message.image);
    const previousSources = session.messages.findLast(message => message.sources?.length);
    session.messages.push(user, assistant);
    scroll(true);
    const headers = { "Content-Type": "application/json" };
    if (key.value) headers.Authorization = "Bearer " + key.value;
    const answers = [];
    const sources = [];
    let active = session.id;
    let moved = false;
    let retrievalStatus = "";
    let incomplete = false;

    async function model(body, render = () => {}) {
      const response = await fetch("/api/answer", {
        method: "POST", headers, signal, body: JSON.stringify(body),
      });
      return readAnswer(response, render);
    }

    function workspace() {
      signal.throwIfAborted();
      const state = tools.workspace();
      if (state.active !== active) throw new Error("文档已切换，已停止执行。");
      return state;
    }

    function publish(part = "") {
      if (thread.value === session) scroll();
      assistant.content = [...answers, part].filter(Boolean).join("\n\n");
    }

    async function execute(skill) {
      const { name, value } = skill;
      const state = workspace();
      const anchor = moved ? null : draft;
      const page = skill.page ?? anchor?.page ?? state.page;
      const research = ["精读", "核证"].includes(name);
      const action = name === "电脑" && desktopAction(value);
      if (command && !needsModel && name === "电脑" && !action) throw new Error("请输入动作和两个有效坐标。");
      const screen = name === "浏览器" || (name === "电脑" && !action);
      if (research && session.scope === "off") throw new Error("请先启用知识库检索。");
      if (screen && draft) throw new Error("请先移除文档选区，再使用屏幕共享。");
      if (skill.page != null && (page > state.total || (anchor && page !== anchor.page))) {
        throw new Error("请检查批注页码和选区。");
      }
      session.status = "正在使用技能 · " + name;
      let result;
      let hits = [];
      if (name === "来源") {
        const source = sources.length ? sources[Number(value) - 1] : null;
        if (sources.length && !source) throw new Error("本轮没有这个编号的来源。");
        const ref = source ? { label: source.source, destination: { id: source.id, page: source.page || 1 } }
          : citedSource(session.messages, value);
        const hit = await tools.openSource(ref, true);
        result = { output: "已请求打开 " + ref.label, hits: [hit] };
      } else if (["翻页", "批注", "搜索", "打开"].includes(name) || action) {
        if (action) {
          session.executing = true;
          session.status = "请在 3 秒内切换到目标窗口。";
        }
        try {
          result = await localSkill(skill, tools, anchor, signal);
        } finally {
          session.executing = false;
        }
      } else {
        let image;
        if (screen) {
          if (thread.value !== session) throw new Error("请回到原对话后再请求画面。");
          session.status = "请选择不含敏感信息的画面。截图不会保存到对话。";
          image = { page: 1, image: await requestShare(session, name, signal) };
        } else {
          const scope = session.scope !== "off" && (name === "精读" || name === "拟批注" || (moved && name === "阅读")) ? "file" : session.scope;
          const focus = research ? undefined : name === "拟批注" || moved || skill.page ? page : anchor?.page;
          const retrieved = await retrieve(active, scope, value, signal, focus,
            text => { session.status = text; }, (moved || skill.page) && name === "阅读" ? "目标页" : name, previousSources?.destinations);
          hits = retrieved.hits;
          retrievalStatus = scope === "off" ? "已关闭知识库检索" :
            retrieved.method + " · 检索到 " + hits.length + " 个片段" + (retrieved.skipped ? " · 部分资料未提取到文字" : "");
          session.status = retrievalStatus;
          if (research && !hits.length) throw new Error(retrievalStatus + "。未找到可用原文。");
          image = moved ? null : name === "阅读" && !skill.page ? selection : anchor;
        }
        workspace();
        const prior = answers.length ? [{ role: "user", content: user.content },
          { role: "assistant", content: answers.join("\n\n").slice(-6000) }] : [];
        const numbers = mergeSources(sources.slice(), hits);
        const renumber = text => hits.length ? text.replace(/\[(\d+)\]/g, (label, n) =>
          numbers[n - 1] ? "[" + numbers[n - 1] + "]" : label) : text;
        result = await model({ page: image?.page, image: image?.image, previousImage: !draft && !!image && !screen,
          history: screen ? [] : [...history, ...prior].slice(-24), prompt: value, skill: name,
          globalPrompt: screen ? "" : globalPrompt.value,
          passages: hits.map(hit => hit.source + "\n" + hit.passage) },
          text => publish(renumber(text)));
        result.output = renumber(result.output);
        if (name === "拟批注") {
          workspace();
          const review = result.incomplete ? null : await tools.reviewNote(active, page, result.output, signal);
          workspace();
          if (review?.action === "save") {
            result = await saveNote(tools.writeNote, active, page, review.content, anchor, review.style);
          } else {
            result.output = "批注草稿（尚未写入）\n\n" + (review?.content || result.output);
            result.stop = true;
          }
        }
      }
      hits = result.hits || hits;
      answers.push(result.output);
      assistant.skills.push(name);
      mergeSources(sources, hits);
      publish();
      incomplete = Boolean(result.incomplete);
      if (["来源", "翻页"].includes(name)) {
        active = hits[0].id;
        moved = true;
        if (skill.more && name === "来源") {
          for (let i = 0; i < 150 && tools.workspace().active !== active; i++) {
            signal.throwIfAborted();
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          workspace();
          await tools.navigate(active, hits[0].page);
        }
      }
      return { ...result, hits };
    }

    try {
      await runAgent({
        task: user.content, command, signal, execute,
        context: () => {
          const { page, total, opened } = workspace();
          return { page, total, document: opened[0]?.name, selectedPage: moved ? undefined : draft?.page, retrieval: session.scope !== "off",
            sources: (sources.length ? sources.map(hit => hit.source) : previousSources?.sources || []).map(label => label.slice(0, 100)) };
        },
        plan: async input => {
          session.status = "DeepSeek 正在选择第 " + (answers.length + 1) + " 步…";
          const response = await model({ prompt: input, history, skill: "规划" });
          if (response.incomplete) throw new Error("技能规划未完成。");
          return response.output;
        },
      });
    } catch (exception) {
      const text = signal.aborted ? "已停止" : exception.name === "NotAllowedError" ? "未获共享权限。" : exception.message;
      if (!answers.length) {
        session.messages.splice(-2);
        session.question = prompt;
        session.draft ??= draft;
        session.status = "";
        if (!signal.aborted) showError(session, text || "回答失败，请重试。");
        return;
      }
      answers.push("任务中断，已保留完成的步骤。" + text);
      incomplete = true;
    } finally {
      session.controller = null;
      session.executing = false;
    }
    session.status = [assistant.skills.join(" → "), retrievalStatus].filter(Boolean).join(" · ");
    assistant.sources = sources.map(hit => hit.source);
    assistant.destinations = sources.map(hit => ({ id: hit.id, page: hit.page || 1 }));
    publish();
    Object.assign(assistant, { finished: true, incomplete });
    await sync(session, { revision: session.revision, action: "append", turn: {
      question: user.content, answer: assistant.content, image: draft?.image, page: draft?.page,
      incomplete, sources: assistant.sources, destinations: assistant.destinations, skills: assistant.skills,
    } });
  }

  function requestShare(session, name, signal) {
    return new Promise((resolve, reject) => {
      const cancel = () => {
        session.share = null;
        reject(signal.reason);
      };
      signal.addEventListener("abort", cancel, { once: true });
      scroll(true);
      session.share = () => {
        session.share = null;
        signal.removeEventListener("abort", cancel);
        resolve(captureScreen(name, signal));
      };
    });
  }

  void refreshConfig();
  return {
    key, globalPrompt, serverKey, hasKey, thread, question, messages, busy, error, status, folders,
    saveSettings, openChat, resumeChat, closeChat, manage, refreshFolders, selectRegion, removeDraft, send,
    stop: () => thread.value?.controller?.abort(),
    reset: () => sessions.forEach(session => session.controller?.abort()),
  };
}
