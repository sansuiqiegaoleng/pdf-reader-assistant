<script setup>
import { useId } from "vue";

const headingId = useId();
const textId = useId();
</script>

<template>
<div data-part="annotation-menu" class="annotation-menu" role="menu" aria-label="批注操作" hidden>
    <button data-part="context-edit" type="button" role="menuitem">编辑批注</button>
    <button data-part="context-delete" type="button" role="menuitem">删除批注</button>
  </div>

  <dialog data-part="note-dialog" class="settings-dialog note-dialog" :aria-labelledby="headingId">
    <form data-part="note-form">
      <header class="dialog-head">
        <div class="chat-title"><span class="chat-icon note-accent"><svg class="icon"><use href="#i-note"/></svg></span><h2 :id="headingId" data-part="note-heading">编辑批注</h2></div>
        <button data-part="close-note" type="button" class="tool icon-only" aria-label="关闭批注"><svg class="icon"><use href="#i-close"/></svg></button>
      </header>
      <span data-part="note-location" class="note-location"></span>
      <label :for="textId">批注内容</label>
      <textarea :id="textId" data-part="note-text" rows="4" maxlength="4000"></textarea>
      <div class="dialog-actions">
        <button data-part="delete-note" type="button" class="button delete-note" hidden>删除批注</button>
        <button data-part="save-note" type="submit" class="button primary">保存批注</button>
      </div>
    </form>
  </dialog>
</template>
