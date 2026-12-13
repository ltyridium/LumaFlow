<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { drag, maxZoom } from "./timelinePointer";
import { tr } from "../stores/preferences";
const props = defineProps<{
  left: number;
  viewport: number;
  duration: number;
  scale: number;
  playhead: number;
  scroll?: HTMLElement;
}>();
const emit = defineEmits<{ view: [zoom: number, left: number] }>();
const total = computed(() => (props.duration * props.scale) / 1000);
const extent = computed(() => Math.min(1, props.viewport / total.value));
const start = computed(() => Math.min(1 - extent.value, props.left / total.value));
const pct = (n: number) => n * 100 + "%";
const below = ref(0);
const canReturn = ref(false);
watch(
  () => props.scroll,
  (scroll, _, onCleanup) => {
    below.value = 0;
    canReturn.value = false;
    const lanes = scroll?.querySelector<HTMLElement>(".lanes");
    if (!scroll || !lanes) return;
    let lastTop = -1;
    const measure = () => {
      lastTop = scroll.scrollTop;
      const bottom = Math.round(lastTop) + scroll.clientHeight;
      const tracks = lanes.querySelectorAll<HTMLElement>(":scope > .track");
      let count = 0;
      if (scroll.clientHeight && bottom < scroll.scrollHeight) {
        // Track offsets are relative to .lanes. Include a partially clipped last row.
        for (let i = tracks.length - 1; i >= 0; i--) {
          const row = tracks[i];
          if (row.offsetTop + row.offsetHeight <= bottom) break;
          count++;
        }
      }
      below.value = count;
      canReturn.value = tracks.length > 0 && lastTop > 0;
    };
    const onScroll = () => {
      if (scroll.scrollTop !== lastTop) measure();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    observer.observe(lanes);
    scroll.addEventListener("scroll", onScroll, { passive: true });
    measure();
    onCleanup(() => {
      observer.disconnect();
      scroll.removeEventListener("scroll", onScroll);
    });
  },
  { immediate: true, flush: "post" },
);
function pageTracks() {
  const scroll = props.scroll;
  if (!scroll) return;
  const pinned = scroll.querySelector<HTMLElement>(".pinned")?.offsetHeight ?? 0;
  const page = scroll.clientHeight - pinned;
  scroll.scrollTop = below.value
    ? Math.min(
        scroll.scrollHeight - scroll.clientHeight,
        scroll.scrollTop + (page > 0 ? page : scroll.clientHeight),
      )
    : 0;
}
function begin(e: PointerEvent) {
  if (e.button !== 0) return;
  const rail = e.currentTarget as HTMLElement;
  const rect = rail.getBoundingClientRect();
  const mode = (e.target as HTMLElement).dataset.mode;
  const width = extent.value;
  if (width === 1 && (!mode || mode === "pan")) return;
  const from = mode ? start.value : (e.clientX - rect.left) / rect.width - width / 2;
  const to = from + width;
  const min = Math.min(1, (props.viewport * 1000) / (maxZoom * props.duration));
  function move(ev: PointerEvent) {
    const delta = (ev.clientX - e.clientX) / rect.width;
    let a = from,
      b = to;
    if (mode === "left") a = Math.max(0, Math.min(to - min, from + delta));
    else if (mode === "right") b = Math.min(1, Math.max(from + min, to + delta));
    else {
      a = Math.max(0, Math.min(1 - width, from + delta));
      emit("view", props.scale, a * total.value);
      return;
    }
    const zoom = (props.viewport * 1000) / ((b - a) * props.duration);
    emit("view", Math.min(maxZoom, zoom), (a * props.viewport) / (b - a));
  }
  if (!mode) move(e);
  drag(e, move, move, () => {});
}
</script>
<template>
  <div class="navigator">
    <span>{{ scale.toFixed(1) }} px/s</span>
    <div
      class="rail"
      @pointerdown.prevent="begin"
      :title="tr('拖动中间平移，拖动两端缩放', 'Drag to pan, pull either end to zoom')"
    >
      <div class="window" data-mode="pan" :style="{ left: pct(start), width: pct(extent) }">
        <div class="knob first" data-mode="left"></div>
        <div class="knob last" data-mode="right"></div>
      </div>
      <div class="needle" :style="{ left: pct(Math.min(1, playhead / duration)) }" />
    </div>
    <button
      v-if="below || canReturn"
      type="button"
      class="track-jump"
      :title="
        below ? tr('查看下方灯光轨', 'Show lighting tracks below') : tr('回到顶部', 'Back to top')
      "
      @click="pageTracks"
    >
      {{
        below
          ? tr(`↓ 下方 ${below} 轨`, `↓ ${below} ${below === 1 ? "track" : "tracks"} below`)
          : tr("↑ 回顶部", "↑ Back to top")
      }}
    </button>
  </div>
</template>
<style scoped>
.navigator {
  display: flex;
  flex: none;
  align-items: center;
  background: #15181f;
  height: 22px;
  border-top: 1px solid var(--edge);
  padding-right: 12px;
}
.navigator span {
  width: 122px;
  flex: none;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  border-right: 1px solid var(--edge);
  background: var(--panel);
  color: #8795aa;
  font:
    11px Consolas,
    monospace;
}
.rail {
  position: relative;
  flex: 1;
  height: 11px;
  margin: 0 8px;
  background: #0b0f15;
  border-radius: 6px;
  touch-action: none;
  cursor: pointer;
}
.track-jump {
  flex: none;
  min-width: 72px;
  min-height: 19px;
  padding: 0 6px;
  color: #a2d3ff;
  border-color: #35526e;
  background: #192d42;
  font-size: 11px;
}
.track-jump:hover {
  background: #254566;
}
.window {
  position: absolute;
  height: 100%;
  border-radius: 5px;
  background: #536078;
  cursor: grab;
}
.window:hover {
  background: #63728b;
}
.knob {
  position: absolute;
  top: -1px;
  height: 13px;
  width: 10px;
  background: #a3afc1;
  border-radius: 5px;
  border: 1px solid #111825;
  cursor: ew-resize;
}
.first {
  left: -5px;
}
.last {
  right: -5px;
}
.knob:hover {
  background: #89ccff;
}
.needle {
  position: absolute;
  height: 100%;
  width: 2px;
  background: #52baff;
  pointer-events: none;
}
</style>
