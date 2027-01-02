import { EncryptedPDFError, PDFDocument, PDFHexString, PDFString, StandardFonts } from "pdf-lib";

import { inkGeometry, inkPath } from "./annotation-ink.mjs";

const yellow = [1, .85, .33];
const highlightOpacity = .47;

function pdfRgb(color) {
  return [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255);
}

function getRectangle(points) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function highlightAppearance(context, [x1, y1, x2, y2], color) {
  const width = x2 - x1;
  const height = y2 - y1;
  const stream = context.flateStream(
    `q /HighlightState gs ${color.join(" ")} rg 0 0 ${width.toFixed(5)} ${height.toFixed(5)} re f Q\n`,
    {
      Type: "XObject", Subtype: "Form", FormType: 1, BBox: [0, 0, width, height],
      Resources: { ExtGState: { HighlightState: { Type: "ExtGState", BM: "Multiply", ca: highlightOpacity } } },
    },
  );
  return { N: context.register(stream) };
}

function toPdfCoordinates(viewport, item) {
  const convert = (x, y) => pdfPoint(viewport, x, y);
  const x = item.x * viewport.width;
  const y = item.y * viewport.height;

  if (item.kind === "note") {
    const size = Math.min(20, viewport.width, viewport.height);
    const left = Math.max(0, Math.min(viewport.width - size, x - size / 2));
    const top = Math.max(0, Math.min(viewport.height - size, y - size / 2));
    return { rect: getRectangle([convert(left, top), convert(left + size, top + size)]) };
  }

  const right = x + item.width * viewport.width;
  const bottom = y + item.height * viewport.height;
  const points = [convert(x, y), convert(right, y), convert(x, bottom), convert(right, bottom)];
  return { rect: getRectangle(points), quadPoints: points.flat() };
}

function inkAppearance(context, viewport, item, color) {
  const { points, runs, bounds: [left, top, right, bottom] } = inkGeometry(item, viewport);
  const convert = (x, y) => pdfPoint(viewport, x, y);
  const rect = getRectangle([convert(left, top), convert(right, bottom)]);
  const origin = convert(0, 0);
  const horizontal = convert(1, 0);
  const vertical = convert(0, 1);
  const matrix = [
    horizontal[0] - origin[0], horizontal[1] - origin[1],
    vertical[0] - origin[0], vertical[1] - origin[1],
    origin[0] - rect[0], origin[1] - rect[1],
  ];
  const operators = { M: "m", L: "l", C: "c" };
  const format = (command, values) => [...values, operators[command]].join(" ");
  const path = runs.map((run) => run.width + " w " + inkPath(run, format) + " S").join(" ");
  const transform = matrix.map((value) => value.toFixed(9)).join(" ");
  const stream = context.flateStream(`q ${color.join(" ")} RG ${transform} cm 1 J 1 j ${path} Q\n`, {
    Type: "XObject", Subtype: "Form", FormType: 1, BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]],
    Resources: {},
  });
  const line = points.flatMap(({ x, y }) => convert(x, y));
  return {
    rect, appearance: { N: context.register(stream) },
    inkList: [points.length === 1 ? line.concat(line) : line],
  };
}

async function textAppearance(document, viewport, { box, png }) {
  const image = await document.embedPng(png);
  const convert = (x, y) => pdfPoint(viewport, x, y);
  const topLeft = convert(box.x, box.y);
  const topRight = convert(box.x + box.width, box.y);
  const bottomLeft = convert(box.x, box.y + box.height);
  const bottomRight = convert(box.x + box.width, box.y + box.height);
  const rect = getRectangle([topLeft, topRight, bottomLeft, bottomRight]);
  const matrix = [
    bottomRight[0] - bottomLeft[0], bottomRight[1] - bottomLeft[1],
    topLeft[0] - bottomLeft[0], topLeft[1] - bottomLeft[1],
    bottomLeft[0] - rect[0], bottomLeft[1] - rect[1],
  ];
  const { context } = document;
  const fallbackFont = await document.embedFont(StandardFonts.Helvetica);
  const stream = context.flateStream("q " + matrix.map((n) => n.toFixed(6)).join(" ") + " cm /NoteText Do Q\n", {
    Type: "XObject", Subtype: "Form", FormType: 1,
    BBox: [0, 0, rect[2] - rect[0], rect[3] - rect[1]],
    Resources: { XObject: { NoteText: image.ref }, Font: { Helv: fallbackFont.ref } },
  });
  return { rect, fontSize: box.fontSize, appearance: { N: context.register(stream) } };
}

function pdfPoint(viewport, x, y) {
  const { origin, horizontal, vertical } = viewport;
  return [
    origin[0] + horizontal[0] * x + vertical[0] * y,
    origin[1] + horizontal[1] * x + vertical[1] * y,
  ];
}

export async function encodeAnnotations({ file, viewports, items, colors }) {
  let document;
  try {
    document = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError) error.encrypted = true;
    throw error;
  }
  const { context } = document;
  for (const item of items) {
    const page = document.getPage(item.page - 1);
    const viewport = viewports.get(item.page);
    const color = item.color ? pdfRgb(item.color) : item.kind === "ink" ? pdfRgb(colors.ink) : yellow;
    const geometry = item.kind === "text" ? await textAppearance(document, viewport, item)
      : item.kind === "ink" ? inkAppearance(context, viewport, item, color) : toPdfCoordinates(viewport, item);
    const { rect, quadPoints, fontSize, appearance, inkList } = geometry;
    const annotation = {
      Type: "Annot",
      Subtype: { note: "Text", highlight: "Highlight", text: "FreeText", ink: "Ink" }[item.kind],
      Rect: rect,
      C: color,
      P: page.ref,
      F: 4,
      Contents: PDFHexString.fromText(item.content),
      NM: PDFString.of(item.id),
      M: PDFString.fromDate(new Date(item.updated)),
    };
    if (item.kind === "note") {
      annotation.Name = "Comment";
      annotation.Open = false;
    } else if (item.kind === "text") {
      delete annotation.C;
      annotation.DA = PDFString.of(`/Helv ${Number(fontSize.toFixed(3))} Tf ${item.color ? color.join(" ") : "0.408 0.420 0.447"} rg`);
      annotation.BS = { W: 0 };
      annotation.AP = appearance;
    } else if (item.kind === "ink") {
      annotation.InkList = inkList;
      annotation.BS = { W: item.inkWidth / viewport.userUnit, S: "S" };
      annotation.AP = appearance;
    } else {
      annotation.QuadPoints = quadPoints;
      annotation.AP = highlightAppearance(context, rect, color);
    }
    page.node.addAnnot(context.register(context.obj(annotation)));
  }
  return document.save({ updateFieldAppearances: false });
}
