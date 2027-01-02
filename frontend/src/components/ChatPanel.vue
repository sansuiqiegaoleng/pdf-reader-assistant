<script setup>
import { matches, shortcutLabel } from "../shortcuts.mjs";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { skills } from "../agent-skills.mjs";
import { useVoiceQuestion } from "../useVoiceQuestion.mjs";
import ChatNavigation from "./ChatNavigation.vue";
import AnswerBody from "./AnswerBody.vue";

const props = defineProps({
  resume: { type: Function, required: true },
  thread: Object,
  ready: Boolean,
  folders: Object,
  busy: Boolean,
  messages: { type: Array, required: true },
  error: Object,
  status: String,
});
const question = defineModel({ type: String, required: true });
const emit = defineEmits(["enter", "source", "submit", "stop", "remove", "jump", "manage", "refresh-folders"]);
const locked = computed(() => !props.ready || props.busy || props.thread?.saving || props.thread?.unsaved || props.thread?.revision == null);
const skillMenu = ref(null);

function suggestedStep(message) {
  if (!message.finished || message.skills?.at(-1) !== "电脑") return "";
  return message.content.trim().match(/(?:^|\n)(\/电脑 (?:点击|上滚|下滚) \d{1,3} \d{1,3})$/)?.[1] || "";
}

function chooseSkill(prefix) {
  question.value = prefix + question.value.replace(/^\/\S+\s*/, "");
  skillMenu.value.open = false;
  focus();
}

const browsing = ref(false);
const showHistory = computed(() => !props.thread || browsing.value);
const navigation = ref(null);
const scroll = ref(null);
const textarea = ref(null);
const { status: voiceStatus, active: recording } = useVoiceQuestion({
  textarea, question,
  disabled: computed(() => locked.value || showHistory.value || !!(props.thread?.draft && !props.thread.draft.image)),
  thread: () => props.thread,
  draft: () => props.thread?.draft,
});
let resizeObserver;

function toggleHistory() {
  if (!props.thread) navigation.value?.showAll();
  else browsing.value = !browsing.value;
}

function enterChat(entry) {
  browsing.value = false;
  emit("enter", entry);
}

watch(() => props.thread, () => { browsing.value = false; });
watch(() => props.thread?.draft, draft => { if (draft) browsing.value = false; });

function resizeQuestion() {
  const field = textarea.value;
  if (!field?.offsetWidth) return;
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
}

watch([question, showHistory], resizeQuestion, { flush: "post" });
onMounted(() => {
  const field = textarea.value;
  let previousWidth = 0;
  resizeObserver = new ResizeObserver(() => {
    const width = field.offsetWidth;
    if (width === previousWidth) return;
    previousWidth = width;
    resizeQuestion();
  });
  resizeObserver.observe(field, { box: "border-box" });
});
onUnmounted(() => resizeObserver?.disconnect());

const composerHint = computed(() => {
  const send = shortcutLabel("send");
  const newline = shortcutLabel("newline");
  const voice = shortcutLabel("voice");
  return [voice && "按住 " + voice + " 说话，松开可编辑", send && send + " 发送", newline && newline + " 换行"].filter(Boolean).join(" · ");
});

function handleQuestionKey(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (matches("send", event)) {
    event.preventDefault();
    if (!recording.value) emit("submit");
  } else if (matches("newline", event) && event.key !== "Enter") {
    event.preventDefault();
    const field = event.target;
    if (field.value.length - (field.selectionEnd - field.selectionStart) < field.maxLength) {
      field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
}

function focus() {
  void nextTick(() => textarea.value?.focus({ preventScroll: true }));
}

function scrollDown(force = false) {
  const area = scroll.value;
  if (!area || (!force && area.scrollHeight - area.clientHeight - area.scrollTop >= 90)) return;
  void nextTick(() => { area.scrollTop = area.scrollHeight; });
}

defineExpose({ focus, scrollDown });
</script>

<template>
  <section id="qa-panel" class="side-panel" aria-labelledby="chat-heading">
    <header class="chat-header">
      <h2 id="chat-heading">
        <button id="agent-navigation" :aria-expanded="showHistory" :aria-controls="showHistory ? 'chat-history' : undefined"
          :title="browsing ? '返回当前对话' : '全部对话'" @click="toggleHistory">
          <span class="chat-icon">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="browsing" d="M20 12H4m7-7-7 7 7 7"/>
              <path v-else d="M3 5h18M3 12h18M3 19h12"/>
            </svg>
          </span>知·agent
        </button>
      </h2>
      <span class="model"><span class="model-dot"></span>DeepSeek Flash</span>
    </header>

    <ChatNavigation v-if="showHistory" ref="navigation" :current="thread?.chatId" :resume="resume"
      @enter="enterChat" @back="browsing = false"/>
    <div v-if="thread" v-show="!showHistory" class="chat-controls">
      <strong class="selection-document" :title="thread.documentName">{{ thread.documentName }}</strong>
      <div class="chat-actions">
        <label>知识库
          <select :key="thread.scope + String(thread.saving)" :value="thread.scope" :disabled="locked" @focus="emit('refresh-folders')"
            @change="emit('manage', 'scope', $event.target.value)">
            <option value="folder">所在文件夹</option>
            <option value="file">仅当前文件</option>
            <option value="all">全部资料</option>
            <option value="off">关闭检索</option>
            <option value="dir:none">默认文件夹</option>
            <option v-for="(name, id) in folders" :key="id" :value="'dir:' + id">{{ name }}</option>
            <option v-if="thread.scope.startsWith('dir:') && thread.scope !== 'dir:none' && !folders[thread.scope.slice(4)]"
              :value="thread.scope">文件夹不可用</option>
          </select>
        </label>
        <button :disabled="locked || !messages.length" @click="emit('manage', 'archive')">归档</button>
        <button :disabled="locked || !messages.length" @click="emit('manage', 'clear')">删除</button>
      </div>
      <details v-if="thread.archives.length" :key="thread.id">
        <summary>已归档 · {{ thread.archives.length }}</summary>
        <div v-for="item in thread.archives" :key="item.id" class="chat-actions">
          <span class="selection-document" :title="item.title">{{ item.title }}</span>
          <span>{{ item.count }} 轮</span>
          <button :disabled="locked" title="恢复并归档当前已有的问答" @click="emit('manage', 'restore', item.id)">恢复</button>
          <button :disabled="locked" @click="emit('manage', 'delete', item.id)">删除</button>
        </div>
      </details>
    </div>
    <div v-show="!showHistory" id="chat-scroll" ref="scroll" class="chat-scroll" tabindex="0" aria-label="对话记录">
      <div v-if="thread" id="conversation" class="conversation">
        <p v-if="!messages.length && !error" class="composer-note">
          {{ thread.saving ? "正在加载对话…" : "检索时，问题和范围内未缓存的文字片段会发送至硅基流动。相关片段和选区会交给 DeepSeek。" }}
        </p>
        <ol id="messages" class="messages">
          <li v-for="message in messages" :key="message.id" :class="'message-' + message.role">
            <template v-if="message.role === 'assistant'">
              <div class="message-label">DeepSeek Flash<span v-if="message.skills?.length"> · {{ message.skills.join(" → ") }}</span></div>
              <AnswerBody :text="message.content" :finished="message.finished"/>
              <details v-if="message.sources?.length" open class="chat-sources">
                <summary>检索来源 · {{ message.sources.length }}</summary>
                <button v-for="(source, i) in message.sources" :key="i" type="button" class="source-link"
                  @click="emit('source', { label: source, destination: message.destinations?.[i] })">
                  [{{ i + 1 }}] {{ source }} ↗
                </button>
              </details>
              <button v-if="suggestedStep(message)" class="button" :disabled="locked || !!question"
                @click="question = suggestedStep(message); focus()">将建议动作填入输入框</button>
              <p v-if="message.incomplete" class="composer-note">本次任务未完成，可以继续追问。</p>
            </template>
            <template v-else><button v-if="message.image" class="reference" @click="emit('jump', message.page)">
              <img :src="message.image" alt="框选截图">返回第 {{ message.page }} 页
            </button>{{ message.content }}</template>
          </li>
        </ol>
        <button v-if="thread.share" type="button" class="button" @click="thread.share()">
          选择分享画面并发送单帧截图给 DeepSeek
        </button>
        <div v-if="error" id="chat-error" class="chat-error" role="status">
          <p id="error-text">{{ error.text }}</p>
          <button v-if="error.action" id="retry-button" type="button" class="button" @click="error.action">{{ error.label }}</button>
        </div>
      </div>
    </div>

    <div v-show="!showHistory" class="chat-footer">
      <div v-if="voiceStatus" class="voice-status" role="status">{{ voiceStatus }}</div>
      <form id="chat-form" class="composer" @submit.prevent="!recording && emit('submit')">
        <div v-if="thread?.draft" id="draft-selection" class="draft-selection">
          <img v-if="thread.draft.image" id="draft-image" :src="thread.draft.image" alt="">
          <span id="draft-label" class="selection-document" :title="thread.documentName">
            {{ thread.draft.failed ? "选区截图失败" : thread.documentName + " · 第 " + thread.draft.page + " 页选区" + (thread.draft.image ? "" : " · 截取中") }}
          </span>
          <button id="remove-draft" type="button" class="tool icon-only" aria-label="移除选区" title="移除选区" @click="emit('remove')">
            <svg class="icon"><use href="#i-close"/></svg>
          </button>
        </div>
        <div class="composer-row">
          <label class="sr-only" for="question">输入提示词或追问</label>
          <textarea id="question" ref="textarea" v-model="question" rows="1" maxlength="6000"
            :disabled="locked"
            :placeholder="busy ? '正在生成回答…' : !ready ? '正在加载文档…' : thread.draft ? '可补充提示词…' : '输入问题或框选内容…'"
            @keydown="handleQuestionKey"></textarea>
          <button v-if="!busy" id="send-button" type="submit" class="send" aria-label="发送到 DeepSeek" title="发送到 DeepSeek"
            :disabled="locked || recording || (thread?.draft ? !thread.draft.image : !question.trim())"><svg class="icon"><use href="#i-send"/></svg></button>
          <button v-else-if="!thread?.executing" id="stop-button" type="button" class="send" aria-label="停止回答" title="停止回答" @click="emit('stop')">
            <svg class="icon"><use href="#i-stop"/></svg>
          </button>
        </div>
      </form>
      <div class="skill-bar">
        <details ref="skillMenu" class="skill-menu" @keydown.esc.stop="skillMenu.open = false">
          <summary>技能</summary>
          <div class="skill-options">
            <button v-for="[name, prefix, hint] in skills" :key="name" type="button" :disabled="locked"
              @click="chooseSkill(prefix)"><strong>/{{ name }}</strong>{{ hint }}</button>
          </div>
        </details>
        <span class="composer-note">{{ composerHint }}</span>
      </div>
      <span id="chat-status" class="composer-note" role="status" aria-live="polite">{{ status }}</span>
    </div>
  </section>
</template>
