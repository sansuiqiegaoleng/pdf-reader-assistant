<script setup>
import { computed, ref } from "vue";
import { conversations } from "../pdf/library.mjs";

const props = defineProps({ current: String, resume: { type: Function, required: true } });
const emit = defineEmits(["enter"]);
const dialog = ref(null);
const entries = ref([]);
const query = ref("");
const filter = ref("全部");
const loading = ref(false);
const opening = ref(false);
const error = ref("");
const visible = computed(() => {
  const term = query.value.trim().toLowerCase();
  return entries.value.filter(item =>
    (filter.value === "全部" || item.archived === (filter.value === "已归档")) &&
    [item.document.copyName, item.title].some(text => text.toLowerCase().includes(term)));
});

async function refresh() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  try {
    entries.value = await conversations();
  } catch {
    error.value = "无法加载对话列表，请重试。";
  } finally { loading.value = false; }
}

function show() {
  query.value = "";
  filter.value = "全部";
  dialog.value.showModal();
  void refresh();
}

async function enter(entry) {
  if (opening.value) return;
  opening.value = true;
  try {
    await props.resume(entry);
    dialog.value.close();
    emit("enter", entry);
  } catch (exception) {
    error.value = exception.status ? "对话可能已变更，请刷新列表后重试。" : exception.message;
  } finally { opening.value = false; }
}
</script>

<template>
  <nav class="agent-nav" aria-label="对话导航">
    <button id="agent-navigation" class="button" aria-haspopup="dialog" @click="show">
      <svg class="icon"><use href="#i-spark"/></svg>知·agent
      <svg class="icon" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <dialog ref="dialog" class="settings-dialog conversation-picker" aria-labelledby="picker-heading"
      @cancel="opening && $event.preventDefault()">
      <header class="dialog-head">
        <h2 id="picker-heading">知·agent · 历史对话</h2>
        <button class="tool icon-only" aria-label="关闭对话列表" :disabled="opening" @click="dialog.close()">
          <svg class="icon"><use href="#i-close"/></svg>
        </button>
      </header>
      <input v-model="query" autofocus type="search" aria-label="搜索对话" placeholder="搜索文件名或首个问题">
      <div class="filters">
        <button v-for="tab in ['全部', '进行中', '已归档']" :key="tab" class="tool mode"
          :aria-pressed="filter === tab" @click="filter = tab">{{ tab }}</button>
      </div>
      <p v-if="loading" role="status">正在读取对话…</p>
      <p v-else-if="error" role="alert">{{ error }} <button class="button" @click="refresh">刷新</button></p>
      <p v-else-if="!visible.length">{{ entries.length ? "没有匹配的对话。" : "打开资料并提问后，对话会显示在这里。" }}</p>
      <template v-else>
        <ul>
          <li v-for="entry in visible" :key="entry.id">
            <button class="chat-entry" :aria-current="entry.id === current" :disabled="opening" @click="enter(entry)">
              <strong class="selection-document" :title="entry.title">{{ entry.title }}</strong>
              <small class="selection-document" :title="entry.document.copyName">{{ entry.document.copyName }} · {{ entry.count }} 轮</small>
              <span>{{ entry.archived ? '恢复' : entry.id === current ? '当前' : '进入' }}</span>
            </button>
          </li>
        </ul>
        <p v-if="visible.some(item => item.archived)">恢复归档时，将自动归档同一文件中已有的问答。</p>
      </template>
    </dialog>
  </nav>
</template>

<style scoped>
.agent-nav { margin-left: auto; margin-right: 12px; }
#agent-navigation { color: var(--accent-strong); background: var(--accent-pale); }
#agent-navigation:hover { border-color: var(--accent); }
.conversation-picker { width: min(520px, calc(100% - 24px)); }
h2 { font-size: 1.05rem; margin: 0; }
input { width: 100%; padding: 10px 12px; margin: 15px 0 10px; border-radius: 9px; border: 1px solid var(--line); font: inherit; }
.filters { display: flex; gap: 5px; }
ul { list-style: none; padding: 0; margin: 10px 0 0; max-height: 46dvh; overflow: auto; }
.chat-entry { width: 100%; display: grid; grid-template-columns: 1fr auto; gap: 6px 14px; padding: 13px 10px; border: 0; border-top: 1px solid var(--line); background: white; text-align: left; }
.chat-entry:hover, .chat-entry[aria-current="true"] { background: var(--soft); }
.chat-entry span { grid-area: 1 / 2 / 3 / 3; align-self: center; color: var(--accent-strong); font-size: .83rem; }
small, .conversation-picker p { color: var(--muted); font-size: .82rem; }
@media (max-width: 520px) {
  .agent-nav { margin-right: 6px; }
  #agent-navigation { min-height: 33px; padding: 0 7px; gap: 3px; }
}
</style>
