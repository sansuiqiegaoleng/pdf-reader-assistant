import assert from "node:assert/strict";
import test from "node:test";
import { createRenderer, nextTick, ref } from "vue";
import { useVoiceQuestion } from "../src/useVoiceQuestion.mjs";

function setup(t) {
  const recordings = [];
  globalThis.document = { querySelector: () => null };
  globalThis.window = new EventTarget();
  async function capture(signal, interrupted) {
    const mic = { signal, interrupted, ...Promise.withResolvers() };
    recordings.push(mic);
    return () => {
      mic.stopped = true;
      return mic.promise;
    };
  }
  const question = ref(""), thread = ref(1);
  const textarea = ref({ maxLength: 6000, focus() {}, setSelectionRange() {} });
  const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {} });
  const app = renderer.createApp({
    setup() {
      useVoiceQuestion({ question, thread, textarea, disabled: ref(false), draft: ref(null),
        capture });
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
  return { key, recordings, thread, question };
}

test("release appends an editable draft after local transcription", async t => {
  const { key, recordings, question } = setup(t);
  question.value = "请";
  key("keydown", { ctrlKey: true });
  key("keydown", { isComposing: true });
  assert.equal(recordings.length, 0);
  key("keydown");
  key("keydown", { repeat: true });
  await nextTick();
  assert.equal(recordings.length, 1);
  const [mic] = recordings;
  key("keyup");
  assert.ok(mic.stopped);
  assert.equal(question.value, "请");
  mic.resolve("解释这一页");
  await nextTick();
  assert.equal(question.value, "请解释这一页");
  question.value += "的公式";
  await nextTick();
  assert.equal(question.value, "请解释这一页的公式");
});

test("cancel, blur, chat changes and interruptions discard late transcription", async t => {
  const { key, recordings, thread, question } = setup(t);
  for (const cancel of [
    () => key("keydown", { key: "Escape", code: "Escape" }),
    () => window.dispatchEvent(new Event("blur")),
    () => thread.value++,
    () => recordings.at(-1).interrupted(),
    () => { question.value = "保留草稿"; },
  ]) {
    key("keydown");
    await nextTick();
    const mic = recordings.at(-1);
    key("keyup");
    cancel();
    await nextTick();
    assert.ok(mic.signal.aborted);
    mic.resolve("迟到的结果");
    await nextTick();
  }
  assert.equal(question.value, "保留草稿");
});
