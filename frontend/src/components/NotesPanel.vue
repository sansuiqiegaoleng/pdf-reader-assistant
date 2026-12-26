<script setup>
import { useId } from "vue";

const headingId = useId();
defineProps({ documentName: String });
</script>

<template>
<section class="side-panel" :aria-labelledby="headingId">
        <header class="chat-header notes-header">
          <div class="chat-title"><span class="chat-icon note-accent"><svg class="icon"><use href="#i-note"/></svg></span><h2 :data-part="headingId">文档批注</h2></div>
          <button data-part="export-notes" class="button export-notes" disabled><svg class="icon"><use href="#i-download"/></svg>导出 PDF</button>
        </header>
        <div class="notes-scroll">
          <p class="notes-document" :title="documentName">{{ documentName }}</p>
          <div data-part="notes-empty" class="empty-chat notes-empty">
            <span class="empty-chat-icon note-accent"><svg class="icon"><use href="#i-marker"/></svg></span>
            <h3>添加第一条批注</h3>
            <p>点击文档栏的「手写」，或按 Ctrl+M 高亮、Ctrl+N 添加文字批注。</p>
          </div>
          <ol data-part="notes-list" class="notes-list"></ol>
        </div>
        <footer class="notes-status">
          <span data-part="notes-status" role="status">批注会自动保存在项目资料中</span>
          <button data-part="retry-notes-save" class="tool" type="button" hidden>重试保存</button>
        </footer>
      </section>
</template>
