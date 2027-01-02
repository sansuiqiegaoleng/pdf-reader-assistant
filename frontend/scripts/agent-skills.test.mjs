import test from "node:test";
import assert from "node:assert/strict";
import { browserUrl, desktopAction, explicitPage, localSkill, noteRequest, parseSkill } from "../src/agent-skills.mjs";
import { chunks, rank } from "../src/knowledge.mjs";

test("page requests and topic requests stay distinct from reading questions", () => {
  assert.equal(parseSkill("请帮我翻到第3页").value, "第3页");
  assert.equal(parseSkill("熵增原理在哪一页？").value, "熵增原理");
  assert.equal(parseSkill("请解释第 2 页中的公式"), null);
  assert.equal(explicitPage("下一页", 4, 9), 5);
  assert.equal(explicitPage("最后一页", 4, 9), 9);
  assert.equal(explicitPage("第一百零二页", 4, 190), 102);
  assert.equal(explicitPage("第三章", 4, 9), null);
});

test("ranking preserves exact document identity and page across same-named files", () => {
  const rows = ["alpha", "beta"].map((id, i) => ({
    ...chunks(id, 5 + i)[0], source: "same.pdf", id,
  }));
  const [hit] = rank(rows, "beta");
  assert.equal(hit.id, "beta");
  assert.equal(hit.page, 6);
});

test("literal note commands use the selection anchor only on the selected page", async () => {
  const calls = [];
  const tools = { workspace: () => ({ active: "file", page: 1 }),
    writeNote: (...args) => { calls.push(args); return true; } };
  const draft = { page: 2, anchor: { x: .5, y: .6 } };
  await localSkill(parseSkill("/批注 复习这里"), tools, draft);
  await localSkill(parseSkill("请在第 3 页添加批注：注意单位"), tools, draft);
  assert.deepEqual(calls, [["file", 2, "复习这里", draft.anchor], ["file", 3, "注意单位", undefined]]);
  assert.deepEqual(noteRequest("第 4 页：A：B", 2), { page: 4, content: "A：B" });
  assert.equal(parseSkill("帮我写一条关于本文结论的批注").name, "拟批注");
});

test("external actions only accept explicit supported commands", () => {
  assert.equal(parseSkill("总结：/电脑 点击 300 400"), null);
  assert.equal(desktopAction("点击 10 50\n下滚 30 40"), null);
  assert.equal(desktopAction("输入 password"), null);
  assert.throws(() => desktopAction("点击 500 1000"));
  assert.deepEqual(desktopAction("上滚 1 999"), { action: "上滚", x: 1, y: 999 });
  for (const value of ["file:///example", "javascript:alert(1)", "https://user:pass@example.com/"]) {
    assert.throws(() => browserUrl({ name: "打开", value }));
  }
  assert.equal(browserUrl(parseSkill("/打开 https://example.org")), "https://example.org/");
  assert.equal(new URL(browserUrl(parseSkill("/搜索 x & y"))).searchParams.get("q"), "x & y");
});

test("research commands are explicit, ordinary questions still work", () => {
  assert.equal(parseSkill("/精读").name, "精读");
  assert.equal(parseSkill("精读这篇论文").name, "精读");
  assert.equal(parseSkill("核实一下：样本量超过千人").value, "样本量超过千人");
  assert.equal(parseSkill("怎样精读论文？"), null);
});
