import { index, searchRows } from "./knowledge.mjs";

// Only the current user's input enters this router. Model output and documents
// never get parsed as commands.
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
  const request = text.replace(/^(?:麻烦|能不能|能否|可以)?(?:请)?(?:帮我|给我|为我)?\s*/, "").trim();
  if (/^(?:不要|不用|别|禁止|怎么|如何|怎样|解释|翻译|示例|假设|如果)/.test(request)) return null;
  const task = request.replace(/[。！!？?]$/, "").trim();
  const source = task.match(/^(?:打开|跳到|跳转到|查看|带我去|看看)\s*(?:刚才的?|上面(?:的)?|上一条回答的)?\s*第?\s*([\d一二两三四五六七八九十]+)\s*[个条份]?(?:来源|引用|出处|参考资料)$/);
  if (source) return { name: "来源", value: source[1] };
  const note = request.match(/^(?:在)?(第?\s*[\d零〇一二两三四五六七八九十百千]+\s*页|当前页|本页|这里|选区)?\s*(?:添加|写入|加上|写|加)?(?:一个|一条|个)?(?:批注|便签)[：:\s]+([\s\S]+)$/);
  if (note) return { name: "批注", value: (note[1] || "") + "：" + note[2] };
  if (/^(?:(?:在|给|为|对|根据).{0,40}?)?(?:添加|加|做|写|生成|拟|起草|整理).{0,100}?(?:批注|便签)|^(?:把|将).+?(?:写|记|做|整理|保存|加|标).*(?:批注|便签)/.test(task))
    return { name: "拟批注", value: request };
  const relative = task.match(/^(?:再)?(?:往|向)?(前|后)(?:面)?翻\s*([\d一二两三四五六七八九十百千]+)\s*页$/);
  if (relative) return { name: "翻页", value: relative[1] + "翻" + relative[2] + "页" };
  const jump = task.match(/^(?:跳转到|定位到|跳到|翻到|翻至|转到|带我去|带我到|找到|打开第)(.+)$/);
  if (jump) return { name: "翻页", value: jump[1].trim() };
  if (/^(?:上一页|下一页|首页|末页|最后一页|第\s*[\d零〇一二两三四五六七八九十百千]+\s*页)$/.test(task)) return { name: "翻页", value: task };
  const topic = task.match(/^(.+?)(?:在|是)第?哪一?页$/);
  if (topic) return { name: "翻页", value: topic[1] };
  const url = request.match(/^(?:(?:用|在)浏览器(?:中|里)?)?(?:打开|访问)\s*(https?:\/\/\S+)$/i);
  if (url) return { name: "打开", value: url[1] };
  const search = request.match(/^(?:(?:用|在)?浏览器(?:里|中)?|上网|联网|在网上|去网上)(?:搜一搜|查一查|搜索|搜|查找|查)(?:一下|下)?[：:\s]*(.+)$/);
  if (search) return { name: "搜索", value: search[1] };
  const action = task.match(/^(?:在)?(?:电脑|桌面|屏幕)(?:上)?\s*(?:执行)?((?:点击|上滚|下滚)\s+\d{1,4}[，,\s]+\d{1,4})$/);
  if (action) return { name: "电脑", value: action[1] };
  const vision = task.match(/^(?:看看|看一下|看下|查看|分析|总结|解读|概括|识别|检查|截取|观察|阅读)(?:一下|下)?(?:我(?:的)?|当前|这个|现在的|打开的|正在打开的)*(网页|浏览器|标签页|屏幕|桌面|电脑屏幕)/);
  if (vision) return { name: /网页|浏览器|标签页/.test(vision[1]) ? "浏览器" : "电脑", value: request };
  const check = task.match(/^(?:核证|查证|核实|验证|核对|事实核查)(?:一下)?[：:\s]*(.+)$/);
  if (check) return { name: "核证", value: check[1] };
  if (/(?:有(?:什么|没有|哪些)?(?:原文)?(?:依据|证据|反例|反证)|有何依据|能否证实|是否属实|靠谱吗|证据充分吗|原文支持)/.test(task))
    return { name: "核证", value: request };
  if (/^(?:精读|深入解读|深度分析|仔细研读)|(?:这篇|这份|本文|本篇|该论文|全文|当前文档|论文).*(?:创新|贡献|局限|研究方法|实验设计|核心|总结|不足)|^(?:总结|梳理|解读|概括|分析)(?:一下)?(?:这篇|这份|本文|本篇|全文|当前文档)/.test(task))
    return { name: "精读", value: request };
  return null;
}

// Use previous turns as reading context only. Never interpret an answer as an action.
export function readingContext(messages) {
  const history = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const skill = parseSkill(messages[i].content);
    if (skill && !["精读", "核证", "拟批注"].includes(skill.name)) continue;
    for (const { role, content } of messages.slice(i, i + 2)) history.push({ role, content: content.slice(0, 6000) });
  }
  return history;
}

export function routeQuestion(prompt, history) {
  const previous = history.at(-2)?.content;
  let skill = parseSkill(prompt);
  if (!skill && previous && /^(?:那|再|继续|还有|那么|它的|具体).{0,12}(?:局限|实验|方法|结论|创新|不足|贡献)/.test(prompt)
      && parseSkill(previous)?.name === "精读") skill = { name: "精读", value: prompt };
  const follow = /^(?:那|再|继续|还有|这|它|上面|刚才|有(?:什么|没有|哪些)?(?:证据|依据|反例))|(?:刚才|上一条|上一个|这个结论)/.test(prompt);
  if (skill?.name === "拟批注" && !prompt.startsWith("/")) {
    const page = skill.value.match(/^(?:在|给|为|对)\s*(第?\s*[\d零〇一二两三四五六七八九十百千]+\s*页)/);
    if (page) skill.page = explicitPage(page[1].replace(/\s/g, ""));
  }
  const query = skill?.value ?? prompt;
  const contextual = Boolean(previous && follow && !prompt.startsWith("/"));
  return { skill, contextual, query: contextual
    ? query + "\n" + previous.slice(0, 180) : query };
}

export function citedSource(messages, number) {
  const answer = messages.findLast(message => message.role === "assistant" && message.sources?.length);
  const index = explicitPage(number + "页") - 1;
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
    const note = noteRequest(value, draft?.page ?? page);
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

export async function saveNote(writeNote, id, page, content, draft) {
  if (!content || content.length > 4000) throw new Error("请输入 1 到 4000 字的批注。");
  const saved = await writeNote(id, page, content, draft?.page === page ? draft.anchor : undefined);
  return { output: (saved ? "已在第 " + page + " 页添加正文批注。" : "便签尚未保存，请在文档底部重试保存。") + "\n\n" + content };
}
