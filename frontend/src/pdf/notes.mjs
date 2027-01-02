import { annotationColors, annotationFont, annotationTextLayout, defaultAnnotationFontSize, inlineNote, placeNote } from "./annotation-text.mjs";
import { matches } from "../shortcuts.mjs";
import { defaultInkWidth, hitsInk, inkGeometry, inkPath } from "./annotation-ink.mjs";
import { libraryDocument, saveLibraryDocument, saveLibraryAnnotation, saveLibraryCopy } from "./library.mjs";

const svgNS = "http://www.w3.org/2000/svg";
const labels = { highlight: "高亮", note: "正文批注", text: "文字", ink: "手写" };
const revisionOf = (item) => item ? String(item.revision ?? item.updated) : null;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pendingMoveFor = (current, id) => current.pending.find((edit) => edit.id === id && edit.checkRevision && !edit.undoing);
function annotationLabel(kind) {
  return labels[kind];
}

function positionText(element, layout, viewport, scale) {
  element.style.left = layout.x / viewport.width * 100 + "%";
  element.style.top = layout.y / viewport.height * 100 + "%";
  element.style.width = layout.width * scale + "px";
  element.style.padding = layout.margin * scale + "px";
  element.style.fontFamily = annotationFont;
  element.style.fontSize = layout.fontSize * scale + "px";
  element.style.lineHeight = layout.lineHeight * scale + "px";
}

function drawInk(marker, item, viewport, geometry) {
  const { runs, bounds: [left, top, right, bottom] } = geometry;
  const width = right - left;
  const height = bottom - top;
  marker.style.left = left / viewport.width * 100 + "%";
  marker.style.top = top / viewport.height * 100 + "%";
  marker.style.width = width / viewport.width * 100 + "%";
  marker.style.height = height / viewport.height * 100 + "%";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", [left, top, width, height].join(" "));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", item.color ?? annotationColors.ink);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const paths = [];
  for (const run of runs) {
    const path = document.createElementNS(svgNS, "path");
    const data = inkPath(run);
    paths.push(data);
    path.setAttribute("d", data);
    path.setAttribute("stroke-width", run.width);
    svg.append(path);
  }
  // Keep the selection target usable even for a one-point hard pen.
  const target = document.createElementNS(svgNS, "path");
  target.setAttribute("d", paths.join(" "));
  target.setAttribute("stroke", "transparent");
  target.setAttribute("stroke-width", "4");
  target.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(target);
  marker.append(svg);
}

export class PdfNotes {
  constructor({ reader, floating, showReader, onRegistered, noteBox }) {
    const $ = this.element = (part) => reader.element(part)
      ?? floating.querySelector(`[data-part="${part}"]`);
    this.events = new AbortController();
    const { signal } = this.events;
    this.onRegistered = onRegistered;
    this.reader = reader;
    this.showReader = showReader;
    this.layer = $("annotation-layer");
    this.noteBox = noteBox;
    this.dialog = $("note-dialog");
    this.text = $("note-text");
    this.inline = $("inline-text-editor");
    this.fontSize = defaultAnnotationFontSize;
    this.fontSizeInput = $("annotation-font-size");
    this.fontSizeInput.value = this.fontSize;
    this.fontSizeInput.addEventListener("change", () => this.setFontSize());
    const inkWidthInput = $("ink-width");
    this.pageStrokes = new Map();
    this.inkWidth = defaultInkWidth;
    inkWidthInput.value = this.inkWidth;
    inkWidthInput.addEventListener("change", () => { this.inkWidth = Number(inkWidthInput.value); });
    this.inlineRequest = 0;
    this.pendingDocuments = new Set();
    this.pendingCopies = new Set();
    window.addEventListener("beforeunload", (event) => {
      const session = this.inlineSession;
      if (this.pendingDocuments.size || this.pendingCopies.size || this.current?.copyTimer !== undefined ||
          (session && (this.inline.value.trim() !== session.annotation.content ||
            session.fontSize !== (session.annotation.fontSize ?? defaultAnnotationFontSize)))) {
        event.preventDefault();
        event.returnValue = true;
      }
    }, { signal });
    this.inline.addEventListener("input", () => this.updateInline());
    this.inline.addEventListener("blur", (event) => {
      if (event.relatedTarget !== this.fontSizeInput) this.finishInline(true);
    });
    this.fontSizeInput.addEventListener("blur", (event) => {
      if (event.relatedTarget !== this.inline) this.finishInline(true);
    });
    this.inline.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      const cancel = matches("cancel", event);
      if (cancel || matches("saveText", event)) {
        event.preventDefault();
        event.stopPropagation();
        if (cancel) this.exitMode();
        else this.finishInline(true);
      }
    });
    document.addEventListener("pointerdown", (event) => {
      if (!this.inlineSession || event.target === this.inline || event.button !== 0) return;
      if ($("annotation-size").contains(event.target)) {
        if (event.target !== this.fontSizeInput) event.preventDefault();
        this.fontSizeInput.focus({ preventScroll: true });
        return;
      }
      const otherAnnotation = event.target.closest(".annotation-marker");
      if (otherAnnotation && this.layer.contains(otherAnnotation)) {
        // Keep the active box open until the other annotation is clicked or moved.
        event.preventDefault();
        return;
      }
      if (event.target === this.reader.layer && this.reader.mode === "text") {
        // This click finishes the existing box. A separate click can start a new one.
        event.preventDefault();
        event.stopPropagation();
      }
      this.finishInline(true);
    }, { capture: true, signal });
    this.layer.addEventListener("pointerdown", (event) => this.startMove(event));
    this.layer.addEventListener("pointermove", (event) => this.moveMarker(event));
    this.layer.addEventListener("pointerup", (event) => this.finishMove(event));
    for (const type of ["pointercancel", "lostpointercapture"]) {
      this.layer.addEventListener(type, (event) => {
        if (this.move?.pointerId === event.pointerId) this.cancelMove();
      });
    }
    document.addEventListener("keydown", (event) => {
      if (this.move && !document.querySelector("dialog[open]") && matches("cancel", event)) {
        event.preventDefault();
        this.cancelMove();
      }
    }, { capture: true, signal });
    window.addEventListener("blur", () => this.cancelMove(), { signal });
    this.menu = $("annotation-menu");
    this.reader.frame.addEventListener("contextmenu", (event) => this.openMenu(event));
    $("context-edit").addEventListener("click", () => {
      const item = this.contextItem;
      this.closeMenu();
      if (item) this.openEditor(item);
    });
    $("context-delete").addEventListener("click", () => {
      const item = this.contextItem;
      this.closeMenu();
      if (item && this.current?.items.has(item.id)) void this.change(this.current, item, true);
    });
    document.addEventListener("pointerdown", (event) => {
      if (!this.menu.contains(event.target)) this.closeMenu();
    }, { signal });
    document.addEventListener("scroll", () => this.closeMenu(), { capture: true, passive: true, signal });
    window.addEventListener("resize", () => this.closeMenu(), { signal });
    this.menu.addEventListener("keydown", (event) => {
      if (event.key === "Escape" || event.key === "Tab") {
        this.closeMenu();
        if (event.key === "Escape") {
          event.preventDefault();
          if (this.reader.annotating) this.exitMode();
        }
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        (document.activeElement === $("context-edit") ? $("context-delete") : $("context-edit")).focus();
      }
    });
    this.colors = { ...annotationColors };
    this.colorInput = $("annotation-color");
    const palette = $("annotation-palette");
    this.colorSwatches = palette.querySelectorAll("button[data-color]");
    this.colorInput.addEventListener("input", () => this.setColor(this.colorInput.value));
    palette.addEventListener("click", (event) => {
      const swatch = event.target.closest("button[data-color]");
      if (swatch) this.setColor(swatch.dataset.color || annotationColors[this.reader.mode]);
    });
    try {
      this.channel = new BroadcastChannel("pdf-reader-annotations");
      this.channel.addEventListener("message", ({ data }) => {
        const current = this.current;
        if (current?.id === data && current.ready) {
          void this.queueChange(current, async () => {
            this.applyDocument(current, await libraryDocument(data));
          }).catch(() => {});
        }
      }, { signal });
    } catch {
      // Local persistence also works without cross-tab notifications.
    }

    $("retry-notes-save").addEventListener("click", () => void this.retry(this.current));
    $("undo-note").addEventListener("click", () => this.undo());
    $("close-note").addEventListener("click", () => this.dialog.close());
    $("note-form").addEventListener("submit", (event) => {
      event.preventDefault();
      void this.saveEditor(false);
    });
    $("delete-note").addEventListener("click", () => void this.saveEditor(true));
    this.text.addEventListener("input", () => this.updateEditor());
    this.dialog.addEventListener("cancel", (event) => {
      if (this.saving) event.preventDefault();
      else if (this.reader.annotating) this.reader.setMode("browse");
    });
    this.dialog.addEventListener("close", () => {
      if (!this.dialog.open) {
        this.editing = undefined;
        this.paintPage();
      }
    });
    this.folded = new Set();
    $("fold-notes").addEventListener("click", () => {
      const ids = this.noteIds();
      const collapse = ids.some(id => !this.folded.has(id));
      this.finishInline(true);
      this.folded = new Set(collapse ? ids : []);
      this.paintPage();
    });
    $("export-notes").addEventListener("click", () => void this.exportPdf());
  }

  open(file, pdf, fingerprint, storedId) {
    this.inlineRequest++;
    if (this.dialog.open) this.dialog.close();
    this.closeMenu();
    this.editing = undefined;
    this.located = undefined;
    const current = {
      file, pdf, fingerprint, storedId, items: new Map(), undo: [], pending: [], operations: Promise.resolve(),
    };
    this.current = current;
    this.render();
    void this.queueChange(current, () => this.load(current));
  }

  deactivate() {
    this.inlineRequest++;
    this.cancelMove();
    this.finishInline(true);
    this.closeMenu();
    this.reader.setMode("browse");
  }

  destroy() {
    this.deactivate();
    this.events.abort();
    this.dialog.close();
    const channel = this.channel;
    this.channel = undefined;
    channel?.close();
    const operations = this.settle();
    this.current = undefined;
    return operations;
  }

  async load(current) {
    current.storageError = "";
    this.update(current);
    try {
      let document;
      if (current.storedId) {
        document = await libraryDocument(current.storedId);
      } else {
        document = await saveLibraryDocument(current.file, await current.fingerprint);
      }

      const previous = [...this.pendingDocuments].find((item) => item.id === document.id && item !== current);
      if (previous) {
        await previous.operations;
        if (previous.pending.length) {
          current.pending.push(...previous.pending);
          current.undo = previous.undo;
          this.pendingDocuments.add(current);
          this.pendingDocuments.delete(previous);
        }
      }
      current.ready = true;
      if (this.current === current) this.onRegistered(document.id);
      this.applyDocument(current, document);
      if (current.pending.length) await this.flushEdits(current);
      else await this.refreshCopy(current, document);
    } catch {
      current.storageError = "文档未能保存到项目资料，请重试。";
      if (this.current === current) this.reader.notice(current.storageError, 5000);
      this.update(current);
    }
  }

  applyDocument(current, document) {
    if (current.document && document.revision < current.document.revision) return;
    current.id = document.id;
    current.document = document;
    if (document.revision === document.pdfRevision) current.copyError = "";
    current.items = new Map(document.annotations.map((item) => [item.id, item]));
    this.update(current);
  }

  update(current) {
    if (this.current === current) this.render();
  }

  exitMode() {
    this.cancelMove();
    this.inlineRequest++;
    this.finishInline(false);
    this.closeMenu();
    this.reader.setMode("browse");
  }

  activate(tool) {
    if (!this.current?.ready) return;
    this.cancelMove();
    this.inlineRequest++;
    this.finishInline(true);
    this.showReader();
    this.reader.setMode(tool);
    this.setColor(this.colors[tool]);
  }

  setColor(color) {
    if (!this.reader.annotating) return;
    const mode = this.reader.mode;
    if (this.reader.erasing) this.reader.setEraser(false);
    const defaultColor = annotationColors[mode];
    this.colors[mode] = color;
    this.colorInput.value = color;
    this.element("default-annotation-color").style.setProperty("--swatch-color", defaultColor);
    for (const swatch of this.colorSwatches) {
      swatch.setAttribute("aria-pressed", (swatch.dataset.color || defaultColor) === color);
    }
    if (mode === "highlight") {
      const style = this.reader.layer.style;
      style.setProperty("--highlight-preview", color === defaultColor ? "" : color + "78");
      style.setProperty("--highlight-border", color === defaultColor ? "" : color);
    }
  }

  setFontSize() {
    const size = Number(this.fontSizeInput.value);
    const session = this.inlineSession;
    if (!session || !session.current.items.has(session.annotation.id)) this.fontSize = size;
    if (session) {
      session.fontSize = size;
      this.updateInline();
    }
  }

  pageInk() {
    const { items, pending } = this.current;
    const visible = new Map();
    for (const item of items.values()) {
      if (item.kind === "ink" && item.page === this.reader.pageNumber) visible.set(item.id, item);
    }
    for (const edit of pending) {
      if (!edit.after) visible.delete(edit.id);
      else if (edit.after.kind === "ink" && edit.after.page === this.reader.pageNumber) visible.set(edit.id, edit.after);
    }
    return visible.values();
  }

  eraseInk(from, to) {
    const { baseViewport, scale } = this.reader;
    if (!this.current?.ready || !baseViewport) return;
    for (const { stroke, geometry } of this.pageStrokes.values()) {
      if (hitsInk(geometry, baseViewport, scale, from, to)) {
        void this.enqueueEdit(this.current, {
          id: stroke.id, before: stroke, after: null, checkRevision: true, expectedRevision: revisionOf(stroke),
        });
      }
    }
  }

  async addAgentNote(documentId, page, content, anchor, style) {
    const current = this.current;
    if (!current?.ready || current.id !== documentId || page > current.pdf.numPages ||
        !content.trim() || content.length > 4000) throw new Error("无法添加批注，请检查文档、页码和内容（最多 4000 字）。");
    const existing = [...current.items.values()].filter(item => item.page === page && item.kind === "note");
    const viewport = this.reader.baseViewport;
    const position = viewport && this.reader.pageNumber === page
      ? placeNote(content, anchor, viewport, this.layer, this.reader.textLayer, existing, style)
      : { x: anchor?.x ?? .06, y: anchor?.y ?? .06 };
    const id = crypto.randomUUID();
    const saved = await this.change(current, {
      id, kind: "note", page, content, updated: Date.now(),
      ...style, ...position,
    }, false);
    if (!saved) return false;
    if (this.current === current && this.reader.pageNumber === page) {
      this.selectMarker(id);
      this.marker(id)?.scrollIntoView({ block: "nearest" });
    }
    return true;
  }

  create(geometry) {
    const current = this.current;
    if (!current?.ready) return;
    this.located = undefined;
    const color = geometry.color ?? this.colors[geometry.kind];
    const annotation = {
      ...geometry, id: crypto.randomUUID(),
      color: color === annotationColors[geometry.kind] ? null : color,
      content: "", updated: Date.now(),
    };
    if (annotation.kind === "text") annotation.fontSize = this.fontSize;
    if (annotation.kind === "highlight" || annotation.kind === "ink") {
      void this.change(current, annotation, false);
    } else {
      this.openEditor(annotation);
    }
  }

  queueChange(current, operation) {
    const result = current.operations.then(operation);
    current.operations = result.catch(() => {});
    return result;
  }

  async settle() {
    const current = this.current;
    if (!current) return;
    await current.operations;
    if (current.copyTimer === undefined) {
      await current.operations;
    } else {
      this.cancelCopyTimer(current);
      await this.queueChange(current, () => this.refreshCopy(current, current.document));
    }
  }

  cancelCopyTimer(current) {
    clearTimeout(current.copyTimer);
    current.copyTimer = undefined;
  }

  deferInkCopy(current) {
    // Stroke records are saved immediately. During handwriting, rebuild the PDF once the pen pauses.
    this.cancelCopyTimer(current);
    current.copyTimer = setTimeout(() => {
      if (this.current === current && this.reader.drag?.kind === "ink") {
        this.deferInkCopy(current);
        return;
      }
      current.copyTimer = undefined;
      void this.queueChange(current, () => this.refreshCopy(current, current.document));
    }, 650);
  }

  change(current, annotation, remove, { checkRevision = false } = {}) {
    const { id } = annotation;
    const after = remove ? null : { ...annotation, revision: crypto.randomUUID() };
    const before = current.items.get(id);
    const edit = { id, after, before };
    if (checkRevision) {
      edit.checkRevision = true;
      edit.expectedRevision = revisionOf(before);
    }
    return this.enqueueEdit(current, edit);
  }

  undo() {
    const current = this.current;
    if (!current?.ready || current.pending.length) return;
    const step = current.undo.at(-1);
    if (!step) return;
    void this.enqueueEdit(current, {
      id: step.id, after: step.before, undoing: true, checkRevision: true, expectedRevision: revisionOf(step.after),
    });
  }

  enqueueEdit(current, edit) {
    current.pending.push(edit);
    this.pendingDocuments.add(current);
    current.exportStatus = "";
    this.update(current);
    return this.queueChange(current, async () => {
      await this.flushEdits(current);
      return !current.pending.includes(edit);
    });
  }

  async flushEdits(current) {
    current.storageError = "";
    while (current.pending.length) {
      const { before, undoing, ...edit } = current.pending[0];
      let result;
      try {
        result = await saveLibraryAnnotation(current.id, edit);
      } catch {
        current.storageError = "有批注尚未写入项目资料，请重试保存。";
        if (this.current === current) this.reader.notice(current.storageError, 5000);
        break;
      }
      current.pending.shift();
      if (undoing) current.undo.pop();
      if (!result.applied) {
        current.exportStatus = "这条批注已在其他标签页更新";
      } else if (!undoing) {
        const previous = revisionOf(result.before) === revisionOf(edit.after) ? before : result.before;
        if (previous || edit.after) current.undo.push({ id: edit.id, before: previous ?? null, after: edit.after });
        if (current.undo.length > 100) current.undo.shift();
      }
      this.applyDocument(current, result.document);
      if (!current.pdf.element && (edit.after ?? result.before)?.kind === "ink") {
        this.deferInkCopy(current);
      } else {
        this.cancelCopyTimer(current);
        await this.refreshCopy(current, result.document);
      }
      this.channel?.postMessage(current.id);
    }
    if (!current.pending.length) this.pendingDocuments.delete(current);
    this.update(current);
  }

  async refreshCopy(current, document) {
    if (current.pdf.element || document.pdfRevision === document.revision) return;
    this.pendingCopies.add(current);
    current.copyError = "";
    current.copying = true;
    this.update(current);
    try {
      let file = current.file;
      if (document.annotations.length) {
        const { writeAnnotations } = await import("./notes-export.mjs");
        const bytes = await writeAnnotations(file, current.pdf, document.annotations);
        file = new Blob([bytes], { type: "application/pdf" });
      }
      current.document = await saveLibraryCopy(document.id, document.revision, file);
      if (this.current === current) this.reader.notice("");
    } catch (error) {
      if (error.status === 409) {
        try {
          const latest = await libraryDocument(current.id);
          this.applyDocument(current, latest);
          if (latest.revision !== latest.pdfRevision) current.copyError = "批注已保存，PDF 副本待更新。";
        } catch {
          current.copyError = "批注已保存，PDF 副本同步失败。请重试。";
        }
      } else {
        current.copyError = error.encrypted
          ? "批注已保存在项目资料中。加密 PDF 的批注可在应用内查看和编辑。"
          : "批注已保存，PDF 副本更新失败。请重试。";
      }
      if (this.current === current && current.copyError) this.reader.notice(current.copyError, 5500);
      current.retryCopy = !error.encrypted;
    } finally {
      current.copying = false;
      this.pendingCopies.delete(current);
      this.update(current);
    }
  }

  retry(current) {
    if (!current || current.copying) return;
    return this.queueChange(current, async () => {
      if (!current.ready) await this.load(current);
      else if (current.pending.length) await this.flushEdits(current);
      else {
        this.cancelCopyTimer(current);
        const document = await libraryDocument(current.id);
        this.applyDocument(current, document);
        await this.refreshCopy(current, document);
      }
    }).catch(() => {
      current.copyError = "无法更新 PDF 副本，请重试。";
      current.retryCopy = true;
      this.update(current);
    });
  }

  openMenu(event) {
    const current = this.current;
    if (!current?.ready || this.dialog.open || event.target === this.inline) return;
    let marker = event.target.closest("[data-annotation-id]");
    if (!marker && event.currentTarget === this.reader.frame) {
      const { clientX: x, clientY: y } = event;
      const candidates = [...this.layer.children].reverse();
      candidates.sort((a, b) => Number(a.classList.contains("annotation-highlight")) - Number(b.classList.contains("annotation-highlight")));
      marker = candidates.find((candidate) => {
        if (candidate.classList.contains("annotation-ink")) return false;
        const rect = candidate.getBoundingClientRect();
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      });
    }
    const item = current.items.get(marker?.dataset.annotationId);
    if (!item) return;
    event.preventDefault();
    this.contextItem = item;
    this.menu.hidden = false;
    const rect = marker.getBoundingClientRect();
    const menuX = event.clientX || rect.left + rect.width / 2;
    const menuY = event.clientY || rect.bottom;
    this.menu.style.left = Math.max(4, Math.min(menuX, innerWidth - this.menu.offsetWidth - 4)) + "px";
    this.menu.style.top = Math.max(4, Math.min(menuY, innerHeight - this.menu.offsetHeight - 4)) + "px";
    this.element("context-edit").focus({ preventScroll: true });
  }

  closeMenu() {
    this.menu.hidden = true;
    this.contextItem = undefined;
  }

  async editInline(annotation) {
    const current = this.current;
    const request = ++this.inlineRequest;
    this.finishInline(true);
    const reveal = this.showReader();
    if (reveal) await reveal;
    if (this.reader.pageNumber !== annotation.page || !this.reader.page) {
      await this.reader.goTo(annotation.page);
    }
    if (this.current !== current || request !== this.inlineRequest || this.dialog.open ||
      this.reader.pageNumber !== annotation.page || this.reader.frame.hidden) return;

    const fontSize = annotation.fontSize ?? defaultAnnotationFontSize;
    this.inlineSession = { current, annotation, fontSize };
    if (this.reader.mode !== "text") {
      this.reader.setMode("text");
      this.setColor(this.colors.text);
    }
    this.fontSizeInput.value = fontSize;
    this.inline.value = annotation.content;
    this.inline.hidden = false;
    this.marker(annotation.id)?.setAttribute("hidden", "");
    this.updateInline();
    this.inline.focus({ preventScroll: true });
    const end = this.inline.value.length;
    this.inline.setSelectionRange(end, end);
    this.inline.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  marker(id) {
    return this.layer.querySelector('[data-annotation-id="' + CSS.escape(id) + '"]');
  }

  selectMarker(id) {
    if (this.located && this.located !== id) this.marker(this.located)?.classList.remove("located");
    this.located = id;
    this.marker(id)?.classList.add("located");
  }

  startMove(event) {
    const current = this.current;
    if (this.move || !event.isPrimary || event.button !== 0 || !current?.ready || this.dialog.open) return;
    const marker = event.target.closest(".annotation-marker");
    const item = current.items.get(marker?.dataset.annotationId);
    if (!item || item.page !== this.reader.pageNumber || current.pending.some((edit) => edit.id === item.id)) return;
    if (this.reader.mode === "highlight" && item.kind === "highlight" && this.located !== item.id) {
      this.reader.startDrag(event, marker);
      return;
    }
    const layer = this.layer.getBoundingClientRect();
    const bounds = marker.getBoundingClientRect();
    this.move = {
      current, item, marker, layer, bounds, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      resizing: event.target.classList.contains("note-resize"),
      dx: 0, dy: 0, moved: false, renderSequence: this.reader.renderSequence,
      x: item.kind === "ink" ? item.x : parseFloat(marker.style.left) / 100,
      y: item.kind === "ink" ? item.y : parseFloat(marker.style.top) / 100,
      margin: item.kind === "text" ? parseFloat(marker.style.padding) : 0,
    };
    marker.setPointerCapture(event.pointerId);
  }

  moveMarker(event) {
    const move = this.move;
    if (move?.pointerId !== event.pointerId) return;
    const { item, marker, layer, bounds, margin } = move;
    const dx = event.clientX - move.clientX;
    const dy = event.clientY - move.clientY;
    if (!move.moved) {
      if (Math.hypot(dx, dy) < 4) return;
      move.moved = true;
      this.selectMarker(item.id);
      marker.classList.add("moving");
    }
    const currentLayer = this.layer.getBoundingClientRect();
    if (move.resizing) {
      const boxWidth = clamp((bounds.width + dx + layer.left - currentLayer.left) / layer.width, .15, Math.min(.92, .98 - move.x));
      const viewport = this.reader.baseViewport;
      const layout = annotationTextLayout(inlineNote({ ...item, boxWidth }), viewport);
      move.boxWidth = boxWidth;
      positionText(marker, layout, viewport, this.reader.scale);
      marker.firstChild.textContent = layout.lines.join("\n");
      return;
    }
    move.dx = clamp(dx + layer.left - currentLayer.left,
      Math.min(0, layer.left + margin - bounds.left), Math.max(0, layer.right - margin - bounds.right));
    move.dy = clamp(dy + layer.top - currentLayer.top,
      Math.min(0, layer.top + margin - bounds.top), Math.max(0, layer.bottom - margin - bounds.bottom));
    marker.style.translate = `${move.dx}px ${move.dy}px`;
  }

  finishMove(event) {
    const move = this.move;
    if (move?.pointerId !== event.pointerId) return;
    this.moveMarker(event);
    this.cancelMove();
    const { current, item, layer, dx, dy } = move;
    if (!move.moved || current !== this.current || item.page !== this.reader.pageNumber) return;
    if (move.resizing) {
      void this.change(current, { ...item, boxWidth: move.boxWidth, updated: Date.now() }, false, { checkRevision: true });
      return;
    }
    if (Math.hypot(dx, dy) < .01) return;
    this.finishInline(true);
    const updated = {
      ...item,
      x: clamp(move.x + dx / layer.width, 0, 1),
      y: clamp(move.y + dy / layer.height, 0, 1),
      updated: Date.now(),
    };
    // Keep the visible width when moving a text box that was clipped by the page edge.
    const visibleWidth = parseFloat(move.marker.style.width) / layer.width;
    if (item.kind === "text" && visibleWidth < item.boxWidth - .001) updated.boxWidth = visibleWidth;
    void this.change(current, updated, false, { checkRevision: true });
  }

  cancelMove(repaint = true) {
    if (!this.move) return;
    const { marker, pointerId, repaintPending, resizing } = this.move;
    this.move = undefined;
    marker.style.translate = "";
    marker.classList.remove("moving");
    if (marker.hasPointerCapture(pointerId)) marker.releasePointerCapture(pointerId);
    if (repaint && (repaintPending || resizing)) requestAnimationFrame(() => this.paintPage());
  }

  updateInline() {
    const viewport = this.reader.baseViewport;
    if (!this.inlineSession || !viewport) return;
    const item = { ...this.inlineSession.annotation, content: this.inline.value, fontSize: this.inlineSession.fontSize };
    const layout = annotationTextLayout(item, viewport, { editing: true });
    positionText(this.inline, layout, viewport, this.reader.scale);
    this.inline.style.color = item.color ?? "";
    this.inline.style.height = layout.height * this.reader.scale + "px";
  }

  finishInline(save) {
    const session = this.inlineSession;
    if (!session) return;
    this.inlineSession = undefined;
    const { current, annotation, fontSize } = session;
    const content = this.inline.value.trim();
    this.inline.hidden = true;
    this.inline.value = "";
    this.fontSizeInput.value = this.fontSize;
    this.marker(annotation.id)?.removeAttribute("hidden");
    const resized = fontSize !== (annotation.fontSize ?? defaultAnnotationFontSize);
    if (save && content && (content !== annotation.content || resized)) {
      const updated = { ...annotation, content, updated: Date.now() };
      if (resized) updated.fontSize = fontSize;
      void this.change(current, updated, false);
    }
  }

  openEditor(annotation) {
    if (!this.current?.ready || this.dialog.open || pendingMoveFor(this.current, annotation.id)) return;
    if (annotation.kind === "text") {
      void this.editInline(annotation);
      return;
    }
    this.inlineRequest++;
    this.finishInline(true);
    if (annotation.kind === "note") {
      void this.editNoteBox(annotation);
      return;
    }
    this.editing = annotation;
    const existing = this.current.items.has(annotation.id);
    this.element("note-heading").textContent = (existing ? "编辑" : "添加") + annotationLabel(annotation.kind);
    this.element("note-location").textContent = `第 ${annotation.page} 页`;
    this.text.value = annotation.content;
    this.text.placeholder = annotation.kind === "highlight" ? "可为这块高亮添加备注…" : "写下你的备注…";
    this.element("delete-note").hidden = !existing;
    this.updateEditor();
    this.dialog.showModal();
    this.paintPage();
    this.text.focus();
  }

  async editNoteBox(annotation) {
    const current = this.current;
    const review = await this.noteBox.open(annotation, this.events.signal);
    if (this.current !== current || review.action === "cancel") return;
    if (revisionOf(current.items.get(annotation.id)) !== revisionOf(annotation)) {
      this.reader.notice("这条批注已更新，请重新打开后编辑。");
      return;
    }
    await this.change(current, { ...annotation, ...review.style, content: review.content, updated: Date.now() },
      review.action === "delete", { checkRevision: true });
  }

  updateEditor() {
    this.element("save-note").disabled = this.saving || (this.editing?.kind === "note" && !this.text.value.trim());
    this.element("close-note").disabled = Boolean(this.saving);
    this.element("delete-note").disabled = Boolean(this.saving);
    this.text.readOnly = Boolean(this.saving);
  }

  async saveEditor(remove) {
    const current = this.current;
    if (this.saving || !this.editing || !current?.ready) return;
    const annotation = { ...this.editing, content: this.text.value.trim(), updated: Date.now() };
    if (!remove && annotation.kind === "note" && !annotation.content) return;
    this.saving = true;
    this.updateEditor();
    try {
      const pending = current.pending.find((edit) => edit.id === annotation.id && !edit.checkRevision &&
        (remove ? !edit.after : edit.after?.content === annotation.content));
      let saved;
      if (pending) {
        await this.retry(current);
        saved = !current.pending.includes(pending);
      } else {
        saved = await this.change(current, annotation, remove);
      }
      if (saved && this.current === current) this.dialog.close();
    } finally {
      this.saving = false;
      this.updateEditor();
    }
  }

  noteIds() {
    return Array.from(this.current?.items.values() ?? []).filter(item => item.kind === "note" || item.kind === "text").map(item => item.id);
  }

  paintPage() {
    const ids = this.noteIds();
    const toggle = this.element("fold-notes");
    toggle.hidden = !ids.length;
    toggle.textContent = ids.some(id => !this.folded.has(id)) ? "折叠批注" : "展开批注";
    const current = this.current;
    const page = this.reader.pageNumber;
    const move = this.move;
    if (move && move.current === current && move.item.page === page && move.renderSequence === this.reader.renderSequence &&
      revisionOf(current.items.get(move.item.id)) === revisionOf(move.item)) {
      move.repaintPending = true;
      this.updateInline();
      return;
    }
    this.cancelMove(false);
    if (this.inlineSession && this.inlineSession.annotation.page !== page) this.finishInline(true);
    const visible = Array.from(current?.items.values() ?? []).filter((item) => item.page === page && item.kind !== "ink");
    if (current) visible.push(...this.pageInk());
    if (this.dialog.open && this.editing?.page === page && !current.items.has(this.editing.id)) {
      visible.push(this.editing);
    }
    // Saving a stroke also refreshes the document. Reuse unchanged SVG paths and hit geometry.
    const previousStrokes = this.pageStrokes;
    this.pageStrokes = new Map();
    const markers = visible.flatMap((saved) => {
      const pending = pendingMoveFor(current, saved.id);
      const item = pending?.expectedRevision === revisionOf(saved) ? pending.after : saved;
      const cached = previousStrokes.get(item.id);
      if (item.kind === "ink" && cached && cached.viewport === this.reader.baseViewport &&
          revisionOf(cached.stroke) === revisionOf(item)) {
        cached.marker.classList.toggle("located", item.id === this.located);
        this.pageStrokes.set(item.id, cached);
        return cached.marker;
      }
      const marker = document.createElement("button");
      marker.type = "button";
      marker.dataset.annotationId = item.id;
      marker.className = `annotation-marker annotation-${item.kind}`;
      marker.classList.toggle("located", item.id === this.located);
      marker.hidden = this.inlineSession?.annotation.id === item.id;
      marker.style.left = `${item.x * 100}%`;
      marker.style.top = `${item.y * 100}%`;
      if (item.kind === "highlight") {
        marker.style.width = `${item.width * 100}%`;
        marker.style.height = `${item.height * 100}%`;
        if (item.color) marker.style.backgroundColor = item.color + "78";
      } else if (item.kind === "text") {
        const viewport = this.reader.baseViewport;
        if (!viewport) return marker;
        const layout = annotationTextLayout(item, viewport);
        positionText(marker, layout, viewport, this.reader.scale);
        if (item.color) marker.style.color = item.color;
        marker.textContent = layout.lines.join("\n");
      } else if (item.kind === "ink") {
        const viewport = this.reader.baseViewport;
        if (viewport) {
          const { points, bounds, runs } = inkGeometry(item, viewport);
          this.pageStrokes.set(item.id, { stroke: item, geometry: { points, bounds }, marker, viewport });
          drawInk(marker, item, viewport, { runs, bounds });
        }
      } else {
        const viewport = this.reader.baseViewport;
        if (!viewport) return [];
        const note = inlineNote(item);
        const layout = annotationTextLayout(note, viewport);
        positionText(marker, layout, viewport, this.reader.scale);
        marker.style.color = note.color;
        marker.dataset.shape = note.shape;
        marker.style.setProperty("--note-scale", this.reader.scale);
        const handle = document.createElement("span");
        handle.className = "note-resize";
        handle.title = "拖动调整批注框宽度";
        marker.append(document.createTextNode(layout.lines.join("\n")), handle);
      }
      const description = item.content ? item.content.slice(0, 120) : annotationLabel(item.kind);
      marker.setAttribute("aria-label", description);
      marker.title = description + "\n拖动移动，双击编辑";
      marker.addEventListener("click", (event) => {
        this.finishInline(true);
        this.selectMarker(item.id);
        if (event.detail === 0) this.openEditor(saved);
      });
      marker.addEventListener("dblclick", () => this.openEditor(saved));
      if (item.kind === "note" || item.kind === "text") {
        const folded = this.folded.has(item.id);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "note-fold";
        button.style.left = marker.style.left;
        button.style.top = marker.style.top;
        button.textContent = folded ? "+" : "−";
        button.title = (folded ? "展开批注 · " : "折叠批注 · ") + description;
        button.setAttribute("aria-label", button.title);
        button.setAttribute("aria-expanded", String(!folded));
        button.addEventListener("click", () => {
          this.finishInline(true);
          if (folded) this.folded.delete(item.id);
          else this.folded.add(item.id);
          this.paintPage();
        });
        marker.hidden ||= folded;
        return [marker, button];
      }
      return marker;
    });
    // Leave existing strokes attached when the next stroke arrives.
    let cursor = this.layer.firstChild;
    for (const marker of markers) {
      if (marker === cursor) cursor = cursor.nextSibling;
      else this.layer.insertBefore(marker, cursor);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    this.updateInline();
  }

  render() {
    const current = this.current;
    this.element("undo-note").disabled = !current.undo.length || Boolean(current.pending.length);
    this.element("ink-mode").disabled = !current.ready;
    this.element("export-notes").hidden = Boolean(current.pdf.element);
    this.element("export-notes").disabled = !current.items.size || Boolean(current.exporting);
    const status = current.ready
      ? "已保存到资料/" + current.document.copyName : "正在保存文档到项目资料…";
    this.element("notes-status").textContent = current.storageError || current.copyError || (current.copying || current.pending.length || current.copyTimer !== undefined
      ? "正在保存批注…" : current.exportStatus || status);
    this.element("retry-notes-save").hidden = !current.storageError && !(current.copyError && current.retryCopy);

    this.paintPage();
  }

  async exportPdf() {
    this.finishInline(true);
    const current = this.current;
    if (!current || current.pdf.element || current.exporting) return;
    await current.operations;
    if (this.current !== current || !current.items.size || current.exporting) return;
    current.exporting = true;
    current.exportStatus = "正在生成带批注的 PDF…";
    this.render();
    const items = Array.from(current.items.values());
    try {
      const { writeAnnotations } = await import("./notes-export.mjs");
      const bytes = await writeAnnotations(current.file, current.pdf, items);
      if (this.current !== current) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = current.file.name.replace(/\.pdf$/i, "") + "-批注.pdf";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      current.exportStatus = "已导出带批注的 PDF";
    } catch (error) {
      current.exportStatus = error.encrypted
        ? "此 PDF 受加密保护，批注可在应用内查看。"
        : "导出失败。批注仍可在应用内查看，请重试。";
    } finally {
      current.exporting = false;
      if (this.current === current) this.render();
    }
  }
}
