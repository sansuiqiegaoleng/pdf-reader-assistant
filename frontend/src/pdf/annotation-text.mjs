export const annotationColors = { highlight: "#ffd854", text: "#722a57", ink: "#18253a" };
export const annotationFont = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';
export const defaultAnnotationFontSize = 16;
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
