import { computed, reactive, ref } from "vue";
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
  const question = ref("");
  const messages = ref([]);
  const busy = ref(false);
  const error = ref(null);
  const status = ref("");
  let activeRequest;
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
      error.value = null;
      focus();
    }
  }

  function abortPrevious() {
    activeRequest?.abort();
    activeRequest = undefined;
    busy.value = false;
  }

  function reset() {
    abortPrevious();
    thread.value = null;
    error.value = null;
    status.value = "";
    messages.value = [];
    question.value = "";
  }

  function fail(text, action, label = "重试") {
    error.value = { text, action, label };
    status.value = text;
    scroll(true);
  }

  async function captureRegion(current) {
    error.value = null;
    current.captureFailed = false;
    try {
      const image = await current.capture();
      if (thread.value !== current) return;
      current.image = image;
      status.value = "选区已放入输入框。可以补充提示词并按回车发送。";
      if (matchMedia("(min-width: 741px)").matches) focus();
    } catch {
      if (thread.value !== current) return;
      current.captureFailed = true;
      fail("无法截取该区域，请重试或重新框选。", () => captureRegion(current));
    }
  }

  function selectRegion(rectangle, capture, documentName) {
    const unsent = thread.value && !thread.value.history.length && !busy.value ? question.value : "";
    reset();
    const current = reactive({
      page: rectangle.page, documentName, capture, captureFailed: false, image: "",
      history: [], firstPrompt: "", waitingForKey: false,
    });
    thread.value = current;
    question.value = unsent;
    showChat();
    void captureRegion(current);
  }

  async function send() {
    const current = thread.value;
    if (!current?.image || activeRequest) return;
    if (!modelAvailable.value || !hasKey.value) await refreshConfig();
    const prompt = question.value.trim();
    if (thread.value !== current || activeRequest || (current.history.length && !prompt)) return;
    if (!modelAvailable.value) {
      fail("本机模型服务未就绪，请检查启动窗口后重试。", send);
      return;
    }
    if (!hasKey.value) {
      current.waitingForKey = true;
      fail("请在设置中配置 DeepSeek API 密钥。", configureKey, "打开设置");
      configureKey();
      return;
    }

    error.value = null;
    question.value = "";
    current.waitingForKey = false;
    const controller = new AbortController();
    activeRequest = controller;
    busy.value = true;
    status.value = "正在生成回答。";
    const user = { id: crypto.randomUUID(), role: "user", content: prompt || "请解释这处选区" };
    const assistant = reactive({ id: crypto.randomUUID(), role: "assistant", content: "", finished: false, incomplete: false });
    messages.value.push(user, assistant);
    scroll(true);

    const initial = !current.history.length;
    const firstPrompt = initial ? prompt : current.firstPrompt;
    const history = initial ? [] : current.history.concat({ role: "user", content: prompt });
    let renderTimer;
    let latest = "";
    const stillActive = () => thread.value === current && activeRequest === controller;
    try {
      const headers = { "Content-Type": "application/json" };
      if (key.value) headers.Authorization = "Bearer " + key.value;
      const response = await fetch("/api/answer", {
        method: "POST", headers, signal: controller.signal,
        body: JSON.stringify({ page: current.page, image: current.image, history, firstPrompt, globalPrompt: globalPrompt.value }),
      });
      const result = await readAnswer(response, (content) => {
        latest = content;
        renderTimer ??= setTimeout(() => {
          renderTimer = undefined;
          if (!stillActive() || assistant.finished) return;
          scroll();
          assistant.content = latest;
        }, 75);
      });
      if (!stillActive()) return;
      scroll();
      assistant.content = result.output;
      assistant.finished = true;
      assistant.incomplete = result.incomplete;
      current.firstPrompt = firstPrompt;
      current.history = history.concat({ role: "assistant", content: result.output });
      status.value = "DeepSeek 已回答。";
    } catch (exception) {
      if (!stillActive()) return;
      messages.value.splice(-2);
      question.value = prompt;
      if (controller.signal.aborted) status.value = "回答已停止。";
      else fail(exception.message || "回答失败，请重试。", send);
    } finally {
      clearTimeout(renderTimer);
      if (stillActive()) {
        activeRequest = undefined;
        busy.value = false;
      }
    }
  }

  void refreshConfig();
  return {
    key, globalPrompt, serverKey, hasKey, thread, question, messages, busy, error, status,
    saveSettings, reset, selectRegion, send,
    stop: () => activeRequest?.abort(),
  };
}
