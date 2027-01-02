<script setup>
import { shortcutLabel, shortcuts } from "../shortcuts.mjs";
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import NoteBoxDialog from "./NoteBoxDialog.vue";
import AnnotationDialog from "./AnnotationDialog.vue";
import AnswerBody from "./AnswerBody.vue";
import { inkWidths } from "../pdf/annotation-ink.mjs";
import { annotationFontSizes } from "../pdf/annotation-text.mjs";
import { librarySource } from "../pdf/library.mjs";
import { PdfNotes } from "../pdf/notes.mjs";
import { PdfReader } from "../pdf/reader.mjs";

const props = defineProps({ document: Object, active: Boolean, translation: Object, expanded: Boolean });
const emit = defineEmits([
  "registered-file", "register", "activate", "close", "loaded", "show-reader",
  "selection", "cancel-selection", "text-selection", "configure-translation", "retry-translation",
]);
const root = ref(null);
const continuous = ref(false);
const noteBox = ref(null);
const floating = ref(null);
const frameId = useId();
const translationId = useId();
const sourceRequest = new AbortController();
let reader;
let notes;

const presetColors = [
  { name: "红色", value: "#d34a4a" },
  { name: "橙色", value: "#e28130" },
  { name: "绿色", value: "#31925a" },
  { name: "蓝色", value: "#3176cf" },
  { name: "紫色", value: "#8555ba" },
  { name: "黑色", value: "#222222" },
];

function activate(event) {
  if (!event.target.closest(".document-close") && !props.document.closing) emit("activate");
}

async function openDocument() {
  const { entry, file } = props.document;
  if (!entry) {
    await reader.open(file);
    return;
  }
  reader.notice("正在读取项目资料…");
  try {
    const source = await librarySource(entry, sourceRequest.signal);
    if (!sourceRequest.signal.aborted) await reader.open(source, entry.id);
  } catch {
    if (!sourceRequest.signal.aborted) reader.notice("无法读取这份文档，请从资料重新打开。");
  }
}

async function prepareClose() {
  notes.deactivate();
  await notes.settle();
  if (notes.current?.pending.length) {
    reader.notice("有批注尚未保存，请重试保存后再关闭。");
    return false;
  }
  return true;
}

onMounted(() => {
  reader = new PdfReader({
    root: root.value,
    isActive: () => props.active && !props.document.closing,
    onSelection: (rectangle, capture) => emit("selection", rectangle, capture),
    onCancelSelection: () => emit("cancel-selection"),
    onTextSelection: (text) => emit("text-selection", text),
    onAnnotation: (geometry) => notes.create(geometry),
    undoAnnotation: () => notes.undo(),
    eraseInk: (from, to) => notes.eraseInk(from, to),
    inkStyle: () => ({ color: notes.colors.ink, width: notes.inkWidth }),
    startAnnotation: (tool) => notes.activate(tool),
    stopAnnotation: () => notes.exitMode(),
    onPage: () => notes.paintPage(),
    onOpen: (file, pdf, fingerprint, storedId) => {
      continuous.value = Boolean(pdf.element);
      emit("loaded", pdf.numPages);
      notes.open(file, pdf, fingerprint, storedId);
    },
  });
  notes = new PdfNotes({
    reader,
    floating: floating.value,
    noteBox: noteBox.value,
    showReader: () => {
      emit("show-reader");
      return nextTick();
    },
    onRegistered: (id) => emit("registered-file", id),
  });
  emit("register", { reader, notes, prepareClose });
  void openDocument();
});

onBeforeUnmount(() => {
  sourceRequest.abort();
  if (reader) reader.destroy(notes.destroy());
});
</script>

<template>
  <article ref="root" class="reader-document" :data-active="active" :aria-label="document.name"
    @pointerdown.capture="activate" @focusin="activate">
    <header class="document-header">
      <button type="button" class="document-title" :aria-pressed="active" :title="document.name" @click="emit('activate')">
        <span>{{ document.name }}</span>
      </button>
      <small v-if="document.pageCount && !continuous" class="document-detail">共 {{ document.pageCount }} 页</small>
      <output :hidden="!document.pageCount" data-part="reader-mode" class="reader-mode" aria-label="当前模式" data-mode="browse">浏览</output>
      <button v-show="document.pageCount" data-part="ink-mode" type="button" class="tool document-ink-mode"
        aria-pressed="false" :aria-keyshortcuts="shortcuts.ink.join(' ')" :title="['手写批注', shortcutLabel('ink')].join(' ')" disabled @click="reader.mode === 'ink' ? notes.exitMode() : notes.activate('ink')">
        <svg class="icon"><use href="#i-pen"/></svg>手写
      </button>
      <button data-part="fold-notes" type="button" class="tool" hidden>折叠批注</button>
      <button data-part="export-notes" class="tool icon-only" aria-label="导出带批注的 PDF" title="导出带批注的 PDF" hidden disabled>
        <svg class="icon"><use href="#i-download"/></svg>
      </button>
      <button type="button" class="tool icon-only document-close" :aria-label="'关闭 ' + document.name" title="关闭文档"
        :disabled="document.closing" @click="emit('close')"><svg class="icon"><use href="#i-close"/></svg></button>
    </header>
    <div class="document-body" :inert="document.closing">
      <div data-part="annotation-tools" class="annotation-tools" aria-label="批注工具" hidden>
        <div data-part="annotation-palette" class="annotation-color" role="group" aria-label="批注颜色">
          <span>颜色</span>
          <button data-part="default-annotation-color" type="button" class="color-swatch" data-color=""
            title="默认颜色" aria-label="默认颜色" aria-pressed="true"></button>
          <button v-for="preset in presetColors" :key="preset.value" type="button" class="color-swatch"
            :data-color="preset.value" :style="{ '--swatch-color': preset.value }"
            :title="preset.name" :aria-label="preset.name" aria-pressed="false"></button>
          <input data-part="annotation-color" type="color" title="自定义颜色" aria-label="自定义颜色">
        </div>
        <label data-part="annotation-size" class="annotation-size" hidden>
          字号
          <select data-part="annotation-font-size" aria-label="批注字号">
            <option v-for="size in annotationFontSizes" :key="size" :value="size">{{ size }} 磅</option>
          </select>
        </label>
        <button data-part="eraser" type="button" class="tool" hidden aria-pressed="false"
          :aria-keyshortcuts="shortcuts.eraser.join(' ')" :title="['切换画笔和橡皮擦，擦除整笔', shortcutLabel('eraser')].join(' ')">橡皮擦</button>
        <label data-part="ink-size" class="annotation-size" hidden>
          笔宽
          <select data-part="ink-width" aria-label="手写笔宽">
            <option v-for="width in inkWidths" :key="width" :value="width">{{ width }} 磅</option>
          </select>
        </label>
        <span data-part="annotation-hint"></span>
        <button data-part="undo-note" class="tool undo-note" type="button" disabled
          :aria-keyshortcuts="shortcuts.undo.join(' ')" :title="['撤销上一步批注', shortcutLabel('undo')].join(' ')"><svg class="icon"><use href="#i-undo"/></svg>撤销</button>
      </div>

      <div class="reader-content">
        <div data-part="reader-surface" class="reader-surface" tabindex="-1">
          <div data-part="page-stage" class="page-stage" hidden>
            <div class="page-sheet">
              <div :id="frameId" data-part="page-frame" class="page-frame" hidden>
                <canvas data-part="page-canvas" aria-label="文档页面"></canvas>
                <div data-part="selection-layer" class="selection-layer" data-mode="browse">
                  <div data-part="pdf-text-layer" class="textLayer"></div>
                  <div data-part="selection-box" class="selection-box" hidden aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                </div>
                <div data-part="annotation-layer" class="annotation-layer" data-mode="browse" aria-label="本页批注"></div>
                <canvas data-part="ink-preview" class="ink-preview" width="1" height="1" aria-hidden="true" hidden></canvas>
                <canvas data-part="ink-segment" class="ink-preview" width="1" height="1" aria-hidden="true" hidden></canvas>
                <textarea data-part="inline-text-editor" class="inline-text-editor" aria-label="页面文字批注" placeholder="输入文字" rows="1" maxlength="600" spellcheck="false" hidden></textarea>
              </div>
              <div data-part="page-resize" class="page-resize" role="slider" tabindex="0" aria-label="文档页面缩放" :aria-controls="frameId"
                title="拖动缩放文档，双击适应宽度"></div>
            </div>
          </div>
          <div data-part="reader-notice" class="reader-notice" role="status" hidden></div>
        </div>
        <section v-if="translation" class="translation-card" :aria-labelledby="translationId" lang="zh-CN">
          <header>
            <h2 :id="translationId">中文翻译</h2>
            <button type="button" class="tool icon-only" aria-label="关闭翻译" @click="reader.clearTextSelection()">
              <svg class="icon"><use href="#i-close"/></svg>
            </button>
          </header>
          <div class="translation-content" aria-live="polite">
            <p v-if="translation.loading && !translation.text" class="translation-status">正在翻译…</p>
            <AnswerBody v-if="translation.text" class="translation-output" :text="translation.text"
              :finished="!translation.loading" :aria-busy="translation.loading"/>
            <p v-if="translation.error" class="translation-status">{{ translation.error }}</p>
            <button v-if="translation.configure" type="button" class="button" @click="emit('configure-translation')">设置 API 密钥</button>
            <button v-else-if="translation.canRetry" type="button" class="button" @click="emit('retry-translation')">重试</button>
          </div>
        </section>
      </div>

      <div v-show="document.pageCount" class="document-save">
        <span data-part="notes-status" role="status"></span>
        <button data-part="retry-notes-save" class="tool" type="button" hidden>重试保存</button>
      </div>
      <div data-part="reader-toolbar" class="reader-toolbar">
        <footer data-part="reader-tools" class="reader-tools" v-show="!expanded" hidden>
          <div class="reader-tools-start">
            <details class="reader-help">
              <summary class="tool icon-only" title="隐私说明" aria-label="隐私说明"><svg class="icon"><use href="#i-lock"/></svg></summary>
              <div class="reader-help-panel">
                <p>对话与截图保存在本机。向量检索会把查询和待索引文字发送至硅基流动。提问时会向 DeepSeek 发送问题、近期对话、相关资料片段和最近的框选截图。翻译时发送选中的文字。</p>
              </div>
            </details>
          </div>
          <nav v-show="!continuous" data-part="reader-pagination" class="reader-pagination" aria-label="文档翻页">
            <form data-part="page-form" class="tool-group page-group">
              <button type="button" data-part="prev-page" class="tool icon-only" aria-label="上一页" :aria-keyshortcuts="shortcuts.previous.join(' ')" :title="['上一页', shortcutLabel('previous')].join(' ')"><svg class="icon"><use href="#i-left"/></svg></button>
              <input data-part="page-number" aria-label="当前页，回车跳转" type="number" min="1" value="1"><span class="page-total">/ <span data-part="page-total">1</span></span>
              <button type="button" data-part="next-page" class="tool icon-only" aria-label="下一页" :aria-keyshortcuts="shortcuts.next.join(' ')" :title="['下一页', shortcutLabel('next')].join(' ')"><svg class="icon"><use href="#i-right"/></svg></button>
            </form>
          </nav>
          <div class="tool-group zoom-group" aria-label="缩放">
            <button data-part="zoom-out" class="tool icon-only" aria-label="缩小" title="缩小"><svg class="icon"><use href="#i-minus"/></svg></button>
            <output data-part="zoom-level">100%</output>
            <button data-part="zoom-in" class="tool icon-only" aria-label="放大" title="放大"><svg class="icon"><use href="#i-plus"/></svg></button>
            <button data-part="zoom-fit" class="tool icon-only" aria-label="适应宽度" title="适应宽度"><svg class="icon"><use href="#i-fit"/></svg></button>
          </div>
        </footer>
      </div>
    </div>
    <Teleport to="body">
      <div ref="floating"><AnnotationDialog/><NoteBoxDialog ref="noteBox"/></div>
    </Teleport>
  </article>
</template>
