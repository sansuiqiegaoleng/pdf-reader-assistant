import { onMounted, onUnmounted, ref, watch } from "vue";
import { matches } from "./shortcuts.mjs";

const errors = {
  "not-allowed": "请允许本站使用麦克风后重试。",
  "service-not-allowed": "浏览器未允许使用语音识别服务。",
  "audio-capture": "无法使用麦克风，请检查设备。",
  "no-speech": "没有听清，请按住再说一次。",
  network: "语音识别服务连接失败，请检查网络。",
};

export function useVoiceQuestion({ textarea, question, disabled, thread, draft, submit }) {
  const status = ref("");
  let session, holdTimer, endTimer;

  function cancel(message = "") {
    clearTimeout(holdTimer);
    clearTimeout(endTimer);
    const previous = session;
    session = null;
    status.value = message;
    previous?.recognition?.abort();
  }

  function start(current) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return cancel("浏览器不支持语音识别，请尝试 Chrome 或 Edge。");
    status.value = "正在开启麦克风…";
    try {
      const recognition = current.recognition = new Recognition();
      recognition.lang = "zh-CN";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onstart = () => {
        if (session === current && !current.released) status.value = "正在听 · 松开发送 · Esc 取消";
      };
      recognition.onresult = ({ results }) => {
        if (session !== current) return;
        const parts = Array.from(results);
        current.text = parts.filter(part => part.isFinal).map(part => part[0].transcript).join("").trim();
        if (!current.released) status.value = "松开发送 · Esc 取消　" + parts.map(part => part[0].transcript).join("");
      };
      recognition.onerror = ({ error }) => {
        if (session === current) cancel(errors[error] || "语音识别失败，请重试。");
      };
      recognition.onend = () => {
        if (session !== current) return;
        current.recognition = null;
        if (!current.released) return cancel("语音识别已中断，请重试。");
        if (!current.text) return cancel(errors["no-speech"]);
        if (disabled.value || question.value !== current.original || document.querySelector("dialog[open]")) return cancel();
        const prompt = current.original + current.text;
        if (prompt.length > textarea.value.maxLength) return cancel("问题过长，请缩短后重试。");
        cancel();
        question.value = prompt;
        submit();
      };
      recognition.start();
    } catch {
      cancel("无法启动语音识别，请检查麦克风权限。");
    }
  }

  function keydown(event) {
    if (session && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return cancel("已取消语音提问");
    }
    if (session && event.code === session.code) {
      event.preventDefault();
      return;
    }
    if (session || disabled.value || event.repeat || event.defaultPrevented || !matches("voice", event)
        || document.querySelector("dialog[open]")) return;
    const target = event.target;
    const inQuestion = target === textarea.value;
    if (inQuestion ? question.value : target.isContentEditable || target.closest?.("input, textarea, select")) return;
    const current = session = { code: event.code, original: question.value };
    // Let a quick keystroke in the empty composer insert its character normally.
    if (inQuestion && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      holdTimer = setTimeout(() => {
        if (question.value !== event.key || document.activeElement !== target) return cancel();
        question.value = "";
        start(current);
      }, 300);
    } else {
      event.preventDefault();
      start(current);
    }
  }

  function keyup(event) {
    if (!session || event.code !== session.code || session.released) return;
    if (!session.recognition) return cancel();
    session.released = true;
    status.value = "正在识别… · Esc 取消";
    endTimer = setTimeout(() => cancel("识别超时，请重试。"), 12000);
    session.recognition.stop();
  }

  const blur = () => cancel();
  watch([disabled, thread, draft], blur);
  watch(question, value => {
    if (!session || (session.recognition && value !== session.original)) cancel();
  });
  onMounted(() => {
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", blur);
  });
  onUnmounted(() => {
    cancel();
    window.removeEventListener("keydown", keydown, true);
    window.removeEventListener("keyup", keyup, true);
    window.removeEventListener("blur", blur);
  });
  return status;
}
