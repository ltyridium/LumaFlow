<script setup lang="ts">
import { prefs, snapLabel, snapOptions, tr, timelineLanes } from "../stores/preferences";
import { computed, reactive, ref, shallowRef, toRaw, toRef, nextTick, watch } from "vue";
import { audioOnly } from "../stores/monitor";
import { durationHint, insertItem, insertionTarget, insertionTrack } from "../stores/insertion";
import { beginTransfer, transfer } from "./timelineTransfer";
import { timecode } from "./inspectorTime";
import {
  ContextMenuRoot,
  ContextMenuTrigger,
  ContextMenuPortal,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from "reka-ui";
import { clipboard, pasteClips, selectClip } from "../stores/clips";
import { openParamEditor } from "../stores/params";
import { disabled, run, labels } from "../actions";
import {
  SkipBack,
  Play,
  Pause,
  Square,
  LightbulbOff,
  Magnet,
  Plus,
  Scissors,
  MousePointer2,
  Sparkles,
  ChevronLeft,
  ChevronRight,
} from "lucide-vue-next";
import {
  state as s,
  clipIndex,
  bandIndex as bands,
  selection,
  line,
  snap,
  edit,
  editTiming,
  seek,
  send,
  effects,
  play,
  stop,
  audio,
  release,
  live,
  setLocked,
  addSong,
  openAnalysis,
  fail,
} from "../stores/studio";
import type { Clip, MarkerSpan, SongRegion, Track } from "../types/luma";
import { uid, time, point, copy } from "../api/studio";
import WaveformLanes from "./WaveformLanes.vue";
import WorkAreaControls from "./WorkAreaControls.vue";
import TimelineClips from "./TimelineClips.vue";
import { stripHit } from "./clipStrip";
import LegacyBand from "./LegacyBand.vue";
import TimelineNavigator from "./TimelineNavigator.vue";
import TimelineLane from "./TimelineLane.vue";
import { drag, labelWidth, maxZoom, useTimelinePointer } from "./timelinePointer";
import { planMove, type MovePreview } from "./timelineClipMove";
const scale = toRef(s, "zoom");
const scroll = ref<HTMLElement>();
const ctx = reactive({
  kind: "ruler" as "clip" | "track" | "ruler",
  ms: 0,
  trackId: "",
  clipId: "",
  songId: "",
  sectionId: "",
});
const ctxClip = computed(() => (ctx.clipId ? clipIndex.value.get(ctx.clipId)?.clip : undefined));
const ctxTrack = computed(() => s.p?.tracks.find((t) => t.id === ctx.trackId));
const ctxSong = computed(() => s.p?.songs.find((a) => a.id === ctx.songId));
const ctxSection = computed(() =>
  sections.value.find((m) => m.song_id === ctx.songId && m.id === ctx.sectionId),
);
const ctxCanSplit = computed(() => {
  const c = ctxClip.value;
  if (!c || c.locked) return false;
  const b = bands.get(c.id);
  return !!b && ctx.ms > b.start + 5 && ctx.ms < b.end - 5;
});
function captureContext(e: MouseEvent) {
  ctx.ms = position(e);
  const el = e.target as HTMLElement | null;
  const clipEl = el?.closest?.("[data-clip]") as HTMLElement | null;
  const laneEl = el?.closest?.("[data-lane]") as HTMLElement | null;
  const laneId = laneEl?.dataset.lane ?? "";
  const clipId =
    clipEl?.dataset.clip ??
    (el instanceof HTMLCanvasElement ? stripHit(el, e.clientX)?.clip.id : undefined);
  if (clipId) {
    ctx.kind = "clip";
    ctx.clipId = clipId;
    ctx.trackId = laneId.startsWith("track:") ? laneId.slice(6) : "";
    if (!s.selectedClips.includes(ctx.clipId)) selectClip(ctx.clipId, false);
  } else if (laneId.startsWith("track:")) {
    ctx.kind = "track";
    ctx.trackId = laneId.slice(6);
    ctx.clipId = "";
  } else {
    ctx.kind = "ruler";
    ctx.trackId = "";
    ctx.clipId = "";
  }
  const marker = el?.closest<HTMLElement>("[data-song]");
  ctx.sectionId = marker?.dataset.section ?? "";
  ctx.songId =
    marker?.dataset.song ??
    s.p?.songs.find((a) => a.start_ms <= ctx.ms && ctx.ms < a.end_ms)?.id ??
    "";
}
const overlapping = computed(
  () =>
    ctxTrack.value?.clips
      .filter((clip) => {
        const band = bands.get(clip.id);
        return band && band.start <= ctx.ms && ctx.ms < band.end;
      })
      .reverse() ?? [],
);
async function splitContextClip() {
  const c = ctxClip.value;
  const t = ctxTrack.value ?? (c && clipIndex.value.get(c.id)?.track);
  if (!c || !t || c.locked) return;
  const r = c.range;
  const q = r.base === "music" ? await point(ctx.ms, r.song_id, s.snap) : Math.round(ctx.ms);
  await splitClip(c, t, q);
}
async function splitClip(c: Clip, t: Track, q: number) {
  const r = c.range;
  const a = r.base === "music" ? r.start_qbeat : r.start_ms;
  const len = r.base === "music" ? r.duration_qbeats : r.duration_ms;
  if (!(q > a && q < a + len)) return;
  const tail = copy(c);
  tail.id = uid();
  tail.source_offset += q - a;
  tail.fade_in_ms = 0;
  delete tail.fade_in_curve;
  c.fade_out_ms = 0;
  if (r.base === "music" && tail.range.base === "music") {
    r.duration_qbeats = q - a;
    tail.range.start_qbeat = q;
    tail.range.duration_qbeats = a + len - q;
  } else if (r.base === "media" && tail.range.base === "media") {
    r.duration_ms = q - a;
    tail.range.start_ms = q;
    tail.range.duration_ms = a + len - q;
  }
  t.clips.splice(t.clips.indexOf(c) + 1, 0, tail);
  await edit(true, tr("切分片段", "Split clip"));
}
function toggleContextOverride() {
  const c = ctxClip.value;
  if (!c) return;
  if (s.live.clip_overrides[c.id]) delete s.live.clip_overrides[c.id];
  else s.live.clip_overrides[c.id] = copy(c.effect);
  void live();
}
async function setContextBound(edge: "in_ms" | "out_ms") {
  const cur = snap.value.work_area ?? {
    in_ms: null,
    out_ms: null,
    enabled: false,
  };
  const next = { ...cur, [edge]: Math.round(ctx.ms) };
  if (next.in_ms != null && next.out_ms != null && next.out_ms <= next.in_ms) {
    if (edge === "in_ms") next.out_ms = null;
    else next.in_ms = null;
    next.enabled = false;
  }
  await send("work_area", { area: next });
}
function addNewTrack() {
  const id = uid();
  s.p!.tracks.push({
    id,
    name: tr("轨道 ", "Track ") + (s.p!.tracks.length + 1),
    muted: false,
    clips: [],
  });
  activateTrack(id);
  void edit(true, tr("添加轨道", "Add track"));
}
function activateTrack(id: string) {
  s.activeTrack = id;
  s.clip = "";
  s.selectedClips = [];
}
const landing = ref("");
const editable = computed(() => s.p!.tracks.filter((t) => !t.legacy));
const layersEditable = computed(() => !snap.value.connected && !snap.value.playing && !solo.value);
function priority(t: Track) {
  if (t.legacy) return tr("旧版底图", "Legacy base");
  const index = editable.value.indexOf(t);
  return index === 0 ? tr("L1 底轨", "L1 Base") : "L" + (index + 1) + tr(" 覆盖", " Overlay");
}
function moveLayer(id: string, destination: number) {
  const ordered = [...editable.value];
  const index = ordered.findIndex((t) => t.id === id);
  if (!layersEditable.value || index < 0 || index === destination || !ordered[destination]) return;
  ordered.splice(destination, 0, ordered.splice(index, 1)[0]);
  // Legacy sources have a separate fixed stacking rule. Keep their slots intact.
  let n = 0;
  s.p!.tracks = toRaw(s.p!.tracks).map((t) => (t.legacy ? t : toRaw(ordered[n++])));
  activateTrack(id);
  s.status = tr(
    "已调整叠加顺序 · 下轨覆盖上轨",
    "Order changed · lower tracks overlay upper tracks",
  );
  void edit(true, tr("调整轨道层级", "Reorder tracks"));
}
function revealClip(id: string) {
  const band = bands.get(id);
  const element = scroll.value;
  if (band) {
    const x = px(band.start);
    if (element && (x < left.value || x > left.value + viewport.value - 24))
      element.scrollLeft = Math.max(0, x - 36);
    if (!snap.value.playing && !snap.value.connected) void seek(band.start).catch(fail);
  }
  if (!element) return;
  const row = Array.from(element.querySelectorAll<HTMLElement>(".track")).find(
    (node) => node.dataset.lane === "track:" + s.activeTrack,
  );
  if (row)
    element.scrollTop =
      row.offsetTop - (element.querySelector<HTMLElement>(".pinned")?.offsetHeight ?? 0);
}
defineExpose({ revealClip });
const renamingTrackId = ref("");
const renamingName = ref("");
function startRenameTrack(t: Track) {
  renamingTrackId.value = t.id;
  renamingName.value = t.name;
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>(".track-rename");
    input?.focus();
    input?.select();
  });
}
function commitRenameTrack(t: Track) {
  if (renamingTrackId.value !== t.id) return;
  const next = renamingName.value.trim();
  renamingTrackId.value = "";
  if (next && next !== t.name) {
    t.name = next;
    void edit(true, tr("重命名轨道", "Rename track"));
  }
}
function canDeleteTrack(t?: Track) {
  if (!t || !s.p) return false;
  if (t.clips.some((c) => c.locked)) return false;
  if (t.legacy) return true;
  return s.p.tracks.filter((x) => !x.legacy).length > 1;
}
function deleteTrack(t: Track) {
  if (!canDeleteTrack(t) || !s.p) return;
  const removedIds = new Set(t.clips.map((c) => c.id));
  if (removedIds.has(s.clip)) s.clip = "";
  s.selectedClips = s.selectedClips.filter((id) => !removedIds.has(id));
  if (solo.value?.id === t.id) solo.value = undefined;
  s.p.tracks = toRaw(s.p.tracks).filter((x) => x.id !== t.id);
  void edit(true, tr("删除轨道", "Delete track"));
}
async function addSongAtContext() {
  await seek(ctx.ms);
  await addSong();
}
function setContextFirstBeat() {
  const song = ctxSong.value;
  if (!song) return;
  song.anchor_ms = Math.round(ctx.ms);
  void edit(true, tr("设置歌曲首拍", "Set first beat"));
}
const duration = computed(() => {
  const end = Math.max(
    line.value.duration,
    audio.value?.report.duration_ms ?? 0,
    s.p?.media?.duration_ms ?? 0,
  );
  return end > 0 ? end + 1000 : 90000;
});
const {
  left,
  viewport,
  minZoom,
  zooming,
  renderScale,
  playhead,
  px,
  position,
  navigateView,
  wheel,
  slider,
  area,
  rangeDrag,
  scrub,
  boxSelect,
  marquee,
} = useTimelinePointer(scroll, duration);
const width = computed(() => px(duration.value));
const lanes = computed(() => {
  const tracks = s.p!.tracks;
  return [...tracks.filter((t) => !t.legacy), ...tracks.filter((t) => t.legacy).reverse()];
});
const stamps = computed(() => {
  const step =
    [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600].find(
      (n) => n * scale.value >= 72,
    ) ?? 7200;
  const start = Math.ceil(left.value / scale.value / step);
  return Array.from({ length: Math.ceil(viewport.value / scale.value / step) + 1 }, (_, i) =>
    Math.round((start + i) * step * 1000),
  ).filter((t) => px(t) <= left.value + viewport.value - 24);
});
// Rust emits beats in project song order, which may differ from media order.
const grid = computed(() => line.value.ticks);
const beatTimes = computed(() => {
  const sorted = [...grid.value].sort((a, b) => a[0] - b[0]);
  return sorted.map(([ms, label], i) => {
    const main = label.endsWith(".1");
    return {
      ms,
      main,
      text: main ? label.slice(0, -2) : label.slice(label.indexOf(".")),
      gap: Math.min(ms - (sorted[i - 1]?.[0] ?? ms), (sorted[i + 1]?.[0] ?? Infinity) - ms),
    };
  });
});
// Thin once per zoom, anchored to the actual beat times. Starting over at the
// left edge would renumber the whole ruler every time a bar scrolled out.
const spacedBeats = computed(() => {
  const zoom = scale.value;
  let lastBar = -Infinity;
  return beatTimes.value.filter(({ ms, main, gap }) => {
    if (!main) return gap * zoom >= 22000;
    if ((ms - lastBar) * zoom < 36000) return false;
    lastBar = ms;
    return true;
  });
});
const tickRange = computed<{ lo: number; hi: number }>((previous) => {
  const ticks = spacedBeats.value;
  const start = left.value;
  const end = start + viewport.value;
  const zoom = scale.value;
  let lo = 0,
    hi = ticks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((ticks[mid].ms * zoom) / 1000 < start) lo = mid + 1;
    else hi = mid;
  }
  hi = lo;
  while (hi < ticks.length && (ticks[hi].ms * zoom) / 1000 <= end) hi++;
  // Keep the three grid layers untouched until a tick enters or leaves.
  return previous?.lo === lo && previous.hi === hi ? previous : { lo, hi };
});
const ticks = computed(() => {
  const { lo, hi } = tickRange.value;
  const zoom = scale.value;
  return spacedBeats.value.slice(lo, hi).map(({ ms, main, text, gap }) => ({
    ms,
    main,
    x: (ms * zoom) / 1000,
    text: main || gap * zoom >= 24000 ? text : "",
  }));
});
const playheadVisible = computed(() => {
  const x = px(playhead.value);
  return x >= left.value && x <= left.value + viewport.value;
});
const currentSongId = computed(() => snap.value.song_id);
const currentSong = computed(() => s.p?.songs.find((song) => song.id === currentSongId.value));
const markers = computed(() => line.value.markers);
const sections = computed(() => [...(markers.value ?? [])].sort((a, b) => a.start_ms - b.start_ms));
// Retain the same mounted items while the viewport stays inside the padding.
const windowMs = computed<{ from: number; to: number; scale: number }>((previous) => {
  const msPerPx = 1000 / scale.value;
  const start = left.value * msPerPx;
  const end = (left.value + viewport.value) * msPerPx;
  const zoom = renderScale.value;
  if (
    previous?.scale === zoom &&
    start >= previous.from + 32 * msPerPx &&
    end <= previous.to - 32 * msPerPx &&
    (zooming.value || previous.to - previous.from <= (viewport.value * 2 + 512) * msPerPx)
  )
    return previous;
  return {
    from: start - 256 * msPerPx,
    to: end + 256 * msPerPx,
    scale: zoom,
  };
});
const stretch = computed(() => scale.value / renderScale.value);
const layerStyle = computed(() =>
  !zooming.value
    ? undefined
    : {
        transform: `scaleX(${stretch.value})`,
        transformOrigin: "left",
        willChange: "transform",
        flex: `0 0 ${Math.max(width.value, viewport.value) / stretch.value}px`,
      },
);
const visibleSections = computed(() => {
  const { from, to } = windowMs.value;
  return sections.value.filter((m) => m.start_ms < to && m.end_ms > from);
});
const visibleSongs = computed(() => {
  const { from, to } = windowMs.value;
  return s.p!.songs.filter((song) => song.start_ms < to && song.end_ms > from);
});
const currentSection = computed(() => {
  const ms = playhead.value;
  return sections.value.find((m) => m.start_ms <= ms && ms < m.end_ms);
});
const sectionFilter = ref<"all" | "verse" | "chorus">("all");
const destinations = computed(() => {
  if (sectionFilter.value === "all") return sections.value;
  const pattern = sectionFilter.value === "verse" ? /^(主歌|verse)/i : /^(副歌|chorus)/i;
  return sections.value.filter((m) => pattern.test(m.name.trim()));
});
const previousSection = computed(() => {
  const list = destinations.value;
  const ms = playhead.value + 0.5;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].end_ms <= ms) return list[i];
  }
});
const nextSection = computed(() => {
  const ms = playhead.value + 0.5;
  return destinations.value.find((m) => m.start_ms > ms);
});
function focusRange(range: SongRegion | MarkerSpan) {
  const seconds = (range.end_ms - range.start_ms) / 1000;
  const zoom = Math.min(maxZoom, (viewport.value * 0.9) / seconds);
  navigateView(zoom, Math.max(0, (range.start_ms * zoom) / 1000 - viewport.value * 0.05));
}
function selectSong(id: string) {
  s.song = id;
  s.clip = "";
  s.selectedClips = [];
}
function focusCurrentSong() {
  if (!currentSong.value) return;
  selectSong(currentSong.value.id);
  focusRange(currentSong.value);
}
function jumpSong(event: Event) {
  const song = s.p!.songs.find((item) => item.id === (event.target as HTMLSelectElement).value);
  if (song) void jumpRange(song, "focus").catch(fail);
}
async function jumpRange(range: SongRegion | MarkerSpan, mode: "seek" | "focus" | "loop") {
  const work = snap.value.work_area;
  const start = range.start_ms;
  const section = "song_id" in range;
  const follows =
    section &&
    mode === "focus" &&
    work?.enabled &&
    sections.value.some((m) => m.start_ms === work.in_ms && m.end_ms === work.out_ms);
  if (mode === "loop" || follows) {
    await send("work_area", {
      area: { in_ms: start, out_ms: range.end_ms, enabled: true },
    });
    if (mode === "loop" && s.media && !audioOnly.value) s.monitor = "并排";
  } else if (work?.enabled && (start < work.in_ms! || start >= work.out_ms!)) {
    await send("work_area", { area: { ...work, enabled: false } });
  }
  selectSong(section ? range.song_id : range.id);
  if (mode !== "seek") focusRange(range);
  await seek(start);
}
function rect(start: number, end: number) {
  return {
    left: px(start) + "px",
    width: Math.max(3, px(end - start)) + "px",
  };
}
const workRange = computed(() => {
  const start = area.value?.in_ms;
  const end = area.value?.out_ms;
  return start == null || end == null ? null : rect(start, end);
});
const workRangeClamped = computed(() => {
  const start = area.value?.in_ms;
  const end = area.value?.out_ms;
  if (start == null || end == null) return null;
  const a = Math.max(px(start), left.value);
  const b = Math.min(px(end), left.value + viewport.value);
  return b > a ? { left: a + "px", width: b - a + "px" } : null;
});
const hover = ref<{
  track: string;
  ms: number;
  message: string;
  blocked: boolean;
}>();
function previewDrop(e: PointerEvent, t: Track) {
  const ms = position(e);
  const target = insertionTarget.value;
  const reason = t.legacy
    ? tr("旧版轨道只读，请拖至灯光轨", "Read-only legacy track. Use a lighting track.")
    : !target
      ? tr("请先将选灯建组", "Group the selected lights first")
      : "";
  hover.value = {
    track: t.id,
    ms,
    blocked: !!reason,
    message:
      reason ||
      ["≈ " + timecode(ms), target?.name, durationHint(ms), t.muted ? tr("已静音", "Muted") : ""]
        .filter(Boolean)
        .join(" · "),
  };
}
watch(
  transfer,
  (item) => {
    hover.value = undefined;
    landing.value = "";
    if (!item || !item.hit || !scroll.value?.contains(item.hit)) return;
    const row = item.hit.closest<HTMLElement>(".track[data-lane]");
    const track = row && lanes.value.find((t) => "track:" + t.id === row.dataset.lane);
    if (!track) return;
    if (item.kind === "layer") {
      if (!layersEditable.value || track.legacy) return;
      if (item.drop) moveLayer(item.value, editable.value.indexOf(track));
      else landing.value = track.id;
    } else if (item.hit.closest(".track > div")) {
      if (item.drop) void insertItem(item.value, position(item.at), track);
      else previewDrop(item.at, track);
    }
  },
  { flush: "sync" },
);
// A drag changes only two CSS lengths on the affected lanes. Membership is
// stable until the pointer crosses a track; the canvases never depend on dx.
const motion = shallowRef<{
  shift: number;
  rows: Map<string, MovePreview[]>;
  offset: { x: number; width: number };
}>();
function motionStyle(id: string) {
  const preview = motion.value;
  if (!preview?.rows.has(id)) return;
  return {
    "--clip-dx": px(preview.offset.x) + "px",
    "--clip-dw": px(preview.offset.width) + "px",
  };
}
// Keep idle tracks' props stable when the primary selection changes.
const noSelection = new Set<Clip>();
const selectedByTrack = computed(() => {
  const groups = new Map<Track, Set<Clip>>();
  for (const clip of selection.value) {
    const owner = clipIndex.value.get(clip.id)?.track;
    if (!owner) continue;
    let group = groups.get(owner);
    if (!group) {
      group = new Set();
      groups.set(owner, group);
    }
    group.add(clip);
  }
  return groups;
});
function trackAt(ev: PointerEvent, source: Track) {
  // Pointer capture keeps event.target on the source even over another lane.
  const doc = scroll.value?.ownerDocument;
  if (!doc?.elementFromPoint) return source;
  const hit = doc.elementFromPoint(ev.clientX, ev.clientY);
  const row = hit?.closest<HTMLElement>(".track[data-lane]");
  if (!row || !scroll.value?.contains(row) || hit?.closest(".track > b")) return;
  return lanes.value.find((track) => "track:" + track.id === row.dataset.lane);
}
function begin(e: PointerEvent, c: Clip, t: Track, stripBounds?: { left: number; width: number }) {
  const selected = s.selectedClips.includes(c.id) && selection.value.includes(c);
  if (e.button === 2) {
    if (!selected) selectClip(c.id, false);
    return;
  }
  if (e.button !== 0) return;
  if (e.ctrlKey || e.metaKey || e.shiftKey) {
    selectClip(c.id, true);
    return;
  }
  if (!selected || s.tool === "切分") selectClip(c.id, false);
  if (c.locked || t.legacy) return;
  const b = bands.get(c.id);
  if (!b) return;
  const node = e.currentTarget as HTMLElement;
  const bounds = stripBounds ?? node.getBoundingClientRect();
  const edge = e.clientX - bounds.left;
  const grip = Math.min(7, bounds.width / 4);
  const mode =
    s.tool === "切分"
      ? "cut"
      : edge < grip
        ? "left"
        : edge > bounds.width - grip
          ? "right"
          : "move";
  const group = mode === "move" ? selection.value : [c];
  if (group.some((item) => item.locked || !bands.has(item.id))) {
    s.status = tr("选区含锁定片段，无法整体移动", "Selection contains locked clips");
    return;
  }
  const move = mode === "move" ? planMove(c, t, group, editable.value, bands) : undefined;
  if (mode === "move" && !move) return;
  const origin = position(e);
  const minDelta = -Math.min(...group.map((item) => bands.get(item.id)!.start));
  const delta = reactive({ x: 0, width: 0 });
  function offset(ev: PointerEvent) {
    const dx = position(ev) - origin;
    if (mode !== "move") return dx;
    return Math.abs(px(dx)) < 3 ? 0 : Math.max(minDelta, dx);
  }
  const clear = () => {
    if (motion.value && motion.value.offset !== delta) return;
    motion.value = undefined;
    hover.value = undefined;
  };
  function destination(ev: PointerEvent) {
    const target = trackAt(ev, t);
    const shift = target && move?.shiftTo(target);
    const reason = target?.legacy
      ? tr("旧版轨道只读，请拖至灯光轨", "Use a writable lighting track")
      : tr("轨道不足，无法整体移动", "Not enough tracks for this selection");
    return { target, shift, reason };
  }
  drag(
    e,
    (ev) => {
      if (mode === "cut") return;
      const dx = offset(ev);
      if (move) {
        const { target, shift, reason } = destination(ev);
        hover.value = undefined;
        if (shift === undefined || (!shift && !dx)) {
          clear();
          if (target && shift === undefined)
            hover.value = { track: target.id, ms: position(ev), message: reason, blocked: true };
          return;
        }
        if (motion.value?.shift !== shift || motion.value.offset !== delta)
          motion.value = { shift, rows: move.preview(shift), offset: delta };
        delta.x = dx;
        return;
      }
      if (motion.value?.offset !== delta)
        motion.value = { shift: 0, rows: new Map([[t.id, [{ item: c, band: b }]]]), offset: delta };
      const duration = b.end - b.start;
      delta.x = mode === "left" ? Math.max(-b.start, Math.min(dx, duration)) : 0;
      delta.width = mode === "left" ? -delta.x : Math.max(dx, -duration);
    },
    async (ev) => {
      const dx = offset(ev);
      if (move) {
        const { target, shift, reason } = destination(ev);
        if (shift === undefined || (!shift && !dx)) {
          clear();
          if (shift !== undefined) selectClip(c.id, false);
          else if (target) s.status = reason;
          return;
        }
        try {
          await move.commit(shift, dx, minDelta, clear);
        } catch (error) {
          clear();
          fail(error);
        }
        return;
      }
      if (mode !== "cut" && Math.abs(px(dx)) < 3) {
        clear();
        selectClip(c.id, false);
        return;
      }
      const ms = mode === "cut" ? origin : Math.max(0, (mode === "right" ? b.end : b.start) + dx);
      const r = c.range;
      let q: number;
      try {
        q = r.base === "music" ? await point(ms, r.song_id, s.snap) : Math.round(ms);
      } catch (error) {
        fail(error);
        return;
      } finally {
        clear();
      }
      if (mode === "cut") return splitClip(c, t, q);
      const a = r.base === "music" ? r.start_qbeat : r.start_ms;
      const len = r.base === "music" ? r.duration_qbeats : r.duration_ms;
      function set(item: Clip, start: number, duration: number) {
        const range = item.range;
        if (range.base === "music") {
          range.start_qbeat = start;
          range.duration_qbeats = duration;
        } else {
          range.start_ms = start;
          range.duration_ms = duration;
        }
      }
      if (mode === "right" && q > a) set(c, a, q - a);
      else if (mode === "left" && q < a + len) {
        set(c, q, a + len - q);
        c.source_offset += q - a;
      }
      await editTiming([c.id], tr("裁剪片段", "Trim clip"));
    },
    clear,
    // Selecting a painted clip can replace the canvas with a detailed card.
    // Capture on the stable lane so the in-progress drag survives that swap.
    stripBounds ? node.parentElement! : (e.target as HTMLElement),
  );
}
const solo = ref<{ id: string; muted: boolean[] }>();
function isolate(id: string) {
  const tracks = s.p!.tracks;
  if (solo.value) {
    const old = solo.value;
    solo.value = undefined;
    tracks.forEach((t, i) => (t.muted = old.muted[i] ?? false));
    if (old.id === id) {
      void edit();
      return;
    }
  }
  solo.value = { id, muted: tracks.map((t) => t.muted) };
  tracks.forEach((t) => (t.muted = t.id !== id));
  void edit();
}
</script>
<template>
  <section class="timeline">
    <div class="row tools">
      <button @click="seek(0)" :title="tr('跳到开头', 'Go to start')">
        <SkipBack />
      </button>
      <button
        :class="{ active: snap.playing }"
        :aria-pressed="snap.playing"
        @click="play"
        :title="tr('播放 / 暂停', 'Play / Pause') + ' ' + prefs.keys.play"
      >
        <Pause v-if="snap.playing" /><Play v-else />
      </button>
      <button @click="stop(false)" :title="tr('停止播放并保留灯态', 'Stop and hold lights')">
        <Square />
      </button>
      <button @click="stop(true)" :title="tr('熄灯并停播', 'Lights off and stop')">
        <LightbulbOff />
      </button>

      <b class="clock">{{ timecode(playhead) }}</b>
      <WorkAreaControls />
      <button
        class="bpm"
        :title="tr('聚焦并编辑当前歌曲', 'Focus and edit current song')"
        :disabled="!currentSong"
        @click="focusCurrentSong"
      >
        {{ snap.bpm ?? "—" }} BPM
      </button>
      <select
        class="songJump"
        :disabled="!s.p!.songs.length"
        :aria-label="tr('跳转并聚焦歌曲', 'Go to song and fit it in view')"
        :title="currentSong?.name ?? tr('跳转歌曲', 'Jump to song')"
        :value="snap.song_id ?? ''"
        @change="jumpSong"
      >
        <option value="" disabled>
          {{ s.p!.songs.length ? tr("跳转歌曲", "Jump to song") : tr("暂无歌曲", "No songs") }}
        </option>
        <option v-for="a in s.p!.songs" :key="a.id" :value="a.id">
          {{ a.name }} · {{ time(a.start_ms) }}
        </option>
      </select>
      <button
        class="analyze-btn"
        :class="{ active: s.analyzing }"
        :disabled="!s.media || snap.playing || snap.connected"
        :title="
          !s.media
            ? tr('请先导入媒体', 'Import media first')
            : tr('自动分析歌曲区段、BPM 与首拍', 'Analyze songs, BPM and first beat')
        "
        @click="openAnalysis"
      >
        <Sparkles />{{
          s.analyzing ? tr("分析中…", "Analyzing…") : tr("分析 BPM / 结构", "Analyze BPM")
        }}
      </button>
      <span class="sep" />
      <button :class="{ active: s.tool === '选择' }" @click="s.tool = '选择'">
        <MousePointer2 />{{ tr("选择", "Select") }} {{ prefs.keys.select }}
      </button>
      <button :class="{ active: s.tool === '切分' }" @click="s.tool = '切分'">
        <Scissors />{{ tr("切分", "Split") }} {{ prefs.keys.cut }}
      </button>
      <Magnet class="snap-ico" /><select
        class="snap-sel"
        v-model.number="s.snap"
        :aria-label="tr('时间轴吸附', 'Timeline snapping')"
      >
        <option v-for="n in snapOptions" :key="n" :value="n">
          {{ snapLabel(n) }}
        </option>
      </select>
      <button @click="addNewTrack"><Plus />{{ tr("轨道", "Track") }}</button>
      <i class="tools-spacer" />
      <small class="zoom-label">{{ tr("缩放", "Zoom") }}</small><input
        class="zoom-slider"
        type="range"
        :min="Math.log(minZoom)"
        step="0.01"
        :max="Math.log(maxZoom)"
        :value="Math.log(Math.max(minZoom, scale))"
        @input="slider"
        :title="
          scale.toFixed(2) +
          ' px/s · ' +
          (prefs.timelineWheel === 'premiere' ? 'Alt' : 'Ctrl / Alt') +
          ' + ' +
          tr('滚轮', 'Wheel')
        "
      />
      <button @click="run('fit')" :title="labels.fit + ' ' + prefs.keys.fit">
        {{ tr("适配", "Fit") }}
      </button>
      <button v-if="Object.keys(s.live.clip_overrides).length" class="amber" @click="release">
        {{ tr("恢复自动", "Release overrides") }}
      </button>
    </div>
    <ContextMenuRoot
      ><ContextMenuTrigger as-child>
        <div class="scroll" ref="scroll" @wheel="wheel" @contextmenu="captureContext">
          <div class="lanes" :class="{ zooming }" :style="{ width: width + labelWidth + 'px' }">
            <div class="pinned">
              <TimelineLane class="ruler" lane-id="media-ruler" :initial="25" :min="24" :max="48">
                <template #label>{{ tr("媒体标尺", "Media time") }}</template>
                <div
                  class="time-strip"
                  @pointerdown="scrub"
                  :title="
                    tr(
                      '拖动定位，Shift + 拖动设置入出点',
                      'Drag to scrub, Shift + drag to set In/Out',
                    )
                  "
                >
                  <div
                    v-if="workRange"
                    class="work-range"
                    :class="{ looping: snap.work_area?.enabled }"
                    :style="workRange"
                  />
                  <span v-for="t in stamps" :key="t" :style="{ left: px(t) + 'px' }">{{
                    time(t) + (scale >= 144 ? "." + Math.floor((t % 1000) / 100) : "")
                  }}</span>

                  <div
                    v-for="edge in ['in_ms', 'out_ms'] as const"
                    :key="edge"
                    class="bound"
                    :class="edge"
                    v-show="area?.[edge] != null"
                    :style="{ left: px(area?.[edge] ?? 0) + 'px' }"
                    @pointerdown.stop="rangeDrag($event, edge)"
                  />
                  <div class="playhead-tab" :style="{ left: px(playhead) + 'px' }" />
                </div>
              </TimelineLane>
              <TimelineLane
                lane-id="song-meter"
                class="song-meter"
                :initial="42"
                :min="40"
                :max="82"
              >
                <template #label>{{ tr("歌曲 / 小节", "Song / Bar") }}</template>
                <div @pointerdown="scrub">
                  <button
                    class="marker"
                    :class="{
                      active: s.song === a.id,
                      current: currentSongId === a.id,
                    }"
                    v-for="a in visibleSongs"
                    :key="a.id"
                    :data-song="a.id"
                    :style="rect(a.start_ms, a.end_ms)"
                    :title="a.name + ' · ' + tr('双击聚焦此曲', 'Double-click to focus song')"
                    @pointerdown.stop
                    @click="jumpRange(a, 'seek').catch(fail)"
                    @dblclick="focusRange(a)"
                  >
                    <span>{{ a.name }}</span>
                  </button>
                  <div class="beat-strip" v-memo="[ticks]">
                    <span
                      v-for="tick in ticks"
                      :key="tick.ms"
                      :data-ms="tick.ms"
                      :class="{ bar: tick.main }"
                      :style="{ left: tick.x + 'px' }"
                      >{{ tick.text }}</span
                    >
                  </div>
                </div>
              </TimelineLane>
              <TimelineLane
                lane-id="sections"
                class="sections"
                :initial="26"
                :min="26"
                :max="60"
                v-if="timelineLanes.sections && line.markers?.length"
              >
                <template #label>
                  <div class="section-nav">
                    <button
                      :disabled="!previousSection"
                      :title="
                        tr('上一个段落', 'Previous section') +
                        (previousSection
                          ? ' · ' + previousSection.name + ' ' + time(previousSection.start_ms)
                          : '')
                      "
                      @click="jumpRange(previousSection!, 'focus').catch(fail)"
                    >
                      <ChevronLeft />
                    </button>
                    <select
                      v-model="sectionFilter"
                      :aria-label="tr('段落跳转筛选', 'Section navigation filter')"
                      :title="tr('选择跳转的段落类型', 'Choose which sections to navigate')"
                    >
                      <option value="all">{{ tr("段落", "All") }}</option>
                      <option value="verse">{{ tr("主歌", "Verse") }}</option>
                      <option value="chorus">{{ tr("副歌", "Chorus") }}</option>
                    </select>
                    <button
                      :disabled="!nextSection"
                      :title="
                        tr('下一个段落', 'Next section') +
                        (nextSection
                          ? ' · ' + nextSection.name + ' ' + time(nextSection.start_ms)
                          : '')
                      "
                      @click="jumpRange(nextSection!, 'focus').catch(fail)"
                    >
                      <ChevronRight />
                    </button>
                  </div>
                </template>
                <div @pointerdown="scrub">
                  <button
                    class="marker"
                    v-for="m in visibleSections"
                    :key="m.song_id + '/' + m.id"
                    v-memo="[m, currentSection === m, scale, prefs.language]"
                    :data-song="m.song_id"
                    :data-section="m.id"
                    :aria-label="m.name"
                    :class="{ current: m === currentSection }"
                    :style="rect(m.start_ms, m.end_ms)"
                    :title="
                      m.name +
                      ' · ' +
                      time(m.start_ms) +
                      ' – ' +
                      time(m.end_ms) +
                      tr(' · 双击聚焦，右键循环', ' · Double-click to focus, right-click to loop')
                    "
                    @pointerdown.stop
                    @click="jumpRange(m, 'seek').catch(fail)"
                    @dblclick="focusRange(m)"
                  >
                    <span v-if="px(m.end_ms - m.start_ms) >= 12">{{ m.name }}</span>
                  </button>
                  <div class="beat-grid" v-memo="[ticks]" aria-hidden="true">
                    <div
                      v-for="tick in ticks"
                      :key="tick.ms"
                      :class="{ bar: tick.main }"
                      :style="{ left: tick.x + 'px' }"
                    />
                  </div>
                </div>
              </TimelineLane>
              <div
                v-if="playheadVisible"
                class="pin-cursor"
                :style="{ left: px(playhead) + labelWidth + 'px' }"
              />
            </div>
            <WaveformLanes
              v-if="timelineLanes.wave || timelineLanes.spectrum"
              :scale="renderScale"
              :left="left / stretch"
              :width="viewport / stretch"
              :layer-style="layerStyle"
              @scrub="scrub"
            />
            <TimelineLane
              class="track"
              :class="{
                targeted: insertionTrack?.id === t.id,
                landing: landing === t.id || (!!motion?.shift && motion.rows.has(t.id)),
                transferring: !!motion?.shift,
              }"
              v-for="t in lanes"
              :key="t.id"
              :lane-id="'track:' + t.id"
              :initial="50"
              :min="46"
            >
              <template #label>
                <input
                  v-if="renamingTrackId === t.id"
                  v-model="renamingName"
                  class="track-rename"
                  @blur="commitRenameTrack(t)"
                  @keydown.enter.prevent="commitRenameTrack(t)"
                  @keydown.escape.prevent="renamingTrackId = ''"
                  @pointerdown.stop
                />
                <span
                  v-else
                  class="track-name"
                  :class="{ movable: !t.legacy && layersEditable }"
                  @pointerdown="!t.legacy && layersEditable && beginTransfer($event, t.id, 'layer')"
                  @click="!t.legacy && activateTrack(t.id)"
                  :title="
                    t.name +
                    ' · ' +
                    (t.legacy
                      ? tr('旧版底图 · 双击重命名', 'Legacy base · Double-click to rename')
                      : tr(
                          '单击选为插入和粘贴的目标轨，双击重命名，拖动排序。下轨覆盖上轨。',
                          'Click to target inserts and pastes, double-click to rename, drag to reorder. Lower tracks overlay upper tracks.',
                        ))
                  "
                  @dblclick.stop="startRenameTrack(t)"
                  >{{ t.name
                  }}<em>{{ insertionTrack?.id === t.id ? "▸ " : "" }}{{ priority(t) }}</em></span
                ><button
                  :class="{ active: t.muted }"
                  @click="
                    t.muted = !t.muted;
                    edit();
                  "
                >
                  M</button
                ><button :class="{ active: solo?.id === t.id }" @click="isolate(t.id)">
                  S
                </button></template
              >
              <div
                @pointerdown="
                  $event.button === 0 && !t.legacy && (s.activeTrack = t.id);
                  boxSelect($event);
                "
                :class="{ muted: t.muted }"
                :style="motionStyle(t.id)"
              >
                <LegacyBand
                  v-if="t.legacy?.length"
                  :frames="t.legacy"
                  :name="t.name"
                  :view="windowMs"
                  :end-ms="duration"
                  :scroll-left="left"
                  :stretch="stretch"
                />
                <div
                  v-if="hover?.track === t.id"
                  class="insert-guide"
                  :class="{ blocked: hover.blocked }"
                  :style="{ left: px(hover.ms) + 'px' }"
                >
                  <span :class="{ flip: px(hover.ms) - left > viewport / 2 }">{{
                    hover.message
                  }}</span>
                </div>
                <TimelineClips
                  :track="t"
                  :bands="bands"
                  :moving="motion?.shift === 0 ? motion.rows.get(t.id) : undefined"
                  :incoming="motion?.shift ? motion.rows.get(t.id) : undefined"
                  :selected="selectedByTrack.get(t) ?? noSelection"
                  :view="windowMs"
                  :scale="scale"
                  @begin="begin"
                />
              </div>
            </TimelineLane>
            <div
              v-if="workRangeClamped"
              class="range-shade"
              :style="{ ...workRangeClamped, marginLeft: labelWidth + 'px' }"
            />
            <div class="beat-grid" v-memo="[ticks]" aria-hidden="true">
              <div
                v-for="tick in ticks"
                :key="tick.ms"
                :data-ms="tick.ms"
                :class="{ bar: tick.main }"
                :style="{ left: tick.x + labelWidth + 'px' }"
              />
            </div>
            <div v-if="marquee" class="box marquee" :style="marquee" />
            <div
              v-if="playheadVisible"
              class="head"
              :style="{ left: px(playhead) + labelWidth + 'px' }"
            />
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuPortal>
        <ContextMenuContent class="menu timeline-menu" :collision-padding="8">
          <template v-if="ctx.kind === 'clip' && ctxClip">
            <ContextMenuItem @select="openParamEditor(ctxClip.id)">
              {{ tr("参数调制编辑器…", "Parameter Modulation Editor…") }}
              <small>{{ tr("双击", "Dbl-click") }}</small>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuSub v-if="overlapping.length > 1">
              <ContextMenuSubTrigger>
                {{ tr("选择重叠片段", "Select overlapping clip") }} ({{ overlapping.length }})
                <ChevronRight />
              </ContextMenuSubTrigger>
              <ContextMenuPortal>
                <ContextMenuSubContent class="menu" :side-offset="4">
                  <ContextMenuItem
                    v-for="(item, i) in overlapping"
                    :key="item.id"
                    @select="selectClip(item.id, false)"
                  >
                    {{ i + 1 }} · {{ item.name }}
                    <small>{{ effects[item.effect.type] }}</small>
                  </ContextMenuItem>
                </ContextMenuSubContent>
              </ContextMenuPortal>
            </ContextMenuSub>
            <ContextMenuItem :disabled="!ctxCanSplit" @select="splitContextClip">
              {{ tr("在此处切分片段", "Split clip here") }}
              <small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem :disabled="disabled('cutClips')" @select="run('cutClips')">
              {{ labels.cutClips }}<small>{{ prefs.keys.cutClips }}</small>
            </ContextMenuItem>
            <ContextMenuItem :disabled="disabled('copy')" @select="run('copy')">
              {{ labels.copy }}<small>{{ prefs.keys.copy }}</small>
            </ContextMenuItem>
            <ContextMenuItem :disabled="disabled('duplicate')" @select="run('duplicate')">
              {{ labels.duplicate }}<small>{{ prefs.keys.duplicate }}</small>
            </ContextMenuItem>
            <ContextMenuItem
              :disabled="!clipboard.length || !ctxTrack || !!ctxTrack.legacy"
              @select="pasteClips(false, ctx.ms, ctx.trackId)"
            >
              {{ tr("粘贴到此处", "Paste here") }}<small>{{ timecode(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem @select="setLocked(ctxClip.id, !ctxClip.locked)">
              {{ ctxClip.locked ? tr("解锁片段", "Unlock clip") : tr("锁定片段", "Lock clip") }}
            </ContextMenuItem>
            <ContextMenuItem @select="toggleContextOverride">
              {{
                s.live.clip_overrides[ctxClip.id]
                  ? tr("取消现场覆盖", "Cancel override")
                  : tr("开启现场改参", "Override live")
              }}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem class="danger" :disabled="disabled('remove')" @select="run('remove')">
              {{ labels.remove }}<small>{{ prefs.keys.remove }}</small>
            </ContextMenuItem>
          </template>

          <template v-else-if="ctx.kind === 'track' && ctxTrack">
            <ContextMenuSub v-if="!ctxTrack.legacy">
              <ContextMenuSubTrigger>
                {{ tr("在此处插入效果", "Insert effect here") }}
                <small>{{ insertionTarget?.name ?? tr("先建组", "Group first") }}</small>
                <ChevronRight />
              </ContextMenuSubTrigger>
              <ContextMenuPortal>
                <ContextMenuSubContent class="menu" :side-offset="4">
                  <ContextMenuItem
                    v-for="(name, key) in effects"
                    :key="key"
                    :disabled="!insertionTarget"
                    @select="insertItem(key, ctx.ms, ctxTrack)"
                  >
                    {{ name }}<small>{{ durationHint(ctx.ms) }}</small>
                  </ContextMenuItem>
                </ContextMenuSubContent>
              </ContextMenuPortal>
            </ContextMenuSub>
            <ContextMenuItem
              :disabled="!clipboard.length || !!ctxTrack.legacy"
              @select="pasteClips(false, ctx.ms, ctx.trackId)"
            >
              {{ tr("粘贴到此处", "Paste here") }}<small>{{ timecode(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              @select="
                ctxTrack.muted = !ctxTrack.muted;
                edit();
              "
            >
              {{
                ctxTrack.muted ? tr("取消静音轨道", "Unmute track") : tr("静音此轨道", "Mute track")
              }}
            </ContextMenuItem>
            <ContextMenuItem @select="isolate(ctxTrack.id)">
              {{
                solo?.id === ctxTrack.id
                  ? tr("取消独奏", "Unsolo track")
                  : tr("独奏此轨道", "Solo track")
              }}
            </ContextMenuItem>
            <ContextMenuItem @select="startRenameTrack(ctxTrack)">
              {{ tr("重命名轨道", "Rename track") }}
            </ContextMenuItem>
            <template v-if="!ctxTrack.legacy && editable.length > 1">
              <ContextMenuItem
                :disabled="!layersEditable || editable.indexOf(ctxTrack) < 1"
                @select="moveLayer(ctxTrack.id, editable.indexOf(ctxTrack) - 1)"
              >
                {{ tr("上移一轨 · 降低优先级", "Move up · lower priority") }}
              </ContextMenuItem>
              <ContextMenuItem
                :disabled="!layersEditable || editable.indexOf(ctxTrack) === editable.length - 1"
                @select="moveLayer(ctxTrack.id, editable.indexOf(ctxTrack) + 1)"
              >
                {{ tr("下移一轨 · 提高优先级", "Move down · higher priority") }}
              </ContextMenuItem>
            </template>
            <ContextMenuItem @select="addNewTrack">
              {{ tr("添加新轨道", "Add new track") }}
            </ContextMenuItem>
            <ContextMenuItem
              class="danger"
              :disabled="!canDeleteTrack(ctxTrack)"
              @select="deleteTrack(ctxTrack)"
            >
              {{ tr("删除此轨道", "Delete track") }}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem @select="setContextBound('in_ms')">
              {{ tr("设为入点", "Set In here") }}<small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuItem @select="setContextBound('out_ms')">
              {{ tr("设为出点", "Set Out here") }}<small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuItem @select="run('fit')">
              {{ labels.fit }}<small>{{ prefs.keys.fit }}</small>
            </ContextMenuItem>
          </template>

          <template v-else>
            <template v-if="ctxSection">
              <ContextMenuItem @select="focusRange(ctxSection)">
                {{ tr("聚焦此段", "Focus section") }}<small>{{ ctxSection.name }}</small>
              </ContextMenuItem>
              <ContextMenuItem @select="jumpRange(ctxSection, 'loop').catch(fail)">
                {{
                  s.media && !audioOnly
                    ? tr("循环此段并排对照", "Loop section side by side")
                    : tr("循环此段", "Loop section")
                }}
              </ContextMenuItem>
              <ContextMenuSeparator />
            </template>
            <ContextMenuItem @select="setContextBound('in_ms')">
              {{ tr("设为入点", "Set In here") }}<small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuItem @select="setContextBound('out_ms')">
              {{ tr("设为出点", "Set Out here") }}<small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuItem
              v-if="area?.in_ms != null || area?.out_ms != null"
              @select="run('clearArea')"
            >
              {{ tr("清除入出点", "Clear work area") }}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem @select="addSongAtContext">
              {{ tr("在此处标记新歌曲", "Mark new song here") }}<small>{{ time(ctx.ms) }}</small>
            </ContextMenuItem>
            <ContextMenuItem v-if="ctxSong" @select="setContextFirstBeat">
              {{ tr("将此处设为首拍", "Set song first beat here") }}
            </ContextMenuItem>
            <ContextMenuItem
              :disabled="!s.media || snap.playing || snap.connected"
              :title="!s.media ? tr('请先导入媒体', 'Import media first') : undefined"
              @select="openAnalysis"
            >
              {{ tr("分析歌曲结构 / BPM…", "Analyze songs & BPM…") }}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem @select="run('fit')">
              {{ labels.fit }}<small>{{ prefs.keys.fit }}</small>
            </ContextMenuItem>
          </template>
        </ContextMenuContent>
      </ContextMenuPortal>
    </ContextMenuRoot>
    <TimelineNavigator
      :scroll="scroll"
      :left="left"
      :viewport="viewport"
      :scale="scale"
      :duration="duration"
      :playhead="playhead"
      @view="(zoom, offset) => navigateView(zoom, offset, true)"
    />
  </section>
</template>
<style scoped>
/* Avoid rasterizing rounded inset shadows at every intermediate scale. */
.lanes.zooming :deep(.clip) {
  box-shadow: none;
  border-radius: 0;
}
.insert-guide {
  position: absolute;
  inset-block: 0;
  border-left: 2px solid #81d4ff;
  z-index: 2;
  pointer-events: none;
}
.insert-guide span {
  position: absolute;
  top: 2px;
  left: 3px;
  background: #18394d;
  border: 1px solid #81d4ff;
  color: #effaff;
  border-radius: 4px;
  padding: 3px 6px;
  white-space: nowrap;
}
.insert-guide span.flip {
  left: auto;
  right: 4px;
}
.insert-guide.blocked,
.insert-guide.blocked span {
  border-color: #efaa75;
}
.pinned {
  position: sticky;
  top: 0;
  z-index: 4;
  background: #171b23;
  box-shadow: 0 2px 4px #0004;
}
.pin-cursor {
  position: absolute;
  inset-block: 0;
  width: 1px;
  background: #55b8ff;
  pointer-events: none;
}
.song-meter .marker,
.sections .marker {
  top: 0;
  min-height: 0;
  padding: 0 6px;
  border-radius: 0;
  border-color: #305476;
  background: #213348;
  color: #dfedff;
  font-size: 11px;
}
.song-meter .marker {
  height: calc(100% - 21px);
}
.sections .marker {
  height: 100%;
  padding: 0;
  background: #2c2941;
  border-color: #514768;
  color: #dbcdfb;
}
.sections .marker span {
  padding-left: 4px;
}
.sections .marker.current {
  background: #4a3c6b;
  border-color: #b198ff;
  color: white;
}
.sections :deep(> b) {
  padding: 0 5px 5px;
}
.section-nav {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 2px;
}
.section-nav button,
.section-nav select {
  font-size: 11px;
  padding: 0 1px;
  min-height: 18px;
  height: 18px;
  border-radius: 3px;
}
.section-nav select {
  flex: 1;
}
.section-nav button {
  width: 19px;
}
.section-nav svg {
  width: 13px;
}
.marker:hover {
  background: #344664;
}
.song-meter .marker.current {
  border-color: #4f94d4;
  background: #253d58;
}
.song-meter .marker.active {
  border-color: #60a5fa;
  background: #2b4a6d;
  color: #ffffff;
}
.track-rename {
  flex: 1;
  min-width: 0;
  min-height: 20px;
  height: 20px;
  padding: 0 4px;
  font-size: 11px;
}
.marker span {
  position: sticky;
  left: 128px;
  white-space: nowrap;
  min-width: 0;
  max-width: 100%;
  text-overflow: ellipsis;
  overflow: hidden;
}
.track-name {
  cursor: pointer;
}
.track-name em {
  display: block;
  font-style: normal;
  font-size: 10px;
  color: #98abc0;
}
.targeted .track-name em {
  color: #89ccff;
}
.track.targeted :deep(> b) {
  box-shadow: inset 2px 0 #68bcff;
}
.track.landing :deep(> b) {
  background: #334866;
}
.track.transferring :deep(.clip.selected) {
  opacity: 0.35;
}
.track-name.movable {
  touch-action: none;
  user-select: none;
  cursor: grab;
}
.beat-strip {
  position: absolute;
  bottom: 0;
  height: 20px;
  width: 100%;
  cursor: ew-resize;
}
.beat-strip span {
  position: absolute;
  bottom: 0;
  height: 17px;
  padding-left: 3px;
  font:
    11px/17px Consolas,
    monospace;
  border-left: 1px solid #3c5166;
  color: #89a5c4;
  pointer-events: none;
}
.beat-strip .bar {
  height: 20px;
  font:
    bold 12px/19px Consolas,
    monospace;
  border-color: #368ddd;
  color: #67b8ff;
}
.beat-grid {
  pointer-events: none;
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.beat-grid div {
  position: absolute;
  inset-block: 0;
  width: 1px;
  background: #acdaff1c;
}
.beat-grid .bar {
  background: #359afa52;
}
.tools {
  flex-wrap: wrap;
  row-gap: 4px;
  column-gap: 4px;
  padding: 5px 10px;
  background: #151922;
}
.tools :deep(button),
.tools :deep(select) {
  min-height: 26px;
  padding: 2px 7px;
  font-size: 12px;
  gap: 4px;
}
.tools .clock {
  font-size: 13px;
  padding: 0 3px;
}
.tools .songJump {
  max-width: 112px;
}
.tools .snap-ico {
  width: 14px;
  height: 14px;
  color: #8b98ae;
}
.tools .snap-sel {
  max-width: 78px;
}
.tools .sep {
  width: 1px;
  height: 16px;
  background: var(--edge);
  margin: 0 2px;
}
.tools .tools-spacer {
  min-width: 4px;
}
.tools .zoom-slider {
  width: 72px;
}
.tools .analyze-btn svg {
  color: #60a5fa;
}
.timeline-menu :deep([role="menuitem"].danger) {
  color: #f87171;
}

.time-strip {
  cursor: ew-resize;
}
.playhead-tab {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  pointer-events: none;
  background: #55b8ff;
}
.playhead-tab::before {
  content: "";
  position: absolute;
  width: 13px;
  height: 15px;
  left: -6px;
  border-radius: 2px;
  background: #55b8ff;
  clip-path: polygon(0 0, 100% 0, 100% 60%, 50% 100%, 0 60%);
}
.bound {
  position: absolute;
  bottom: 0;
  height: 18px;
  width: 10px;
  border-block: 2px solid #c5e5ff;
  background: #4387bb96;
  cursor: ew-resize;
  touch-action: none;
}
.bound:hover {
  background: #319dff;
}
.in_ms {
  border-left: 3px solid #c5e5ff;
}
.out_ms {
  border-right: 3px solid #c5e5ff;
  transform: translateX(-100%);
}
.range-shade {
  position: absolute;
  pointer-events: none;
  inset-block: 0;
  border-inline: 1px solid #9dccff68;
  background: #7eb6ff11;
}
.marquee {
  z-index: 1;
}
.work-range {
  position: absolute;
  inset-block: 0;
  pointer-events: none;
  border-inline: 1px solid var(--blue);
  border-top: 3px solid var(--blue);
  background: #3b82f617;
}
.work-range.looping {
  background: #3b82f645;
}
</style>
