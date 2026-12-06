import { annotationColors, annotationFont, annotationTextLayout } from "./annotation-text.mjs";
import { libraryDocument, saveLibraryDocument, saveLibraryAnnotation, saveLibraryCopy } from "./library.mjs";

const $ = (id) => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";
const labels = { highlight: "高亮", note: "便签", text: "文字" };
const icons = { highlight: "marker", note: "note", text: "text" };
const revisionOf = (item) => item ? String(item.revision ?? item.updated) : null;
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

function icon(name) {
  const svg = document.createElementNS(svgNS, "svg");
  const use = document.createElementNS(svgNS, "use");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}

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

export class PdfNotes {
  constructor({ reader, startAnnotating, showReader }) {
    this.reader = reader;
    this.startAnnotating = startAnnotating;
    this.showReader = showReader;
    this.layer = $("annotation-layer");
    this.dialog = $("note-dialog");
    this.text = $("note-text");
    this.inline = $("inline-text-editor");
    this.inlineRequest = 0;
    this.pendingDocuments = new Set();
    this.pendingCopies = new Set();
    window.addEventListener("beforeunload", (event) => {
      if (this.pendingDocuments.size || this.pendingCopies.size ||
          (this.inlineSession && this.inline.value.trim() !== this.inlineSession.annotation.content)) {
        event.preventDefault();
        event.returnValue = true;
      }
    });
    this.inline.addEventListener("input", () => this.updateInline());
    this.inline.addEventListener("blur", () => this.finishInline(true));
    this.inline.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" || (event.key === "Enter" && event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") this.exitMode();
        else this.finishInline(true);
      }
    });
    document.addEventListener("pointerdown", (event) => {
      if (!this.inlineSession || event.target === this.inline || event.button !== 0) return;
      if (event.target.closest(".annotation-marker, .notes-list button")) {
        // The annotation's click handler commits the active box before continuing.
        event.preventDefault();
        return;
      }
      if (event.target === this.reader.layer && this.reader.mode === "text") {
        // This click finishes the existing box. A separate click can start a new one.
        event.preventDefault();
        event.stopPropagation();
      }
      this.finishInline(true);
    }, true);
    this.menu = $("annotation-menu");
    this.reader.frame.addEventListener("contextmenu", (event) => this.openMenu(event));
    $("notes-list").addEventListener("contextmenu", (event) => this.openMenu(event));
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
    });
    document.addEventListener("scroll", () => this.closeMenu(), { capture: true, passive: true });
    window.addEventListener("resize", () => this.closeMenu());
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
      });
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

  beforeClose() {
    this.finishInline(true);
    return this.current?.operations;
  }

  async load(current) {
    current.storageError = "";
    this.update(current);
    try {
      const legacyId = await current.fingerprint;
      let document;
      if (current.storedId) {
        document = await libraryDocument(current.storedId);
      } else {
        const legacy = legacyId ? await withStore("readonly", (store) =>
          store.index("document").getAll(legacyId)).catch(() => []) : [];
        document = await saveLibraryDocument(current.file, legacy.map(({ documentId, ...item }) => item));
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
      this.applyDocument(current, document);
      if (current.pending.length) await this.flushEdits(current);
      else await this.refreshCopy(current, document);
    } catch {
      current.storageError = "PDF 未能保存到项目资料，请重试。";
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
    this.inlineRequest++;
    this.finishInline(false);
    this.closeMenu();
    this.reader.setMode("browse");
  }

  activate(tool) {
    if (!this.current?.ready) return;
    this.inlineRequest++;
    this.finishInline(true);
    this.startAnnotating();
    this.reader.setMode(tool);
    this.setColor(this.colors[tool]);
  }

  setColor(color) {
    if (!this.reader.annotating) return;
    const mode = this.reader.mode;
    const defaultColor = annotationColors[mode];
    this.colors[mode] = color;
    this.colorInput.value = color;
    $("default-annotation-color").style.setProperty("--swatch-color", defaultColor);
    for (const swatch of this.colorSwatches) {
      swatch.setAttribute("aria-pressed", (swatch.dataset.color || defaultColor) === color);
    }
    if (mode === "highlight") {
      const style = this.reader.layer.style;
      style.setProperty("--highlight-preview", color === defaultColor ? "" : color + "78");
      style.setProperty("--highlight-border", color === defaultColor ? "" : color);
    }
  }

  create(geometry) {
    const current = this.current;
    if (!current?.ready) return;
    this.located = undefined;
    const color = this.colors[geometry.kind];
    const annotation = {
      ...geometry, id: crypto.randomUUID(),
      color: color === annotationColors[geometry.kind] ? null : color,
      content: "", updated: Date.now(),
    };
    if (annotation.kind === "highlight") {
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

  change(current, annotation, remove) {
    const { id } = annotation;
    const after = remove ? null : { ...annotation, revision: crypto.randomUUID() };
    return this.enqueueEdit(current, { id, after, before: current.items.get(id) });
  }

  undo() {
    const current = this.current;
    if (!current?.ready || current.pending.length) return;
    const step = current.undo.at(-1);
    if (!step) return;
    void this.enqueueEdit(current, {
      id: step.id, after: step.before, checkRevision: true, expectedRevision: revisionOf(step.after),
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
      const { before, ...edit } = current.pending[0];
      let result;
      try {
        result = await saveLibraryAnnotation(current.id, edit);
      } catch {
        current.storageError = "有批注尚未写入项目资料，请重试保存。";
        if (this.current === current) this.reader.notice(current.storageError, 5000);
        break;
      }
      current.pending.shift();
      if (edit.checkRevision) {
        current.undo.pop();
        if (!result.applied) current.exportStatus = "这条批注已在其他标签页更新";
      } else {
        const previous = revisionOf(result.before) === revisionOf(edit.after) ? before : result.before;
        if (previous || edit.after) current.undo.push({ id: edit.id, before: previous ?? null, after: edit.after });
        if (current.undo.length > 100) current.undo.shift();
      }
      this.applyDocument(current, result.document);
      await this.refreshCopy(current, result.document);
      this.channel?.postMessage(current.id);
    }
    if (!current.pending.length) this.pendingDocuments.delete(current);
    this.update(current);
  }

  async refreshCopy(current, document) {
    if (document.pdfRevision === document.revision) return;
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
    $("context-edit").focus({ preventScroll: true });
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

    this.inlineSession = { current, annotation };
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

  updateInline() {
    const viewport = this.reader.baseViewport;
    if (!this.inlineSession || !viewport) return;
    const item = { ...this.inlineSession.annotation, content: this.inline.value };
    const layout = annotationTextLayout(item, viewport, { editing: true });
    positionText(this.inline, layout, viewport, this.reader.scale);
    this.inline.style.color = item.color ?? "";
    this.inline.style.height = layout.height * this.reader.scale + "px";
  }

  finishInline(save) {
    const session = this.inlineSession;
    if (!session) return;
    this.inlineSession = undefined;
    const { current, annotation } = session;
    const content = this.inline.value.trim();
    this.inline.hidden = true;
    this.inline.value = "";
    this.marker(annotation.id)?.removeAttribute("hidden");
    if (save && content && content !== annotation.content) {
      void this.change(current, { ...annotation, content, updated: Date.now() }, false);
    }
  }

  openEditor(annotation) {
    if (!this.current?.ready || this.dialog.open) return;
    if (annotation.kind === "text") {
      void this.editInline(annotation);
      return;
    }
    this.inlineRequest++;
    this.finishInline(true);
    this.editing = annotation;
    const existing = this.current.items.has(annotation.id);
    $("note-heading").textContent = (existing ? "编辑" : "添加") + annotationLabel(annotation.kind);
    $("note-location").textContent = `第 ${annotation.page} 页`;
    this.text.value = annotation.content;
    this.text.placeholder = annotation.kind === "note" ? "写下你的备注…" : "可为这块高亮添加备注…";
    $("delete-note").hidden = !existing;
    this.updateEditor();
    this.dialog.showModal();
    this.paintPage();
    this.text.focus();
  }

  updateEditor() {
    $("save-note").disabled = this.saving || (this.editing && this.editing.kind !== "highlight" && !this.text.value.trim());
    $("close-note").disabled = Boolean(this.saving);
    $("delete-note").disabled = Boolean(this.saving);
    this.text.readOnly = Boolean(this.saving);
  }

  async saveEditor(remove) {
    const current = this.current;
    if (this.saving || !this.editing || !current?.ready) return;
    const annotation = { ...this.editing, content: this.text.value.trim(), updated: Date.now() };
    if (!remove && annotation.kind !== "highlight" && !annotation.content) return;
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

  async locate(annotation) {
    this.inlineRequest++;
    this.finishInline(true);
    this.located = annotation.id;
    await this.showReader();
    await this.reader.goTo(annotation.page);
    this.paintPage();
    const marker = this.layer.querySelector(".located");
    marker?.scrollIntoView({ block: "center", inline: "center" });
  }

  paintPage() {
    const page = this.reader.pageNumber;
    if (this.inlineSession && this.inlineSession.annotation.page !== page) this.finishInline(true);
    const visible = Array.from(this.current?.items.values() ?? []).filter((item) => item.page === page);
    if (this.dialog.open && this.editing?.page === page && !this.current.items.has(this.editing.id)) {
      visible.push(this.editing);
    }
    this.layer.replaceChildren(...visible.map((item) => {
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
      } else {
        marker.append(icon("note"));
      }
      const description = item.content ? item.content.slice(0, 120) : "编辑" + annotationLabel(item.kind);
      marker.setAttribute("aria-label", description);
      marker.title = description;
      marker.addEventListener("click", () => this.openEditor(item));
      return marker;
    }));
    this.updateInline();
  }

  render() {
    const current = this.current;
    const items = Array.from(current.items.values())
      .sort((first, second) => first.page - second.page || first.y - second.y || first.x - second.x);

    $("show-notes").hidden = false;
    $("sidebar-switcher").hidden = false;
    $("undo-note").disabled = !current.undo.length || Boolean(current.pending.length);
    $("export-notes").disabled = !items.length || Boolean(current.exporting);
    $("notes-empty").hidden = Boolean(items.length);
    $("annotation-count").hidden = !items.length;
    $("annotation-count").textContent = items.length;
    const status = current.ready
      ? "已保存到资料/" + current.document.copyName : "正在保存 PDF 到项目资料…";
    $("notes-status").textContent = current.storageError || current.copyError || (current.copying || current.pending.length
      ? "正在保存批注并更新 PDF…" : current.exportStatus || status);
    $("retry-notes-save").hidden = !current.storageError && !(current.copyError && current.retryCopy);

    $("notes-list").replaceChildren(...items.map((item) => {
      const entry = document.createElement("li");
      entry.dataset.annotationId = item.id;
      const jump = document.createElement("button");
      jump.type = "button";
      jump.className = "note-jump";
      jump.title = "定位到此处";
      const meta = document.createElement("span");
      meta.className = "note-meta";
      meta.append(icon(icons[item.kind]), `${annotationLabel(item.kind)} · 第 ${item.page} 页`);
      const content = document.createElement("span");
      content.className = "note-excerpt";
      content.textContent = item.content || "区域高亮";
      jump.append(meta, content);
      jump.addEventListener("click", () => void this.locate(item));
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "tool note-edit";
      edit.textContent = "编辑";
      edit.setAttribute("aria-label", `编辑第 ${item.page} 页的${annotationLabel(item.kind)}`);
      edit.addEventListener("click", () => this.openEditor(item));
      entry.append(jump, edit);
      return entry;
    }));
    this.paintPage();
  }

  async exportPdf() {
    this.finishInline(true);
    const current = this.current;
    if (!current || current.exporting) return;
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
