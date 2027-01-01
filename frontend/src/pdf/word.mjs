// Word 97–2003 stores text runs in the CLX piece table (MS-DOC, FibRgFcLcb97).
export async function docText(buffer) {
  const { default: cfb } = await import("cfb");
  const container = cfb.read(new Uint8Array(buffer), { type: "array" });
  function stream(name) {
    const bytes = new Uint8Array(cfb.find(container, name).content);
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const word = stream("WordDocument");
  const flags = word.getUint16(10, true);
  if (word.getUint16(0, true) !== 0xa5ec || flags & 0x100) throw new Error("Invalid or encrypted DOC");
  const table = stream(flags & 0x200 ? "1Table" : "0Table");
  const length = word.getUint32(76, true);
  let offset = word.getUint32(418, true);
  while (table.getUint8(offset) === 1) offset += 3 + table.getUint16(offset + 1, true);
  if (table.getUint8(offset) !== 2) throw new Error("Missing piece table");
  const count = (table.getUint32(offset + 1, true) - 4) / 12;
  offset += 5;
  if (!Number.isInteger(count) || offset + count * 12 + 4 > table.byteLength) throw new Error("Invalid DOC");
  const parts = [];
  for (let i = 0; i < count; i++) {
    const start = table.getUint32(offset + i * 4, true);
    if (start >= length) break;
    const end = Math.min(length, table.getUint32(offset + i * 4 + 4, true));
    const location = table.getUint32(offset + (count + 1) * 4 + i * 8 + 2, true);
    const compressed = Boolean(location & 0x40000000);
    const position = (location & 0x3fffffff) / (compressed ? 2 : 1);
    const size = (end - start) * (compressed ? 1 : 2);
    if (size < 0 || position + size > word.byteLength) throw new Error("Invalid text range");
    const bytes = new Uint8Array(word.buffer, word.byteOffset + position, size);
    parts.push(new TextDecoder(compressed ? "windows-1252" : "utf-16le").decode(bytes));
  }
  return parts.join("").replace(/\x13[^\x14\x15]*[\x14\x15]/g, "").replace(/\x07/g, "\t")
    .replace(/[\x00-\x08\x0e-\x1f]/g, "");
}

export async function docxHtml(arrayBuffer) {
  const { default: mammoth } = await import("mammoth/mammoth.browser.min.js");
  return (await mammoth.convertToHtml({ arrayBuffer }, { externalFileAccess: false })).value;
}
