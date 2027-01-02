import { annotationColors, annotationFont, annotationTextLayout, inlineNote } from "./annotation-text.mjs";

// Use the same fonts and text layout as the editor before handing off to the worker.
function renderText(viewport, item) {
  const box = annotationTextLayout(item, viewport);
  const canvas = document.createElement("canvas");
  const density = Math.min(3, 3600 / Math.max(box.width, box.height));
  canvas.width = Math.ceil(box.width * density);
  canvas.height = Math.ceil(box.height * density);
  const painter = canvas.getContext("2d");
  painter.scale(canvas.width / box.width, canvas.height / box.height);
  painter.fillStyle = item.color ?? annotationColors.text;
  if (item.shape === "bar") {
    painter.fillRect(0, 0, 2.5, box.height);
  } else if (item.shape === "rounded" || item.shape === "rectangle") {
    painter.strokeStyle = painter.fillStyle;
    painter.beginPath();
    painter.roundRect(.5, .5, box.width - 1, box.height - 1, item.shape === "rounded" ? 6.5 : 0);
    painter.stroke();
  }
  painter.font = "600 " + box.fontSize + "px " + annotationFont;
  painter.textBaseline = "middle";
  for (const [index, line] of box.lines.entries()) {
    painter.fillText(line, box.margin, box.margin + (index + .5) * box.lineHeight);
  }
  return { ...item, box, png: canvas.toDataURL("image/png") };
}

// PDF.js viewports contain methods that cannot cross the worker boundary.
// Sample the inverse page transform once, including page rotation and crop offsets.
function pageGeometry(viewport) {
  const { width, height, userUnit } = viewport;
  const origin = viewport.convertToPdfPoint(0, 0);
  const axis = (x, y) => viewport.convertToPdfPoint(x, y).map((v, i) => v - origin[i]);
  return { width, height, userUnit, origin, horizontal: axis(1, 0), vertical: axis(0, 1) };
}

export async function writeAnnotations(file, pdfReader, items) {
  const viewports = new Map();
  const annotations = [];
  for (const item of items) {
    if (!viewports.has(item.page)) {
      const page = await pdfReader.getPage(item.page);
      viewports.set(item.page, pageGeometry(page.getViewport({ scale: 1 })));
    }
    const visible = item.kind === "note" ? inlineNote(item) : item;
    annotations.push(visible.kind === "text" ? renderText(viewports.get(item.page), visible) : visible);
  }
  const job = { file, viewports, items: annotations, colors: annotationColors };
  async function encodeLocally() {
    const { encodeAnnotations } = await import("./notes-pdf.mjs");
    return encodeAnnotations(job);
  }

  let worker;
  try {
    worker = new Worker(new URL("./notes-pdf.worker.mjs", import.meta.url), { type: "module" });
  } catch {
    return encodeLocally();
  }
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.error) reject(Object.assign(new Error(data.error), { encrypted: data.encrypted }));
        else resolve(data.bytes);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        resolve(encodeLocally());
      };
      worker.postMessage(job);
    });
  } finally {
    worker.terminate();
  }
}
