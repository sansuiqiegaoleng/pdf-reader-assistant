<template>
<div id="annotation-menu" class="annotation-menu" role="menu" aria-label="批注操作" hidden>
    <button id="context-edit" type="button" role="menuitem">编辑批注</button>
    <button id="context-delete" type="button" role="menuitem">删除批注</button>
  </div>

  <dialog id="note-dialog" class="settings-dialog note-dialog" aria-labelledby="note-heading">
    <form id="note-form">
      <header class="dialog-head">
        <div class="chat-title"><span class="chat-icon note-accent"><svg class="icon"><use href="#i-note"/></svg></span><h2 id="note-heading">编辑批注</h2></div>
        <button id="close-note" type="button" class="tool icon-only" aria-label="关闭批注"><svg class="icon"><use href="#i-close"/></svg></button>
      </header>
      <span id="note-location" class="note-location"></span>
      <label for="note-text">批注内容</label>
      <textarea id="note-text" rows="4" maxlength="4000"></textarea>
      <div class="dialog-actions">
        <button id="delete-note" type="button" class="button delete-note" hidden>删除批注</button>
        <button id="save-note" type="submit" class="button primary">保存批注</button>
      </div>
    </form>
  </dialog>
</template>
