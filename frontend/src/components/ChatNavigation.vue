<script setup>
import { computed, onMounted, ref } from "vue";
import { conversations } from "../pdf/library.mjs";

const props = defineProps({ current: String, resume: { type: Function, required: true } });
const emit = defineEmits(["enter", "back"]);
const search = ref(null);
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

function showAll() {
  query.value = "";
  filter.value = "全部";
  search.value?.focus();
  void refresh();
}

onMounted(refresh);
defineExpose({ showAll });

async function enter(entry) {
  if (opening.value) return;
  opening.value = true;
  try {
    await props.resume(entry);
    emit("enter", entry);
  } catch (exception) {
    error.value = exception.status ? "对话可能已变更，请刷新列表后重试。" : exception.message;
  } finally { opening.value = false; }
}
</script>

<template>
  <nav id="chat-history" class="conversation-picker" aria-label="历史对话" @keydown.esc.stop="emit('back')">
    <header class="dialog-head">
      <h3>历史对话</h3>
      <span v-if="!loading && !error">{{ visible.length }} 个对话</span>
    </header>
    <input ref="search" v-model="query" type="search" aria-label="搜索对话" placeholder="搜索文件名或首个问题">
    <div class="filters">
      <button v-for="tab in ['全部', '进行中', '已归档']" :key="tab" class="tool mode"
        :aria-pressed="filter === tab" @click="filter = tab">{{ tab }}</button>
    </div>
    <p v-if="loading" role="status">正在读取对话…</p>
    <p v-else-if="error" role="alert">{{ error }} <button class="button" @click="refresh">刷新</button></p>
    <p v-else-if="!visible.length">{{ entries.length ? "没有匹配的对话。" : "暂无对话。打开资料并提问后，对话会保存在这里。" }}</p>
    <template v-else>
      <ul aria-label="对话列表">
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
  </nav>
</template>

<style scoped>
.conversation-picker { display: flex; flex: 1; flex-direction: column; min-height: 0; padding: 18px 20px 12px; overflow: auto; }
.dialog-head span { color: var(--muted); font-size: .8rem; }
h3 { margin: 0; font-size: .95rem; }
input { width: 100%; padding: 10px 12px; margin: 15px 0 10px; border-radius: 9px; border: 1px solid var(--line); font: inherit; }
.filters { display: flex; gap: 5px; }
ul { list-style: none; padding: 0; margin: 10px 0 0; flex: 1; min-height: 100px; overflow: auto; scrollbar-width: thin; }
.chat-entry { width: 100%; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 14px; padding: 13px 10px; border: 0; border-top: 1px solid var(--line); background: white; text-align: left; }
.chat-entry:hover, .chat-entry[aria-current="true"] { background: var(--soft); }
.chat-entry span { grid-area: 1 / 2 / 3 / 3; align-self: center; color: var(--accent-strong); font-size: .83rem; }
small, .conversation-picker p { line-height: 1.6; color: var(--muted); font-size: .82rem; }
</style>
