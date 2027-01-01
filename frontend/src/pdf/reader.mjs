import { isPdfFile } from "./formats.mjs";
import { keyCombo, regionHeld, shortcuts } from "../shortcuts.mjs";
import { getDocument, GlobalWorkerOptions, TextLayer } from "pdfjs-dist";
import { inkAnnotation, InkPreview, inkSample, maxInkPoints } from "./annotation-ink.mjs";

const pdfAssets = "/vendor/pdfjs/";
GlobalWorkerOptions.workerSrc = pdfAssets + "pdf.worker.min.mjs";
const clamp = (number, min, max) => Math.max(min, Math.min(max, number));
const minZoom = .05;
const maxZoom = 4;
const zoomLevels = [minZoom, .1, .15, .25, .4, .55, .7, .85, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, maxZoom];

export class PdfReader {
  constructor({ root, isActive, onSelection, onCancelSelection, onOpen, onAnnotation, undoAnnotation, startAnnotation, stopAnnotation, onPage, onTextSelection, eraseInk, inkStyle }) {
    this.root = root;
    this.isActive = isActive;
    this.element = (part) => root.querySelector(`[data-part="${part}"]`);
    this.events = new AbortController();
    this.onSelection = onSelection;
    this.onCancelSelection = onCancelSelection;
    this.onOpen = onOpen;
    this.onAnnotation = onAnnotation;
    this.undoAnnotation = undoAnnotation;
    this.startAnnotation = startAnnotation;
    this.stopAnnotation = stopAnnotation;
    this.onPage = onPage;
    this.onTextSelection = onTextSelection;
    this.eraseInk = eraseInk;
    this.element("eraser").addEventListener("click", () => this.setEraser(!this.erasing));
    this.inkStyle = inkStyle;
    this.surface = this.element("reader-surface");
    this.frame = this.element("page-frame");
    this.resizeHandle = this.element("page-resize");
    this.canvas = this.element("page-canvas");
    this.inkPreview = this.element("ink-preview");
    this.inkSegment = this.element("ink-segment");
    this.rawInk = (event) => {
      if (this.drag?.id !== event.pointerId || this.drag.kind !== "ink") return;
      this.drag.receivedRaw = true;
      this.extendInk(event);
    };
    this.layer = this.element("selection-layer");
    this.textLayer = this.element("pdf-text-layer");
    this.box = this.element("selection-box");
    this.pageNumber = 1;
    this.mode = "browse";
    this.renderSequence = 0;
    this.openSequence = 0;
    this.bindControls();

    this.resizeObserver = new ResizeObserver(() => {
      const width = this.surface.clientWidth;
      if (width > 0 && width !== this.lastWidth) {
        this.lastWidth = width;
        if (this.pdf && !this.zoom && !this.pageResize) void this.render();
      }
    });
    this.resizeObserver.observe(this.surface);
  }

  bindControls() {
    this.element("prev-page").addEventListener("click", () => void this.goTo(this.pageNumber - 1));
    this.element("next-page").addEventListener("click", () => void this.goTo(this.pageNumber + 1));
    this.element("page-form").addEventListener("submit", (event) => {
      event.preventDefault();
      void this.goTo(Number(this.element("page-number").value));
    });
    this.element("zoom-out").addEventListener("click", () => this.setZoom(-1));
    this.element("zoom-in").addEventListener("click", () => this.setZoom(1));
    this.element("zoom-fit").addEventListener("click", () => this.fitWidth());
    this.bindPageResize();

    this.layer.addEventListener("pointerdown", (event) => this.startDrag(event));
    this.frame.addEventListener("pointerdown", (event) => {
      if (!this.regionGesture(event) || this.drag || this.pageResize || !event.isPrimary || !this.page
          || (event.button !== 0 && event.button !== 2)) return;
      if (event.target.closest("textarea")) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.mode === "ink") this.layer.classList.add("selecting");
      else this.setMode("select");
      this.layer.setPointerCapture(event.pointerId);
      this.drag = { id: event.pointerId, kind: "select", start: this.point(event) };
      this.paintSelection(null);
    }, true);
    this.frame.addEventListener("contextmenu", (event) => {
      if (this.mode === "select" || this.drag?.kind === "select" || this.regionGesture(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    this.frame.addEventListener("pointermove", (event) => this.moveDrag(event));
    this.frame.addEventListener("pointerup", (event) => this.endDrag(event));
    for (const type of ["pointercancel", "lostpointercapture"]) {
      this.frame.addEventListener(type, (event) => {
        if (this.drag?.id === event.pointerId) this.cancelDrag();
      });
    }
    const { signal } = this.events;
    document.addEventListener("keydown", (event) => {
      if (event.key === shortcuts.value.region) this.heldModifier = event.key;
      if (this.isActive()) this.handleKey(event);
    }, { signal });
    document.addEventListener("keyup", (event) => {
      if (event.key === this.heldModifier) this.heldModifier = null;
    }, { signal });
    window.addEventListener("blur", () => {
      this.heldModifier = null;
      if (this.drag?.kind === "ink" || this.drag?.kind === "erase" || this.drag?.kind === "select") this.cancelDrag();
    }, { signal });
    document.addEventListener("scroll", () => {
      if (this.drag?.kind === "ink") this.drag.rect = null;
    }, { capture: true, signal });
    document.addEventListener("selectionchange", () => {
      if (this.isActive()) this.queueTranslation();
    }, { signal });
    const finishTextSelection = (event) => {
      if (this.textPointer !== event.pointerId) return;
      this.textPointer = undefined;
      this.queueTranslation();
    };
    document.addEventListener("pointerup", finishTextSelection, { signal });
    document.addEventListener("pointercancel", finishTextSelection, { signal });
  }

  handleKey(event) {
    if (event.defaultPrevented || event.isComposing || !this.pdf || document.querySelector("dialog[open]")) return;
    const target = event.target;
    const editing = target instanceof Element && (target.isContentEditable
      || target.closest('input, textarea, select, [role="menu"], [role="separator"]'));
    const key = keyCombo(event);
    if (!key) return;
    const toolFocus = target === this.element("annotation-color") || target === this.element("ink-width");
    if (shortcuts.value.cancel.includes(key) && (!editing || toolFocus || key === "Escape")) {
      if (this.pageResize) {
        event.preventDefault();
        this.cancelPageResize();
        return;
      }
      const dragging = Boolean(this.drag);
      const selectingInInk = this.drag?.kind === "select" && this.mode === "ink";
      this.cancelDrag();
      this.clearTextSelection();
      if (selectingInInk) return;
      if (this.annotating) this.stopAnnotation();
      else if (!dragging) this.onCancelSelection();
      return;
    }
    if (this.pageResize) return;
    if (shortcuts.value.undo.includes(key) && (!editing || toolFocus || target === this.element("annotation-font-size"))) {
      event.preventDefault();
      if (!event.repeat && !this.drag) this.undoAnnotation();
      return;
    }
    const tool = ["highlight", "text", "ink", "eraser"].find(action => shortcuts.value[action].includes(key));
    if (tool && (!editing || toolFocus) && (tool !== "eraser" || this.mode === "ink")) {
      event.preventDefault();
      if (event.repeat || this.drag) return;
      if (tool === "eraser") this.setEraser(!this.erasing);
      else if (tool === "ink" && this.mode === "ink") this.stopAnnotation();
      else if (tool !== this.mode) this.startAnnotation(tool);
      return;
    }
    if (editing || !this.surface.clientWidth || this.drag || this.textPointer !== undefined) return;
    const direction = shortcuts.value.previous.includes(key) ? -1 : shortcuts.value.next.includes(key) ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    if (this.pdf?.element) {
      this.surface.scrollBy(0, direction * this.surface.clientHeight * .85);
      return;
    }
    const next = this.pageNumber + direction;
    if (next >= 1 && next <= this.pdf.numPages) void this.goTo(next);
  }

  notice(message, duration = 0) {
    const element = this.element("reader-notice");
    clearTimeout(this.noticeTimer);
    element.textContent = message;
    element.hidden = !message;
    if (message && duration) this.noticeTimer = setTimeout(() => this.notice(""), duration);
  }

  async open(file, storedId) {
    const sequence = ++this.openSequence;
    if (this.pendingTask) void this.pendingTask.destroy().catch(() => {});
    const native = !isPdfFile(file);
    this.notice("正在打开文档…");
    let task;
    try {
      if (native) {
        const { openNative } = await import("./native.mjs");
        const document = await openNative(file);
        if (sequence !== this.openSequence) return document.destroy();
        this.showDocument(file, document, null, storedId);
        await this.render();
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (sequence !== this.openSequence) return;
      const fingerprint = crypto.subtle.digest("SHA-256", bytes)
        .then((hash) => Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""))
        .catch(() => null);
      task = getDocument({
        data: bytes,
        cMapUrl: pdfAssets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: pdfAssets + "standard_fonts/",
        iccUrl: pdfAssets + "iccs/",
        wasmUrl: pdfAssets + "wasm/",
        isEvalSupported: false,
      });
      this.pendingTask = task;
      let cancelled = false;
      task.onPassword = (update, reason) => {
        const password = window.prompt(reason === 2 ? "密码不正确，请重新输入 PDF 密码。" : "此 PDF 受保护，请输入打开密码。");
        if (password === null) {
          cancelled = true;
          void task.destroy().catch(() => {});
        } else {
          update(password);
        }
      };

      let pdf;
      try {
        pdf = await task.promise;
      } catch (error) {
        if (cancelled) {
          if (sequence === this.openSequence) this.notice("已取消打开 PDF。");
          return;
        }
        throw error;
      }
      if (sequence !== this.openSequence) return;
      this.pendingTask = undefined;

      this.showDocument(file, pdf, fingerprint, storedId);
      await this.render();
    } catch {
      if (task && task !== this.pdf?.loadingTask) void task.destroy().catch(() => {});
      if (sequence === this.openSequence) this.notice(native
        ? "无法打开文件。请检查格式、内容或密码保护。"
        : "无法打开这份 PDF。请检查文件是否完好。");
    } finally {
      if (this.pendingTask === task) this.pendingTask = undefined;
    }
  }

  showDocument(file, pdf, fingerprint, storedId) {
    this.pdf = pdf;
    this.element("reader-tools").hidden = false;
    this.element("page-stage").hidden = false;
    this.onOpen(file, pdf, fingerprint, storedId);
    this.notice("");
  }

  destroy(pendingNotes) {
    this.openSequence++;
    this.renderSequence++;
    this.events.abort();
    this.resizeObserver.disconnect();
    this.cancelPageResize();
    this.cancelDrag();
    this.renderTask?.cancel();
    this.textTask?.cancel();
    this.canvas.width = this.canvas.height = 1;
    clearTimeout(this.noticeTimer);
    clearTimeout(this.translationTimer);

    if (this.pendingTask) void this.pendingTask.destroy().catch(() => {});
    const pdf = this.pdf;
    this.pdf = this.page = undefined;
    if (pdf) void Promise.resolve(pendingNotes).finally(() => pdf.destroy()).catch(() => {});
  }

  async goTo(requested, revealSelection = false) {
    if (!this.pdf) return;
    const number = Number.isFinite(requested) && requested > 0
      ? clamp(Math.trunc(requested), 1, this.pdf.numPages)
      : this.pageNumber;
    const pageChanged = number !== this.pageNumber;
    this.pageNumber = number;
    this.element("page-number").value = number;
    if (pageChanged || !this.page) {
      this.page = undefined;
      this.surface.scrollTo(0, 0);
      await this.render();
    }
    if (revealSelection && !this.box.hidden && !this.frame.hidden) {
      this.box.scrollIntoView({ block: "center", inline: "center" });
    }
  }

  setMode(mode) {
    this.cancelDrag();
    if (mode !== this.mode) this.clearTextSelection();
    this.mode = mode;
    this.layer.dataset.mode = mode;
    this.element("annotation-layer").dataset.mode = mode;
    const indicator = this.element("reader-mode");
    indicator.dataset.mode = this.annotating ? "annotation" : mode;
    const modeLabels = { browse: "浏览", select: "框选提问", highlight: "高亮", text: "文字批注", ink: "手写批注" };
    indicator.textContent = modeLabels[mode];
    this.element("annotation-tools").hidden = !this.annotating;
    this.element("annotation-size").hidden = mode !== "text";
    this.element("eraser").hidden = mode !== "ink";
    this.setEraser(false);
    if (mode === "ink" && this.page) this.prepareInkPreview();
    if (mode !== "ink" && this.inkPreview.width > 1) {
      this.inkPreview.hidden = true;
      this.inkPreview.width = this.inkPreview.height = 1;
      this.inkSegment.hidden = true;
      this.inkSegment.width = this.inkSegment.height = 1;
    }
    this.element("ink-mode").setAttribute("aria-pressed", mode === "ink");
    const instructions = { highlight: "拖动框出要高亮的区域", text: "点击或拖出文本框，点空白处保存" };
    this.element("annotation-hint").textContent = instructions[mode] || "";
    this.restoreSelection();
    if (mode === "browse") this.renderTextLayer();
  }

  setEraser(enabled) {
    this.erasing = enabled;
    this.element("eraser").setAttribute("aria-pressed", enabled);
    this.element("ink-size").hidden = this.mode !== "ink" || enabled;
    this.layer.classList.toggle("erasing", enabled);
    if (this.mode === "ink") this.element("reader-mode").textContent = enabled ? "橡皮擦" : "手写批注";
  }

  get annotating() {
    return this.mode === "highlight" || this.mode === "text" || this.mode === "ink";
  }

  fitWidth() {
    this.zoom = undefined;
    if (this.pdf) void this.render();
  }

  setZoom(direction) {
    if (!this.pdf || !this.scale) return;
    this.zoom = direction > 0
      ? zoomLevels.find((level) => level > this.scale + .014) ?? maxZoom
      : zoomLevels.findLast((level) => level < this.scale - .014) ?? minZoom;
    void this.render();
  }

  bindPageResize() {
    const grip = this.resizeHandle;
    grip.setAttribute("aria-valuemin", minZoom * 100);
    grip.setAttribute("aria-valuemax", maxZoom * 100);
    grip.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0 || this.pageResize || !this.page || this.renderTask) return;
      event.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(event.pointerId);
      this.pageResize = { id: event.pointerId, x: event.clientX, y: event.clientY, zoom: this.scale };
      grip.dataset.active = "";
      document.body.dataset.resizing = "pdf";
    });

    const preview = (event) => {
      const drag = this.pageResize;
      if (drag?.id !== event.pointerId) return;
      const { width, height } = this.baseViewport;
      // Project the pointer movement onto the page diagonal to preserve its proportions.
      const delta = ((event.clientX - drag.x) * width + (event.clientY - drag.y) * height) /
        (width * width + height * height);
      drag.zoom = clamp(this.scale + delta, minZoom, maxZoom);
      // Scale the canvas and overlays together, then render once at the final size.
      this.frame.style.zoom = drag.zoom / this.scale;
      this.updateZoomDisplay(drag.zoom);
    };
    grip.addEventListener("pointermove", preview);
    grip.addEventListener("pointerup", (event) => {
      if (this.pageResize?.id !== event.pointerId) return;
      preview(event);
      const zoom = this.pageResize.zoom;
      this.cancelPageResize();
      if (zoom === this.scale) return;
      this.zoom = zoom;
      void this.render();
    });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      grip.addEventListener(type, (event) => {
        if (this.pageResize?.id === event.pointerId) this.cancelPageResize();
      });
    }
    window.addEventListener("blur", () => this.cancelPageResize(), { signal: this.events.signal });
    grip.addEventListener("dblclick", () => this.fitWidth());
    grip.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? .2 : .05;
      const targets = {
        ArrowRight: this.scale + step, ArrowUp: this.scale + step,
        ArrowLeft: this.scale - step, ArrowDown: this.scale - step,
        Home: minZoom, End: maxZoom,
      };
      if (event.key === "Enter") {
        event.preventDefault();
        this.fitWidth();
      } else if (Object.hasOwn(targets, event.key)) {
        event.preventDefault();
        this.zoom = clamp(targets[event.key], minZoom, maxZoom);
        void this.render();
      }
    });
  }

  cancelPageResize() {
    const drag = this.pageResize;
    if (!drag) return;
    this.pageResize = undefined;
    this.frame.style.zoom = "";
    delete this.resizeHandle.dataset.active;
    if (document.body.dataset.resizing === "pdf") delete document.body.dataset.resizing;
    if (this.resizeHandle.hasPointerCapture(drag.id)) this.resizeHandle.releasePointerCapture(drag.id);
    this.updateZoomDisplay(this.scale);
  }

  updateZoomDisplay(scale) {
    const percent = Math.round(scale * 100);
    this.resizeHandle.setAttribute("aria-valuenow", percent);
    this.resizeHandle.setAttribute("aria-valuetext", `${percent}%`);
    this.element("zoom-level").textContent = `${percent}%`;
    this.element("zoom-out").disabled = scale <= minZoom;
    this.element("zoom-in").disabled = scale >= maxZoom;
  }

  async render() {
    this.cancelPageResize();
    const pdf = this.pdf;
    const number = this.pageNumber;
    const surfaceWidth = this.surface.clientWidth;
    if (!pdf || !surfaceWidth) return;
    const sequence = ++this.renderSequence;
    this.cancelDrag();
    this.clearTextSelection();
    this.renderTask?.cancel();
    this.textTask?.cancel();
    this.textTask = undefined;
    this.textLayer.replaceChildren();
    this.textViewport = undefined;
    this.layer.style.pointerEvents = "none";
    this.element("page-number").value = number;
    this.element("page-number").max = pdf.numPages;
    this.element("page-total").textContent = pdf.numPages;
    this.element("prev-page").disabled = number === 1;
    this.element("next-page").disabled = number === pdf.numPages;
    let task;
    try {
      if (pdf.element) {
        this.renderNative(pdf, surfaceWidth);
        return;
      }
      const page = await pdf.getPage(number);
      if (sequence !== this.renderSequence) return;
      const base = page.getViewport({ scale: 1 });
      const stage = getComputedStyle(this.element("page-stage"));
      const padding = parseFloat(stage.paddingLeft) + parseFloat(stage.paddingRight);
      const scale = this.zoom ?? clamp((surfaceWidth - padding - 1) / base.width, minZoom, maxZoom);
      const viewport = page.getViewport({ scale });
      const pixelScale = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(viewport.width, viewport.height), Math.sqrt(8000000 / (viewport.width * viewport.height)));

      this.canvas.width = Math.max(1, Math.floor(viewport.width * pixelScale));
      this.canvas.height = Math.max(1, Math.floor(viewport.height * pixelScale));
      this.canvas.style.width = `${viewport.width}px`;
      this.canvas.style.height = `${viewport.height}px`;
      this.scale = scale;
      this.baseViewport = base;
      this.updateZoomDisplay(scale);
      this.frame.hidden = false;
      this.restoreSelection();
      this.onPage(number);
      task = page.render({
        canvas: this.canvas,
        viewport,
        transform: [this.canvas.width / viewport.width, 0, 0, this.canvas.height / viewport.height, 0, 0],
      });
      this.renderTask = task;
      await task.promise;
      if (sequence !== this.renderSequence) return;
      this.page = page;
      if (this.mode === "ink") this.prepareInkPreview();
      this.textViewport = viewport;
      this.layer.style.pointerEvents = "";
      if (this.mode === "browse") this.renderTextLayer();
    } catch (error) {
      if (sequence === this.renderSequence && error.name !== "RenderingCancelledException") {
        this.frame.hidden = true;
        this.notice("此页无法显示。可以试试其他页面。", 4500);
      }
    } finally {
      if (this.renderTask === task) this.renderTask = undefined;
    }
  }

  renderNative(document, surfaceWidth) {
    const { element } = document;
    this.canvas.style.display = "none";
    this.textLayer.className = "native-content";
    this.textLayer.replaceChildren(element);
    this.frame.hidden = false;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const stage = getComputedStyle(this.element("page-stage"));
    const padding = parseFloat(stage.paddingLeft) + parseFloat(stage.paddingRight);
    this.scale = this.zoom ?? clamp((surfaceWidth - padding - 1) / width, minZoom, maxZoom);
    this.baseViewport = { width, height };
    this.frame.style.width = width * this.scale + "px";
    this.frame.style.height = height * this.scale + "px";
    element.style.transform = "scale(" + this.scale + ")";
    this.page = document;
    this.layer.style.pointerEvents = "";
    this.updateZoomDisplay(this.scale);
    this.restoreSelection();
    this.onPage(1);
    if (this.mode === "ink") this.prepareInkPreview();
  }

  renderTextLayer() {
    if (this.textTask || !this.textViewport) return;
    const viewport = this.textViewport;
    this.textLayer.style.setProperty("--total-scale-factor", viewport.scale * viewport.userUnit);
    const task = new TextLayer({
      textContentSource: this.page.streamTextContent(),
      container: this.textLayer,
      viewport,
    });
    this.textTask = task;
    void task.render().catch(() => {
      if (this.textTask === task) this.textLayer.replaceChildren();
    });
  }

  queueTranslation() {
    clearTimeout(this.translationTimer);
    if (this.mode !== "browse" || this.textPointer !== undefined) return;
    this.translationTimer = setTimeout(() => {
      const selection = window.getSelection();
      if (!this.isActive() || !selection || selection.isCollapsed || !this.textLayer.contains(selection.anchorNode)
          || !this.textLayer.contains(selection.focusNode)) return;
      const text = selection.toString().trim();
      this.onTextSelection(/\p{L}/u.test(text.replace(/\p{Script=Han}/gu, "")) ? text : "");
    }, 250);
  }

  clearTextSelection() {
    clearTimeout(this.translationTimer);
    this.textPointer = undefined;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && (this.textLayer.contains(selection.anchorNode)
        || this.textLayer.contains(selection.focusNode))) selection.removeAllRanges();
    this.onTextSelection("");
  }

  point(event, rect = this.layer.getBoundingClientRect()) {
    return {
      x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
    };
  }

  regionGesture(event) {
    const allowed = this.mode === "browse" || (this.mode === "ink" && event.pointerType === "mouse");
    return allowed && (regionHeld(event) || this.heldModifier === shortcuts.value.region);
  }

  startDrag(event, captureTarget = this.layer) {
    if (event.button !== 0 || !event.isPrimary || !this.page) return;
    if (this.mode === "ink") {
      if (!this.drag && !this.pageResize && event.pointerType !== "touch") this.startInk(event);
      return;
    }
    if (this.mode === "browse") {
      if (this.textLayer.contains(event.target)) {
        clearTimeout(this.translationTimer);
        this.textPointer = event.pointerId;
        this.onTextSelection("");
        return;
      }
      this.clearTextSelection();
      if (event.pointerType !== "mouse") return;
    }
    event.preventDefault();
    captureTarget.setPointerCapture(event.pointerId);
    if (this.mode === "browse") {
      this.drag = { id: event.pointerId, kind: "pan", left: this.surface.scrollLeft, top: this.surface.scrollTop, x: event.clientX, y: event.clientY };
      this.layer.classList.add("dragging");
      return;
    }
    this.drag = { id: event.pointerId, kind: this.mode, start: this.point(event), captureTarget };
    this.paintSelection(null);
  }

  prepareInkPreview() {
    if (this.pdf.element) {
      const { width, height } = this.layer.getBoundingClientRect();
      const ratio = Math.min(2, 4096 / Math.max(width, height), Math.sqrt(8000000 / (width * height)));
      this.canvas.width = Math.max(1, Math.round(width * ratio));
      this.canvas.height = Math.max(1, Math.round(height * ratio));
    }
    for (const canvas of [this.inkPreview, this.inkSegment]) {
      if (canvas.width !== this.canvas.width) canvas.width = this.canvas.width;
      if (canvas.height !== this.canvas.height) canvas.height = this.canvas.height;
      canvas.hidden = false;
      canvas.getContext("2d", { desynchronized: true });
    }
    // Request the OS ink trail before contact, without waiting on the first pen event.
    if (this.inkPresenter === undefined && navigator.ink?.requestPresenter) {
      this.inkPresenter = null;
      navigator.ink.requestPresenter({ presentationArea: this.inkSegment })
        .then((presenter) => { this.inkPresenter = presenter; })
        .catch(() => { /* The browser can expose the API without platform support. */ });
    }
  }

  presentInkTip(event) {
    const { drag, inkPresenter } = this;
    if (!inkPresenter || event.pointerType !== "pen" || !event.isTrusted) return;
    const diameter = drag.preview.tip.radius * 2 * drag.rect.width / drag.preview.viewport.width;
    try {
      inkPresenter.updateInkTrailStartPoint(event, { color: drag.color, diameter });
    } catch {
      // Canvas has already painted the sample and stays active on failure.
      this.inkPresenter = null;
    }
  }

  startInk(event) {
    event.preventDefault();
    this.layer.setPointerCapture(event.pointerId);
    if (this.erasing) {
      // Pen contact can hide the native cursor during pointer capture.
      const ring = document.createElement("span");
      ring.className = "eraser-ring";
      ring.setAttribute("aria-hidden", "true");
      this.frame.append(ring);
      this.layer.classList.add("erase-drag");
      this.drag = { id: event.pointerId, kind: "erase", ring };
      this.extendErase(event);
      return;
    }
    const { color, width } = this.inkStyle();
    const viewport = this.baseViewport;
    this.prepareInkPreview();
    const preview = new InkPreview(this.inkPreview.getContext("2d"), this.inkSegment.getContext("2d"), viewport, width, color);
    this.drag = {
      id: event.pointerId, kind: "ink", color, width, preview, points: [], minSpacing: .15,
      rect: this.layer.getBoundingClientRect(),
    };
    if ("onpointerrawupdate" in window) {
      this.frame.addEventListener("pointerrawupdate", this.rawInk, { passive: true });
    }
    this.extendInk(event);
    this.presentInkTip(event);
  }

  extendErase(event) {
    const rect = this.layer.getBoundingClientRect();
    const point = this.point(event, rect);
    this.drag.ring.style.transform = `translate(${event.clientX - rect.left}px, ${event.clientY - rect.top}px)`;
    this.eraseInk(this.drag.previous ?? point, point);
    this.drag.previous = point;
  }

  extendInk(event) {
    const { drag } = this;
    const rect = drag.rect ??= this.layer.getBoundingClientRect();
    const samples = event.type === "pointerrawupdate" || event.type === "pointermove"
      ? event.getCoalescedEvents?.() : null;
    let changed = false;
    for (const sample of samples?.length ? samples : [event]) {
      const previous = drag.points.at(-1);
      const point = inkSample(sample, rect, previous);
      if (previous) {
        const dx = (point.x - previous.x) * rect.width;
        const dy = (point.y - previous.y) * rect.height;
        if (dx === 0 && dy === 0) continue;
        if (event.type !== "pointerup" && dx * dx + dy * dy < drag.minSpacing * drag.minSpacing) continue;
      }
      if (drag.points.length === maxInkPoints) {
        // Thin out earlier samples in very long strokes so the pen can keep drawing.
        drag.points = drag.points.filter((_, index) => index % 2 === 0 || index === maxInkPoints - 1);
        drag.minSpacing *= 2;
        drag.preview.clear();
        for (const retained of drag.points) drag.preview.append(retained);
      }
      drag.points.push(point);
      if (event.type !== "pointerup") drag.preview.append(point);
      changed = true;
    }
    if (changed && event.type !== "pointerup") drag.preview.paint();
  }

  rectangle(event) {
    const start = this.drag.start;
    const end = this.point(event);
    return {
      page: this.pageNumber,
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  }

  moveDrag(event) {
    if (this.drag?.id !== event.pointerId) return;
    if (this.drag.kind === "erase") {
      this.extendErase(event);
    } else if (this.drag.kind === "ink") {
      // A pointermove replays the raw samples already painted since the previous move.
      if (!this.drag.receivedRaw) this.extendInk(event);
      this.drag.receivedRaw = false;
      this.presentInkTip(event);
    } else if (this.drag.kind === "pan") {
      this.surface.scrollTo(this.drag.left - event.clientX + this.drag.x, this.drag.top - event.clientY + this.drag.y);
    } else if (this.drag.kind === "select" || this.drag.kind === "highlight") {
      this.paintSelection(this.rectangle(event));
    } else if (this.drag.kind === "text" && event.pointerType !== "touch") {
      const rectangle = this.rectangle(event);
      const width = rectangle.width * this.layer.clientWidth;
      if (width < 12) this.paintSelection(null);
      else {
        const lineHeight = 30 / this.layer.clientHeight;
        this.paintSelection({ ...rectangle, height: Math.max(rectangle.height, lineHeight) });
      }
    }
  }

  endDrag(event) {
    if (this.drag?.id !== event.pointerId) return;
    const { kind, start } = this.drag;
    if (kind === "erase") {
      this.extendErase(event);
      this.cancelDrag();
      return;
    }
    if (kind === "ink") {
      this.extendInk(event);
      const { points, width, color } = this.drag;
      this.cancelDrag();
      this.onAnnotation({ ...inkAnnotation(points, width), kind, color, page: this.pageNumber });
      return;
    }
    const rectangle = kind === "pan" ? null : this.rectangle(event);
    this.cancelDrag();
    if (!rectangle) return;

    const width = rectangle.width * this.layer.clientWidth;
    const height = rectangle.height * this.layer.clientHeight;
    if (kind === "text") {
      if (width <= 10 && height <= 10) {
        this.onAnnotation({ ...start, kind, page: this.pageNumber, boxWidth: .36 });
      } else if (event.pointerType !== "touch" && width >= 12) {
        const { x, y, page } = rectangle;
        this.onAnnotation({ x, y, page, kind, boxWidth: rectangle.width });
      }
      return;
    }
    if (width < 6 || height < 6) return;
    if (kind === "highlight") {
      this.onAnnotation({ ...rectangle, kind });
      return;
    }

    this.selection = rectangle;
    this.paintSelection(rectangle);
    const page = this.page;
    this.onSelection(rectangle, () => this.capture(page, rectangle));
  }

  cancelDrag() {
    if (!this.drag) return;
    if (this.drag.kind === "erase") {
      this.drag.ring.remove();
      this.layer.classList.remove("erase-drag");
    }
    const { id, kind, preview, captureTarget = this.layer } = this.drag;
    this.drag = undefined;
    if (captureTarget.hasPointerCapture(id)) captureTarget.releasePointerCapture(id);
    if (kind === "ink") {
      this.frame.removeEventListener("pointerrawupdate", this.rawInk);
      preview.clear();
    }
    this.layer.classList.remove("dragging");
    this.layer.classList.remove("selecting");
    if (kind === "select" && this.mode === "select") this.setMode("browse");
    else this.restoreSelection();
  }

  clearSelection() {
    this.selection = undefined;
    this.restoreSelection();
  }

  restoreSelection() {
    const visible = ["select", "browse", "ink"].includes(this.mode) && this.selection?.page === this.pageNumber;
    this.paintSelection(visible ? this.selection : null);
  }

  paintSelection(rectangle) {
    this.box.hidden = !rectangle;
    if (!rectangle) return;
    this.box.style.left = `${100 * rectangle.x}%`;
    this.box.style.top = `${100 * rectangle.y}%`;
    this.box.style.width = `${100 * rectangle.width}%`;
    this.box.style.height = `${100 * rectangle.height}%`;
  }

  async capture(page, rectangle) {
    if (page.capture) return page.capture(rectangle);
    const base = page.getViewport({ scale: 1 });
    const longest = Math.max(base.width * rectangle.width, base.height * rectangle.height);
    const viewport = page.getViewport({ scale: Math.min(4, 2000 / longest) });
    const cropped = document.createElement("canvas");
    cropped.width = Math.max(1, Math.ceil(viewport.width * rectangle.width));
    cropped.height = Math.max(1, Math.ceil(viewport.height * rectangle.height));
    await page.render({
      canvas: cropped,
      viewport,
      transform: [1, 0, 0, 1, -viewport.width * rectangle.x, -viewport.height * rectangle.y],
      background: "#ffffff",
    }).promise;
    const image = cropped.toDataURL("image/jpeg", .9);
    cropped.width = cropped.height = 1;
    return image;
  }
}
