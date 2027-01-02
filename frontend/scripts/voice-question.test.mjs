import assert from "node:assert/strict";
import test from "node:test";
import { createRenderer, nextTick, ref } from "vue";
import { useVoiceQuestion } from "../src/useVoiceQuestion.mjs";

function setup(t) {
  const recordings = [], sent = [];
  globalThis.document = { querySelector: () => null };
  globalThis.window = new EventTarget();
  window.SpeechRecognition = class {
    start() { recordings.push(this); this.onstart(); }
    stop() { this.stopped = true; }
    abort() { this.aborted = true; this.onend(); }
    result(...texts) {
      this.onresult({ results: texts.map(transcript => Object.assign([{ transcript }], { isFinal: true })) });
    }
  };
  const question = ref(""), thread = ref(1), textarea = ref({ maxLength: 6000 });
  const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {} });
  const app = renderer.createApp({
    setup() {
      useVoiceQuestion({ question, thread, textarea, disabled: ref(false), draft: ref(null),
        submit: () => sent.push(question.value) });
      return () => null;
    },
  });
  app.mount({});
  t.after(() => {
    app.unmount();
    delete globalThis.window;
    delete globalThis.document;
  });
  function key(type, options = {}) {
    window.dispatchEvent(Object.assign(new Event(type), { key: "v", code: "KeyV" }, options));
  }
  return { key, recordings, sent, thread, question };
}

test("hold starts once, release waits for final results and sends once", t => {
  const { key, recordings, sent } = setup(t);
  key("keydown", { ctrlKey: true });
  key("keydown", { isComposing: true });
  assert.equal(recordings.length, 0);
  key("keydown");
  key("keydown", { repeat: true });
  assert.equal(recordings.length, 1);
  const [mic] = recordings;
  mic.result("解释");
  key("keyup");
  assert.ok(mic.stopped);
  assert.deepEqual(sent, []);
  mic.result("解释", "这一页");
  mic.onend();
  mic.onend();
  assert.deepEqual(sent, ["解释这一页"]);
});

test("cancel, blur, chat changes and errors discard late recognition results", async t => {
  const { key, recordings, sent, thread, question } = setup(t);
  for (const cancel of [
    () => key("keydown", { key: "Escape", code: "Escape" }),
    () => window.dispatchEvent(new Event("blur")),
    () => thread.value++,
    () => recordings.at(-1).onerror({ error: "not-allowed" }),
    () => { question.value = "保留草稿"; },
  ]) {
    key("keydown");
    const mic = recordings.at(-1);
    key("keyup");
    cancel();
    await nextTick();
    assert.ok(mic.aborted);
    mic.result("迟到的结果");
    mic.onend();
  }
  assert.deepEqual(sent, []);
  assert.equal(question.value, "保留草稿");
});
