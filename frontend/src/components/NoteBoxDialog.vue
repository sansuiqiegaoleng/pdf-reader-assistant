<script setup>
import { onBeforeUnmount, ref, useId, nextTick } from "vue";
import { annotationFontSizes, inlineNote, annotationFont } from "../pdf/annotation-text.mjs";

const dialog = ref(null);
const editor = ref(null);
const content = ref("");
const style = ref({});
const page = ref(1);
const draft = ref(false);
const heading = useId();
const shapes = [["plain", "无框"], ["rectangle", "矩形"], ["rounded", "圆角"], ["bar", "侧线"]];
const colors = [["灰", "#686b72"], ["黑", "#20263b"], ["红", "#be3549"], ["橙", "#b55a16"],
  ["绿", "#187556"], ["蓝", "#275cca"], ["紫", "#7042b8"]];
let resolve;
let signal;

function open(note, abortSignal) {
  if (resolve) throw new Error("请先处理当前批注。");
  abortSignal?.throwIfAborted();
  const { color, fontSize, boxWidth, shape } = inlineNote(note);
  style.value = { color, fontSize, boxWidth: note.boxWidth ?? (note.content.length > 100 && !note.id ? .52 : boxWidth), shape };
  content.value = note.content;
  page.value = note.page;
  draft.value = !note.id;
  signal = abortSignal;
  signal?.addEventListener("abort", cancel, { once: true });
  dialog.value.showModal();
  nextTick(() => editor.value?.focus());
  return new Promise(done => { resolve = done; });
}

function finish(action) {
  if (!resolve) return;
  signal?.removeEventListener("abort", cancel);
  dialog.value?.close();
  resolve({ action, content: content.value.trim(), style: { ...style.value } });
  resolve = undefined;
}
function cancel() { finish("cancel"); }
onBeforeUnmount(cancel);
defineExpose({ open });
</script>

<template>
  <dialog ref="dialog" class="settings-dialog box-dialog" :aria-labelledby="heading" @cancel.prevent="cancel">
    <form @submit.prevent="content.trim() && finish('save')">
      <header class="dialog-head">
        <div class="chat-title">
          <span class="chat-icon"><svg class="icon"><use href="#i-note"/></svg></span>
          <h2 :id="heading">{{ draft ? "确认批注" : "编辑批注" }}</h2>
          <span class="page">第 {{ page }} 页</span>
        </div>
        <button type="button" class="tool icon-only" aria-label="关闭批注" @click="cancel"><svg class="icon"><use href="#i-close"/></svg></button>
      </header>
      <div class="tools">
        <div class="row">
          <span>字号</span>
          <select v-model="style.fontSize" aria-label="批注字号">
            <option v-for="size in annotationFontSizes" :key="size" :value="size">{{ size }} pt</option>
          </select>
          <div class="colors" role="group" aria-label="文字颜色">
            <button v-for="[label, hex] in colors" :key="hex" type="button" :aria-label="label + '色'"
              :aria-pressed="style.color === hex" :style="{ background: hex }" @click="style.color = hex"></button>
            <input type="color" v-model="style.color" aria-label="自定义文字颜色" title="自定义文字颜色">
          </div>
        </div>
        <div class="row">
          <span>形状</span>
          <div class="shapes" role="group" aria-label="批注框形状">
            <button v-for="[key, label] in shapes" :key="key" type="button" :aria-pressed="style.shape === key"
              @click="style.shape = key">{{ label }}</button>
          </div>
          <div class="width">宽度<input type="range" min="15" max="92" :value="Math.round(style.boxWidth * 100)"
            @input="style.boxWidth = $event.target.valueAsNumber / 100" aria-label="批注框宽度">
            <output>{{ Math.round(style.boxWidth * 100) }}%</output></div>
        </div>
      </div>
      <div class="sheet">
        <textarea ref="editor" v-model="content" rows="2" maxlength="4000" placeholder="写下要点…" aria-label="批注内容"
          :data-shape="style.shape" :style="{ color: style.color, fontSize: style.fontSize + 'pt', fontFamily: annotationFont,
          width: Math.round(style.boxWidth * 794) + 'px' }" @keydown.ctrl.enter.prevent="content.trim() && finish('save')"></textarea>
      </div>
      <div class="caption"><span>可直接修改上方文字，框高随内容调整</span><span>{{ content.length }} / 4000</span></div>
      <footer class="dialog-actions">
        <button v-if="!draft" type="button" class="button delete-note" @click="finish('delete')">删除批注</button>
        <button type="button" class="button" @click="cancel">{{ draft ? "仅留草稿" : "取消" }}</button>
        <button type="submit" class="button primary" :disabled="!content.trim()">{{ draft ? "写入正文" : "保存修改" }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.box-dialog { width: min(568px, calc(100% - 24px)); padding: clamp(14px, 3vw, 24px); }
.box-dialog::backdrop { background: #241b4059; backdrop-filter: blur(3px); }
.page { font-size: 12px; font-weight: 500; color: var(--accent); background: var(--accent-pale); padding: 3px 8px; border-radius: 6px; }
.tools { display: grid; gap: 12px; margin: 20px 0 15px; font-size: 13px; color: var(--muted); }
.row, .colors, .width, .caption, .shapes { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.colors { gap: 11px; }
.colors button { border: 2px solid white; width: 23px; height: 23px; border-radius: 50%; padding: 0; }
.colors button[aria-pressed=true] { outline: 2px solid var(--accent); }
input[type=color] { width: 27px; height: 27px; padding: 0 2px; border: 1px solid var(--line); background: white; border-radius: 6px; cursor: pointer; }
select { border: 1px solid var(--line); background: white; border-radius: 7px; padding: 6px; color: var(--ink); }
.shapes { gap: 2px; border-radius: 8px; padding: 3px; background: var(--soft); }
.shapes button { font: inherit; color: var(--muted); border: 0; background: transparent; border-radius: 6px; padding: 5px 8px; }
.shapes button[aria-pressed=true] { color: var(--accent); background: white; box-shadow: 0 1px 4px #331d691c; font-weight: 600; }
.width { flex: 1; min-width: 150px; gap: 6px; }
.width input { min-width: 65px; width: 0; flex: 1; accent-color: var(--accent); }
output { min-width: 32px; font-variant-numeric: tabular-nums; }
.sheet { display: grid; place-items: center; background: radial-gradient(#e1ddea .85px, transparent 1px) 0 0/14px 14px #faf9fd; min-height: 162px; border: 1px solid var(--line); padding: 16px; border-radius: 12px; grid-template-columns: minmax(0, 1fr); }
textarea { max-width: 100%; field-sizing: content; min-height: 2.8em; max-height: 32vh; resize: vertical; line-height: 1.38; background: white; font-weight: 600; border: none; border-radius: 0; padding: 6px; overflow-wrap: anywhere; }
textarea:focus { outline: 1px dashed #967ce3; outline-offset: 4px; }
.caption { justify-content: space-between; color: var(--muted); font-size: 12px; margin-top: 8px; }
</style>
