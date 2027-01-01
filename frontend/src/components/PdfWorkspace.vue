<script setup>
import { onMounted, onUnmounted, ref } from "vue";

import LibraryDialog from "./LibraryDialog.vue";

defineProps({ isLibraryOpen: Function, expanded: Boolean, empty: Boolean, notice: String });
const emit = defineEmits(["open", "open-stored", "toggle-expanded"]);
const libraryDialog = ref(null);
const dragging = ref(false);
const overLibrary = ref(false);
const events = new AbortController();

onMounted(() => {
  const options = { signal: events.signal, capture: true };
  let fileDrags = 0;
  const includesFiles = event => event.dataTransfer?.types.includes("Files");
  const targetsLibrary = event => !!event.target.closest?.("[data-import-files]");
  const targetFolder = event => event.target.closest?.("[data-library-folder]")?.dataset.libraryFolder;

  // Accept OS drops before a nested button, preview or other handler can consume them.
  // Internal document moves carry a custom type and stay with the folder buttons.
  function acceptFiles(event) {
    if (!includesFiles(event)) return;
    event.preventDefault();
    if (event.type === "dragenter") fileDrags++;
    dragging.value = true;
    event.dataTransfer.dropEffect = "copy";
    overLibrary.value = targetsLibrary(event);
    libraryDialog.value.dragOverFiles(event.dataTransfer, targetFolder(event));
  }
  window.addEventListener("dragenter", acceptFiles, options);
  window.addEventListener("dragover", acceptFiles, options);
  window.addEventListener("dragleave", () => {
    fileDrags = Math.max(0, fileDrags - 1);
    dragging.value = fileDrags > 0;
    if (!dragging.value) overLibrary.value = false;
  }, options);
  window.addEventListener("drop", event => {
    if (!event.dataTransfer || (!includesFiles(event) && !event.dataTransfer.files.length && !dragging.value)) return;
    event.preventDefault();
    fileDrags = 0;
    dragging.value = false;
    overLibrary.value = false;
    if (libraryDialog.value.dropFiles(event.dataTransfer, targetFolder(event))) return;
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    if (targetsLibrary(event)) void libraryDialog.value.show(files);
    else emit("open", files);
  }, options);
});

onUnmounted(() => events.abort());
</script>

<template>
  <section id="reader-pane" class="reader" :class="{ 'reader-expanded': expanded }" aria-label="文档">
    <div class="reader-header" :class="{ 'reader-header-compact': expanded }">
      <div class="file-info">
        <span v-show="!expanded" class="file-icon"><svg class="icon"><use href="#i-file"/></svg></span>
        <span class="reader-heading">文档</span>
      </div>
      <div class="reader-file-actions">
        <button id="open-library" class="button" type="button" data-import-files @click="libraryDialog.show()">
          <svg class="icon"><use href="#i-folder"/></svg>资料
        </button>
      </div>
      <button id="toggle-reader-fullscreen" class="tool icon-only reader-fullscreen-button" type="button"
        :title="expanded ? '退出左侧全屏' : '左侧全屏'"
        :aria-label="expanded ? '退出左侧全屏' : '左侧全屏'" :aria-pressed="expanded" @click="emit('toggle-expanded')">
        <svg class="icon"><use :href="expanded ? '#i-fullscreen-exit' : '#i-fullscreen'"/></svg>
      </button>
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
        <h2>打开文档</h2>
        <p>从资料中导入或打开文件，也可直接拖入多份文档并排阅读。</p>
        <button data-import-files @click="libraryDialog.show()" class="button primary" type="button">
          <svg class="icon"><use href="#i-folder"/></svg>打开资料
        </button>
      </div>
    </div>
    <slot v-else/>

    <Teleport to="body">
      <div v-if="dragging" class="drop-overlay" aria-hidden="true">
        <svg class="icon"><use href="#i-upload"/></svg>
        {{ overLibrary ? "松开以批量导入默认文件夹" : "松开以打开阅读" }}
        <div data-import-files class="import-zone" :class="{ targeted: overLibrary }">拖到这里导入资料</div>
      </div>
    </Teleport>
    <div id="reader-height-grip" class="layout-grip height-grip" :hidden="expanded" role="separator" tabindex="0"
      aria-orientation="horizontal" aria-label="调整文档区域高度" aria-controls="reader-pane" title="上下拖动调整文档区域高度，双击恢复"></div>
    <LibraryDialog :is-library-open="isLibraryOpen" :dragging-files="dragging" ref="libraryDialog" @open="emit('open-stored', $event)"/>
  </section>
</template>

<style scoped>
.import-zone { pointer-events: auto; padding: 24px 40px; border: 2px dashed var(--accent); border-radius: 14px; background: white; }
.import-zone.targeted { color: white; background: var(--accent); }
</style>
