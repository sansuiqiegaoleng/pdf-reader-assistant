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

export function useReaderChat({ showChat, focus, scroll, configureKey }) {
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
          incomplete: turn.incomplete, sources: turn.sources },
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
    const draft = reactive({ page: rectangle.page, image: "" });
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
    if (!modelAvailable.value || !hasKey.value) await refreshConfig();
    const draft = session.draft;
    const prompt = session.question.trim();
    if (thread.value !== session || session.controller || session.saving || (draft ? !draft.image : !prompt)) return;
    if (!modelAvailable.value) return showError(session, "本机模型服务未就绪，请检查启动窗口后重试。", send);
    if (!hasKey.value) {
      session.waitingForKey = true;
      showError(session, "请在设置中配置 DeepSeek API 密钥。", configureKey, "打开设置");
      configureKey();
      return;
    }
    session.error = session.draft = null;
    session.question = "";
    const controller = new AbortController();
    session.controller = controller;
    session.status = "正在检索资料…";
    const user = { id: crypto.randomUUID(), role: "user", content: prompt || "请解释这处选区",
      image: draft?.image, page: draft?.page };
    const assistant = reactive({ id: crypto.randomUUID(), role: "assistant", content: "", finished: false });
    const recent = session.messages.slice(-24);
    const selection = draft || recent.findLast(message => message.image);
    const history = recent.map(({ role, content }) => ({ role, content: content.slice(0, 6000) }));
    session.messages.push(user, assistant);
    scroll(true);
    let renderTimer;
    let latest = "";
    try {
      const query = prompt || session.documentName.replace(/\.[^.]+$/, "");
      const { hits, skipped } = await retrieve(session.id, session.scope, query, controller.signal, draft?.page);
      controller.signal.throwIfAborted();
      assistant.sources = hits.map(hit => hit.source);
      session.status = session.scope === "off" ? "已关闭知识库检索" :
        "检索到 " + hits.length + " 个片段" + (skipped ? " · " + skipped + " 份资料未提取到文字" : "");
      const headers = { "Content-Type": "application/json" };
      if (key.value) headers.Authorization = "Bearer " + key.value;
      const response = await fetch("/api/answer", {
        method: "POST", headers, signal: controller.signal,
        body: JSON.stringify({ page: selection?.page, image: selection?.image, previousImage: !draft && !!selection,
          history, prompt: user.content, globalPrompt: globalPrompt.value,
          passages: hits.map(hit => hit.source + "\n" + hit.passage) }),
      });
      const result = await readAnswer(response, (content) => {
        latest = content;
        renderTimer ??= setTimeout(() => {
          renderTimer = undefined;
          if (thread.value === session) scroll();
          assistant.content = latest;
        }, 75);
      });
      clearTimeout(renderTimer);
      Object.assign(assistant, { content: result.output, finished: true, incomplete: result.incomplete });
      session.controller = null;
      await sync(session, { revision: session.revision, action: "append", turn: {
        question: user.content, answer: result.output, image: draft?.image, page: draft?.page,
        incomplete: result.incomplete, sources: assistant.sources,
      } });
    } catch (exception) {
      session.messages.splice(-2);
      session.question = prompt;
      session.draft ??= draft;
      session.status = "";
      if (!controller.signal.aborted) showError(session, exception.message || "回答失败，请重试。", send);
    } finally {
      clearTimeout(renderTimer);
      session.controller = null;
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
