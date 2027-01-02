import { librarySource, loadLibrary } from "./pdf/library.mjs";

export function inScope({ documents, assignments }, id, scope) {
  const folder = key => assignments[key] ?? "none";
  return documents.filter(doc => {
    if (scope === "all") return true;
    if (scope === "file") return doc.id === id;
    if (scope === "folder") return folder(doc.id) === folder(id);
    return scope === "dir:" + folder(doc.id);
  });
}

// Sparse term frequencies. Han bigrams avoid depending on an installed dictionary.
function vector(text) {
  const counts = new Map();
  const add = term => counts.set(term, (counts.get(term) || 0) + 1);
  const normalized = text.normalize("NFKC").toLowerCase().replace(/(\p{Script=Han}+)/gu, " $1 ");
  for (const word of normalized.match(/[\p{L}\d]+/gu) || []) {
    if (!/^\p{Script=Han}/u.test(word)) add(word);
    else {
      for (let i = 0; i < word.length; i++) {
        add(word[i]);
        if (i) add(word.slice(i - 1, i + 1));
      }
    }
  }
  return Array.from(counts, ([term, count]) => [term, 1 + Math.log(count)]);
}

export function chunks(text, page = null) {
  const clean = text.replace(/\s+/g, " ").trim();
  const result = [];
  for (let i = 0; i < clean.length; i += 700) {
    const passage = clean.slice(i, i + 800);
    result.push({ passage, page, terms: vector(passage) });
    if (i + 800 >= clean.length) break;
  }
  return result;
}

export function rank(rows, query) {
  const frequency = new Map();
  for (const { terms } of rows) {
    for (const [term] of terms) frequency.set(term, (frequency.get(term) || 0) + 1);
  }
  const idf = term => 1 + Math.log((1 + rows.length) / (1 + (frequency.get(term) || 0)));
  const weights = new Map(vector(query).map(([term, tf]) => [term, tf * idf(term)]));
  const norm = Math.hypot(...weights.values()) || 1;
  return rows.map(({ terms, passage, source, id, page }) => {
    let dot = 0, squared = 0;
    for (const [term, tf] of terms) {
      const value = tf * idf(term);
      squared += value * value;
      dot += value * (weights.get(term) || 0);
    }
    return { passage, source, id, page, score: dot / (Math.sqrt(squared) * norm || 1) };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
}

let database;
async function cache(mode, operation) {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("reader-knowledge", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("chunks");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("chunks", mode);
    const request = operation(transaction.objectStore("chunks"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function extract(doc) {
  if (!/\.(pdf|txt|md|markdown|docx?)$/i.test(doc.name)) return [];
  const file = await librarySource(doc);
  if (!/\.pdf$/i.test(doc.name)) {
    const { openNative } = await import("./pdf/native.mjs");
    const native = await openNative(file);
    try { return chunks(native.element.textContent); }
    finally { native.destroy(); }
  }
  const { loadPdf } = await import("./pdf/reader.mjs");
  const task = loadPdf(new Uint8Array(await file.arrayBuffer()));
  const result = [];
  try {
    const pdf = await task.promise;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      result.push(...chunks(items.map(item => item.str || "").join(" ").replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, ""), n));
      page.cleanup();
    }
    return result;
  } finally { await task.destroy(); }
}

const pending = new Map();
export function index(doc) {
  if (!pending.has(doc.id)) {
    const job = async () => {
      const existing = await cache("readonly", store => store.get(doc.id)).catch(() => null);
      if (existing) return existing;
      const data = await extract(doc);
      await cache("readwrite", store => store.put(data, doc.id)).catch(() => {});
      return data;
    };
    pending.set(doc.id, job().finally(() => pending.delete(doc.id)));
  }
  return pending.get(doc.id);
}

const modelKey = "Qwen/Qwen3-VL-Embedding-8B:v1:";

export function normalizeVector(values) {
  if (!Array.isArray(values) || !values.length) throw new Error("向量为空");
  const norm = Math.hypot(...values);
  if (!Number.isFinite(norm) || !norm) throw new Error("向量无效");
  return Float32Array.from(values, value => value / norm);
}

async function embed(input, signal, retry = true) {
  const response = await fetch("/api/embeddings", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input }), signal,
  });
  if (!response.ok) {
    if (retry && [429, 502, 504].includes(response.status)) {
      await new Promise(resolve => setTimeout(resolve, response.status === 429 ? 1500 : 500));
      signal.throwIfAborted();
      return embed(input, signal, false);
    }
    if (input.length > 1 && [400, 413, 422].includes(response.status)) {
      const mid = Math.ceil(input.length / 2);
      const left = await embed(input.slice(0, mid), signal);
      return left.concat(await embed(input.slice(mid), signal));
    }
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error || "向量请求失败 HTTP " + response.status);
  }
  const data = await response.json();
  if (!Array.isArray(data) || data.length !== input.length) throw new Error("向量数量不匹配");
  return data.map(normalizeVector);
}

export async function testEmbedding() {
  const [vector] = await embed(["知识库连接测试"], new AbortController().signal, false);
  return vector.length;
}

export function cosine(query, vector) {
  if (query.length !== vector.length) throw new Error("向量维度不匹配");
  let score = 0;
  for (let i = 0; i < query.length; i++) score += query[i] * vector[i];
  return score;
}

// Document IDs include content and format. Cache complete batches so interrupted
// indexing can resume without re-embedding the entire library.
async function semanticRank(rows, query, signal, progress) {
  signal.throwIfAborted();
  const [question] = await embed([query], signal);
  const scores = [];
  for (let i = 0; i < rows.length;) {
    signal.throwIfAborted();
    const first = rows[i];
    let end = i + 1;
    while (end < rows.length && end < i + 8 && rows[end].id === first.id) end++;
    const key = modelKey + first.id + ":" + first.offset;
    const batch = rows.slice(i, end);
    let vectors = await cache("readonly", store => store.get(key)).catch(() => null);
    if (vectors?.length !== batch.length || vectors.some(v => v?.length !== question.length)) {
      progress?.("正在生成知识库向量 · " + i + " / " + rows.length);
      vectors = await embed(batch.map(row => row.passage), signal);
      await cache("readwrite", store => store.put(vectors, key)).catch(() => {});
    }
    batch.forEach((row, j) => scores.push({ ...row, score: cosine(question, vectors[j]) }));
    i = end;
  }
  return scores.sort((a, b) => b.score - a.score).slice(0, 5);
}

export async function searchRows(rows, query, signal, progress) {
  if (!rows.length) return { hits: [], method: "无可检索文字" };
  try {
    const hits = await semanticRank(rows, query, signal, progress);
    signal.throwIfAborted();
    return { hits, method: "Qwen3-VL 语义检索" };
  } catch (error) {
    signal.throwIfAborted();
    return { hits: rank(rows, query), method: (error.message || "向量请求失败") + "，已回退到本地关键词检索" };
  }
}


export async function warmLibrary() {
  const { documents } = await loadLibrary();
  const keys = await cache("readonly", store => store.getAllKeys()).catch(() => []);
  const known = new Set(keys);
  const live = new Set(documents.map(doc => doc.id));
  for (const key of known) {
    if (!live.has(key.startsWith(modelKey) ? key.slice(modelKey.length).split(":")[0] : key)) await cache("readwrite", store => store.delete(key)).catch(() => {});
  }
  for (const doc of documents) {
    if (!known.has(doc.id)) await index(doc).catch(() => {});
  }
}

export async function retrieve(id, scope, query, signal, page, progress, skill, references = []) {
  if (scope === "off") return { hits: [], skipped: 0 };
  const docs = inScope(await loadLibrary(signal), id, scope);
  const rows = [];
  const current = [];
  let skipped = 0;
  for (const doc of docs) {
    signal.throwIfAborted();
    const data = await index(doc).catch(() => []);
    if (!data.length) skipped++;
    for (const [offset, chunk] of data.entries()) {
      const row = { ...chunk, offset, id: doc.id, source: doc.copyName + (chunk.page ? " · 第 " + chunk.page + " 页" : "") };
      rows.push(row);
      if (doc.id === id && (!page || chunk.page === page || !chunk.page)) current.push(row);
    }
  }
  // Include the selected page, or an opening passage for broad questions like “总结本文”.
  const candidates = skill === "拟批注" || skill === "目标页" ? current : rows;
  const { hits, method } = await searchRows(candidates, query, signal, progress);
  // Resolve references against freshly indexed rows inside the current scope.
  if (skill === "核证" && !hits.length && references?.length) {
    for (const { id, page } of references) {
      const row = rows.find(row => row.id === id && (row.page || 1) === page);
      if (row && !hits.includes(row)) hits.push(row);
    }
    if (hits.length) return { hits: hits.slice(0, 5), skipped, method: method + " · 回查来源页" };
  }
  if (skill === "精读" && current.length) {
    const selected = [current[0], ...hits.slice(0, 2), current[Math.floor(current.length / 2)], current.at(-1), ...hits];
    const unique = selected.filter((row, i) => selected.findIndex(other => other.offset === row.offset) === i);
    return { hits: unique.slice(0, 5), skipped, method };
  }
  if (skill !== "核证" && current.length && (page || !hits.length || /总结|概括|本文|这篇|本文件|summari[sz]e/i.test(query))) {
    if (!hits.some(hit => hit.passage === current[0].passage && hit.source === current[0].source)) {
      hits.unshift(current[0]);
    }
  }
  return { hits: hits.slice(0, 5), skipped, method };
}
