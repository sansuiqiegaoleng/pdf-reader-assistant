import { desktopAction, skills } from "./agent-skills.mjs";

const allowed = new Set([...skills.map(([name]) => name), "来源", "阅读", "完成"]);
const limit = 6;

// Multiple chunks and steps can cite the same page. Number destinations once per turn.
export function mergeSources(sources, hits) {
  return hits.map(hit => {
    const index = sources.findIndex(source => source.id === hit.id && (source.page || 1) === (hit.page || 1));
    return index < 0 ? sources.push(hit) : index + 1;
  });
}

export function decision(text, task) {
  let step;
  try {
    step = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  } catch {}
  if (!step || !allowed.has(step.name) || typeof step.more !== "boolean" ||
      typeof step.value !== "string" || step.value.length > 6000 ||
      (step.name !== "完成" && !step.value.trim()) ||
      (step.page != null && (!Number.isSafeInteger(step.page) || step.page < 1))) {
    throw new Error("模型没有返回有效的技能步骤，已停止。");
  }
  const { name, more } = step;
  const value = step.value.trim();
  if (name === "来源" && !/^[1-9]\d?$/.test(value)) throw new Error("来源编号无效。");
  if (name === "批注" && !task.includes(value)) throw new Error("原文批注必须使用你提供的文字，请改用拟批注。");
  if (name === "电脑" && desktopAction(value) && !task.includes(value)) {
    throw new Error("请亲自提供桌面动作和坐标，例如 /电脑 点击 500 300。");
  }
  return { name, value, more, literal: name === "批注", page: step.page ?? undefined };
}

export async function runAgent({ task, command, context, plan, execute, signal }) {
  const results = [];
  const seen = new Set();
  while (results.length < limit) {
    signal.throwIfAborted();
    const step = command || decision(await plan(JSON.stringify({
      task, ...context(), completed: results.map(({ name, output }) => ({
        name, result: output.slice(0, 700),
      })),
    })), task);
    signal.throwIfAborted();
    if (step.name === "完成") {
      if (!results.length) throw new Error("模型未选择有效任务，请补充要求。");
      return;
    }
    const key = JSON.stringify([step.name, step.value, step.page ?? context().page]);
    if (seen.has(key)) throw new Error("已停止重复调用同一技能。");
    seen.add(key);
    const result = await execute(step);
    results.push({ name: step.name, ...result });
    if (!step.more || result.incomplete || result.stop) return;
  }
  throw new Error("本轮达到 6 步上限，已停止。");
}
