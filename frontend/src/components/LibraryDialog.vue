<script setup>
import { computed, nextTick, onUnmounted, ref } from "vue";
import { fileAccept, isPdfFile, isSupportedFile } from "../pdf/formats.mjs";
import { loadLibrary, organizeLibrary, pdfFingerprint, saveLibraryDocument } from "../pdf/library.mjs";

import LibraryPreview from "./LibraryPreview.vue";

const props = defineProps({ isLibraryOpen: Function, draggingFiles: Boolean });
const emit = defineEmits(["open"]);
const dialog = ref(null);
const fileInput = ref(null);
const dropInput = ref(null);
let pendingDrop;
const importStatus = ref("");
const nameInput = ref(null);
const documents = ref([]);
const names = ref({});
const assignments = ref({});
const active = ref("none");
const selected = ref([]);
const dragged = ref([]);
const dropTarget = ref("");
const incomingCount = ref(0);
const importing = ref(false);
const canDrop = computed(() => ready.value && !editing.value && (!busy.value || importing.value));
const importQueue = [];
const destination = ref("");
const editing = ref("");
const name = ref("");
const busy = ref(false);
const error = ref("");
const ready = ref(false);
let loading;

const counts = computed(() => {
  const totals = {};
  for (const entry of documents.value) {
    const id = assignments.value[entry.id] ?? "none";
    totals[id] = (totals[id] ?? 0) + 1;
  }
  return totals;
});
const folders = computed(() => ({ none: "默认文件夹", ...names.value }));
const visible = computed(() => documents.value.filter(entry =>
  (assignments.value[entry.id] ?? "none") === active.value));

const preview = computed(() => visible.value.find(entry => entry.id === selected.value.at(-1)));
const deleting = computed(() => ["remove", "delete"].includes(editing.value));

function openEntry(entry) {
  dialog.value.close();
  emit("open", entry);
}

function openSelected() {
  dialog.value.close();
  for (const entry of visible.value) {
    if (selected.value.includes(entry.id)) emit("open", entry);
  }
}

function startDrag(event, id) {
  dragged.value = selected.value.includes(id) ? [...selected.value] : [id];
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("application/x-reader-documents", String(dragged.value.length));
}

function endDrag() {
  dragged.value = [];
  dropTarget.value = "";
}

function dragOverFolder(event, id) {
  if (!dragged.value.length || active.value === id) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  dropTarget.value = id;
}

function dropOnFolder(event, id) {
  if (!dragged.value.length || active.value === id) return;
  event.preventDefault();
  selected.value = dragged.value;
  destination.value = id;
  endDrag();
  void save("move");
}

function browse(id) {
  endDrag();
  importStatus.value = "";
  active.value = id;
  selected.value = [];
  destination.value = "";
  editing.value = "";
  error.value = "";
}

async function show(files = []) {
  loading?.abort();
  const controller = loading = new AbortController();
  browse("none");
  ready.value = false;
  dialog.value.showModal();
  try {
    const data = await loadLibrary(controller.signal);
    if (controller.signal.aborted) return;
    documents.value = data.documents;
    names.value = data.names;
    assignments.value = data.assignments;
    ready.value = true;
    if (files.length && dialog.value.open) await importFiles(files);
  } catch {
    if (!controller.signal.aborted) error.value = "无法读取项目资料，请重新打开。";
  }
}

function dragOverFiles(event) {
  const transfer = event.dataTransfer;
  if (!transfer.types.includes("Files")) return;
  if (event.target !== dropInput.value) {
    event.preventDefault();
    transfer.dropEffect = "copy";
  }
  incomingCount.value = Array.from(transfer.items).filter(item => item.kind === "file").length;
  dropTarget.value = event.target.closest("[data-library-folder]")?.dataset.libraryFolder ?? "";
}

function dropFiles(event) {
  const transfer = event.dataTransfer;
  if (!transfer.types.includes("Files") && !transfer.files.length) return;
  const native = event.target === dropInput.value;
  if (!native) event.preventDefault();
  const folder = event.target.closest("[data-library-folder]")?.dataset.libraryFolder ?? active.value;
  dropTarget.value = "";
  if (!canDrop.value) {
    error.value = "本次拖入的文件未导入，请在当前操作完成后重试。";
    return;
  }
  // Snapshot both browser views before the drop event ends. Some Windows
  // providers expose an entry even when getAsFile() returns null.
  const files = Array.from(transfer.files);
  const items = Array.from(transfer.items).filter(item => item.kind === "file");
  incomingCount.value = 0;
  if (pendingDrop) finishDrop();
  pendingDrop = { batch: captureFiles(files, items), folder };
  if (!native) {
    finishDrop();
    return;
  }
  // Native change may provide more files, but some drops never fire it.
  pendingDrop.timer = setTimeout(finishDrop, 100);
}

function captureFiles(files, items = []) {
  // Start reading small batches together while the source is still available.
  // Large files stay disk-backed to bound memory use.
  let remaining = 64 * 1024 * 1024;
  return Array.from({ length: Math.max(files.length, items.length) }, (_, index) => {
    const item = items[index];
    const file = files.length >= items.length ? files[index] : item?.getAsFile();
    let entry;
    try {
      entry = item?.webkitGetAsEntry?.();
    } catch {
      // A file can be readable even if its filesystem entry is unavailable.
    }
    if (file?.size && file.size <= remaining && isSupportedFile(file)) {
      remaining -= file.size;
      const snapshot = file.arrayBuffer().then(bytes => new File([bytes], file.name, {
        type: file.type, lastModified: file.lastModified,
      })).catch(() => null);
      return { file, entry, snapshot };
    }
    return { file, entry };
  });
}

function finishDrop() {
  const nativeFiles = Array.from(dropInput.value?.files ?? []);
  if (dropInput.value) dropInput.value.value = "";
  if (!pendingDrop) return;
  const { batch, folder, timer } = pendingDrop;
  clearTimeout(timer);
  pendingDrop = undefined;
  // Prefer the captured bytes. Only use native files for missing entries or
  // when the native picker received a larger selection than the drop event.
  const files = nativeFiles.length > batch.length ? captureFiles(nativeFiles) : batch.map((source, index) =>
    source.file || !nativeFiles[index] ? source : nativeFiles[index]);
  if (!files.length) {
    error.value = "浏览器未提供文件，请在资源管理器中复制文件，再按 Ctrl+V 粘贴。";
    return;
  }
  void importFiles(files, folder);
}

async function readImport({ file, entry, snapshot }) {
  const captured = snapshot ? await snapshot : file;
  if (captured?.size || !entry?.isFile) return captured ?? file;
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function chooseFiles(event) {
  const files = Array.from(event.target.files);
  event.target.value = "";
  void importFiles(files);
}

function pasteFiles(event) {
  if (!canDrop.value || !event.clipboardData?.files.length) return;
  event.preventDefault();
  void importFiles(Array.from(event.clipboardData.files));
}

async function importFiles(files, folder = active.value) {
  if (!canDrop.value || !files.length) return;
  // Capture the destination at drop time, even while a previous upload is pending.
  for (const source of files) importQueue.push(source instanceof File ? { file: source, folder } : { ...source, folder });
  if (importing.value) return;
  importing.value = true;
  busy.value = true;
  browse(folder);
  const known = new Set(documents.value.map(entry => entry.id));
  const imported = new Set();
  const failed = [];
  let duplicates = 0;
  let processed = 0;
  try {
    let data;
    do {
      while (processed < importQueue.length) {
        const source = importQueue[processed++];
        const label = source.file?.name || source.entry?.name || `第 ${processed} 份文件`;
        importStatus.value = `正在导入 ${processed} / ${importQueue.length} · ${label}`;
        try {
          const file = await readImport(source);
          if (!file) {
            failed.push(label + "（浏览器未提供文件）");
            continue;
          }
          if (!isSupportedFile(file) || !file.size || file.size > 256 * 1024 * 1024) {
            failed.push(label + (!file.size ? "（空文件）" : file.size > 256 * 1024 * 1024 ? "（超过 256 MB）" : "（格式不支持）"));
            continue;
          }
          const fingerprint = isPdfFile(file) ? await pdfFingerprint(await file.arrayBuffer()) : null;
          const entry = await saveLibraryDocument(file, fingerprint, source.folder === "none" ? null : source.folder);
          if (known.has(entry.id) || imported.has(entry.id)) duplicates++;
          imported.add(entry.id);
        } catch (failure) {
          failed.push(label + (failure.status ? `（保存失败 ${failure.status}）` : "（无法读取或上传）"));
        }
      }
      data = await loadLibrary();
    } while (processed < importQueue.length);
    documents.value = data.documents;
    names.value = data.names;
    assignments.value = data.assignments;
    if (!folders.value[active.value]) browse("none");
    selected.value = visible.value.filter(entry => imported.has(entry.id)).map(entry => entry.id);
    const added = processed - failed.length - duplicates;
    importStatus.value = `收到 ${processed} 份文件，已导入 ${added} 份资料。`;
    if (duplicates) importStatus.value += `${duplicates} 份重复资料已保留原分类。`;
    if (failed.length) error.value = `${failed.length} 份导入失败：${failed.join("、")}`;
    void nextTick(() => dialog.value?.querySelector("li button[aria-pressed=true]")?.scrollIntoView({ block: "nearest" }));
  } catch {
    importStatus.value = "";
    error.value = "无法刷新导入结果，请重新打开资料查看。";
  } finally {
    importQueue.length = 0;
    importing.value = false;
    busy.value = false;
  }
}

defineExpose({ show });
onUnmounted(() => {
  loading?.abort();
  clearTimeout(pendingDrop?.timer);
});

async function edit(action) {
  importStatus.value = "";
  editing.value = action;
  error.value = "";
  name.value = action === "rename" ? names.value[active.value] : "";
  await nextTick();
  nameInput.value?.select();
}

async function save(action) {
  if (busy.value) return;
  const change = { action };
  if (action === "rename" || action === "delete") change.folderId = active.value;
  if (action === "rename" || action === "create") change.name = name.value.trim();
  if (action === "move") {
    change.folderId = destination.value === "none" ? null : destination.value;
    change.documentIds = selected.value;
  }
  if (action === "remove") {
    if (selected.value.some(id => props.isLibraryOpen(id))) {
      error.value = "所选资料正在阅读中，请先关闭对应的阅读窗口再删除。";
      return;
    }
    change.documentIds = selected.value;
  }
  busy.value = true;
  error.value = "";
  try {
    const result = await organizeLibrary(change);
    names.value = result.names;
    assignments.value = result.assignments;
    editing.value = "";
    if (action === "remove") {
      documents.value = documents.value.filter(entry => !selected.value.includes(entry.id));
      browse(active.value);
    }
    if (action === "delete") browse("none");
    if (action === "move") browse(destination.value);
    if (action === "create") {
      const created = Object.keys(names.value).find(id => names.value[id] === change.name);
      if (selected.value.length) destination.value = created;
      else browse(created);
    }
  } catch (failure) {
    error.value = ({
      400: "请换一个文件夹名称，不能使用“默认文件夹”。",
      404: "资料或文件夹已变更，请重新打开项目资料。",
      409: "已有同名文件夹，请换一个名称。",
    })[failure.status] ?? "保存失败，请重试。";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <dialog ref="dialog" class="settings-dialog library-dialog" aria-labelledby="library-title"
    @paste="pasteFiles"
    @dragenter.capture="dragOverFiles" @dragover.capture="dragOverFiles" @drop.capture="dropFiles"
    :class="{ importing: draggingFiles && canDrop }"
    @close="browse('none')" @cancel="busy && $event.preventDefault()">
    <header class="dialog-head">
      <h2 id="library-title">项目资料</h2>
      <button class="tool" :disabled="!ready || busy || !!editing" @click="edit('create')">＋ 新建文件夹</button>
      <button class="button primary" :disabled="!ready || busy || !!editing" @click="fileInput.click()">
        <svg class="icon"><use href="#i-upload"/></svg>导入文件
      </button>
      <input hidden ref="fileInput" type="file" multiple :accept="fileAccept" @change="chooseFiles">
      <button class="tool icon-only" aria-label="关闭资料" :disabled="busy" @click="dialog.close()">
        <svg class="icon"><use href="#i-close"/></svg>
      </button>
    </header>
    <p v-if="importStatus" class="import-status" role="status">{{ importStatus }}</p>
    <p v-if="error" role="alert" class="shortcut-error">{{ error }}</p>
    <p v-else-if="!ready" role="status">正在读取资料…</p>
    <fieldset v-if="ready" :disabled="busy">
      <form v-if="editing" @submit.prevent="save(editing)">
        <span v-if="editing === 'delete'">删除“{{ names[active] }}”？其中的资料将移回默认文件夹。</span>
        <span v-else-if="editing === 'remove'">删除{{ selected.length === 1 ? "“" + preview.copyName + "”" : "选中的 " + selected.length + " 份资料" }}？项目副本和批注将移至本地回收目录。</span>
        <input v-else ref="nameInput" v-model="name" aria-label="文件夹名称" placeholder="输入文件夹名称"
          maxlength="64" required @keydown.esc.stop.prevent="edit('')">
        <button type="button" class="tool" @click="edit('')">取消</button>
        <button class="button primary" :disabled="!deleting && !name.trim()">
          {{ deleting ? "确认删除" : "保存" }}
        </button>
      </form>
      <div v-else-if="selected.length" class="move">
        <span>已选 {{ selected.length }} 项</span>
        <button v-if="selected.length > 1" class="tool" @click="openSelected">并排打开</button>
        <select v-model="destination" aria-label="移动到">
          <option disabled value="">移动到…</option>
          <option v-for="(label, id) in folders" :disabled="id === active" :key="id" :value="id">{{ label }}</option>
        </select>
        <button class="button primary" :disabled="!destination" @click="save('move')">移动</button>
        <button class="tool danger" @click="edit('remove')">删除资料</button>
        <button class="tool" @click="browse(active)">取消</button>
      </div>
      <div class="columns" :class="{ previewing: !!preview }" :inert="!!editing">
        <nav aria-label="资料文件夹">
          <button v-for="(label, id) in folders" :key="id" class="tool" :aria-pressed="active === id"
            :data-library-folder="id" :class="{ 'drop-target': dropTarget === id && (draggingFiles || dragged.length) }"
            @dragover="dragOverFolder($event, id)" @dragleave="dropTarget === id && (dropTarget = '')"
            @drop="dropOnFolder($event, id)"
            @click="browse(id)">
            <svg class="icon"><use href="#i-folder"/></svg>
            <span>{{ label }}</span><small>{{ counts[id] || 0 }}</small>
          </button>
        </nav>
        <section>
          <div class="actions">
            <span>{{ folders[active] }}</span>
            <template v-if="names[active]">
              <button class="tool" @click="edit('rename')">重命名</button>
              <button class="tool" @click="edit('delete')">删除文件夹</button>
            </template>
          </div>
          <p v-if="!visible.length">点击“导入文件”或拖入 PDF、Markdown、Word、TXT 或图片，添加到当前文件夹。</p>
          <ul v-else :key="active">
            <li v-for="entry in visible" :key="entry.id" :class="{ dragging: dragged.includes(entry.id) }">
              <input v-model="selected" type="checkbox" :value="entry.id" :aria-label="'选择 ' + entry.copyName">
              <button class="tool" :draggable="!busy" @dragstart="startDrag($event, entry.id)" @dragend="endDrag"
                :aria-pressed="preview?.id === entry.id" @click="selected = [entry.id]"
                @dblclick="openEntry(entry)">
                {{ entry.copyName }}
              </button>
            </li>
          </ul>
        </section>
        <LibraryPreview v-if="preview" :key="preview.id" :entry="preview" @open="openEntry(preview)"/>
        <div v-else class="hint">单击预览，拖入多份文件或按 Ctrl+V 粘贴</div>
        <div v-show="draggingFiles && canDrop" class="drop-hint">
          <svg class="icon"><use href="#i-upload"/></svg>
          <strong>松开导入{{ incomingCount > 1 ? " " + incomingCount + " 份" : "所选" }}文件</strong>
          <span>目标文件夹 · {{ folders[dropTarget || active] }}</span>
          <input ref="dropInput" data-native-drop type="file" multiple tabindex="-1"
            aria-label="拖入多份资料" @change="finishDrop">
        </div>
      </div>
    </fieldset>
  </dialog>
</template>

<style scoped>
.library-dialog { width: min(1050px, calc(100% - 28px)); }
.library-dialog.importing { outline: 2px dashed var(--accent); outline-offset: -6px; }
.columns { position: relative; }
.drop-hint {
  position: absolute; inset: 10px 0 0 calc(20% + 12px); pointer-events: none;
  display: grid; place-content: center; justify-items: center; gap: 10px; padding: 16px;
  background: #f5f2fcf2; border: 2px dashed var(--accent); border-radius: 12px;
  color: var(--accent-strong); font-size: .95rem; overflow-wrap: anywhere; text-align: center;
}
.drop-hint .icon { width: 32px; height: 32px; }
.drop-hint input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; pointer-events: auto; }
.drop-hint input:disabled { pointer-events: none; }
.dialog-head { flex-wrap: wrap; }
.import-status, [role=alert] { overflow-wrap: anywhere; }
.import-status { margin: 8px 0 0; }
h2 { font-size: 1.05rem; margin: 0 auto 0 0; }
fieldset { min-width: 0; margin: 12px 0 0; padding: 0; border: 0; font-size: .85rem; }
.columns { display: grid; grid-template-columns: 20% minmax(0, 1fr) 40%; height: min(61dvh, 620px); border-top: 1px solid var(--line); }
nav, section { padding-top: 10px; min-height: 0; }
nav { overflow: auto; border-right: 1px solid var(--line); padding-right: 10px; }
section { display: flex; flex-direction: column; padding-left: 12px; }
nav button, li button { width: 100%; text-align: left; white-space: normal; overflow-wrap: anywhere; justify-content: flex-start; padding-block: 7px; }
nav button { margin-bottom: 3px; gap: 8px; }
nav button > * { pointer-events: none; }
nav button.drop-target { background: var(--accent-pale); color: var(--accent-strong); box-shadow: inset 0 0 0 2px var(--accent); }
nav [aria-pressed=true] { background: var(--accent-pale); color: var(--accent-strong); font-weight: 650; }
nav small { margin-left: auto; }
.actions, li, form, .move { display: flex; align-items: center; gap: 5px; }
.actions { min-height: 34px; font-weight: 650; }
.actions span { margin-right: auto; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.actions button { font-weight: 400; }
ul { overflow: auto; list-style: none; margin: 4px 0 0; padding: 3px; }
li { border-radius: 7px; margin-bottom: 3px; }
li:has(:checked) { background: var(--soft); }
li input { accent-color: var(--accent); cursor: pointer; width: 16px; height: 16px; flex: none; }
li button { display: block; cursor: grab; }
li.dragging { background: var(--accent-pale); opacity: .65; }
.danger { color: #b42339; }
.hint { display: grid; place-items: center; margin: 10px 0 0 12px; background: var(--soft); color: var(--muted); border-radius: 10px; }
li [aria-pressed=true] { color: var(--accent-strong); font-weight: 600; }
form, .move { padding: 8px; margin-bottom: 10px; border-radius: 10px; background: var(--soft); overflow-wrap: anywhere; }
form input, select { min-width: 0; flex: 1; font: inherit; color: inherit; background: white; border: 1px solid var(--line); border-radius: 7px; padding: 7px; }
.button { min-height: 33px; }
.button:disabled { opacity: .55; }
@media (max-width: 820px) {
  .drop-hint { inset: 0; grid-row: 2 / -1; }
  .hint { display: none; }
  .columns.previewing { grid-template-rows: auto minmax(110px, 1fr) minmax(160px, 1.3fr); }
  section { overflow: auto; }
  .library-dialog { padding: 13px; }
  .columns { grid-template-columns: 100%; grid-template-rows: auto minmax(0, 1fr); }
  nav { display: flex; overflow-x: auto; padding: 6px 0; border: 0; }
  nav button { width: auto; flex: none; white-space: nowrap; }
  section { padding: 0; }
  form, .move { flex-wrap: wrap; }
  select, form input { min-width: 105px; }
}
</style>
