<script setup>
import { nextTick, ref } from "vue";

defineProps({ serverKey: Boolean });
const emit = defineEmits(["save"]);
const dialog = ref(null);
const apiInput = ref(null);
const promptInput = ref(null);
const key = ref("");
const prompt = ref("");

function open(savedKey, savedPrompt, focusKey = false) {
  if (!dialog.value.open) {
    key.value = savedKey;
    prompt.value = savedPrompt;
    dialog.value.showModal();
  }
  void nextTick(() => (focusKey ? apiInput.value : promptInput.value)?.focus());
}

function save() {
  const value = key.value.trim();
  if (value && !/^[\x21-\x7e]+$/.test(value)) {
    apiInput.value.setCustomValidity("请检查密钥中的空格或无效字符。");
    apiInput.value.reportValidity();
    apiInput.value.setCustomValidity("");
    return;
  }
  emit("save", { key: value, prompt: prompt.value.trim() });
  dialog.value.close();
}

defineExpose({ open });
</script>

<template>
  <dialog id="settings-dialog" ref="dialog" class="settings-dialog" aria-labelledby="settings-heading">
    <form id="settings-form" @submit.prevent="save">
      <header class="dialog-head">
        <div class="chat-title">
          <span class="chat-icon"><svg class="icon"><use href="#i-settings"/></svg></span>
          <h2 id="settings-heading">设置</h2>
        </div>
        <button id="close-settings" type="button" aria-label="关闭设置" class="tool icon-only" @click="dialog.close()">
          <svg class="icon"><use href="#i-close"/></svg>
        </button>
      </header>
      <label for="global-prompt">全局提示词（Prompt）</label>
      <textarea id="global-prompt" ref="promptInput" v-model="prompt" rows="4" maxlength="6000" placeholder="例如：先用通俗语言解释，再给我一个例子。" aria-describedby="prompt-description"></textarea>
      <p id="prompt-description" class="setting-note">保存在当前浏览器，每次发送问答时生效。</p>
      <div class="settings-divider"></div>
      <label for="api-key">DeepSeek API 密钥</label>
      <p id="settings-description" class="setting-note">
        {{ serverKey ? "已检测到本机密钥。这里填写的密钥在当前标签页优先使用。" : "填入密钥后即可向 DeepSeek Flash 发送问答。" }}
      </p>
      <input id="api-key" ref="apiInput" v-model="key" type="password" autocomplete="off" spellcheck="false"
        placeholder="输入 API 密钥" aria-describedby="key-description" maxlength="300">
      <p id="key-description" class="setting-note">密钥保留到当前标签页关闭。可在
        <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener noreferrer">DeepSeek 开放平台</a>创建。
      </p>
      <div class="dialog-actions">
        <button id="clear-key" type="button" class="button text-button" :disabled="!key.trim()" @click="key = ''; apiInput.focus()">清除密钥</button>
        <button id="save-key" type="submit" class="button primary">保存设置</button>
      </div>
    </form>
  </dialog>
</template>
