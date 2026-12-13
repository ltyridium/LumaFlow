<script setup lang="ts">
import { computed } from "vue";
import { Repeat, X } from "lucide-vue-next";
import { time } from "../api/studio";
import { prefs, tr } from "../stores/preferences";
import { seek, send, snap } from "../stores/studio";
import { run, disabled } from "../actions";

const empty = { in_ms: null, out_ms: null, enabled: false };
const area = computed(() => snap.value.work_area ?? empty);
async function toggle() {
  const next = { ...area.value, enabled: !area.value.enabled };
  await send("work_area", { area: next });
  if (next.enabled && next.in_ms != null && !snap.value.playing) await seek(next.in_ms);
}
function stamp(ms: number | null) {
  return ms == null ? "" : " · " + time(ms) + "." + String(Math.floor(ms % 1000)).padStart(3, "0");
}
</script>
<template>
  <div class="row work-area">
    <button
      :class="{ active: area.in_ms != null }"
      :disabled="disabled('markIn')"
      :title="
        tr('在播放头设置入点', 'Mark in at playhead') +
        ' (' +
        prefs.keys.markIn +
        ')' +
        stamp(area.in_ms)
      "
      @click="run('markIn')"
    >
      {{ tr("入点", "In") }}
    </button>
    <button
      :class="{ active: area.out_ms != null }"
      :disabled="disabled('markOut')"
      :title="
        tr('在播放头设置出点', 'Mark out at playhead') +
        ' (' +
        prefs.keys.markOut +
        ')' +
        stamp(area.out_ms)
      "
      @click="run('markOut')"
    >
      {{ tr("出点", "Out") }}
    </button>
    <button
      :class="{ active: area.enabled }"
      :aria-pressed="area.enabled"
      :disabled="area.in_ms == null || area.out_ms == null"
      :title="tr('循环播放入点到出点', 'Loop the work area')"
      @click="toggle"
    >
      <Repeat />{{ tr("循环", "Loop") }}
    </button>
    <button
      v-if="area.in_ms != null || area.out_ms != null"
      :title="tr('清除工作区', 'Clear work area')"
      @click="run('clearArea')"
    >
      <X />
    </button>
  </div>
</template>
<style scoped>
.work-area {
  gap: 2px;
}
.work-area button {
  padding-inline: 6px;
}
</style>
