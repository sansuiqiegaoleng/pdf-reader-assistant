<script setup>
import { ref, watchEffect } from "vue";
import { paintAnswer } from "../math.mjs";

const props = defineProps({
  text: { type: String, default: "" },
  finished: Boolean,
});
const output = ref(null);
watchEffect(() => {
  if (output.value && props.text) paintAnswer(output.value, props.text, { final: props.finished });
}, { flush: "post" });
</script>

<template>
  <div ref="output" class="message-body" :data-waiting="!text">{{ text ? "" : "正在解读…" }}</div>
</template>
