<script setup>
import { testEmbedding } from "../knowledge.mjs";
import { nextTick, ref } from "vue";
import { actions, keyCombo, label, modifiers, resetShortcuts, saveShortcuts, shortcutDraft } from "../shortcuts.mjs";

const draft = ref(shortcutDraft());
const recording = ref("");
const error = ref("");

function record(event, action, index) {
  if (recording.value !== action + index || event.key === "Tab") return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || event.isComposing) return;
  error.value = "";
  const combo = keyCombo(event);
  if (!combo) return;
  if (["saveText", "send", "newline", "cancel"].includes(action) &&
      !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || combo === "Space")) {
    error.value = "输入框内的字符请搭配 Ctrl、Alt 或 Meta 使用。";
    return;
  }
  if (combo === "Backspace" || combo === "Delete") {
    draft.value[action][index] = "";
  } else {
    const conflict = Object.keys(actions).find(other =>
      draft.value[other].some((key, slot) => key === combo && (other !== action || slot !== index)));
    if (conflict) {
      error.value = label(combo) + " 已用于「" + actions[conflict] + "」，请先清除原绑定。";
      return;
    }
    draft.value[action][index] = combo;
  }
  recording.value = "";
}

function restore() {
  draft.value = resetShortcuts();
  error.value = "";
  recording.value = "";
}

defineProps({ serverKey: Boolean });
const emit = defineEmits(["save"]);
const dialog = ref(null);
const apiInput = ref(null);
const promptInput = ref(null);
const key = ref("");
const embeddingStatus = ref("");
const checking = ref(false);
async function checkEmbedding() {
  checking.value = true;
  embeddingStatus.value = "正在测试…";
  try {
    embeddingStatus.value = "连接成功，返回 " + await testEmbedding() + " 维向量";
  } catch (error) {
    embeddingStatus.value = error.message;
  } finally {
    checking.value = false;
  }
}
const prompt = ref("");
const direct = ref(false);
const savedDirect = ref(null);
const loadingMode = ref(false);
const saving = ref(false);
let modeRequest;

async function loadMode() {
  modeRequest?.abort();
  const request = modeRequest = new AbortController();
  loadingMode.value = true;
  savedDirect.value = null;
  direct.value = false;
  try {
    const response = await fetch("/api/desktop/mode", { signal: request.signal });
    if (!response.ok) throw new Error();
    const mode = await response.json();
    if (modeRequest === request) savedDirect.value = direct.value = mode.direct === true;
  } catch {
    // Other preferences remain editable if the desktop service is unavailable.
  } finally {
    if (modeRequest === request) loadingMode.value = false;
  }
}

function open(savedKey, savedPrompt, focusKey = false) {
  if (!dialog.value.open) {
    draft.value = shortcutDraft();
    recording.value = "";
    error.value = "";
    key.value = savedKey;
    prompt.value = savedPrompt;
    void loadMode();
    dialog.value.showModal();
  }
  void nextTick(() => (focusKey ? apiInput.value : promptInput.value)?.focus());
}

async function save() {
  if (saving.value || loadingMode.value) return;
  const value = key.value.trim();
  if (value && !/^[\x21-\x7e]+$/.test(value)) {
    apiInput.value.setCustomValidity("请检查密钥中的空格或无效字符。");
    apiInput.value.reportValidity();
    apiInput.value.setCustomValidity("");
    return;
  }
  if (!saveShortcuts(draft.value)) {
    error.value = "浏览器无法保存快捷键，请检查本地存储权限。";
    return;
  }
  if (savedDirect.value !== null && direct.value !== savedDirect.value) {
    saving.value = true;
    try {
      const response = await fetch("/api/desktop/mode", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direct: direct.value }),
      });
      if (!response.ok || (await response.json()).direct !== direct.value) throw new Error();
    } catch {
      error.value = "桌面动作模式保存失败，请重新打开设置核对。";
      return;
    } finally { saving.value = false; }
  }
  emit("save", { key: value, prompt: prompt.value.trim() });
  dialog.value.close();
}

defineExpose({ open });
</script>

<template>
  <dialog id="settings-dialog" ref="dialog" class="settings-dialog" aria-labelledby="settings-heading" @cancel="saving && $event.preventDefault()">
    <form id="settings-form" @submit.prevent="save">
      <header class="dialog-head">
        <div class="chat-title">
          <span class="chat-icon"><svg class="icon"><use href="#i-settings"/></svg></span>
          <h2 id="settings-heading">设置</h2>
        </div>
        <button id="close-settings" :disabled="saving" type="button" aria-label="关闭设置" class="tool icon-only" @click="dialog.close()">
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
      <div class="settings-divider"></div>
      <strong>硅基流动 · Qwen/Qwen3-VL-Embedding-8B</strong>
      <p class="setting-note">从服务器环境或 .env 读取 SILICONFLOW_API_KEY。测试只发送一条固定短文本。</p>
      <button type="button" class="button" :disabled="checking" @click="checkEmbedding">测试向量连接</button>
      <p class="setting-note" role="status">{{ embeddingStatus }}</p>
      <label for="desktop-mode">桌面动作</label>
      <select id="desktop-mode" v-model="direct" :disabled="saving || savedDirect === null" aria-describedby="desktop-description">
        <option :value="false">逐步批准</option>
        <option :value="true">直接执行</option>
      </select>
      <p id="desktop-description" class="setting-note" role="status">
        <template v-if="loadingMode">正在读取桌面设置…</template>
        <template v-else-if="savedDirect === null">模式读取失败。<button type="button" class="tool" @click="loadMode">重试</button></template>
        <template v-else>
          {{ direct ? "发送点击或滚动命令后，3 秒后直接执行，无需确认。" : "发送命令后有 3 秒切换窗口，请在本机预览中逐步确认。" }}
          同一浏览器会话共享此设置，服务重启或会话过期后恢复逐步批准。
        </template>
      </p>
      <details class="shortcut-settings">
        <summary>快捷键</summary>
        <p>点击按键后按下新组合，按 Delete 清除。部分组合会被浏览器占用，可使用备用键。</p>
        <div class="binding-row">
          <label for="region-modifier">拖框提问</label>
          <select id="region-modifier" v-model="draft.region">
            <option v-for="(name, key) in modifiers" :key="key" :value="key">{{ name }}</option>
          </select>
        </div>
        <div v-for="(name, action) in actions" :key="action" class="binding-row">
          <span>{{ name }}</span>
          <button v-for="(key, index) in draft[action]" :key="index" type="button"
            :aria-label="name + (index ? '备用键' : '快捷键')" :aria-pressed="recording === action + index"
            @click="recording = action + index; error = ''" @blur="recording = ''"
            @keydown="record($event, action, index)">
            {{ recording === action + index ? '请按键…' : label(key) || '未设置' }}
          </button>
        </div>
        <button type="button" class="button text-button" @click="restore">恢复默认快捷键</button>
      </details>
      <p v-if="error" class="shortcut-error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button id="clear-key" type="button" class="button text-button" :disabled="!key.trim()" @click="key = ''; apiInput.focus()">清除密钥</button>
        <button id="save-key" :disabled="saving || loadingMode" type="submit" class="button primary">保存设置</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
#desktop-mode { width: 100%; padding: 9px 10px; font: inherit; font-size: .9rem; color: var(--ink); background: white; border: 1px solid var(--line); border-radius: 8px; }
</style>
