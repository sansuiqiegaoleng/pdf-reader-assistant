import test from "node:test";
import assert from "node:assert/strict";
import { inScope, chunks, rank } from "../src/knowledge.mjs";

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
