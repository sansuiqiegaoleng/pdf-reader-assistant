import DOMPurify from "dompurify";

async function readText(file) {
  const bytes = await file.arrayBuffer();
  const header = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (header[0] === 0xff && header[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (header[0] === 0xfe && header[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

async function content(file, format) {
  if (format === "txt" || format === "doc") {
    const text = document.createElement("pre");
    if (format === "doc") {
      const { docText } = await import("./word.mjs");
      text.textContent = await docText(await file.arrayBuffer());
    } else {
      text.textContent = await readText(file);
    }
    return text;
  }
  let html;
  if (format === "docx") {
    const { docxHtml } = await import("./word.mjs");
    html = await docxHtml(await file.arrayBuffer());
  } else {
    const { marked } = await import("marked");
    html = marked.parse(await readText(file));
  }
  // Strip resource URLs before inserting user content into the live document.
  const template = document.createElement("template");
  template.innerHTML = html;
  const fragment = DOMPurify.sanitize(template.content, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr", "pre", "code", "strong", "b",
      "em", "i", "s", "del", "sup", "sub", "u", "blockquote", "ol", "ul", "li", "table", "thead", "tbody",
      "tr", "th", "td", "img", "a", "span", "div", "ruby", "rb", "rt", "rp", "rtc", "small"],
    ALLOWED_ATTR: ["alt", "src", "colspan", "rowspan", "start", "lang"],
    ALLOW_DATA_ATTR: false,
  });
  for (const image of fragment.querySelectorAll("img")) {
    if (!/^data:image\/(png|jpe?g|webp|gif|bmp|avif);base64,/i.test(image.getAttribute("src") || "")) {
      image.replaceWith(image.alt || "");
    }
  }
  return fragment;
}

export async function openNative(file) {
  const format = file.name.split(".").pop().toLowerCase();
  const element = document.createElement("article");
  element.className = "native-document";
  let url;
  if (["docx", "doc", "md", "markdown", "txt"].includes(format)) {
    element.append(await content(file, format));
    await Promise.all(Array.from(element.querySelectorAll("img"), (image) =>
      image.decode().catch(() => image.replaceWith(image.alt || ""))));
  } else {
    const image = new Image();
    image.alt = file.name;
    image.src = url = URL.createObjectURL(file);
    try {
      await image.decode();
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
    element.classList.add("native-image");
    element.style.width = image.naturalWidth + "px";
    element.append(image);
  }

  return {
    element,
    numPages: 1,
    destroy() {
      if (url) URL.revokeObjectURL(url);
    },
    async capture(rectangle) {
      const { default: html2canvas } = await import("html2canvas-pro");
      const width = rectangle.width * element.offsetWidth;
      const height = rectangle.height * element.offsetHeight;
      const canvas = await html2canvas(element, {
        x: rectangle.x * element.offsetWidth, y: rectangle.y * element.offsetHeight,
        width, height, scale: Math.min(4, 2000 / Math.max(width, height)),
        onclone: (_, target) => {
          target.style.transform = "none";
          target.parentElement.style.overflow = "visible";
          target.closest(".page-frame").style.overflow = "visible";
        },
        backgroundColor: "#ffffff", logging: false,
      });
      return canvas.toDataURL("image/jpeg", .9);
    },
  };
}
