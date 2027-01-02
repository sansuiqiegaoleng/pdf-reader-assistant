import test from "node:test";
import assert from "node:assert/strict";
import { browserUrl, citedSource, desktopAction, explicitPage, localSkill, noteRequest, parseSkill, readingContext } from "../src/agent-skills.mjs";
import { decision, mergeSources, runAgent } from "../src/agent-runner.mjs";
import { chunks, rank } from "../src/knowledge.mjs";

test("page requests and topic requests stay distinct from reading questions", () => {
  assert.equal(parseSkill("/翻页 第3页").value, "第3页");
  assert.equal(parseSkill("熵增原理在哪一页？"), null);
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
  await localSkill(parseSkill("/批注 第 3 页：注意单位"), tools, draft);
  assert.deepEqual(calls, [["file", 2, "复习这里", draft.anchor, undefined], ["file", 3, "注意单位", undefined, undefined]]);
  assert.deepEqual(noteRequest("第 4 页：A：B", 2), { page: 4, content: "A：B" });
  assert.equal(parseSkill("/拟批注 关于本文结论").name, "拟批注");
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

test("only explicit slash commands bypass the model", () => {
  assert.equal(parseSkill("/精读").name, "精读");
  for (const text of ["精读这篇论文", "核实一下：样本量超过千人", "看看当前网页", "翻到第3页", "在桌面上点击 300 400"]) {
    assert.equal(parseSkill(text), null);
  }
});

test("model chooses each step after observing results and live page", async () => {
  let page = 1;
  const steps = [];
  await runAgent({
    task: "去那里并整理一条便签", context: () => ({ page }),
    signal: new AbortController().signal,
    plan: async input => {
      const { completed, page } = JSON.parse(input);
      if (!completed.length) return '{"name":"翻页","value":"3","more":true}';
      assert.equal(page, 3);
      assert.equal(completed[0].result, "已定位");
      return '{"name":"拟批注","value":"概括本页","more":false}';
    },
    execute: async step => { steps.push(step.name); page = 3; return { output: "已定位" }; },
  });
  assert.deepEqual(steps, ["翻页", "拟批注"]);
});

test("invalid, invented and repeated actions are stopped", async () => {
  for (const name of ["电脑", "批注", "shell"]) {
    assert.throws(() => decision(JSON.stringify({ name, value: "点击 12 34", more: false }), "总结"));
  }
  assert.throws(() => decision("翻页", "总结"));
  let count = 0;
  const controller = new AbortController();
  const options = { task: "总结", context: () => ({}), signal: controller.signal,
    plan: async () => '{"name":"阅读","value":"概括","more":true}',
    execute: async () => { count++; return { output: "done" }; } };
  await assert.rejects(runAgent(options), /重复/);
  assert.equal(count, 1);
  await assert.rejects(runAgent({ ...options, plan: async () => {
    controller.abort();
    return options.plan();
  } }), { name: "AbortError" });
  assert.equal(count, 1);
});

test("reading history excludes screen, browser and desktop turns by saved skill", () => {
  const messages = ["精读", "浏览器", "电脑", "搜索"].flatMap(name => [
    { role: "user", content: "看看这个" }, { role: "assistant", content: "结果", skills: [name] },
  ]);
  assert.deepEqual(readingContext(messages), messages.slice(0, 2).map(({ role, content }) => ({ role, content })));
});

test("source numbers use stored destinations, including across resumed conversations", () => {
  const messages = [{ role: "assistant", sources: ["A", "B"], destinations: [{ id: "a", page: 1 }, { id: "b", page: 4 }] }];
  const ref = decision('{"name":"来源","value":"2","more":false}', "打开刚才的第二个来源");
  assert.equal(ref.name, "来源");
  assert.deepEqual(citedSource(messages, ref.value), { label: "B", destination: { id: "b", page: 4 } });
  assert.throws(() => citedSource(messages, "三"));
});

test("tool results share stable citation numbers for repeated pages", () => {
  const sources = [{ id: "a", page: 2 }];
  assert.deepEqual(mergeSources(sources, [{ id: "b", page: 2 }, { id: "a", page: 2 }, { id: "b", page: 2 }]), [2, 1, 2]);
  assert.equal(sources.length, 2);
});
