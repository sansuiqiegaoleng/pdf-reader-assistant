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

export function saveLibraryDocument(file, annotations) {
  const data = new FormData();
  const name = isPdfFile(file) && !/\.pdf$/i.test(file.name) ? file.name + ".pdf" : file.name;
  data.append("file", file, name);
  if (annotations.length) {
    data.append("annotations", new Blob([JSON.stringify(annotations)], { type: "application/json" }));
  }
  return request(base, { method: "POST", body: data });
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
