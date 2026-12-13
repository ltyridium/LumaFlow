<script setup lang="ts">
import { computed, ref, toRaw, watchPostEffect } from "vue";
import { tr } from "../stores/preferences";
import { drawLegacy, type LegacyFrames } from "./legacyTimeline";

const props = withDefaults(
  defineProps<{
    frames: LegacyFrames;
    name: string;
    view: { from: number; to: number; scale: number };
    endMs: number;
    scrollLeft?: number;
    stretch?: number;
  }>(),
  { stretch: 1 },
);

// Imported frames are immutable. Never make thousands of channel arrays
// reactive, and never repaint the strip for a playhead change.
const frames = computed(() => toRaw(props.frames));
const start = computed(() => frames.value[0].time_ms);
const px = (ms: number) => (ms * props.view.scale) / 1000;
const canvas = ref<HTMLCanvasElement>();
const region = computed(() => {
  const ratio = window.devicePixelRatio || 1;
  const left = Math.floor(px(Math.max(start.value, props.view.from)) * ratio);
  const right = Math.ceil(px(Math.min(props.endMs, props.view.to)) * ratio);
  return { left: left / ratio, width: (right - left) / ratio, pixels: right - left };
});

watchPostEffect(() => {
  const el = canvas.value;
  if (!el) return;
  const { left, width, pixels } = region.value;
  const ctx = el.getContext("2d");
  if (!ctx || pixels <= 0) return;
  const image = ctx.createImageData(pixels, 10);
  const msPerPx = 1000 / props.view.scale;
  drawLegacy(frames.value, image, left * msPerPx, (width * msPerPx) / pixels);
  ctx.putImageData(image, 0, 0);
});

const labelLeft = computed(() => {
  const clipLeft = px(start.value) * props.stretch;
  const clipWidth = Math.max(0, px(props.endMs - start.value) * props.stretch);
  const raw = (props.scrollLeft ?? 0) - clipLeft;
  return Math.max(0, Math.min(Math.max(0, clipWidth - 120), raw));
});
</script>

<template>
  <div
    v-if="region.pixels > 0"
    class="clip legacy-band"
    :style="{ left: px(start) * stretch + 'px', width: px(endMs - start) * stretch + 'px' }"
  >
    <strong :style="{ left: labelLeft + 'px' }">
      Legacy 10CH · {{ frames.length }} {{ tr("帧", "frames") }} · {{ name }}
    </strong>
    <canvas
      ref="canvas"
      height="10"
      :width="region.pixels"
      :style="{
        left: (region.left - px(start)) * stretch + 'px',
        width: region.width * stretch + 'px',
      }"
    />
  </div>
</template>

<style scoped>
.legacy-band {
  pointer-events: none;
}
.legacy-band strong {
  position: absolute;
  top: 0;
  z-index: 1;
  width: max-content;
}
canvas {
  position: absolute;
  top: 16px;
  height: calc(100% - 16px);
  image-rendering: pixelated;
}
</style>
