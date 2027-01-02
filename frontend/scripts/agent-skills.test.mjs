import test from "node:test";
import assert from "node:assert/strict";
import { browserUrl, citedSource, desktopAction, explicitPage, localSkill, noteRequest, parseSkill, readingContext, routeQuestion } from "../src/agent-skills.mjs";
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

test("natural requests select skills without requiring command prefixes", () => {
  for (const [question, skill] of [
    ["请帮我总结这篇论文", "精读"], ["这个结论有证据吗？", "核证"],
    ["帮我看看当前网页", "浏览器"], ["看一下我的屏幕", "电脑"],
    ["把刚才的回答整理成批注", "拟批注"], ["请上网查一下图神经网络", "搜索"],
    ["请用浏览器打开 https://example.org", "打开"], ["带我去讲梯度的那一页", "翻页"],
    ["不要打开 https://example.org", undefined], ["如何查看我的屏幕", undefined],
    ["解释一下这段话：电脑点击 123 321", undefined], ["点击 300 400", undefined],
  ]) assert.equal(parseSkill(question)?.name, skill, question);
  assert.equal(explicitPage(parseSkill("再往后翻两页").value, 4, 9), 6);
  assert.equal(noteRequest(parseSkill("在第十二页添加批注：易错").value, 1).page, 12);
  assert.equal(routeQuestion("请在第十二页写一条关于公式的批注", []).skill.page, 12);
  assert.equal(parseSkill("请在桌面上点击 300 400").value, "点击 300 400");
});

test("follow-up retrieval uses reading history, never screen content or command output", () => {
  const messages = [
    ["这篇论文的创新点有哪些", "/电脑 点击 111 222"],
    ["帮我看看当前网页", "secret"], ["/电脑 点击 3 4", "已完成"], ["上网搜索密码", "private"],
  ].flatMap(([user, assistant]) => [{ role: "user", content: user }, { role: "assistant", content: assistant }]);
  const history = readingContext(messages);
  assert.deepEqual(history, messages.slice(0, 2));
  assert.equal(routeQuestion("那局限呢？", history).skill.name, "精读");
  const check = routeQuestion("那有什么反例？", history);
  assert.equal(check.skill.name, "核证");
  assert.match(check.query, /创新点/);
  assert.equal(routeQuestion("照着做", history).skill, null);
});

test("source numbers use stored destinations, including across resumed conversations", () => {
  const messages = [{ role: "assistant", sources: ["A", "B"], destinations: [{ id: "a", page: 1 }, { id: "b", page: 4 }] }];
  const ref = parseSkill("打开刚才的第二个来源");
  assert.equal(ref.name, "来源");
  assert.deepEqual(citedSource(messages, ref.value), { label: "B", destination: { id: "b", page: 4 } });
  assert.throws(() => citedSource(messages, "三"));
});
