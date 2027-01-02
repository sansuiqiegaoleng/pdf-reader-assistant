import { index, searchRows } from "./knowledge.mjs";

export const skills = [
  ["翻页", "/翻页 ", "输入页码或主题，在打开的文件中定位"],
  ["精读", "/精读 ", "解析当前文档的问题、方法、证据与局限"],
  ["核证", "/核证 ", "输入论断，在知识库中核对支持及反例"],
  ["批注", "/批注 ", "输入正文，或写「第 3 页：重点」"],
  ["拟批注", "/拟批注 ", "让模型起草，确认后写入当前页或框选处"],
  ["搜索", "/搜索 ", "在浏览器中搜索关键词"],
  ["打开", "/打开 https://", "打开网页"],
  ["浏览器", "/浏览器 ", "选择一个标签页，分析当前可见内容"],
  ["电脑", "/电脑 ", "分析共享画面，或输入「点击 500 300」「下滚 500 300」"],
];

export function parseSkill(input) {
  const text = input.trim();
  const command = text.match(/^\/(翻页|精读|核证|批注|拟批注|搜索|打开|浏览器|电脑)(?:\s+|[：:]|$)([\s\S]*)$/);
  if (command) return { name: command[1], value: command[2].trim() };
  return null;
}

export function readingContext(messages) {
  const history = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const answer = messages[i + 1];
    // Older records lack tool provenance. Avoid sharing unclassified screen analyses.
    if (!answer.skills && !answer.sources?.length && !messages[i].image) continue;
    const names = answer.skills ?? [parseSkill(messages[i].content)?.name];
    if (names.some(name => ["电脑", "浏览器", "打开", "搜索"].includes(name))) continue;
    for (const { role, content } of messages.slice(i, i + 2)) history.push({ role, content: content.slice(0, 6000) });
  }
  return history;
}

export function citedSource(messages, number) {
  const answer = messages.findLast(message => message.role === "assistant" && message.sources?.length);
  const index = Number(number) - 1;
  if (!answer?.sources[index]) throw new Error("最近的回答中没有这个编号的来源。");
  return { label: answer.sources[index], destination: answer.destinations?.[index] };
}

export function browserUrl({ name, value }) {
  if (name === "搜索") return "https://www.bing.com/search?q=" + encodeURIComponent(value);
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  throw new Error("请输入完整的 http 或 https 网页地址。");
}

export function noteRequest(value, page) {
  const match = value.match(/^(?:第?\s*([\d零〇一二两三四五六七八九十百千]+)\s*页|当前页|本页|这里|选区)?\s*[：:\s]\s*([\s\S]*)$/);
  return { page: match?.[1] ? explicitPage(match[1] + "页") : page, content: (match ? match[2] : value).trim() };
}

export function explicitPage(value, current, total) {
  const move = value.match(/^(前|后)翻([\d一二两三四五六七八九十百千]+页)$/);
  if (move) {
    const count = explicitPage(move[2]);
    return count == null ? null : current + (move[1] === "前" ? -count : count);
  }
  const relative = { 上一页: current - 1, 下一页: current + 1, 首页: 1, 末页: total, 最后一页: total };
  if (Object.hasOwn(relative, value)) return relative[value];
  const match = value.match(/^第?\s*(\d+)\s*页?[。！!]?$/);
  if (match) return Number(match[1]);
  const chinese = value.match(/^第?([零〇一二两三四五六七八九十百千]+)页[。！!]?$/);
  if (!chinese) return null;
  let page = 0, digit = 0;
  for (const char of chinese[1].replaceAll("两", "二").replaceAll("〇", "零")) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[char];
    if (unit) {
      page += (digit || 1) * unit;
      digit = 0;
    } else digit = digit * 10 + "零一二三四五六七八九".indexOf(char);
  }
  return page + digit;
}

export async function locate(value, documents, signal) {
  const query = value.replace(/^(?:关于|讲解|介绍|讲述|讲了|包含|讲)/, "").replace(/[。？！!?]$/, "").replace(/(?:所在的?页码?|的那一页|的那页|那一页|这一页|那页|这一节|的部分|[。？！!?])$/u, "")
    .replace(/^[“「《"]|[”」》"]$/gu, "").trim();
  if (!query) throw new Error("请提供页码或要查找的内容。");
  const rows = [];
  for (const doc of documents) {
    const data = await index(doc).catch(() => []);
    signal.throwIfAborted();
    for (const [offset, row] of data.entries()) rows.push({ ...row, offset, id: doc.id, page: row.page || 1, source: doc.name });
  }
  const normalize = text => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const needle = normalize(query);
  const exact = rows.find(row => normalize(row.passage).includes(needle));
  if (exact) return exact;
  const { hits } = await searchRows(rows, query, signal);
  const best = hits[0];
  if (!best || best.score < .08) throw new Error("在打开的文档中未找到可靠匹配，请换用原文中的关键词或指定页码。");
  return best;
}

export function desktopAction(value) {
  const match = value.match(/^(点击|上滚|下滚)\s+(\d{1,4})[，,\s]+(\d{1,4})$/);
  if (!match) return null;
  const x = Number(match[2]), y = Number(match[3]);
  if (x > 999 || y > 999) throw new Error("坐标应在 0 到 999 之间。");
  return { action: match[1], x, y };
}

export async function captureScreen(name, signal) {
  if (!navigator.mediaDevices?.getDisplayMedia) throw new Error("当前浏览器不支持屏幕共享。");
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: name === "浏览器" ? "browser" : "monitor" }, audio: false,
  });
  const video = document.createElement("video");
  const stop = () => stream.getTracks().forEach(track => track.stop());
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const surface = stream.getVideoTracks()[0]?.getSettings().displaySurface;
    if (name === "浏览器" && surface !== "browser") throw new Error("请选择浏览器标签页，未发送画面。");
    if (name === "电脑" && surface !== "monitor") throw new Error("电脑技能需要选择整个屏幕才能定位，未发送画面。");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    if (!video.videoWidth || !video.videoHeight) throw new Error("未能获取共享画面，请重新选择。");
    signal.throwIfAborted();
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1800 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = video.videoWidth * scale;
    canvas.height = video.videoHeight * scale;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", .86);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    video.srcObject = null;
  }
}

export async function localSkill(skill, { workspace, navigate, writeNote }, draft, signal) {
  const { name, value } = skill;
  const { active, page, total, opened } = workspace();
  if (!value) throw new Error("请在技能后输入任务内容。");
  if (name === "翻页") {
    if (!active || !opened.length) throw new Error("请等待文档加载完成。");
    const target = explicitPage(value, page, total);
    const hit = target == null ? await locate(value, opened, signal) :
      { id: active, page: target, source: opened[0].name };
    signal.throwIfAborted();
    if (workspace().active !== active) throw new Error("文档已切换，已取消定位。");
    await navigate(hit.id, hit.page);
    const label = hit.source + " · 第 " + hit.page + " 页";
    return { output: "已定位到 " + label + "。", hits: [{ ...hit, source: label }] };
  }
  if (name === "批注") {
    const note = skill.literal ? { page: skill.page ?? draft?.page ?? page, content: value } : noteRequest(value, draft?.page ?? page);
    return await saveNote(writeNote, active, note.page, note.content, draft);
  }
  if (name === "打开" || name === "搜索") {
    const url = browserUrl(skill);
    if (!window.confirm("在新标签页打开以下地址？\n" + url)) throw new Error("已取消打开网页。");
    window.open(url, "_blank", "noopener,noreferrer");
    return { output: "已请求浏览器打开网页。如果新标签页被拦截，请允许本站打开弹窗。" };
  }
  if (name === "电脑") {
    const step = desktopAction(value);
    if (step) {
      const response = await fetch("/api/desktop/step", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(step),
      });
      if (!response.ok) throw new Error("桌面动作不可用，请检查本机图形环境与权限。");
      return { output: (await response.json()).message };
    }
  }
  return null;
}

export async function saveNote(writeNote, id, page, content, draft, style) {
  if (!content || content.length > 4000) throw new Error("请输入 1 到 4000 字的批注。");
  const anchor = draft?.page === page ? draft.anchor : undefined;
  const saved = await writeNote(id, page, content, anchor, style);
  return { output: (saved ? "已在第 " + page + " 页添加正文批注。" : "便签尚未保存，请在文档底部重试保存。") + "\n\n" + content };
}
