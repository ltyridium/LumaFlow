<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { state as s, snap } from "../stores/studio";
import { explain } from "../stores/validation";
import { tr } from "../stores/preferences";

const dismissed = ref<string>();
watch(
  () => snap.value.error,
  () => (dismissed.value = undefined),
);
const error = computed(
  () => s.error || (snap.value.error === dismissed.value ? null : snap.value.error),
);
function close() {
  const current = error.value;
  if (s.error === current) s.error = "";
  if (snap.value.error && snap.value.error === current) dismissed.value = snap.value.error;
}
function showLog() {
  close();
  s.activity = "log";
}
watch(
  error,
  (message, _, cleanup) => {
    if (!message) return;
    const timer = setTimeout(close, 8000);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
</script>
<template>
  <div v-if="error" class="alert" role="alert" @click="close">
    <span>{{ explain(error) }}</span>
    <button v-if="s.p && !s.activity" type="button" class="view-log" @click.stop="showLog">
      {{ tr("查看日志", "View log") }}
    </button>
    <button type="button" :aria-label="tr('关闭提示', 'Dismiss notification')" @click.stop="close">
      ×
    </button>
  </div>
</template>
<style scoped>
.alert {
  display: flex;
  align-items: center;
  gap: 10px;
  overflow-wrap: anywhere;
}
.alert span {
  max-height: 9em;
  overflow: auto;
}
.alert button {
  flex: none;
  min-height: 22px;
  padding: 0 6px;
}
.view-log {
  color: #a6caff;
}
</style>
