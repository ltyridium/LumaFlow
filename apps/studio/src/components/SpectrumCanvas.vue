<script setup lang="ts">
import { computed, ref, watch, shallowReactive, onBeforeUnmount } from "vue";
import { invoke } from "../api/studio";
import { record } from "../stores/studio";
import { tr } from "../stores/preferences";
import type { Viewport } from "./audioCanvas";

const props = defineProps<
  Viewport & {
    path: string;
    duration: number;
    low: number;
    high: number;
    fscale: string;
    color: string;
  }
>();
const layer = ref<HTMLDivElement>();
const tiles = shallowReactive(new Map<number, HTMLCanvasElement>());
const error = ref("");
const detail = computed(() =>
  props.duration <= 90000 || props.scale > 40 ? "fine" : props.scale > 2 ? "standard" : "overview",
);
const span = computed(() =>
  props.duration <= 90000
    ? props.duration
    : detail.value === "fine"
      ? 15000
      : detail.value === "standard"
        ? 60000
        : 240000,
);
const first = computed(() => Math.floor((props.left * 1000) / props.scale / span.value));
const last = computed(
  () =>
    Math.ceil(
      Math.min(props.duration, ((props.left + props.width) * 1000) / props.scale) / span.value,
    ) - 1,
);
const config = computed(() => ({
  path: props.path,
  options: {
    media_duration_ms: props.duration,
    low: props.low,
    high: props.high,
    fscale: props.fscale,
    color: props.color,
    detail: detail.value,
  },
}));
const missing = computed(() => {
  const indexes: number[] = [];
  for (let i = first.value; i <= last.value; i++) {
    if (!tiles.has(i)) indexes.push(i);
  }
  return indexes;
});

// Tile edges use absolute media time. Native scrolling clips the canvases.
function place(index: number, canvas: HTMLCanvasElement) {
  const left = (index * span.value * props.scale) / 1000;
  const right = (Math.min(props.duration, (index + 1) * span.value) * props.scale) / 1000;
  canvas.style.left = left + "px";
  canvas.style.width = right - left + "px";
}
watch(
  () => props.scale,
  () => {
    for (const [index, canvas] of tiles) place(index, canvas);
  },
);
function nearby(index: number) {
  return index >= first.value - 2 && index <= last.value + 2;
}
function release(keepNearby: boolean) {
  for (const [index, canvas] of tiles) {
    if (keepNearby && nearby(index)) continue;
    tiles.delete(index);
    canvas.remove();
    canvas.width = 0;
  }
}
let timer = 0;
let pending: { index: number; decoding: boolean } | undefined;
function cancel() {
  clearTimeout(timer);
  if (pending && !pending.decoding) void invoke("cancel_audio", { lane: "spectrum" });
  pending = undefined;
}
async function loadVisible() {
  while (missing.value.length) {
    const job = { index: missing.value[0], decoding: false };
    pending = job;
    const { path, options } = config.value;
    try {
      const png = await invoke<ArrayBuffer>("spectrum", {
        path,
        options: { ...options, start_ms: job.index * span.value },
      });
      if (pending !== job) return;
      job.decoding = true;
      const image = await createImageBitmap(new Blob([png], { type: "image/png" }));
      if (pending !== job) {
        image.close();
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      canvas.getContext("2d")!.drawImage(image, 0, 0);
      image.close();
      place(job.index, canvas);
      layer.value!.append(canvas);
      tiles.set(job.index, canvas);
      pending = undefined;
    } catch (e) {
      if (pending !== job) return;
      pending = undefined;
      error.value = String(e);
      record(error.value, "error");
      return;
    }
  }
}
watch(
  [config, first, last],
  ([next], [previous]) => {
    const sameSource = next === previous;
    release(sameSource);
    error.value = "";
    if (
      sameSource &&
      pending &&
      (missing.value.includes(pending.index) || (!missing.value.length && nearby(pending.index)))
    )
      return;
    cancel();
    if (missing.value.length) timer = window.setTimeout(loadVisible, 60);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  cancel();
  release(false);
});
</script>
<template>
  <div ref="layer" class="spectrum-tiles" />
  <small v-if="error || missing.length" :style="{ left: left + 55 + 'px' }" :title="error">
    {{ error || tr("正在生成频谱…", "Computing spectrum…") }}
    <template v-if="!error && last > first"
      >{{ last - first + 1 - missing.length }} / {{ last - first + 1 }}</template
    >
  </small>
</template>
<style scoped>
.spectrum-tiles :deep(canvas) {
  position: absolute;
  top: 0;
  height: 100%;
  pointer-events: none;
}
small {
  background: #10131bc9;
  padding: 2px 5px;
  border-radius: 3px;
  pointer-events: none;
}
</style>
