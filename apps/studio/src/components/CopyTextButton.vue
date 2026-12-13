<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import { Check, Copy } from "lucide-vue-next";
import { tr } from "../stores/preferences";

const props = defineProps<{ text: string; label: string }>();
const status = ref<"idle" | "copied" | "failed">("idle");
let timer: number;
watch(
  () => props.text,
  () => (status.value = "idle"),
);
onUnmounted(() => window.clearTimeout(timer));
async function copyText() {
  window.clearTimeout(timer);
  try {
    await navigator.clipboard.writeText(props.text);
    status.value = "copied";
  } catch {
    status.value = "failed";
  }
  timer = window.setTimeout(() => (status.value = "idle"), 2400);
}
</script>
<template>
  <button :disabled="!text" aria-live="polite" @click="copyText">
    <Check v-if="status === 'copied'" /><Copy v-else />
    {{
      status === "copied"
        ? tr("已复制", "Copied")
        : status === "failed"
          ? tr("请手动选择并复制", "Select and copy manually")
          : label
    }}
  </button>
</template>
