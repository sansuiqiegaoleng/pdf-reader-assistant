<script setup>
import { onMounted, onUnmounted, reactive, ref, nextTick } from "vue";
import AppIcons from "./components/AppIcons.vue";
import PdfReaderPane from "./components/PdfReaderPane.vue";
import ChatPanel from "./components/ChatPanel.vue";
import NotesPanel from "./components/NotesPanel.vue";
import AnnotationDialog from "./components/AnnotationDialog.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import { PdfReader } from "./pdf/reader.mjs";
import { PdfNotes } from "./pdf/notes.mjs";
import { librarySource } from "./pdf/library.mjs";
import { initializeLayout } from "./layout.mjs";
import { useReaderChat } from "./useReaderChat.mjs";
import { readAnswer } from "./read-answer.mjs";

const view = ref("reader");
const panel = ref("chat");
const chat = ref(null);
const settings = ref(null);
const translation = ref(null);
const readerExpanded = ref(false);
let translationRequest;
let reader;
let notes;
let openRequest = 0;

function selectView(value) {
  view.value = value;
  if (value !== "reader") panel.value = value;
}

function collapseReader(event) {
  if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing &&
      readerExpanded.value && !document.querySelector("dialog[open]")) {
    readerExpanded.value = false;
  }
}

const {
  key, globalPrompt, serverKey, hasKey, thread, question, messages, busy, error, status,
  saveSettings, reset, selectRegion, send, stop,
} = useReaderChat({
  showChat: () => selectView("chat"),
  focus: () => chat.value?.focus(),
  scroll: (force) => chat.value?.scrollDown(force),
  configureKey: () => openSettings(true),
});

function openSettings(focusKey = false) {
  settings.value.open(key.value, globalPrompt.value, focusKey);
}

function applySettings(preferences) {
  saveSettings(preferences);
  if (translation.value?.configure && hasKey.value) {
    void translateSelection(translation.value.source, true);
  }
}

async function translateSelection(text, retry = false) {
  if (text && !retry && text === translation.value?.source) return;
  translationRequest?.abort();
  translationRequest = undefined;
  translation.value = null;
  if (!text) return;

  const result = reactive({ source: text, text: "", error: "", loading: true, configure: false, canRetry: false });
  translation.value = result;
  if (text.length > 6000) {
    result.error = "选中的文字超过 6000 字，请分段选择。";
    result.loading = false;
    return;
  }

  const controller = new AbortController();
  translationRequest = controller;
  try {
    const headers = { "Content-Type": "application/json" };
    if (key.value) headers.Authorization = "Bearer " + key.value;
    const response = await fetch("/api/translate", {
      method: "POST", headers, signal: controller.signal, body: JSON.stringify({ text }),
    });
    result.configure = response.status === 401;
    let lastUpdate = -Infinity;
    const answer = await readAnswer(response, (content) => {
      const now = performance.now();
      if (now - lastUpdate >= 75) {
        result.text = content;
        lastUpdate = now;
      }
    });
    result.text = answer.output;
    if (answer.incomplete) {
      result.error = "译文未完整返回，可以重试或缩短选区。";
      result.canRetry = true;
    }
  } catch (exception) {
    if (controller.signal.aborted) return;
    result.error = exception.message || "翻译失败，请重试。";
    result.canRetry = !result.configure;
  } finally {
    result.loading = false;
    if (translationRequest === controller) translationRequest = undefined;
  }
}

function removeSelection() {
  if (!thread.value || thread.value.history.length || busy.value) return;
  reader.clearSelection();
  reset();
  selectView("reader");
  panel.value = "chat";
  void nextTick(() => reader.surface.focus({ preventScroll: true }));
}

function goToSelection(page) {
  selectView("reader");
  reader.setMode("browse");
  void nextTick(() => reader.goTo(page, true));
}

function openFile(file) {
  if (file) {
    openRequest++;
    void reader.open(file);
  }
}

async function openStored(entry) {
  const request = ++openRequest;
  reader.notice("正在读取项目资料…");
  try {
    const file = await librarySource(entry);
    if (request === openRequest) await reader.open(file, entry.id);
  } catch {
    if (request === openRequest) reader.notice("无法读取这份 PDF，请重试。", 4500);
  }
}

onMounted(() => {
  initializeLayout();
  reader = new PdfReader({
    onSelection: selectRegion,
    onCancelSelection: removeSelection,
    onTextSelection: translateSelection,
    onAnnotation: (geometry) => notes.create(geometry),
    startAnnotation: (tool) => notes.activate(tool),
    stopAnnotation: () => notes.exitMode(),
    onPage: () => notes.paintPage(),
    beforeClose: () => notes.beforeClose(),
    onOpen: (file, pdf, fingerprint, storedId) => {
      reset();
      selectView("reader");
      panel.value = "chat";
      notes.open(file, pdf, fingerprint, storedId);
    },
  });
  notes = new PdfNotes({
    reader,
    startAnnotating: () => {
      selectView("reader");
      if (!readerExpanded.value) panel.value = "notes";
    },
    showReader: () => {
      if (view.value === "reader") return;
      selectView("reader");
      return nextTick();
    },
  });
  document.addEventListener("keydown", collapseReader);

  let fileDrags = 0;
  window.addEventListener("dragenter", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    fileDrags++;
    document.body.classList.add("drag-over");
  });
  window.addEventListener("dragover", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", () => {
    fileDrags = Math.max(0, fileDrags - 1);
    if (!fileDrags) document.body.classList.remove("drag-over");
  });
  window.addEventListener("drop", (event) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    fileDrags = 0;
    document.body.classList.remove("drag-over");
    openFile(event.dataTransfer.files[0]);
  });
});
onUnmounted(() => document.removeEventListener("keydown", collapseReader));
</script>

<template>
  <AppIcons/>
  <header class="app-header">
    <div class="brand">
      <span class="brand-mark"><svg class="icon"><use href="#i-book"/></svg></span>
      <h1>PDF 阅读助手</h1>
    </div>
    <button id="settings-button" class="button settings-button" :title="hasKey ? '设置 · 已配置 DeepSeek API' : '设置 · 尚未配置 DeepSeek API'" @click="openSettings()">
      <svg class="icon"><use href="#i-settings"/></svg><span>设置</span>
      <span id="key-status" class="key-status" :data-ready="hasKey" :aria-label="hasKey ? '已设置密钥' : '尚未配置'"></span>
    </button>
  </header>

  <div class="mobile-tabs" aria-label="工作区视图">
    <button id="show-reader" :aria-pressed="view === 'reader'" @click="selectView('reader')"><svg class="icon"><use href="#i-file"/></svg>文档</button>
    <button id="show-chat" :aria-pressed="view === 'chat'" @click="selectView('chat')"><svg class="icon"><use href="#i-spark"/></svg>问答</button>
    <button id="show-notes" :aria-pressed="view === 'notes'" hidden @click="selectView('notes')"><svg class="icon"><use href="#i-note"/></svg>批注</button>
  </div>

  <main class="workspace" :data-view="view">
    <PdfReaderPane :translation="translation" :expanded="readerExpanded" @toggle-expanded="readerExpanded = !readerExpanded"
      @open="openFile" @open-stored="openStored"
      @dismiss-translation="reader.clearTextSelection()" @configure-translation="openSettings(true)"
      @retry-translation="translateSelection(translation.source, true)"/>
    <div id="width-grip" class="layout-grip width-grip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整 PDF 和互动栏宽度" aria-controls="reader-pane interaction-pane" title="左右拖动调整两栏宽度，双击恢复"></div>

    <aside id="interaction-pane" class="chat" aria-label="阅读侧栏">
      <div id="sidebar-switcher" class="sidebar-switcher" aria-label="阅读侧栏视图" hidden>
        <button id="sidebar-chat" class="tool mode" :aria-pressed="panel === 'chat'" @click="panel = 'chat'"><svg class="icon"><use href="#i-spark"/></svg>阅读问答</button>
        <button id="sidebar-notes" class="tool mode" :aria-pressed="panel === 'notes'" @click="panel = 'notes'"><svg class="icon"><use href="#i-note"/></svg>批注<span id="annotation-count" class="annotation-count" hidden></span></button>
      </div>
      <ChatPanel ref="chat" v-show="panel === 'chat'" v-model="question" :visible="panel === 'chat'"
        :thread="thread" :busy="busy" :messages="messages" :error="error" :status="status"
        @submit="send" @stop="stop" @remove="removeSelection" @jump="goToSelection"/>
      <NotesPanel v-show="panel === 'notes'"/>
      <div id="interaction-height-grip" class="layout-grip height-grip" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="调整互动栏高度" aria-controls="interaction-pane" title="上下拖动调整互动栏高度，双击恢复"></div>
    </aside>
  </main>

  <AnnotationDialog/>
  <SettingsDialog ref="settings" :server-key="serverKey" @save="applySettings"/>
</template>
