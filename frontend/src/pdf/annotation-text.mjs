export const annotationColors = { highlight: "#ffd854", text: "#686b72", ink: "#18253a" };
export const annotationFont = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';
export const defaultAnnotationFontSize = 10;
export const annotationFontSizes = [10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48];
const measure = document.createElement("canvas").getContext("2d");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function annotationTextLayout(item, viewport, { editing = false } = {}) {
  const { width: pageWidth, height: pageHeight } = viewport;
  const margin = Math.min(4, pageWidth / 12, pageHeight / 12);
  let fontSize = Math.min(item.fontSize ?? defaultAnnotationFontSize, pageWidth / 8, pageHeight / 6);
  const hasBox = Number.isFinite(item.boxWidth);
  const minimumWidth = Math.min(pageWidth * .22, 3 * fontSize + 2 * margin);
  const rightInset = hasBox ? minimumWidth + margin : pageWidth * .22;
  const x = Math.max(margin, Math.min(item.x * pageWidth, pageWidth - rightInset));
  const preferredWidth = hasBox ? Math.max(minimumWidth, pageWidth * item.boxWidth) : pageWidth * .61;
  const maxWidth = Math.min(preferredWidth, pageWidth - x - margin);
  let lines;
  let width;
  let height;
  let lineHeight;
  function measureLayout() {
    measure.font = "600 " + fontSize + "px " + annotationFont;
    lines = item.content.split("\n").flatMap((paragraph) => {
      const rows = [];
      let row = "";
      for (const { segment } of graphemes.segment(paragraph)) {
        if (row && measure.measureText(row + segment).width > maxWidth - 2 * margin) {
          rows.push(row);
          row = "";
        }
        row += segment;
      }
      return rows.concat(row);
    });
    width = (editing || hasBox) ? maxWidth
      : Math.max(margin * 2 + 1, ...lines.map((line) => measure.measureText(line).width + 2 * margin));
    lineHeight = fontSize * 1.38;
    height = lineHeight * lines.length + 2 * margin;
  }
  measureLayout();
  if (height > pageHeight - 2 * margin) {
    fontSize *= (pageHeight - 4 * margin) / height;
    measureLayout();
  }
  const y = Math.max(margin, Math.min(item.y * pageHeight, pageHeight - height - margin));
  return { x, y, width, height, margin, lines, fontSize, lineHeight };
}

// Keep stored note identities editable, including older sticky notes. The reader
// and the PDF exporter use identical FreeText geometry.
export function inlineNote(item) {
  const boxWidth = item.boxWidth ?? .36;
  return { ...item, kind: "text", color: item.color ?? annotationColors.text,
    fontSize: item.fontSize ?? defaultAnnotationFontSize, shape: item.shape ?? "plain", boxWidth,
    x: Math.max(.04, Math.min(item.x, .98 - boxWidth)) };
}

export function placeNote(content, anchor, viewport, layer, textLayer, items, style = {}) {
  const width = viewport.width, height = viewport.height;
  const boxWidth = style.boxWidth ?? (content.length > 100 ? .52 : .36);
  const initial = inlineNote({ ...style, content, x: anchor?.x ?? .06, y: anchor?.y ?? .06, boxWidth });
  const box = annotationTextLayout(initial, viewport);
  const reserved = items.map(item => annotationTextLayout(inlineNote(item), viewport));
  const bounds = layer.getBoundingClientRect();
  const text = [];
  if (bounds.width && bounds.height) {
    const range = document.createRange();
    range.selectNodeContents(textLayer);
    for (const r of range.getClientRects()) {
      if (!r.width || !r.height || r.height > bounds.height * .15) continue;
      text.push({ x: (r.left - bounds.left) * width / bounds.width, y: (r.top - bounds.top) * height / bounds.height,
        width: r.width * width / bounds.width, height: r.height * height / bounds.height });
    }
  }
  let best = Infinity, position;
  const target = anchor ? (anchor.y + (anchor.height || 0)) * height : box.y;
  for (const x of new Set([box.x, .06 * width, (.96 - boxWidth) * width])) {
    for (let y = 5; y <= Math.max(5, height - box.height - 4); y += 5) {
      const overlaps = r => r.x < x + box.width && r.x + r.width > x && r.y < y + box.height && r.y + r.height > y;
      const score = Math.abs(y - target) + Math.abs(x - box.x) * .5 +
        (reserved.some(overlaps) ? height * 8 : 0) + (text.some(overlaps) ? height * .55 : 0);
      if (score < best) {
        best = score;
        position = { x: x / width, y: y / height, boxWidth };
      }
    }
  }
  return position;
}
