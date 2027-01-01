import { isPdfFile } from "./formats.mjs";

const base = "/api/library";
const path = (id) => base + "/" + encodeURIComponent(id);

async function checked(response) {
  if (!response.ok) {
    const error = new Error("项目资料请求失败。");
    error.status = response.status;
    throw error;
  }
  return response;
}

async function request(url, options) {
  return (await checked(await fetch(url, options))).json();
}

export function libraryDocument(id) {
  return request(path(id));
}

export async function librarySource(entry, signal) {
  const response = await checked(await fetch(path(entry.id) + "/source", { signal }));
  return new File([await response.blob()], entry.name);
}

let database;

function withStore(mode, operation) {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("pdf-reader", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("annotations", { keyPath: "id" })
        .createIndex("document", "documentId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database.then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction("annotations", mode);
    const request = operation(transaction.objectStore("annotations"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  }));
}

export function pdfFingerprint(bytes) {
  return crypto.subtle.digest("SHA-256", bytes)
    .then((hash) => Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""))
    .catch(() => null);
}

export async function saveLibraryDocument(file, fingerprint, folderId) {
  const legacy = fingerprint ? await withStore("readonly", store =>
    store.index("document").getAll(fingerprint)).catch(() => []) : [];
  const annotations = legacy.map(({ documentId, ...item }) => item);
  const data = new FormData();
  const name = isPdfFile(file) && !/\.pdf$/i.test(file.name) ? file.name + ".pdf" : file.name;
  data.append("file", file, name);
  if (folderId) data.append("folderId", folderId);
  if (annotations.length) {
    data.append("annotations", new Blob([JSON.stringify(annotations)], { type: "application/json" }));
  }
  const entry = await request(base, { method: "POST", body: data });
  window.dispatchEvent(new CustomEvent("library-import", { detail: entry }));
  return entry;
}

export function saveLibraryAnnotation(id, change) {
  return request(path(id) + "/annotations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
}

export function saveLibraryCopy(id, revision, file) {
  return request(path(id) + "/copy?revision=" + revision, {
    method: "PUT", headers: { "Content-Type": "application/pdf" }, body: file,
  });
}

export async function loadLibrary(signal) {
  const [documents, folders] = await Promise.all([
    request(base, { signal }),
    request(base + "/folders", { signal }),
  ]);
  return { documents, ...folders };
}

export function organizeLibrary(change) {
  return request(base + "/folders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  });
}

export function conversations(signal) {
  return request(base + "/chats", { signal });
}

export function documentChat(id, change) {
  return request(path(id) + "/chat", change && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
  });
}
