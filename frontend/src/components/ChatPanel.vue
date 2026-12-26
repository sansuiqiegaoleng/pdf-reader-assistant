<script setup>
import { matches, shortcutLabel } from "../shortcuts.mjs";
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import AnswerBody from "./AnswerBody.vue";

const props = defineProps({
  visible: Boolean,
  thread: Object,
  busy: Boolean,
  messages: { type: Array, required: true },
  error: Object,
  status: String,
});
const question = defineModel({ type: String, required: true });
const emit = defineEmits(["submit", "stop", "remove", "jump"]);
const scroll = ref(null);
const textarea = ref(null);
let resizeObserver;

function resizeQuestion() {
  const field = textarea.value;
  if (!field?.offsetWidth) return;
  field.style.height = "auto";
  field.style.height = field.scrollHeight + "px";
}

watch([question, () => props.visible], resizeQuestion, { flush: "post" });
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
  return [send && send + " 发送", newline && newline + " 换行"].filter(Boolean).join(" · ");
});

function handleQuestionKey(event) {
  if (event.isComposing || event.keyCode === 229) return;
  if (matches("send", event)) {
    event.preventDefault();
    emit("submit");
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
      <div class="chat-title">
        <span class="chat-icon"><svg class="icon"><use href="#i-spark"/></svg></span>
        <h2 id="chat-heading">阅读问答</h2>
      </div>
      <span class="model"><span class="model-dot"></span>DeepSeek Flash</span>
    </header>

    <div id="chat-scroll" ref="scroll" class="chat-scroll" tabindex="0" aria-label="对话记录">
      <div id="empty-chat" v-if="!thread" class="empty-chat">
        <span class="empty-chat-icon"><svg class="icon"><use href="#i-select"/></svg></span>
        <h3>框选一处，开始解读</h3>
        <p>在 PDF 页面上拖出一个矩形，把选区放进输入框。可以补充提示词，再点击发送。</p>
      </div>
      <div id="conversation" v-else class="conversation">
        <div v-if="thread.history.length || busy" id="selection-reference" class="reference">
          <div class="reference-header">
            <svg class="icon"><use href="#i-select"/></svg><strong class="selection-document" :title="thread.documentName">{{ thread.documentName }}</strong>
            <button id="selection-page" class="selection-page" title="返回框选所在页" @click="emit('jump', thread.page)">第 {{ thread.page }} 页</button>
          </div>
          <img v-if="thread.image" id="selection-image" :src="thread.image" alt="当前框选区域截图">
        </div>
        <ol id="messages" class="messages">
          <li v-for="message in messages" :key="message.id" :class="'message-' + message.role">
            <template v-if="message.role === 'assistant'">
              <div class="message-label">DeepSeek Flash</div>
              <AnswerBody :text="message.content" :finished="message.finished"/>
              <p v-if="message.incomplete" class="composer-note">本次回答达到长度上限，可以继续追问。</p>
            </template>
            <template v-else>{{ message.content }}</template>
          </li>
        </ol>
        <div v-if="error" id="chat-error" class="chat-error" role="status">
          <p id="error-text">{{ error.text }}</p>
          <button v-if="error.action" id="retry-button" type="button" class="button" @click="error.action">{{ error.label }}</button>
        </div>
      </div>
    </div>

    <div class="chat-footer">
      <form id="chat-form" class="composer" @submit.prevent="emit('submit')">
        <div v-if="thread && !thread.history.length && !busy" id="draft-selection" class="draft-selection">
          <img v-if="thread.image" id="draft-image" :src="thread.image" alt="">
          <span id="draft-label" class="selection-document" :title="thread.documentName">
            {{ thread.captureFailed ? "选区截图失败" : thread.documentName + " · 第 " + thread.page + " 页选区" + (thread.image ? "" : " · 截取中") }}
          </span>
          <button id="remove-draft" type="button" class="tool icon-only" aria-label="移除选区" title="移除选区" @click="emit('remove')">
            <svg class="icon"><use href="#i-close"/></svg>
          </button>
        </div>
        <div class="composer-row">
          <label class="sr-only" for="question">输入提示词或追问</label>
          <textarea id="question" ref="textarea" v-model="question" rows="1" maxlength="6000"
            :disabled="busy || !thread?.image"
            :placeholder="busy ? '正在生成回答…' : !thread?.image ? '框选 PDF 内容后即可输入…' : thread.history.length ? '继续询问这段内容…' : '可补充提示词…'"
            @keydown="handleQuestionKey"></textarea>
          <button v-if="!busy" id="send-button" type="submit" class="send" aria-label="发送到 DeepSeek" title="发送到 DeepSeek"
            :disabled="!thread?.image || (thread.history.length > 0 && !question.trim())"><svg class="icon"><use href="#i-send"/></svg></button>
          <button v-else id="stop-button" type="button" class="send" aria-label="停止回答" title="停止回答" @click="emit('stop')">
            <svg class="icon"><use href="#i-stop"/></svg>
          </button>
        </div>
      </form>
      <p class="composer-note">{{ composerHint }}</p>
      <span id="chat-status" class="sr-only" role="status" aria-live="polite">{{ status }}</span>
    </div>
  </section>
</template>
