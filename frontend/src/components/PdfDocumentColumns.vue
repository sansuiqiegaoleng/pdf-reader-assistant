<script setup>
import { matches } from "../shortcuts.mjs";
import { computed, onMounted, onUnmounted, onUpdated, ref, shallowRef, watch } from "vue";

const props = defineProps({ documents: { type: Array, required: true } });
const viewport = ref(null);
const row = ref(null);
const weights = shallowRef(new Map());
const drag = shallowRef(null);
let resizeObserver;

const columnIds = computed(() => props.documents.map(({ id }) => id));
const columnStyle = computed(() => {
  const saved = columnIds.value.map((id) => weights.value.get(id)).filter(Number.isFinite);
  const defaultWeight = saved.length ? saved.reduce((sum, weight) => sum + weight, 0) / saved.length : 1;
  const columns = columnIds.value.map((id) => `minmax(var(--document-min-width), ${weights.value.get(id) ?? defaultWeight}fr)`);
  return {
    "--document-count": columns.length,
    gridTemplateColumns: columns.join(" var(--document-grip-width) "),
  };
});

function columnId(id) {
  return `reader-document-column-${id}`;
}

function columnWidths() {
  return Array.from(row.value.querySelectorAll(":scope > .reader-document-column"),
    (column) => column.getBoundingClientRect().width);
}

function measurePair(grip, index, widths = columnWidths()) {
  const left = widths[index];
  const total = left + widths[index + 1];
  const min = Math.min(total / 2, parseFloat(getComputedStyle(grip.previousElementSibling).minWidth));
  return { widths, index, left, total, min };
}

function resizePair(pair, requestedWidth) {
  if (!pair.total) return;
  const widths = pair.widths.slice();
  const left = Math.max(pair.min, Math.min(pair.total - pair.min, requestedWidth));
  widths[pair.index] = left;
  widths[pair.index + 1] = pair.total - left;
  const average = widths.reduce((sum, width) => sum + width, 0) / widths.length;
  weights.value = new Map(columnIds.value.map((id, index) => [id, widths[index] / average]));
}

function startResize(event, index) {
  if (drag.value || !event.isPrimary || event.button !== 0) return;
  const grip = event.currentTarget;
  const pair = measurePair(grip, index);
  if (!pair.total) return;
  event.preventDefault();
  grip.focus({ preventScroll: true });
  grip.setPointerCapture(event.pointerId);
  drag.value = {
    grip, pair, pointerId: event.pointerId, x: event.clientX, scroll: viewport.value.scrollLeft,
    initialWeights: weights.value,
  };
}

function moveResize(event) {
  const current = drag.value;
  if (current?.pointerId !== event.pointerId) return;
  const delta = event.clientX - current.x + viewport.value.scrollLeft - current.scroll;
  if (delta === 0) weights.value = current.initialWeights;
  else resizePair(current.pair, current.pair.left + delta);
}

function stopResize() {
  const current = drag.value;
  if (!current) return;
  drag.value = null;
  if (current.grip.hasPointerCapture(current.pointerId)) current.grip.releasePointerCapture(current.pointerId);
}

function finishResize(event) {
  if (drag.value?.pointerId !== event.pointerId) return;
  if (event.type === "pointerup") moveResize(event);
  stopResize();
}

function resetPair(event, index) {
  const pair = measurePair(event.currentTarget, index);
  resizePair(pair, pair.total / 2);
}

function resizeWithKeyboard(event, index) {
  if (drag.value && matches("cancel", event)) {
    event.preventDefault();
    weights.value = drag.value.initialWeights;
    stopResize();
    return;
  }
  const pair = measurePair(event.currentTarget, index);
  const step = event.shiftKey ? 60 : 20;
  const targets = {
    ArrowLeft: pair.left - step, ArrowRight: pair.left + step,
    Home: pair.min, End: pair.total - pair.min, Enter: pair.total / 2,
  };
  if (!Object.hasOwn(targets, event.key)) return;
  event.preventDefault();
  resizePair(pair, targets[event.key]);
}

function announceWidths() {
  if (!viewport.value.clientWidth) return;
  const widths = columnWidths();
  row.value.querySelectorAll(":scope > .document-width-grip").forEach((grip, index) => {
    const pair = measurePair(grip, index, widths);
    const percent = (width) => Math.round(width / pair.total * 100);
    const left = percent(pair.left);
    grip.setAttribute("aria-valuemin", percent(pair.min));
    grip.setAttribute("aria-valuemax", percent(pair.total - pair.min));
    grip.setAttribute("aria-valuenow", left);
    grip.setAttribute("aria-valuetext", `左侧 ${left}%，右侧 ${100 - left}%`);
  });
}

watch(columnIds, (ids) => {
  stopResize();
  weights.value = new Map([...weights.value].filter(([id]) => ids.includes(id)));
});

onMounted(() => {
  resizeObserver = new ResizeObserver(announceWidths);
  resizeObserver.observe(viewport.value);
});
onUpdated(announceWidths);
onUnmounted(() => {
  stopResize();
  resizeObserver.disconnect();
});
</script>

<template>
  <div ref="viewport" class="reader-documents" :class="{ 'is-resizing': drag }" role="group" aria-label="已打开的 PDF">
    <div ref="row" class="reader-document-columns" :style="columnStyle">
      <template v-for="(item, index) in documents" :key="item.id">
        <div v-if="index" class="layout-grip document-width-grip" role="separator" tabindex="0"
          :data-active="drag?.pair.index === index - 1 ? '' : undefined"
          aria-orientation="vertical" :aria-controls="`${columnId(documents[index - 1].id)} ${columnId(item.id)}`"
          :aria-label="`调整 ${documents[index - 1].name} 和 ${item.name} 的宽度`"
          title="左右拖动调整相邻文档的宽度，双击平分"
          @pointerdown="startResize($event, index - 1)" @pointermove="moveResize" @pointerup="finishResize"
          @pointercancel="finishResize" @lostpointercapture="finishResize"
          @dblclick="resetPair($event, index - 1)" @keydown="resizeWithKeyboard($event, index - 1)"></div>
        <div :id="columnId(item.id)" class="reader-document-column">
          <slot :item="item"/>
        </div>
      </template>
    </div>
  </div>
</template>
