<script setup lang="ts">
import { timecode } from "./inspectorTime";

defineProps<{ label: string; min?: number }>();
const ms = defineModel<number>({ required: true });
const emit = defineEmits<{ change: [] }>();
function commit(input: HTMLInputElement) {
  if (!input.reportValidity()) {
    input.value = String(ms.value);
    return;
  }
  ms.value = input.valueAsNumber;
  emit("change");
}
</script>
<template>
  <label>
    <span
      >{{ label }} <small>{{ timecode(ms) }}</small></span
    >
    <input
      type="number"
      step="any"
      required
      :min="min"
      :value="ms"
      @change="commit($event.target as HTMLInputElement)"
    />
  </label>
</template>
<style scoped>
small {
  display: block;
  font-variant-numeric: tabular-nums;
}
</style>
