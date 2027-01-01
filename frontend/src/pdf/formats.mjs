const formats = ["pdf", "md", "markdown", "txt", "doc", "docx", "png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "ico"];
export const fileAccept = ["application/pdf", ...formats.map((format) => "." + format)].join(",");

export function isPdfFile(file) {
  return /\.pdf$/i.test(file.name) || (file.type === "application/pdf" && !hasSupportedExtension(file));
}

export function isSupportedFile(file) {
  return file.type === "application/pdf" || hasSupportedExtension(file);
}

function hasSupportedExtension(file) {
  const name = file.name.toLowerCase();
  return formats.some((format) => name.endsWith("." + format));
}
