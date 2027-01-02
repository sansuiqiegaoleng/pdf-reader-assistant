<script setup>
import { ref, watchEffect } from "vue";
import { paintAnswer } from "../math.mjs";

const props = defineProps({
  text: { type: String, default: "" },
  finished: Boolean,
});
const output = ref(null);
watchEffect(() => {
  if (props.finished && output.value && props.text) paintAnswer(output.value, props.text, { final: true });
}, { flush: "post" });
</script>

<template>
  <div v-if="finished" ref="output" class="message-body"></div>
  <div v-else class="message-body" :class="{ streaming: text }" :data-waiting="!text">{{ text || "正在解读…" }}</div>
</template>

<style scoped>
.streaming { white-space: pre-wrap; }
.streaming::after {
  content: "";
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-left: .18em;
  vertical-align: -.12em;
  background: currentColor;
}
@media (prefers-reduced-motion: no-preference) {
  .streaming::after { animation: blink .85s steps(2) infinite; }
}
@keyframes blink { 50% { opacity: 0; } }
</style>
