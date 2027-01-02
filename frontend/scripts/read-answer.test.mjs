import test from "node:test";
import assert from "node:assert/strict";
import { readAnswer } from "../src/read-answer.mjs";

const headers = { "Content-Type": "text/event-stream" };
test("renders split UTF-8 and CRLF deltas before completion, ignoring reasoning", async () => {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const frames = [];
  const result = readAnswer(new Response(readable, { headers }), text => frames.push(text));
  const encoder = new TextEncoder();
  for (const byte of encoder.encode('event: response.output_text.delta\r\ndata: {"delta":"你好"}\r\n\r\n')) {
    await writer.write(Uint8Array.of(byte));
  }
  assert.deepEqual(frames, ["你好"]);
  await writer.write(encoder.encode('data: {"type":"response.reasoning_text.delta","delta":"hidden"}\n\ndata: {"type":"response.output_text.delta","delta":"！"}\n\n'));
  assert.deepEqual(frames, ["你好", "你好！"]);
  await writer.write(encoder.encode('data: {"type":"response.completed"}\n\n'));
  assert.deepEqual(await result, { output: "你好！", incomplete: false });
});

test("accepts final-only text and distinguishes incomplete or broken streams", async () => {
  const read = data => readAnswer(new Response(data, { headers }), () => {});
  const text = 'data: {"type":"response.output_text.done","text":"ok"}\n\n';
  assert.equal((await read(text + "data: [DONE]")).output, "ok");
  assert.equal((await read(text + 'event: response.incomplete\ndata: {}')).incomplete, true);
  await assert.rejects(read(text), /提前断开/);
  await assert.rejects(read(text + 'event: error\ndata: {}'), /未能完成/);
});
