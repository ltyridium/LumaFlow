<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { invoke } from "../api/studio";
import { edit, fail, state } from "../stores/studio";
import { selectClip } from "../stores/clips";
import { tr } from "../stores/preferences";
import { cardCurve, curveShape, movePoint, setCardCurve } from "../stores/brightnessCurve";
import type { Band, Clip, CurvePoint, EnvelopeShape, Keyframe } from "../types/luma";
import { drag } from "./timelinePointer";
const props = defineProps<{ clip: Clip; band: Band; width?: number }>();
const emit = defineEmits<{ editDimmer: [] }>();
const strip = ref<HTMLElement>();
const curve = computed(() => cardCurve(props.clip));
const draft = shallowRef<CurvePoint[]>();
const preview = shallowRef<{ keys: Keyframe[]; shape: EnvelopeShape }>();
const points = computed(() => draft.value ?? curve.value);
const shape = computed(() => {
  const pts = points.value;
  if (pts) return pts.length ? curveShape(pts) : undefined;
  return preview.value?.shape ?? props.band.envelope;
});
const dragging = ref<number>();
const dense = computed(() => (shape.value?.handles.length ?? 0) * 14 > (props.width ?? Infinity));
const handles = computed(() => {
  const all = shape.value?.handles;
  if (!all) return;
  if (all.length > 12 && state.clip !== props.clip.id && points.value) return [];
  const width = props.width;
  if (!width || all.length <= 2) return all;
  // Collapse only overlapping handles, never polyline vertices or saved keys.
  // Keys at a steep step can be grabbed separately even at the same pixel.
  const gap = dense.value ? 8 : 14;
  const edge = Math.min(gap / 2 + 2, width / 4);
  const x = (t: number) => Math.max(edge, Math.min(width - edge, t * width));
  const row = (i: number) => Math.round(levelAtKey(i) * (dense.value ? 3 : 2));
  const [last, end] = all[all.length - 1];
  const seen = new Map<number, number>();
  return all.filter(([i, t], n) => {
    const y = row(i);
    const pos = x(t);
    if (n && i !== last && i !== dragging.value) {
      if (pos - (seen.get(y) ?? -Infinity) < gap) return false;
      if (y === row(last) && x(end) - pos < gap) return false;
    }
    seen.set(y, pos);
    return true;
  });
});
function levelAtKey(i: number) {
  const keys = preview.value?.keys ?? props.clip.dimmer_envelope;
  return Math.max(0, Math.min(1, points.value?.[i]?.v ?? keys?.[i]?.value ?? 0));
}
const path = computed(() =>
  shape.value?.points
    .map(([x, y]) => x * 1000 + "," + (1 - Math.max(0, Math.min(1, y))) * 100)
    .join(" "),
);
let serial = 0;
function reset() {
  serial++;
  dragging.value = undefined;
  draft.value = undefined;
  preview.value = undefined;
}
watch([() => props.band, () => props.clip], reset);
onBeforeUnmount(reset);

function begin(e: MouseEvent, index?: number) {
  const clip = props.clip;
  if (e.button !== 0 || clip.locked || state.tool !== "选择") return;
  const rect = strip.value!.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  selectClip(clip.id, false);
  const original = curve.value;
  const { start, end } = props.band;
  // Preserve the grab offset when the pointer catches the edge of a handle.
  const originX = shape.value?.handles.find(([i]) => i === index)?.[1];
  const originY = index === undefined ? undefined : levelAtKey(index);
  let pending = 0;
  const cancel = () => {
    if (pending) cancelAnimationFrame(pending);
    reset();
  };
  async function update(ev: MouseEvent, commit: boolean) {
    const turn = ++serial;
    const fraction =
      originX == null
        ? (ev.clientX - rect.left) / rect.width
        : originX + (ev.clientX - e.clientX) / rect.width;
    const brightness =
      originY == null
        ? 1 - (ev.clientY - rect.top) / rect.height
        : originY - (ev.clientY - e.clientY) / rect.height;
    const level = Math.max(0, Math.min(1, brightness));
    const t = Math.max(0, Math.min(1, fraction));
    try {
      if (original) {
        if (curve.value !== original || clip.locked || props.clip !== clip) return cancel();
        if (index === undefined) {
          if (original.some((key) => Math.abs(key.t - t) < 1e-9)) {
            state.status = tr("此位置已有关键帧", "A keyframe already exists here");
            return;
          }
          const insert = original.findIndex((key) => key.t > t);
          const at = insert < 0 ? original.length : insert;
          const interp = original[at - 1]?.interp ?? "linear";
          const next = original.slice();
          next.splice(at, 0, { t, v: level, interp });
          draft.value = next;
        } else {
          draft.value = movePoint(original, index, t, level);
        }
        if (commit) {
          setCardCurve(clip, draft.value);
          draft.value = undefined;
          await edit(true, tr("调整亮度曲线", "Adjust dimmer curve"));
        }
        return;
      }
      const value = await invoke<{ keys: Keyframe[]; shape: EnvelopeShape }>("preview_envelope", {
        id: clip.id,
        index: index ?? null,
        atMs: start + t * (end - start),
        level,
      });
      if (turn !== serial || props.clip !== clip || clip.locked || curve.value) return;
      preview.value = value;
      if (commit) {
        clip.dimmer_envelope = value.keys;
        await edit(true, tr("调整亮度包络", "Adjust dimmer envelope"));
      }
    } catch (err) {
      if (turn === serial) {
        cancel();
        fail(err);
      }
    }
  }
  if (index === undefined) {
    void update(e, true);
    return;
  }
  dragging.value = index;
  drag(
    e as PointerEvent,
    (ev) => {
      if (pending) cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        pending = 0;
        void update(ev, false);
      });
    },
    (ev) => {
      if (pending) cancelAnimationFrame(pending);
      dragging.value = undefined;
      if (ev.clientX === e.clientX && ev.clientY === e.clientY) {
        cancel();
        return;
      }
      void update(ev, true);
    },
    cancel,
  );
}
function onHandleDown(e: PointerEvent, index: number) {
  if (
    e.button !== 0 ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    props.clip.locked ||
    state.tool !== "选择"
  )
    return;
  e.stopPropagation();
  e.preventDefault();
  if (!e.altKey) begin(e, index);
}
function onHandleDblClick(e: MouseEvent) {
  if (e.altKey) return;
  e.stopPropagation();
  if (points.value) emit("editDimmer");
}
function onStripDblClick(e: MouseEvent) {
  if (!e.altKey) return;
  e.stopPropagation();
  begin(e);
}
</script>
<template>
  <div
    class="clip-envelope"
    ref="strip"
    :class="{ adding: !clip.locked && state.tool === '选择', dense, shared: !!points?.length }"
    @dblclick="onStripDblClick($event)"
  >
    <svg v-if="shape" viewBox="0 0 1000 100" preserveAspectRatio="none">
      <polyline :points="path" vector-effect="non-scaling-stroke" />
    </svg>
    <div
      v-for="[i, x] in handles"
      :key="i"
      class="diamond"
      :class="{ locked: clip.locked }"
      :style="{
        left: 100 * x + '%',
        '--x': 100 * x + '%',
        top: 100 * (1 - levelAtKey(i)) + '%',
      }"
      :title="tr('亮度', 'Dimmer') + ' ' + Math.round(levelAtKey(i) * 100) + '%'"
      @pointerdown="onHandleDown($event, i)"
      @dblclick="onHandleDblClick"
    />
  </div>
</template>
<style scoped>
.clip-envelope {
  position: absolute;
  /* The SVG and pointer coordinates use the full time span of the strip. */
  inset: clamp(7px, 100% - 36px, 18px) 0 5px;
  pointer-events: none;
}
.adding::before {
  /* Leave the card's left and right trim cursors exposed. */
  content: "";
  position: absolute;
  inset: -18px min(7px, 25%) -5px;
  pointer-events: auto;
}
.clip-envelope svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
polyline {
  fill: none;
  stroke: #fde047;
  stroke-width: 1.8;
  stroke-linejoin: round;
  filter: drop-shadow(0 1px 1px #130d03);
}
.diamond {
  position: absolute;
  /* Inset just the grip. Its drag origin stays at the actual keyframe. */
  --edge: min(9px, 25%);
  margin-left: clamp(calc(var(--edge) - var(--x)), 0px, calc(100% - var(--edge) - var(--x)));
  width: min(14px, 36%);
  height: 18px;
  display: grid;
  place-items: center;
  transform: translate(-50%, -50%);
  cursor: move;
  touch-action: none;
}
.adding .diamond {
  pointer-events: auto;
}
.clip.selected .diamond {
  z-index: 1;
}
.diamond::before {
  content: "";
  pointer-events: none;
  width: 10px;
  height: 10px;
  box-sizing: border-box;
  transform: rotate(45deg);
  background: #ffe250;
  border: 1.4px solid #211900;
}
.diamond:hover::before {
  background: white;
}
.dense .diamond {
  --edge: min(6px, 25%);
  width: min(8px, 36%);
  height: 12px;
}
.dense .diamond::before {
  width: 6px;
  height: 6px;
}
.clip:not(.selected) .shared:not(:hover) polyline {
  opacity: 0.72;
}
.locked {
  opacity: 0.7;
  cursor: default;
}
</style>
