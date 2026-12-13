<script setup lang="ts">
import { computed, ref, type ComputedRef, type Directive } from "vue";
import { crossfades, type Crossfade } from "../stores/crossfade";
import { curveShape } from "../stores/brightnessCurve";
import { effects, state } from "../stores/studio";
import { clipDynamicSummary, isDimmerCurve, openParamEditor } from "../stores/params";
import { tr } from "../stores/preferences";
import { invalidClips } from "../stores/validation";
import type { Band, Clip, Track } from "../types/luma";
import ClipEnvelope from "./ClipEnvelope.vue";
import { paintStrip, stripHit, tileStrips, type Strip, type StripItem } from "./clipStrip";
import { maxPreviewStretch } from "./timelinePointer";
import type { MovePreview } from "./timelineClipMove";

const props = defineProps<{
  track: Track;
  bands: Map<string, Band>;
  moving?: MovePreview[];
  incoming?: MovePreview[];
  selected: Set<Clip>;
  view: { from: number; to: number; scale: number };
  scale: number;
}>();
const emit = defineEmits<{
  begin: [event: PointerEvent, clip: Clip, track: Track, bounds?: { left: number; width: number }];
}>();

// Preserve track order for overlapping clips. Join the editable clips to the
// immutable Rust snapshot once, independently of scrolling and playback.
const entries = computed(() => {
  const bands = props.bands;
  const items: { clip: Clip; band: Band; order: number }[] = [];
  for (const clip of props.track.clips) {
    const band = bands.get(clip.id);
    if (band) items.push({ clip, band, order: items.length });
  }
  return items;
});
// Mark clips which would otherwise completely hide each other at every zoom.
const stackSizes = computed(() => {
  const counts = new Map<string, number>();
  for (const { band } of entries.value) {
    const key = band.start + "/" + band.end;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
});
// Start times need not be in paint order. A prefix maximum still finds a
// long background clip even when many short accents ended before the view.
const layout = computed(() => {
  const sorted = [...entries.value].sort((a, b) => a.band.start - b.band.start);
  const byId = new Map(sorted.map((entry) => [entry.band.id, entry]));
  const prefixEnd: number[] = [];
  const overlap = new Set<Band>();
  let last: Band | undefined;
  for (const { band } of sorted) {
    if (last && band.start < last.end) {
      overlap.add(last);
      overlap.add(band);
    }
    if (!last || last.end < band.end) last = band;
    prefixEnd.push(last.end);
  }
  return { sorted, byId, prefixEnd, overlap };
});
const overlap = computed(() => layout.value.overlap);
function inView(from: number, to: number, active: string) {
  const { sorted, prefixEnd, byId } = layout.value;
  let lo = 0,
    hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (prefixEnd[mid] <= from) lo = mid + 1;
    else hi = mid;
  }
  const visible = [];
  for (let i = lo; i < sorted.length && sorted[i].band.start < to; i++) {
    if (sorted[i].band.end > from) visible.push(sorted[i]);
  }
  const pinned = active && byId.get(active);
  if (pinned && (pinned.band.start >= to || pinned.band.end <= from)) visible.push(pinned);
  return visible.sort((a, b) => a.order - b.order);
}

// Rust samples each clip in isolation, so a fade in its band starts or ends
// at black. Replace just the overlapping portion on the upper clip.
const pairsByTop = computed(() => {
  const result = new Map<Clip, Crossfade[]>();
  if (!overlap.value.size) return result;
  for (const pair of crossfades(entries.value)) {
    const edges = result.get(pair.top);
    if (edges) edges.push(pair);
    else result.set(pair.top, [pair]);
  }
  return result;
});
// The upper card already paints the X and the whole blend. Only batch a
// lower card when there are no other overlaps to preserve in paint order.
const underlays = computed(() => {
  const result = new Set<Band>();
  if (!pairsByTop.value.size) return result;
  const { sorted, byId, prefixEnd } = layout.value;
  const index = new Map(sorted.map(({ clip }, i) => [clip, i]));
  for (const edges of pairsByTop.value.values()) {
    for (const { left, right, top } of edges) {
      const i = index.get(left)!;
      const lower = top === right ? left : right;
      const { band } = byId.get(lower.id)!;
      if (i && prefixEnd[i - 1] > band.start) continue;
      if (sorted[i + 2] && sorted[i + 2].band.start < band.end) continue;
      result.add(band);
    }
  }
  return result;
});
const presets = computed(() => new Map(state.p?.presets.map((p) => ["preset:" + p.id, p.color])));
function endpoint({ effect }: Crossfade["left"]) {
  const color = presets.value.get(effect.color) ?? effect.color;
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  return { color, dark: 1 - Math.max(0, Math.min(1, effect.dimmer)) };
}
function blendColor(a: string, b: string, v: number) {
  if (v <= 0) return a;
  if (v >= 1) return b;
  return "#" + [1, 3, 5].map((offset) => {
    const from = parseInt(a.slice(offset, offset + 2), 16);
    const to = parseInt(b.slice(offset, offset + 2), 16);
    return Math.round(from + (to - from) * v).toString(16).padStart(2, "0");
  }).join("");
}

function blendBackground({ left, right, top }: Crossfade) {
  const a = endpoint(left);
  const b = endpoint(right);
  if (!a || !b) return;
  // The engine interpolates RGB and dimmer independently, then multiplies.
  const keys = top === right && right.fade_in_curve;
  const shape = keys && keys.length ? curveShape(keys).points : undefined;
  // Duplicate timestamps at a hold boundary give the strip a hard edge.
  const ramp = (at: (progress: number) => string) => {
    const stops = shape
      ? shape.map(([t, v]) => `${at(v)} ${t * 100}%`).join(", ")
      : `${at(0)}, ${at(1)}`;
    return `linear-gradient(to right, ${stops})`;
  };
  const tint = ramp((v) => blendColor(a.color, b.color, v));
  const dark = a.dark || b.dark
    ? ramp((v) => `rgba(0,0,0,${a.dark + (b.dark - a.dark) * v})`) + ", "
    : "";
  return dark + tint;
}

// Each left clip has at most one successor. Keep its normalized paint through
// geometry changes, while Vue tracks edits to the two colors and curve keys.
type Blend = { edge: "left" | "right"; duration: number; background: string };
const blendCache = new WeakMap<Clip, {
  right: Clip;
  top: Clip;
  background: ComputedRef<string | undefined>;
}>();
const movingClips = computed(() => props.moving && new Set(props.moving.map(({ item }) => item)));
function transitionsFor(clip: Clip) {
  const pairs = pairsByTop.value.get(clip);
  if (!pairs) return;
  const moving = movingClips.value;
  const edges: Blend[] = [];
  for (const pair of pairs) {
    const { left, right, top, duration } = pair;
    if (moving?.has(left) !== moving?.has(right)) continue;
    let paint = blendCache.get(left);
    if (!paint || paint.right !== right || paint.top !== top) {
      paint = { right, top, background: computed(() => blendBackground(pair)) };
      blendCache.set(left, paint);
    }
    const background = paint.background.value;
    if (background) edges.push({ edge: top === right ? "left" : "right", duration, background });
  }
  return edges;
}
const canvasAvailable = ref(true);
// Leave room for the title, dimmer handles and trim grips. Reserve cards
// that could cross this threshold before the next bitmap refresh.
const detailWidth = 24;
const batch = computed(() => canvasAvailable.value && entries.value.length >= 80);
function stripItem(clip: Clip, band: Band, scale: number, selected: boolean) {
  const width = (band.end - band.start) * scale;
  if (
    width * maxPreviewStretch >= detailWidth ||
    state.live.clip_overrides[band.id] ||
    invalidClips.value.has(band.id) ||
    !band.rows[0]?.length ||
    !broadcast(band)
  )
    return;
  return { clip, band, x: band.start * scale, width: Math.max(3, width), selected };
}

// Keep a large selection batched while it moves, including clips initially
// outside the viewport. Bound the width of each bitmap even for very long shows.
const groupPreview = computed(() => {
  const group = props.moving ?? props.incoming;
  if (!group || group.length < 2 || !canvasAvailable.value || (props.moving && !batch.value))
    return;
  const scale = props.view.scale / 1000;
  const cards: MovePreview[] = [];
  const items: StripItem[] = [];
  for (const entry of group) {
    const { item, band } = entry;
    const painted = stripItem(item, band, scale, true);
    if (!painted || item.id === state.clip || (props.moving && overlap.value.has(band)))
      cards.push(entry);
    else items.push(painted);
  }
  return { cards, strips: tileStrips(items) };
});
const visible = computed(() => {
  const { view } = props;
  const { from, to } = view;
  const scale = view.scale / 1000;
  const active = props.selected.size ? state.clip : "";
  const result = [];
  const items: StripItem[] = [];
  for (const { clip, band } of inView(from, to, active)) {
    const { start, end } = band;
    const pinned = band.id === active;
    if (batch.value && !pinned) {
      const item = stripItem(clip, band, scale, props.selected.has(clip));
      if (item && (!overlap.value.has(band) || underlays.value.has(band))) {
        // Lift only moving clips out of the background. An individual trim
        // still needs a full card, even on a secondary member of a selection.
        if (item.selected && props.moving && props.moving.length > 1) continue;
        if (!item.selected || props.moving?.[0].item !== clip) {
          items.push(item);
          continue;
        }
      }
    }
    result.push({
      clip,
      band,
      pinned,
      start,
      end,
      layers: overlap.value.has(band) ? (stackSizes.value.get(start + "/" + end) ?? 1) : 1,
    });
  }
  const left = Math.max(0, Math.floor(from * scale));
  const width = Math.max(1, Math.ceil(to * scale) - left);
  return { cards: result, strip: items.length ? { items, left, width } : undefined };
});

// Only the bitmap stretches. Layout titles in screen pixels on every wheel
// step so glyphs, ellipses and trim handles never inherit a scaleX transform.
const stretch = computed(() => props.scale / props.view.scale);
const cards = computed(() => {
  const scale = props.scale / 1000;
  const group = props.moving && (groupPreview.value?.cards ?? props.moving);
  const moving = group && new Set(group.map(({ item }) => item));
  const result = visible.value.cards.map(({ clip, band, start, end, layers, pinned }) => {
    const width = (end - start) * scale;
    const dragging = !!moving?.delete(clip);
    return {
      clip,
      band,
      transitions: transitionsFor(clip),
      dragging,
      layers: dragging ? 1 : layers,
      compact: !dragging && !pinned && width < detailWidth,
      style: {
        left: start * scale + "px",
        width: dragging ? `max(3px, calc(${width}px + var(--clip-dw)))` : Math.max(3, width) + "px",
      },
    };
  });
  // A selection can extend beyond the padded viewport. Keep those moving clips
  // available to slide into view without touching the static strip.
  if (moving?.size) {
    for (const { item: clip, band } of group!) {
      if (!moving.has(clip)) continue;
      result.push({
        clip,
        band,
        transitions: transitionsFor(clip),
        dragging: true,
        layers: 1,
        compact: false,
        style: {
          left: band.start * scale + "px",
          width: Math.max(3, (band.end - band.start) * scale) + "px",
        },
      });
    }
  }
  return result;
});

const vStrip: Directive<HTMLCanvasElement, Strip> = (canvas, { value, oldValue }) => {
  if (value !== oldValue && !paintStrip(canvas, value)) canvasAvailable.value = false;
};
function pointStrip(event: PointerEvent) {
  const canvas = event.currentTarget as HTMLCanvasElement;
  const hit = stripHit(canvas, event.clientX);
  if (event.type === "pointerdown") {
    if (!hit) return; // Empty space starts the usual marquee in the lane.
    event.stopPropagation();
    emit("begin", event, hit.clip, props.track, hit);
    return;
  }
  if (!hit) {
    canvas.title = "";
    canvas.style.cursor = "";
    return;
  }
  const text = title(hit.clip);
  if (canvas.title !== text) canvas.title = text;
  const edge = Math.min(event.clientX - hit.left, hit.left + hit.width - event.clientX);
  canvas.style.cursor = edge < Math.min(7, hit.width / 4) ? "ew-resize" : "grab";
}

// Keep large gradients separate from the changing left/width style. Assigning
// even the same background through a style object re-parses every color stop.
const vBackground: Directive<HTMLElement, string | undefined> = (el, { arg, value, oldValue }) => {
  if (value !== oldValue) el.style[arg === "image" ? "backgroundImage" : "background"] = value ?? "";
};
// Broadcast effects often send exactly the same samples to every channel.
// Share the drawing only when the complete rows match, including their length.
const singleRow = new WeakMap<Band, boolean>();
function broadcast(band: Band) {
  const rows = band.rows;
  if (rows.length < 2) return true;
  let same = singleRow.get(band);
  if (same === undefined) {
    const first = rows[0];
    same = rows.every(
      (row) =>
        row === first || (row.length === first.length && row.every((c, i) => c === first[i])),
    );
    singleRow.set(band, same);
  }
  return same;
}
function displayRows(band: Band) {
  return band.rows.length > 1 && broadcast(band) ? [band.rows[0]] : band.rows;
}
function gradient(row: string[]) {
  if (row.length === 0) return "";
  return row.every((c) => c === row[0])
    ? row[0]
    : "linear-gradient(to right," + row.join(",") + ")";
}
const gradients = new WeakMap<Band, string[]>();
function colors(band: Band) {
  let rows = gradients.get(band);
  if (!rows) {
    const steps = band.color_steps;
    if (steps?.length) {
      // Adjacent ranges share a stop, so even off-grid cuts have a hard edge.
      const stops = steps.map(
        ([at, color], i) => `${color} ${at * 100}% ${(steps[i + 1]?.[0] ?? 1) * 100}%`,
      );
      rows = [`linear-gradient(to right,${stops.join(",")})`];
    } else {
      rows = displayRows(band).map(gradient);
    }
    gradients.set(band, rows);
  }
  return rows;
}

// A narrow clip needs only one hit target. Paint all its channel strips as
// background layers, with at most one sample per potential CSS pixel.
const previews = new WeakMap<Band, string>();
function preview(band: Band) {
  let background = previews.get(band);
  if (background === undefined) {
    const rows = displayRows(band);
    const count = rows.length;
    background = rows
      .map((row, i) => {
        const samples =
          row.length <= 24
            ? row
            : Array.from({ length: 24 }, (_, x) => row[Math.round((x * (row.length - 1)) / 23)]);
        if (count === 1) return gradient(samples);
        const y = (i * 100) / (count - 1);
        return `linear-gradient(to right,${samples.join(",")}) 0 ${y}% / 100% ${100 / count}% no-repeat`;
      })
      .join(",");
    previews.set(band, background);
  }
  return background;
}
function fadeWidth(ms: number) {
  return (ms * props.scale) / 1000 + "px";
}
// Don't traverse the effect parameter tree again just to resize its title.
const badges = new WeakMap<Clip, ComputedRef<string>>();
function title(clip: Clip, transitions?: Blend[]) {
  let badge = badges.get(clip);
  if (!badge) {
    badge = computed(() => {
      const tags = clipDynamicSummary(clip);
      return tags.length ? tags.join("/") + " " : "";
    });
    badges.set(clip, badge);
  }
  const label =
    clip.effect.type === "solid" && clip.dimmer_envelope?.length
      ? tr("亮度包络", "Dimmer envelope")
      : isDimmerCurve(clip.effect)
        ? tr("亮度曲线", "Dimmer curve")
        : effects.value[clip.effect.type];
  let text = (clip.locked ? "🔒 " : "") + badge.value + clip.name + " · " + label;
  for (const { duration, edge } of transitions ?? []) {
    text += "\n" + tr("交叉淡化", "Crossfade") + " · " + Number(duration.toFixed(2)) + " ms";
    if (edge === "left" && clip.fade_in_curve?.length) text += tr(" · 进度曲线", " · Progress curve");
  }
  return text;
}
</script>
<template>
  <canvas
    v-if="visible.strip"
    v-strip="visible.strip"
    class="clip-strip"
    height="41"
    :style="{
      left: visible.strip.left * stretch + 'px',
      width: visible.strip.width * stretch + 'px',
    }"
    @pointermove="pointStrip"
    @pointerdown="pointStrip"
  />
  <canvas
    v-for="strip in groupPreview?.strips"
    :key="strip.left"
    v-strip="strip"
    class="group-preview"
    :class="{ incoming: !!incoming }"
    aria-hidden="true"
    height="41"
    :style="{ left: strip.left * stretch + 'px', width: strip.width * stretch + 'px' }"
  />
  <div
    v-for="{ clip, band, compact, style, layers, dragging, transitions } in cards"
    :key="clip.id"
    :data-clip="clip.id"
    class="clip"
    :class="{
      selected: selected.has(clip),
      dragging,
      compact,
      stacked: layers > 1,
      invalid: invalidClips.has(clip.id),
    }"
    :style="style"
    v-background="compact ? preview(band) : undefined"
    :title="
      layers > 1
        ? clip.name +
          ' · ' +
          layers +
          tr(' 个片段重叠，右键切换', ' stacked clips. Right-click to select')
        : title(clip, transitions)
    "
    @pointerdown.stop="$emit('begin', $event, clip, track)"
    @dblclick.stop="openParamEditor(clip.id)"
  >
    <template v-if="!compact">
      <strong>{{ title(clip) }}</strong>
      <div class="bands">
        <div v-for="(background, i) in colors(band)" :key="i" v-background="background" />
      </div>
      <div
        v-if="clip.fade_in_ms > 0 && !transitions?.some((t) => t.edge === 'left')"
        class="fade-ramp fade-in"
        :style="{ width: fadeWidth(clip.fade_in_ms) }"
      />
      <div
        v-if="clip.fade_out_ms > 0 && !transitions?.some((t) => t.edge === 'right')"
        class="fade-ramp fade-out"
        :style="{ width: fadeWidth(clip.fade_out_ms) }"
      />
      <ClipEnvelope
        :clip="clip"
        :band="band"
        :width="((band.end - band.start) * scale) / 1000"
        @edit-dimmer="openParamEditor(clip.id, 'dimmer')"
      />
    </template>
    <div
      v-for="{ edge, duration, background } in transitions"
      :key="edge"
      class="crossfade"
      aria-hidden="true"
      :style="{ [edge]: 0, width: fadeWidth(duration) }"
      v-background:image="background"
    >
      <svg v-if="(duration * scale) / 1000 >= 5" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d="M0 0 L100 100 M0 100 L100 0" vector-effect="non-scaling-stroke" />
      </svg>
    </div>
    <span v-if="layers > 1" class="layer-count">×{{ layers }}</span>
    <em v-if="state.live.clip_overrides[clip.id]" />
  </div>
  <div
    v-for="{ item, band } in incoming && (groupPreview?.cards ?? incoming)"
    :key="'move:' + item.id"
    class="clip move-preview"
    aria-hidden="true"
    :style="{
      left: (band.start * scale) / 1000 + 'px',
      width: Math.max(3, ((band.end - band.start) * scale) / 1000) + 'px',
    }"
    v-background="preview(band)"
  >
    <strong>{{ title(item) }}</strong>
  </div>
</template>
<style scoped>
/* The lane owns the drag offsets. Inherit them only on the previews so a
   pointer move doesn't invalidate the style of every clip and title. */
@property --clip-dx {
  syntax: "<length>";
  inherits: false;
  initial-value: 0px;
}
@property --clip-dw {
  syntax: "<length>";
  inherits: false;
  initial-value: 0px;
}
.clip.dragging,
.group-preview,
.move-preview {
  --clip-dx: inherit;
  --clip-dw: inherit;
  will-change: transform;
  transform: translateX(var(--clip-dx));
  z-index: 2;
}
.move-preview {
  pointer-events: none;
  outline: 2px dashed #b9dcff;
  outline-offset: -2px;
  opacity: 0.88;
}
.move-preview strong {
  background: #101624bf;
}
.group-preview {
  pointer-events: none;
}
.group-preview.incoming {
  opacity: 0.88;
}
.clip-strip,
.group-preview {
  position: absolute;
  top: 4px;
  height: calc(100% - 8px);
  image-rendering: pixelated;
}
.compact {
  border-radius: 2px;
}
.stacked.selected {
  z-index: 1;
}
.clip.invalid {
  outline: 2px solid #ff706f;
  outline-offset: -2px;
  z-index: 1;
}
.layer-count {
  position: absolute;
  right: 2px;
  top: 1px;
  padding: 0 2px;
  background: #172638;
  color: #f8db9d;
  pointer-events: none;
  font-size: 11px;
}
.crossfade,
.fade-ramp {
  position: absolute;
  top: 16px;
  bottom: 0;
  max-width: 100%;
  pointer-events: none;
}
.compact .crossfade {
  top: 0;
}
.crossfade {
  min-width: 1px;
}
.crossfade svg {
  width: 100%;
  height: 100%;
  display: block;
  stroke: #ffffffcc;
  filter: drop-shadow(0 0 1px #000c);
}
.fade-ramp {
  background: #0a0d1499;
}
.fade-in {
  left: 0;
  clip-path: polygon(0 0, 100% 0, 0 100%);
  border-right: 1px solid #ffffff38;
}
.fade-out {
  right: 0;
  clip-path: polygon(0 0, 100% 0, 100% 100%);
  border-left: 1px solid #ffffff38;
}
</style>
