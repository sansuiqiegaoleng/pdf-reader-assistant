<script setup>
import { onMounted, onUnmounted, ref } from "vue";

defineProps({ expanded: Boolean, empty: Boolean, notice: String });
const emit = defineEmits(["open", "open-stored", "toggle-expanded"]);
const fileInput = ref(null);
const libraryDialog = ref(null);
const documents = ref([]);
const libraryStatus = ref("");
const dragging = ref(false);
const events = new AbortController();

function openFiles(fileList) {
  const files = Array.from(fileList);
  if (files.length) emit("open", files);
}

function fileSelected(event) {
  openFiles(event.target.files);
  event.target.value = "";
}

async function showLibrary() {
  documents.value = [];
  libraryStatus.value = "正在读取资料…";
  libraryDialog.value.showModal();
  try {
    const response = await fetch("/api/library", { signal: events.signal });
    if (!response.ok) throw new Error();
    documents.value = await response.json();
    libraryStatus.value = documents.value.length ? "" : "还没有保存的 PDF。";
  } catch {
    libraryStatus.value = "无法读取项目资料，请重试。";
  }
}

function openStored(entry) {
  libraryDialog.value.close();
  emit("open-stored", entry);
}

onMounted(() => {
  const { signal } = events;
  let fileDrags = 0;
  const includesFiles = (event) => event.dataTransfer.types.includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (!includesFiles(event)) return;
    event.preventDefault();
    fileDrags++;
    dragging.value = true;
  }, { signal });
  window.addEventListener("dragover", (event) => {
    if (!includesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, { signal });
  window.addEventListener("dragleave", () => {
    fileDrags = Math.max(0, fileDrags - 1);
    dragging.value = fileDrags > 0;
  }, { signal });
  window.addEventListener("drop", (event) => {
    if (!includesFiles(event)) return;
    event.preventDefault();
    fileDrags = 0;
    dragging.value = false;
    openFiles(event.dataTransfer.files);
  }, { signal });
});

onUnmounted(() => events.abort());

function pickPdf() {
  fileInput.value.click();
}
</script>

<template>
  <section id="reader-pane" class="reader" :class="{ 'reader-expanded': expanded }" aria-label="PDF 文档">
    <div class="reader-header" :class="{ 'reader-header-compact': expanded }">
      <div class="file-info">
        <span v-show="!expanded" class="file-icon"><svg class="icon"><use href="#i-file"/></svg></span>
        <span class="reader-heading">PDF 文档</span>
      </div>
      <div class="reader-file-actions">
        <button id="open-library" class="button" type="button" @click="showLibrary">资料</button>
        <button id="open-file" class="button open-file" type="button" @click="pickPdf">
          <svg class="icon"><use href="#i-folder"/></svg>打开 PDF
        </button>
      </div>
      <button id="toggle-reader-fullscreen" class="tool icon-only reader-fullscreen-button" type="button"
        :title="expanded ? '退出左侧全屏' : '左侧全屏'"
        :aria-label="expanded ? '退出左侧全屏' : '左侧全屏'" :aria-pressed="expanded" @click="emit('toggle-expanded')">
        <svg class="icon"><use :href="expanded ? '#i-fullscreen-exit' : '#i-fullscreen'"/></svg>
      </button>
      <input hidden id="file-input" ref="fileInput" type="file" accept="application/pdf,.pdf" multiple @change="fileSelected">
    </div>
    <p v-if="notice" class="reader-file-notice" role="status">{{ notice }}</p>

    <div v-if="empty" class="reader-surface empty-reader">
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
        <h2>打开 PDF 文档</h2>
        <p>拖入或选择一份或多份 PDF，并排阅读。</p>
        <button id="upload-button" @click="pickPdf" class="button primary"><svg class="icon"><use href="#i-upload"/></svg>选择 PDF 文件</button>
        <button @click="showLibrary" class="button" type="button">打开资料</button>
      </div>
    </div>
    <div v-else class="reader-documents" role="group" aria-label="已打开的 PDF">
      <slot/>
    </div>

    <Teleport to="body">
      <div v-if="dragging" class="drop-overlay" aria-hidden="true"><svg class="icon"><use href="#i-upload"/></svg>松开以打开 PDF</div>
    </Teleport>
    <div id="reader-height-grip" class="layout-grip height-grip" :hidden="expanded" role="separator" tabindex="0"
      aria-orientation="horizontal" aria-label="调整 PDF 区域高度" aria-controls="reader-pane" title="上下拖动调整 PDF 区域高度，双击恢复"></div>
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
