<script setup>
import { onMounted, onBeforeUnmount, ref } from "vue";
import { isPdfFile } from "../pdf/formats.mjs";
import { librarySource } from "../pdf/library.mjs";
import { loadPdf } from "../pdf/reader.mjs";

const props = defineProps({ entry: Object });
defineEmits(["open"]);
const content = ref(null);
const status = ref("正在加载预览…");
const pages = ref(0);
const controller = new AbortController();
const { signal } = controller;
let task;
let render;
let native;

onBeforeUnmount(() => {
  controller.abort();
  render?.cancel();
  task?.destroy().catch(() => {});
  native?.destroy();
});

onMounted(async () => {
  try {
    const file = await librarySource(props.entry, signal);
    signal.throwIfAborted();
    if (isPdfFile(file)) {
      const bytes = await file.arrayBuffer();
      signal.throwIfAborted();
      task = loadPdf(bytes);
      const pdf = await task.promise;
      const page = await pdf.getPage(1);
      signal.throwIfAborted();
      pages.value = pdf.numPages;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(960 / size.width, 1600 / size.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      render = page.render({ canvas, viewport });
      await render.promise;
      signal.throwIfAborted();
      content.value.append(canvas);
    } else {
      const { openNative } = await import("../pdf/native.mjs");
      signal.throwIfAborted();
      native = await openNative(file);
      if (signal.aborted) return native.destroy();
      content.value.append(native.element);
    }
    status.value = "";
  } catch {
    if (!signal.aborted) status.value = "无法预览，请尝试打开文件。";
  }
});
</script>

<template>
  <aside aria-label="文件预览">
    <header>
      <strong :title="entry.copyName">{{ entry.copyName }}</strong>
      <small v-if="pages">第 1 / {{ pages }} 页</small>
      <button class="button primary" @click="$emit('open')">打开文件</button>
    </header>
    <p v-if="status" role="status">{{ status }}</p>
    <div ref="content" class="preview-content"></div>
  </aside>
</template>

<style scoped>
aside { display: flex; flex-direction: column; min-height: 0; min-width: 0; margin: 10px 0 0 12px; border-radius: 10px; background: var(--soft); padding: 8px; }
header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
small { white-space: nowrap; color: var(--muted); }
.button { min-height: 32px; }
.preview-content { overflow: auto; border-radius: 5px; }
.preview-content :deep(canvas) { display: block; width: 100%; background: white; }
.preview-content :deep(.native-document) { width: 100%; max-width: 100%; min-height: 0; margin: auto; font-size: 14px; }
.preview-content :deep(.native-document:not(.native-image)) { padding: 12px; }
@media (max-width: 820px) {
  aside { margin-left: 0; }
}
</style>
