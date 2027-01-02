import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { matches } from "./shortcuts.mjs";

class SpeechError extends Error {}

async function transcribe(blob, signal) {
  const context = new OfflineAudioContext(1, 1, 16000);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  signal.throwIfAborted();
  const samples = audio.getChannelData(0);
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    pcm.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  }
  const response = await fetch("/api/transcribe", {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: pcm, signal,
  });
  const result = await response.json();
  if (!response.ok || !result.text) throw new SpeechError(result.error || "语音识别失败，请重试。");
  return result.text;
}

async function record(signal, interrupted) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true } });
  const close = () => stream.getTracks().forEach(track => track.stop());
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onerror = interrupted;
    recorder.onstop = interrupted;
    signal.addEventListener("abort", () => {
      if (recorder.state !== "inactive") recorder.stop();
      close();
    }, { once: true });
    recorder.start();
    return () => new Promise((resolve, reject) => {
      recorder.onstop = () => {
        if (signal.aborted) return reject(signal.reason);
        resolve(transcribe(new Blob(chunks, { type: recorder.mimeType }), signal));
      };
      recorder.stop();
      close();
    });
  } catch (error) {
    close();
    throw error;
  }
}

export function useVoiceQuestion({ textarea, question, disabled, thread, draft, capture = record }) {
  const status = ref("");
  const active = ref(false);
  let session, holdTimer, endTimer;

  function cancel(message = "") {
    clearTimeout(holdTimer);
    clearTimeout(endTimer);
    const previous = session;
    session = null;
    active.value = false;
    status.value = message;
    previous?.controller?.abort();
  }

  async function start(current) {
    active.value = true;
    current.controller = new AbortController();
    status.value = "正在开启麦克风…";
    try {
      current.finish = await capture(current.controller.signal, () => {
        if (session === current) cancel("录音已中断，请重试。");
      });
      if (session !== current) return;
      status.value = "正在听 · 松开转为文字 · Esc 取消";
      endTimer = setTimeout(() => finish(current), 30000);
    } catch (error) {
      if (session === current) cancel(error.name === "NotAllowedError"
        ? "请允许本站使用麦克风后重试。" : "无法录音，请检查麦克风或浏览器支持。");
    }
  }

  async function finish(current) {
    if (!current.finish) return cancel("麦克风尚未就绪，请重新按住说话。");
    current.released = true;
    clearTimeout(endTimer);
    status.value = "SenseVoice 本机识别中… · Esc 取消";
    endTimer = setTimeout(() => cancel("识别超时，请重试。"), 50000);
    try {
      const text = await current.finish();
      if (session !== current) return;
      if (disabled.value || question.value !== current.original || document.querySelector("dialog[open]")) return cancel();
      const prompt = current.original + text;
      if (prompt.length > textarea.value.maxLength) return cancel("问题过长，请缩短后重试。");
      cancel();
      question.value = prompt;
      await nextTick();
      textarea.value?.focus({ preventScroll: true });
      textarea.value?.setSelectionRange(prompt.length, prompt.length);
    } catch (error) {
      if (session === current) cancel(error instanceof SpeechError ? error.message : "语音识别失败，请检查录音和本机服务。");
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
    if (!session.controller) return cancel();
    void finish(session);
  }

  const blur = () => cancel();
  watch([disabled, thread, draft], blur);
  watch(question, value => {
    if (!session || (session.controller && value !== session.original)) cancel();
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
  return { status, active };
}
