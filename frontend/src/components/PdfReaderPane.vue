<script setup>
import { ref } from "vue";
import AnswerBody from "./AnswerBody.vue";
import { annotationFontSizes } from "../pdf/annotation-text.mjs";

defineProps({ translation: Object, expanded: Boolean });
const emit = defineEmits(["open", "open-stored", "toggle-expanded", "dismiss-translation", "configure-translation", "retry-translation"]);
const presetColors = [
  { name: "红色", value: "#d34a4a" },
  { name: "橙色", value: "#e28130" },
  { name: "绿色", value: "#31925a" },
  { name: "蓝色", value: "#3176cf" },
  { name: "紫色", value: "#8555ba" },
  { name: "黑色", value: "#222222" },
];
const fileInput = ref(null);
const libraryDialog = ref(null);
const documents = ref([]);
const libraryStatus = ref("");

async function showLibrary() {
  documents.value = [];
  libraryStatus.value = "正在读取资料…";
  libraryDialog.value.showModal();
  try {
    const response = await fetch("/api/library");
    if (!response.ok) throw new Error();
    documents.value = await response.json();
    libraryStatus.value = documents.value.length ? "" : "还没有保存的 PDF。";
  } catch {
    libraryStatus.value = "无法读取项目资料，请重试。";
  }
}

function pickPdf() {
  fileInput.value.click();
}

function fileSelected(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (file) emit("open", file);
}

function openStored(entry) {
  libraryDialog.value.close();
  emit("open-stored", entry);
}
</script>

<template>
<section id="reader-pane" class="reader" :class="{ 'reader-expanded': expanded }" aria-label="PDF 文档">
      <div class="reader-header" :class="{ 'reader-header-compact': expanded }">
        <div class="file-info">
          <span v-show="!expanded" class="file-icon"><svg class="icon"><use href="#i-file"/></svg></span>
          <div class="file-label"><span id="file-name">PDF 文档</span><small v-show="!expanded" id="file-detail">尚未打开文件</small></div>
        </div>
        <output id="reader-mode" class="reader-mode" aria-label="当前模式" data-mode="browse">浏览</output>
        <div v-show="!expanded" class="reader-file-actions">
          <button id="open-library" @click="showLibrary" class="button" type="button">资料</button>
          <button id="open-file" @click="pickPdf" class="button open-file" type="button"><svg class="icon"><use href="#i-folder"/></svg>打开 PDF</button>
        </div>
        <button id="toggle-reader-fullscreen" type="button" class="tool icon-only reader-fullscreen-button"
          :title="expanded ? '退出左侧全屏' : '左侧全屏'"
          :aria-label="expanded ? '退出左侧全屏' : '左侧全屏'" @click="emit('toggle-expanded')">
          <svg class="icon"><use :href="expanded ? '#i-fullscreen-exit' : '#i-fullscreen'"/></svg>
        </button>
        <input hidden id="file-input" ref="fileInput" @change="fileSelected" type="file" accept="application/pdf,.pdf">
      </div>

      <div id="annotation-tools" class="annotation-tools" aria-label="批注工具" hidden>
        <div id="annotation-palette" class="annotation-color" role="group" aria-label="批注颜色">
          <span>颜色</span>
          <button id="default-annotation-color" type="button" class="color-swatch" data-color=""
            title="默认颜色" aria-label="默认颜色" aria-pressed="true"></button>
          <button v-for="preset in presetColors" :key="preset.value" type="button" class="color-swatch"
            :data-color="preset.value" :style="{ '--swatch-color': preset.value }"
            :title="preset.name" :aria-label="preset.name" aria-pressed="false"></button>
          <input id="annotation-color" type="color" title="自定义颜色" aria-label="自定义颜色">
        </div>
        <label id="annotation-size" class="annotation-size" hidden>
          字号
          <select id="annotation-font-size" aria-label="批注字号">
            <option v-for="size in annotationFontSizes" :key="size" :value="size">{{ size }} 磅</option>
          </select>
        </label>
        <span id="annotation-hint"></span>
        <button id="undo-note" class="tool undo-note" type="button" title="撤销上一步批注" disabled><svg class="icon"><use href="#i-undo"/></svg>撤销</button>
      </div>

      <div class="reader-content">
        <div id="reader-surface" class="reader-surface" tabindex="-1">
          <div id="empty-reader" class="empty-reader">
            <div class="upload-card">
              <div class="paper-art" aria-hidden="true">
                <div class="paper-orbit"></div><div class="paper paper-back"></div>
                <div class="paper paper-front">
                  <div class="paper-fold"></div>
                  <div class="paper-stroke stroke-title"></div><div class="paper-stroke stroke-one"></div><div class="paper-stroke stroke-two"></div>
                  <div class="paper-chart"><i></i><i></i><i></i><i></i></div>
                  <div class="paper-stroke stroke-three"></div><div class="paper-stroke stroke-four"></div>
                  <div class="paper-crop"><i></i><i></i><i></i><i></i></div>
                </div>
                <div class="paper-badge"><svg class="icon"><use href="#i-spark"/></svg></div>
                <div class="paper-dot"></div>
              </div>
              <h2>打开一份 PDF</h2>
              <p>把文件拖到这里，或从本机选择。</p>
              <button id="upload-button" @click="pickPdf" class="button primary"><svg class="icon"><use href="#i-upload"/></svg>选择 PDF 文件</button>
              <button @click="showLibrary" class="button" type="button">打开资料</button>
            </div>
          </div>
          <div id="page-stage" class="page-stage" hidden>
            <div class="page-sheet">
              <div id="page-frame" class="page-frame" hidden>
                <canvas id="page-canvas" aria-label="PDF 页面"></canvas>
                <div id="selection-layer" class="selection-layer" data-mode="browse">
                  <div id="pdf-text-layer" class="textLayer"></div>
                  <div id="selection-box" class="selection-box" hidden aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                </div>
                <div id="annotation-layer" class="annotation-layer" data-mode="browse" aria-label="本页批注"></div>
                <textarea id="inline-text-editor" class="inline-text-editor" aria-label="页面文字批注" placeholder="输入文字" rows="1" maxlength="600" spellcheck="false" hidden></textarea>
              </div>
              <div id="page-resize" class="page-resize" role="slider" tabindex="0" aria-label="PDF 页面缩放" aria-controls="page-frame"
                title="拖动缩放 PDF，双击适应宽度"></div>
            </div>
          </div>
          <div id="reader-notice" class="reader-notice" role="status" hidden></div>
          <div class="drop-overlay" aria-hidden="true"><svg class="icon"><use href="#i-upload"/></svg>松开以打开 PDF</div>
        </div>
        <section v-if="translation" class="translation-card" aria-labelledby="translation-heading" lang="zh-CN">
          <header>
            <h2 id="translation-heading">中文翻译</h2>
            <button type="button" class="tool icon-only" aria-label="关闭翻译" @click="emit('dismiss-translation')">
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

      <div id="reader-toolbar" class="reader-toolbar">
        <footer id="reader-tools" class="reader-tools" v-show="!expanded" hidden>
          <div class="reader-tools-start">
            <span class="reader-shortcuts"><kbd>Ctrl</kbd> 拖框提问 <span aria-hidden="true">·</span> <kbd>Ctrl+M</kbd> 高亮 <span aria-hidden="true">·</span> <kbd>Ctrl+N</kbd> 文字</span>
            <details class="reader-help">
              <summary class="tool icon-only" title="快捷键与隐私说明" aria-label="快捷键与隐私说明"><svg class="icon"><use href="#i-lock"/></svg></summary>
              <div class="reader-help-panel">
                <p class="reader-help-shortcuts">Ctrl 拖框提问 · Ctrl+M 高亮 · Ctrl+N 文字</p>
                <p>PDF 保留在本机，提交的框选问答和选中的外文会发送至 DeepSeek。</p>
              </div>
            </details>
          </div>
          <nav id="reader-pagination" class="reader-pagination" aria-label="PDF 翻页">
            <form id="page-form" class="tool-group page-group">
              <button type="button" id="prev-page" class="tool icon-only" aria-label="上一页" aria-keyshortcuts="ArrowUp ArrowLeft" title="上一页（↑ 或 ←）"><svg class="icon"><use href="#i-left"/></svg></button>
              <input id="page-number" aria-label="当前页，回车跳转" type="number" min="1" value="1"><span class="page-total">/ <span id="page-total">1</span></span>
              <button type="button" id="next-page" class="tool icon-only" aria-label="下一页" aria-keyshortcuts="ArrowDown ArrowRight" title="下一页（↓ 或 →）"><svg class="icon"><use href="#i-right"/></svg></button>
            </form>
          </nav>
          <div class="tool-group zoom-group" aria-label="缩放">
            <button id="zoom-out" class="tool icon-only" aria-label="缩小" title="缩小"><svg class="icon"><use href="#i-minus"/></svg></button>
            <output id="zoom-level">100%</output>
            <button id="zoom-in" class="tool icon-only" aria-label="放大" title="放大"><svg class="icon"><use href="#i-plus"/></svg></button>
            <button id="zoom-fit" class="tool icon-only" aria-label="适应宽度" title="适应宽度"><svg class="icon"><use href="#i-fit"/></svg></button>
          </div>
        </footer>
      </div>
      <div id="reader-height-grip" class="layout-grip height-grip" :hidden="expanded" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="调整 PDF 区域高度" aria-controls="reader-pane" title="上下拖动调整 PDF 区域高度，双击恢复"></div>
      <dialog ref="libraryDialog" class="settings-dialog library-dialog" aria-labelledby="library-title">
        <header class="dialog-head">
          <h2 id="library-title">项目资料</h2>
          <button class="tool icon-only" type="button" aria-label="关闭资料" @click="libraryDialog.close()"><svg class="icon"><use href="#i-close"/></svg></button>
        </header>
        <p v-if="libraryStatus" role="status">{{ libraryStatus }}</p>
        <ul v-if="documents.length" class="library-list">
          <li v-for="entry in documents" :key="entry.id">
            <button type="button" class="tool" @click="openStored(entry)">{{ entry.copyName }}</button>
          </li>
        </ul>
      </dialog>
    </section>
</template>
