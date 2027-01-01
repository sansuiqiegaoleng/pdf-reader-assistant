<script setup>
import { matches } from "./shortcuts.mjs";
import { computed, onMounted, onUnmounted, reactive, ref, nextTick } from "vue";
import AppIcons from "./components/AppIcons.vue";
import PdfDocumentColumns from "./components/PdfDocumentColumns.vue";
import PdfReaderPane from "./components/PdfReaderPane.vue";
import PdfWorkspace from "./components/PdfWorkspace.vue";
import ChatPanel from "./components/ChatPanel.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import { isSupportedFile } from "./pdf/formats.mjs";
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
const documents = ref([]);
const activeId = ref(null);
const activeDocument = computed(() => documents.value.find((item) => item.id === activeId.value));
const fileNotice = ref("");
const panes = new Map();
let nextDocumentId = 0;

function selectView(value) {
  view.value = value;
  if (value !== "reader") panel.value = value;
}

function collapseReader(event) {
  if (matches("cancel", event) && !event.defaultPrevented && !event.isComposing &&
      readerExpanded.value && !document.querySelector("dialog[open]")) {
    readerExpanded.value = false;
  }
}

const {
  key, globalPrompt, serverKey, hasKey, thread, question, messages, busy, error, status,
  saveSettings, reset, openChat, closeChat, folders, manage, refreshFolders, selectRegion, removeDraft, send, stop,
} = useReaderChat({
  showChat: () => {
    readerExpanded.value = false;
    selectView("chat");
  },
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

function activateDocument(id) {
  if (activeId.value === id) return;
  panes.get(activeId.value)?.notes.deactivate();
  void translateSelection("");
  activeId.value = id;
  openChat(activeDocument.value?.libraryId, activeDocument.value?.name);
  panel.value = "chat";
}

function revealDocument(id) {
  void nextTick(() => panes.get(id)?.reader.root.scrollIntoView({ block: "nearest", inline: "nearest" }));
}

function openDocuments(sources) {
  const added = sources.map(({ file, entry }) => ({
    id: ++nextDocumentId, file, entry, name: file?.name ?? entry.name,
    pageCount: 0, annotationCount: 0, closing: false,
  }));
  documents.value.push(...added);
  activateDocument(added[0].id);
  selectView("reader");
  revealDocument(added[0].id);
}

function openFiles(files) {
  const accepted = files.filter(isSupportedFile);
  fileNotice.value = accepted.length === files.length ? "" : accepted.length ? "已跳过不支持的文件。" : "请选择 PDF、Markdown、Word、TXT 或图片文件。";
  if (accepted.length) openDocuments(accepted.map((file) => ({ file })));
}

function isLibraryOpen(id) {
  return documents.value.some(item => item.entry?.id === id || panes.get(item.id)?.notes.current?.id === id);
}

function openStored(entry) {
  fileNotice.value = "";
  const opened = documents.value.find((item) => item.entry?.id === entry.id && !item.closing && item.pageCount);
  if (opened) {
    activateDocument(opened.id);
    selectView("reader");
    revealDocument(opened.id);
  } else {
    openDocuments([{ entry }]);
  }
}

async function closeDocument(item) {
  if (item.closing) return;
  item.closing = true;
  if (!(await panes.get(item.id)?.prepareClose())) {
    item.closing = false;
    activateDocument(item.id);
    if (item.pageCount) panel.value = "notes";
    return;
  }
  if (item.libraryId && !documents.value.some(other => other !== item && other.libraryId === item.libraryId)
      && closeChat(item.libraryId) === false) {
    item.closing = false;
    activateDocument(item.id);
    panel.value = "chat";
    return;
  }
  const index = documents.value.indexOf(item);
  documents.value.splice(index, 1);
  panes.delete(item.id);
  if (activeId.value === item.id) {
    const neighbor = documents.value[index] ?? documents.value[index - 1];
    activateDocument(neighbor?.id ?? null);
    if (neighbor) {
      revealDocument(neighbor.id);
      void nextTick(() => panes.get(neighbor.id)?.reader.surface.focus({ preventScroll: true }));
    }
  }
  if (!documents.value.length) {
    selectView("reader");
    panel.value = "chat";
    void nextTick(() => document.getElementById("open-library")?.focus());
  }
}

function registerFile(item, id) {
  if (item.libraryId === id) return;
  item.libraryId = id;
  if (activeId.value === item.id) {
    openChat(id, item.name);
    if (item.pendingRegion) selectRegion(...item.pendingRegion);
  }
  item.pendingRegion = null;
}

function selectDocumentRegion(item, rectangle, capture) {
  activateDocument(item.id);
  if (item.libraryId) selectRegion(rectangle, capture);
  else item.pendingRegion = [rectangle, capture];
}

function removeSelection() {
  const id = activeId.value;
  if (!thread.value?.draft) return;
  removeDraft();
  panes.get(id)?.reader.clearSelection();
  selectView("reader");
  revealDocument(id);
}

function goToSelection(page) {
  const id = activeId.value;
  const reader = panes.get(id)?.reader;
  if (!reader) return;
  activateDocument(id);
  selectView("reader");
  revealDocument(id);
  reader.setMode("browse");
  void nextTick(() => reader.goTo(page, true));
}

function showDocument(id) {
  activateDocument(id);
  selectView("reader");
  revealDocument(id);
}

function startAnnotating(id) {
  showDocument(id);
  if (!readerExpanded.value) panel.value = "notes";
}

onMounted(() => {
  initializeLayout();
  window.addEventListener("keydown", collapseReader);
});
onUnmounted(() => {
  window.removeEventListener("keydown", collapseReader);
  translationRequest?.abort();
  reset();
});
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
    <button id="show-notes" :aria-pressed="view === 'notes'" :hidden="!activeDocument?.pageCount" @click="selectView('notes')"><svg class="icon"><use href="#i-note"/></svg>批注</button>
  </div>

  <main class="workspace" :data-view="view">
    <PdfWorkspace :is-library-open="isLibraryOpen" :empty="!documents.length" :notice="fileNotice" :expanded="readerExpanded"
      @open="openFiles" @open-stored="openStored" @toggle-expanded="readerExpanded = !readerExpanded">
      <PdfDocumentColumns :documents="documents" v-slot="{ item }">
        <PdfReaderPane :document="item" :active="item.id === activeId"
          :translation="item.id === activeId ? translation : null" :expanded="readerExpanded"
          @register="panes.set(item.id, $event)" @activate="activateDocument(item.id)" @close="closeDocument(item)"
          @registered-file="registerFile(item, $event)" @loaded="item.pageCount = $event" @annotation-count="item.annotationCount = $event"
          @start-annotating="startAnnotating(item.id)" @show-reader="showDocument(item.id)"
          @selection="(rectangle, capture) => selectDocumentRegion(item, rectangle, capture)"
          @cancel-selection="item.id === activeId && removeSelection()"
          @text-selection="item.id === activeId && translateSelection($event)"
          @configure-translation="openSettings(true)" @retry-translation="translateSelection(translation.source, true)"/>
      </PdfDocumentColumns>
    </PdfWorkspace>
    <div id="width-grip" class="layout-grip width-grip" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整文档和互动栏宽度" aria-controls="reader-pane interaction-pane" title="左右拖动调整两栏宽度，双击恢复"></div>

    <aside id="interaction-pane" class="chat" aria-label="阅读侧栏">
      <div id="sidebar-switcher" class="sidebar-switcher" aria-label="阅读侧栏视图" :hidden="!activeDocument?.pageCount">
        <button id="sidebar-chat" class="tool mode" :aria-pressed="panel === 'chat'" @click="panel = 'chat'"><svg class="icon"><use href="#i-spark"/></svg>阅读问答</button>
        <button id="sidebar-notes" class="tool mode" :aria-pressed="panel === 'notes'" @click="panel = 'notes'"><svg class="icon"><use href="#i-note"/></svg>批注<span v-if="activeDocument?.annotationCount" class="annotation-count">{{ activeDocument.annotationCount }}</span></button>
      </div>
      <ChatPanel ref="chat" v-show="panel === 'chat' || !activeDocument?.pageCount" v-model="question" :visible="panel === 'chat' || !activeDocument?.pageCount"
        :thread="thread" :folders="folders" @manage="manage" @refresh-folders="refreshFolders" :busy="busy" :messages="messages" :error="error" :status="status"
        @submit="send" @stop="stop" @remove="removeSelection" @jump="goToSelection"/>
      <div id="reader-notes-panels" v-show="panel === 'notes' && activeDocument?.pageCount" class="reader-notes-panels"></div>
      <div id="interaction-height-grip" class="layout-grip height-grip" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="调整互动栏高度" aria-controls="interaction-pane" title="上下拖动调整互动栏高度，双击恢复"></div>
    </aside>
  </main>

  <SettingsDialog ref="settings" :server-key="serverKey" @save="applySettings"/>
</template>
