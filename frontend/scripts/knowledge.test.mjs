import test from "node:test";
import assert from "node:assert/strict";
import { inScope, chunks, rank, searchRows, normalizeVector, cosine } from "../src/knowledge.mjs";

test("default scope follows moves and custom scopes stay independent", () => {
  const library = { documents: ["a", "b", "c"].map(id => ({ id })), assignments: { a: "x", b: "x" } };
  const ids = scope => inScope(library, "a", scope).map(doc => doc.id);
  assert.deepEqual(ids("folder"), ["a", "b"]);
  delete library.assignments.a;
  assert.deepEqual(ids("folder"), ["a", "c"]);
  assert.deepEqual(ids("dir:x"), ["b"]);
  assert.deepEqual(ids("dir:deleted"), []);
  assert.deepEqual(ids("file"), ["a"]);
  assert.deepEqual(ids("off"), []);
  assert.deepEqual(ids("all"), ["a", "b", "c"]);
});

test("overlap preserves phrases at a page chunk boundary", () => {
  const rows = chunks("甲".repeat(798) + "量子纠缠与光子", 7);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].page, 7);
  assert.match(rank(rows, "量子纠缠")[0].passage, /量子纠缠/);
});

test("mixed language retrieval ranks matching passages and ignores unrelated ones", () => {
  const rows = chunks("AI模型中的注意力机制").concat(chunks("船舶制造"), chunks("AI tutorial"));
  assert.equal(rank(rows, "ai注意力")[0].passage, "AI模型中的注意力机制");
  assert.deepEqual(rank(rows, "biology"), []);
});

test("semantic search ranks by cosine and preserves navigation metadata", async t => {
  const rows = ["transport", "car"].map((text, offset) => ({
    ...chunks(text, offset + 1)[0], id: "doc", offset,
  }));
  const inputs = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/embeddings");
    const { input } = JSON.parse(options.body);
    inputs.push(input);
    return Response.json(input.map(text => text === "transport" ? [0, 1] : [8, 0]));
  });
  const { hits } = await searchRows(rows, "automobile", new AbortController().signal);
  assert.deepEqual(inputs, [["automobile"], ["transport", "car"]]);
  assert.equal(hits[0].page, 2);
  assert.equal(hits[0].id, "doc");
  assert.equal(hits[0].score, 1);
  assert.throws(() => normalizeVector([0, 0]));
  assert.throws(() => cosine([1], [1, 2]));
});

test("embedding errors fall back visibly and abort never falls back", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  const rows = chunks("local answer", 4);
  const controller = new AbortController();
  const result = await searchRows(rows, "answer", controller.signal);
  assert.match(result.method, /回退/);
  assert.equal(result.hits[0].page, 4);
  controller.abort();
  await assert.rejects(searchRows(rows, "answer", controller.signal), { name: "AbortError" });
});

test("embedding provider diagnostics survive fallback and oversized batches split in order", async t => {
  const rows = ["first", "second"].map((text, offset) => ({ ...chunks(text)[0], id: "doc", offset }));
  const controller = new AbortController();
  const call = t.mock.method(globalThis, "fetch", async () => Response.json({ error: "硅基流动 HTTP 401 · 密钥无效" }, { status: 401 }));
  assert.match((await searchRows(rows, "first", controller.signal)).method, /401 · 密钥无效/);
  call.mock.mockImplementation(async (url, options) => {
    const { input } = JSON.parse(options.body);
    return input.length > 1 ? new Response("", { status: 413 }) :
      Response.json([input[0] === "first" ? [0, 1] : [1, 0]]);
  });
  assert.equal((await searchRows(rows, "query", controller.signal)).hits[0].passage, "second");
});
