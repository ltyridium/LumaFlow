<script setup lang="ts">
import { ref } from "vue";
import { tr } from "../stores/preferences";

const props = defineProps<{ laneId: string; initial: number; min?: number; max?: number }>();
const key = "lumaflow.studio.lane." + props.laneId;
function clamp(n: number) {
  return Math.max(props.min ?? 30, Math.min(props.max ?? 420, n));
}
const height = ref(clamp(Number(localStorage.getItem(key)) || props.initial));
const start = ref<{ y: number; height: number }>();
function resize(e: PointerEvent) {
  if (e.button !== 0) return;
  start.value = { y: e.clientY, height: height.value };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function move(e: PointerEvent) {
  if (!start.value) return;
  height.value = clamp(Math.round(start.value.height + e.clientY - start.value.y));
}
function finish() {
  if (!start.value) return;
  localStorage.setItem(key, String(height.value));
  start.value = undefined;
}
function reset() {
  height.value = props.initial;
  localStorage.removeItem(key);
}
</script>
<template>
  <div class="lane" :data-lane="laneId" :style="{ height: height + 'px' }">
    <b>
      <slot name="label" />
      <div
        class="lane-resize"
        :class="{ dragging: !!start }"
        role="separator"
        aria-orientation="horizontal"
        :aria-valuenow="height"
        :title="tr('拖动调整轨高，双击还原', 'Drag to resize, double-click to reset')"
        @pointerdown.stop.prevent="resize"
        @pointermove="move"
        @pointerup="finish"
        @lostpointercapture="finish"
        @dblclick.stop="reset"
      />
    </b>
    <slot />
  </div>
</template>
<style scoped>
.lane-resize {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 6px;
  touch-action: none;
  cursor: ns-resize;
}
.lane-resize::after {
  content: "";
  display: block;
  position: absolute;
  width: 22px;
  bottom: 1px;
  left: calc(50% - 11px);
  height: 2px;
  background: #394152;
}
.lane-resize:hover::after,
.lane-resize.dragging::after {
  width: 100%;
  left: 0;
  background: #60a5fa;
}
</style>
