<template>
<section id="notes-panel" class="side-panel" aria-labelledby="notes-heading">
        <header class="chat-header notes-header">
          <div class="chat-title"><span class="chat-icon note-accent"><svg class="icon"><use href="#i-note"/></svg></span><h2 id="notes-heading">文档批注</h2></div>
          <button id="export-notes" class="button export-notes" disabled><svg class="icon"><use href="#i-download"/></svg>导出 PDF</button>
        </header>
        <div class="notes-scroll">
          <div id="notes-empty" class="empty-chat notes-empty">
            <span class="empty-chat-icon note-accent"><svg class="icon"><use href="#i-marker"/></svg></span>
            <h3>添加第一条批注</h3>
            <p>按 Ctrl+M 高亮，或按 Ctrl+N 添加文字批注。</p>
          </div>
          <ol id="notes-list" class="notes-list"></ol>
        </div>
        <footer class="notes-status">
          <span id="notes-status" role="status">批注会自动保存在项目资料中</span>
          <button id="retry-notes-save" class="tool" type="button" hidden>重试保存</button>
        </footer>
      </section>
</template>
