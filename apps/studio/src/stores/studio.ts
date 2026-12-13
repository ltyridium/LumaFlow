import { prefs, remember, forget, recent, tr, displayPath, dialog } from "./preferences";
import { hardware, readCalibration } from "./hardware";
import { alternateTargets } from "./validation";
import { createProjectSnapshots } from "./projectSnapshot";
import { projectEdits } from "./projectEdits";
import { createTimelineCache } from "./timelineCache";
import { snapshotCrossfades, syncCrossfades } from "./crossfade";
import { createMediaLoop } from "./mediaLoop";
import {
  effectHasDynamicParams,
  fetchClipParamsLive,
  liveParams,
  paramEditor,
} from "./params";
import { computed, reactive, shallowRef, toRaw, watch } from "vue";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { confirm, invoke, pick, destination, uid } from "../api/studio";
import type { Session, SessionInfo } from "./collaboration";
import type {
  Project,
  Snapshot,
  LiveState,
  Output,
  Clip,
  ValidationIssue,
  ColorParam,
  Effect,
  WireFormat,
  Track,
  EnergySource,
} from "../types/luma";

export type LogLevel = "info" | "warning" | "error";
export const logLimit = 250;
export const historyLimit = 80;
interface HistoryStep {
  label: string;
  before: string;
  at: string;
  mergeKey?: string;
  changedAt?: number;
}
const fresh = (): LiveState => ({
  master_dimmer: 1,
  blackout: false,
  clip_overrides: {},
  group_overrides: [],
});
export const state = reactive({
  p: null as Project | null,
  demo: false,
  activeTrack: "",
  path: null as string | null,
  dirty: false,
  layout: false,
  clip: "",
  selectedClips: [] as string[],
  fit: 0,
  fixtures: [] as string[],
  song: "",
  monitor: prefs.monitor,
  grid: prefs.grid,
  tool: "选择",
  snap: prefs.snap,
  zoom: prefs.zoom,
  live: fresh(),
  output: { target: hardware.target, source: null } as Output,
  preview: "" as WireFormat | "",
  issues: [] as ValidationIssue[],
  status: "就绪",
  error: "",
  media: "",
  analyzing: false,
  analysisError: "",
  analysisOpen: false,
  past: [] as HistoryStep[],
  future: [] as HistoryStep[],
  log: [] as { time: string; text: string; level: LogLevel }[],
  session: null as Session | null,
  activity: false as false | "history" | "log" | "scripts",
  conflict: false,
});
export const snap = shallowRef<Snapshot>({
  position: 0,
  playing: false,
  connected: false,
  blackout: false,
  sent: 0,
  fps: 0,
  issues: [],
  error: null,
  frame: { time_ms: 0, fixtures: {} },
});
export const mediaLoop = createMediaLoop(snap, () => state.media, (player, error) => {
  fail(error);
  void send("media", { ms: player.currentTime * 1000, running: false }).catch(fail);
});
export const { video } = mediaLoop;
let areaRevision = 0;
const mediaTime = shallowRef<number>();
export const playheadMs = computed(() => mediaTime.value ?? snap.value.position);
watch(
  [video, () => state.media, () => snap.value.playing],
  ([player, path, playing], _, cleanup) => {
    if (!player || !path || !playing) return;
    let frame = 0;
    const sample = () => {
      mediaLoop.wrap(player);
      mediaTime.value = (video.value ?? player).currentTime * 1000;
      frame = requestAnimationFrame(sample);
    };
    sample();
    cleanup(() => {
      cancelAnimationFrame(frame);
      mediaTime.value = undefined;
    });
  },
);
const timeline = createTimelineCache();
export const { line, bandIndex } = timeline;
// Only structural changes invalidate this index. Playback and inspector edits
// can look up an existing clip without traversing the reactive show.
export const clipIndex = computed(() => {
  const index = new Map<string, { clip: Clip; track: Track; lane: number; order: number }>();
  let lane = 0;
  for (const track of state.p?.tracks ?? []) {
    const editable = track.legacy ? -1 : lane++;
    for (const clip of track.clips)
      index.set(clip.id, { clip, track, lane: editable, order: index.size });
  }
  return index;
});
export const clip = computed(() =>
  state.clip ? clipIndex.value.get(state.clip)?.clip : undefined,
);
export const selection = computed(() => {
  if (!clip.value) return [];
  if (state.selectedClips.length < 2 || !state.selectedClips.includes(clip.value.id))
    return [clip.value];
  const index = clipIndex.value;
  return Array.from(new Set(state.selectedClips), (id) => index.get(id))
    .filter((item) => item !== undefined)
    .sort((a, b) => a.order - b.order)
    .map((item) => item.clip);
});
export const song = computed(() => state.p?.songs.find((s) => s.id === state.song));
export const effects = computed<Record<Effect["type"], string>>(() => ({
  solid: tr("常亮", "Solid"),
  breathe: tr("呼吸", "Breathe"),
  alternate: tr("交替", "Alternate"),
  chase: tr("追逐", "Chase"),
  strobe: tr("频闪", "Strobe"),
  legacy_blink: tr("硬件闪烁", "Hardware blink"),
}));
export function effect(type: Effect["type"], color: ColorParam = "#66CCFF", target = "all"): Effect {
  switch (type) {
    case "solid":
      return { type, color, dimmer: 1 };
    case "alternate":
      return {
        type,
        color_a: color,
        color_b: "#ff66aa",
        ...alternateTargets(target),
        switch_every_beats: 2,
      };
    case "breathe":
      return {
        type,
        color,
        min_dimmer: 0.1,
        max_dimmer: 1,
        period_beats: 4,
        phase: 0,
      };
    case "chase":
      return {
        type,
        color,
        bg_color: "#000000",
        period_beats: 4,
        width: 0.3,
        direction: "forward",
      };
    case "strobe":
      return { type, color, rate_hz: 5, duty: 0.5 };
    case "legacy_blink":
      return { type, mode: 1, color };
  }
}
export function record(text: string, level: LogLevel = "info") {
  state.log.unshift({ time: new Date().toTimeString().slice(0, 8), text, level });
  if (state.log.length > logLimit) state.log.pop();
}
export function fail(e: unknown) {
  if (state.error !== String(e)) record(String(e), "error");
  state.error = String(e);
}
const { serialize, restore, clear: clearSnapshots } = createProjectSnapshots();
let previousOverlaps: ReturnType<typeof snapshotCrossfades> = [];
let residentEnergy: EnergySource | undefined;
let residentClips: ReturnType<typeof projectEdits>["snapshot"];
let resident = new Map<string, Track["legacy"]>();
let persisted = "",
  current = "",
  revision = 0,
  updating = Promise.resolve(),
  loading = false,
  reading = false;
export async function poll() {
  if (reading) return;
  reading = true;
  const areaAtRequest = areaRevision;
  try {
    const preview = state.preview ? { target: state.preview, source: state.output.source } : null;
    const next = await invoke<Snapshot>("snapshot", {
      preview,
      wire: dialog.value === "hardware",
    });
    if (areaAtRequest !== areaRevision) return;
    if (next.error && next.error !== snap.value.error) record(next.error, "error");
    if (next.connected !== snap.value.connected)
      record(
        next.connected
          ? tr("输出已连接", "Output connected")
          : tr("输出已断开", "Output disconnected"),
      );
    snap.value = next;
    const activeClipId = paramEditor.open ? paramEditor.clipId : state.clip;
    if (activeClipId && state.p) {
      const targetClip = clipIndex.value.get(activeClipId)?.clip;
      if (targetClip) {
        const eff = state.live.clip_overrides[targetClip.id] ?? targetClip.effect;
        if (paramEditor.open || effectHasDynamicParams(eff)) {
          void fetchClipParamsLive(targetClip.id, playheadMs.value, eff);
        } else if (liveParams.value) {
          liveParams.value = null;
        }
      }
    } else if (liveParams.value) {
      liveParams.value = null;
    }
    const v = video.value;
    if (next.media_seek_ms != null && state.media && v) mediaLoop.wrap(v);
  } catch (e) {
    fail(e);
  } finally {
    reading = false;
  }
}
export async function send(op: string, fields: Record<string, unknown> = {}) {
  await invoke("control", { cmd: { op, ...fields } });
  if (op === "work_area") {
    // A seek to the new section can run before an older poll finishes.
    // Publish the acknowledged range and discard any in-flight old snapshot.
    areaRevision++;
    snap.value = { ...snap.value, work_area: fields.area as Snapshot["work_area"], media_seek_ms: null };
  }
  await poll();
}
export function live() {
  return send("live", { state: state.live });
}
export function blackout(on: boolean) {
  state.live.blackout = on;
  return send("blackout", { on });
}
export async function release() {
  state.live.clip_overrides = {};
  state.live.group_overrides = [];
  await send("release_overrides");
}
export async function syncOutput() {
  hardware.target = state.output.target;
  await send("output", { output: state.output });
  const profile = readCalibration();
  if (profile) await send("calibration", { profile });
  if (hardware.offset_ms) await send("offset", { ms: hardware.offset_ms });
}
function update(replacement?: {
  project: Project;
  path: string | null;
  demo: boolean;
  restoreAt?: number;
}) {
  const n = ++revision;
  const { project, path, demo } = replacement ?? {
    project: restore(current),
    path: state.path,
    demo: false,
  };
  const reset = !!replacement;
  if (!reset) {
    // This belongs to the editor revision, even while earlier writes are in flight.
    previousOverlaps = snapshotCrossfades(project);
    timeline.preview(project);
  }
  updating = updating.catch(fail).then(async () => {
    const assets = new Map(project.tracks.filter((t) => t.legacy).map((t) => [t.id, t.legacy]));
    const reuse: string[] = [];
    if (!reset)
      for (const t of project.tracks) {
        if (t.legacy && resident.get(t.id) === t.legacy) {
          reuse.push(t.id);
          delete t.legacy;
        }
      }
    const energy = project.media?.energy;
    const reuseEnergy =
      !reset &&
      energy &&
      energy.levels === residentEnergy?.levels &&
      energy.cutoff_hz === residentEnergy.cutoff_hz
        ? energy.adsr
        : undefined;
    if (reuseEnergy) delete project.media!.energy;
    const changes = projectEdits(project, reset ? undefined : residentClips);
    // Only an acknowledged update may serve as the next splice base. On a
    // failed write the next edit automatically sends a complete project.
    residentClips = undefined;
    const issues = changes.splices.length
      ? await invoke<ValidationIssue[]>("project_edit", {
          project: changes.project,
          splices: changes.splices,
          reuse,
          reuseEnergy,
        })
      : await invoke<ValidationIssue[]>("project_update", {
          project,
          reset,
          path,
          reuse,
          reuseEnergy,
        });
    residentClips = changes.snapshot;
    resident = assets;
    residentEnergy = energy;
    if (n !== revision) return;
    if (issues.length || state.issues.length) state.issues = issues;
    if (replacement) {
      const { restoreAt } = replacement;
      setProject(project, path, restoreAt != null);
      state.demo = demo;
      await syncOutput();
      // A full runtime reset still applies the normal playback/output guards.
      // Keep the existing player and analysis when only the show changed.
      if (restoreAt == null || !state.media) await media(project.media?.path);
      if (restoreAt != null) {
        const playerMs = video.value && state.media ? video.value.duration * 1000 : NaN;
        await seek(
          Math.min(
            restoreAt,
            project.media?.duration_ms ?? Infinity,
            Number.isFinite(playerMs) ? playerMs : Infinity,
          ),
        );
      }
    }
    timeline.refresh({
      project,
      reset,
      active: () => n === revision,
      publish: (v) => {
        if (demo && v.bands.length) void seek(v.bands[0].start);
      },
      fail,
    });
    await poll();
  });
  return updating;
}
export function editTiming(ids: Iterable<string>, label: string, mergeKey?: string) {
  if (current && state.p) {
    // Scan plain geometry but apply fades through the reactive clip index.
    syncCrossfades(
      previousOverlaps,
      toRaw(state.p),
      new Set(ids),
      (id) => clipIndex.value.get(id)?.clip,
    );
  }
  return edit(true, label, mergeKey);
}
export function edit(history = true, label?: string, mergeKey?: string) {
  const next = serialize(state.p!);
  if (next === current) return;
  if (history) {
    const what =
      label ??
      (state.layout
        ? tr("舞台布局", "Stage layout")
        : clip.value?.name || song.value?.name || tr("修改工程", "Project edit"));
    const changedAt = Date.now();
    const prev = state.past.at(-1);
    const at = new Date(changedAt).toLocaleTimeString();
    if (
      mergeKey &&
      prev?.mergeKey === mergeKey &&
      !state.future.length &&
      current !== persisted &&
      changedAt - (prev.changedAt ?? 0) < 650
    ) {
      if (next === prev.before) state.past.pop();
      else Object.assign(prev, { changedAt, at, label: what });
    } else {
      state.past.push({ before: current, label: what, at, mergeKey, changedAt });
    }
    if (
      state.status === "新工程" ||
      state.status === "已保存 · 正在监听" ||
      state.status === "已监听外部修改"
    )
      state.status = tr("有未保存的修改", "Unsaved changes");
    if (state.past.length > historyLimit) state.past.shift();
    state.future = [];
  }
  current = next;
  state.dirty = current !== persisted;
  return update();
}
export async function undo(redo = false) {
  const from = redo ? state.future : state.past,
    to = redo ? state.past : state.future;
  const prev = from.pop();
  if (!prev) return;
  const restored = restore(prev.before);
  const changedMedia = restored.media?.path !== state.p?.media?.path;
  if (changedMedia && snap.value.playing) await play();
  const before = current;
  to.push({ ...prev, before, mergeKey: undefined });
  state.p = restored;
  current = prev.before;
  state.dirty = current !== persisted;
  const operation = update();
  const step = revision;
  try {
    await operation;
  } catch (e) {
    if (step === revision) {
      current = before;
      state.p = restore(before);
      previousOverlaps = snapshotCrossfades(toRaw(state.p));
      timeline.preview(toRaw(state.p));
      state.dirty = current !== persisted;
      to.pop();
      from.push(prev);
      updating = Promise.resolve();
    }
    throw e;
  }
  // Keep the paste target in sync when undo or redo moves the selected clip across tracks.
  const owner = clipIndex.value.get(state.clip)?.track;
  if (owner && !owner.legacy) state.activeTrack = owner.id;
  else if (!state.p?.tracks.some((track) => !track.legacy && track.id === state.activeTrack))
    state.activeTrack = "";
  if (changedMedia) {
    await media(restored.media?.path);
    await seek(0);
  }
  state.status = (redo ? tr("重做", "Redo") : tr("撤销", "Undo")) + " · " + prev.label;
}
export function setLocked(id: string, locked: boolean) {
  const item = clipIndex.value.get(id)?.clip;
  if (!item) throw Error(tr("找不到片段", "Clip not found") + " " + id);
  if (!!item.locked === locked) return;
  item.locked = locked;
  return edit(true, locked ? tr("锁定片段", "Lock clip") : tr("解锁片段", "Unlock clip"));
}
export function remove(action: "delete" | "cut" = "delete") {
  if (!clip.value || selection.value.some((c) => c.locked) || state.layout) return;
  const ids = new Set(selection.value.map((c) => c.id));
  for (const t of state.p!.tracks) {
    const clips = toRaw(t.clips);
    if (clips.some((c) => ids.has(c.id))) t.clips = clips.filter((c) => !ids.has(c.id));
  }
  for (const id of ids) delete state.live.clip_overrides[id];
  state.selectedClips = [];
  state.clip = "";
  void live();
  return editTiming(
    ids,
    action === "cut" ? tr("剪切片段", "Cut clips") : tr("删除片段", "Delete clip"),
  );
}
export async function applyDraft(
  command: string,
  args: Record<string, unknown>,
  label: string,
  dryRun = false,
  session?: Session,
) {
  await updating;
  const start = revision;
  const p = await invoke<Project>(command, args);
  if (dryRun) return p;
  if (session) checkEditAccess(session);
  if (revision !== start || loading || serialize(state.p!) !== current)
    throw new Error(tr("工程已变化，请重新操作", "Project changed. Retry this operation."));
  for (const track of p.tracks) {
    if (!track.legacy) continue;
    const existing = resident.get(track.id);
    if (existing && JSON.stringify(track.legacy) === JSON.stringify(existing))
      track.legacy = existing;
  }
  const changed = p.media?.path !== state.p?.media?.path;
  const energy = p.media?.energy;
  if (
    !changed &&
    energy &&
    residentEnergy &&
    energy.levels.length === residentEnergy.levels.length &&
    energy.levels.every((v, i) => v === residentEnergy!.levels[i])
  )
    energy.levels = residentEnergy.levels;
  state.p = p;
  await edit(true, label);
  if (changed) {
    await media(p.media?.path);
    await seek(0);
  }
  record(label);
  return p;
}
export async function importCsv(path: string) {
  return applyDraft("import_csv", { path }, tr("导入 Legacy 轨道", "Import Legacy track"));
}
export interface AnalysisReport {
  duration_ms: number;
  songs: Project["songs"];
  gaps: { start_ms: number; end_ms: number; kind: string }[];
  confidence: Record<string, number>;
}
type Analysis = {
  report: AnalysisReport;
  waveform: { full: number[] };
};
export const audio = shallowRef<Analysis>();
export const modelResult = shallowRef<{
  report: AnalysisReport;
  source: string;
}>();
export const activeReport = computed(() => modelResult.value?.report ?? audio.value?.report);
let analysisId = 0;
export async function analyzeMedia(refresh = true) {
  const media = state.p?.media;
  if (!media || state.analyzing) return;
  const request = ++analysisId;
  state.analyzing = true;
  state.analysisError = "";
  try {
    const data = await invoke<Analysis>("analyze_audio", {
      path: media.path,
      refresh,
    });
    if (request === analysisId && state.p?.media?.path === media.path) {
      modelResult.value = undefined;
      audio.value = data;
      if (/\.aac$/i.test(media.path) && media.duration_ms !== data.report.duration_ms) {
        state.p.media.duration_ms = data.report.duration_ms;
        await edit(false);
      }
    }
  } catch (error) {
    if (request !== analysisId || state.p?.media?.path !== media.path) return;
    state.analysisError = String(error);
    state.status = tr(
      "音频分析失败，请检查 FFmpeg 或音轨",
      "Audio analysis failed. Check FFmpeg and the audio track.",
    );
    record(state.analysisError, "error");
  } finally {
    if (request === analysisId) state.analyzing = false;
  }
}
export async function applyAnalysis(songs: Project["songs"], replaceUnused: boolean) {
  await updating;
  const before = revision;
  const next = await invoke<Project["songs"]>("merge_analysis", {
    songs,
    replaceUnused,
  });
  if (before !== revision || loading || serialize(state.p!) !== current)
    throw new Error(tr("工程已变化，请重新分析", "Project changed. Analyze again."));
  state.p!.songs = next;
  state.clip = "";
  state.selectedClips = [];
  const first = next.find((s) => s.start_ms === songs[0]?.start_ms);
  const at = playheadMs.value;
  const inside = next.find((s) => s.start_ms <= at && at < s.end_ms);
  state.song = (inside ?? first)?.id ?? "";
  const project = state.p;
  await edit(true, tr("应用音乐分析", "Apply music analysis"));
  if (project !== state.p) return;
  state.status =
    tr("已应用音乐分析", "Analysis applied") + " · " + songs.length + tr(" 首歌", " songs");
  if (first && !inside && !snap.value.playing && !snap.value.connected && playheadMs.value === at) {
    const downbeat = first.anchor_ms >= first.start_ms && first.anchor_ms < first.end_ms;
    await seek(downbeat ? first.anchor_ms : first.start_ms);
    state.status += downbeat
      ? tr(" · 已定位首拍", " · At first beat")
      : tr(" · 已定位歌曲开头", " · At song start");
  }
}
export async function media(path?: string) {
  ++analysisId;
  if (state.analyzing) void invoke("cancel_audio", { lane: "analysis" });
  modelResult.value = undefined;
  audio.value = undefined;
  state.analyzing = false;
  state.analysisError = "";
  state.media = "";
  if (!path) return;
  await invoke("allow_media", { path });
  if (state.p?.media?.path !== path) return;
  state.media = convertFileSrc(path);
  void analyzeMedia(false);
}
export async function extractEnergy(path: string, cutoffHz: number) {
  const buffer = await invoke<ArrayBuffer>("extract_energy", {
    path,
    cutoffHz,
  });
  return Array.from(new Uint8Array(buffer));
}
export async function energyPreview(startMs: number) {
  await updating;
  return invoke<[number, number][]>("energy_preview", { startMs });
}
export async function pickMedia(newProject = false) {
  const path = await pick(["mp4", "mp3", "wav", "m4a", "webm", "ogg", "mov", "aac", "flac", "mkv"]);
  if (!path) return false;
  if (newProject && !(await openProject("new"))) return false;
  if (snap.value.playing) await play();
  const p = state.p!;
  const previous = p.media?.energy;
  if (previous && p.tracks.some((t) => t.clips.some((c) => c.modulation))) {
    const levels = await extractEnergy(path, previous.cutoff_hz);
    if (state.p !== p || p.media?.energy !== previous) return false;
    p.media = { path, energy: { ...previous, levels } };
  } else p.media = { path };
  await edit(true, tr("导入媒体", "Import media"));
  await media(path);
  await seek(0);
  state.status = tr("已导入 ", "Imported ") + path.split(/[\\/]/).pop();
  return true;
}
export async function openAnalysis() {
  if (snap.value.playing || snap.value.connected) return;
  if (!state.media) return;
  state.analysisOpen = true;
}
export async function seek(ms: number) {
  ms = Math.max(0, ms);
  if (state.media && video.value) video.value.currentTime = ms / 1000;
  await send("seek", { ms });
}
export function syncMedia(event?: Event) {
  const v = video.value;
  if (!v || !state.media || (event && event.currentTarget !== v)) return;
  if (event && mediaLoop.wrap(v)) return;
  const repeatAtEnd = v.ended && snap.value.playing && snap.value.work_area?.enabled === true;
  return send("media", {
    ms: v.currentTime * 1000,
    running: repeatAtEnd || (event?.type !== "waiting" && !v.paused && !v.seeking && v.readyState >= 3),
  });
}
export async function play() {
  if (state.media && video.value) {
    const v = video.value;
    if (v.paused) {
      mediaLoop.preparePlay(v);
      await v.play();
    } else v.pause();
    await syncMedia();
  } else await send(snap.value.playing ? "pause" : "play");
}
export async function stop(off: boolean) {
  const v = video.value;
  if (v && state.media) {
    v.pause();
    v.currentTime = 0;
  }
  await send("stop", { off });
}
function setProject(p: Project, path: string | null, keepSelection = false) {
  state.p = p;
  if (!keepSelection || !p.tracks.some((t) => t.id === state.activeTrack && !t.legacy))
    state.activeTrack = "";
  state.path = path;
  state.dirty = false;
  state.conflict = false;
  state.live = fresh();
  state.output.source = null;
  if (keepSelection) {
    const clips = new Set(p.tracks.flatMap((track) => track.clips.map((c) => c.id)));
    const fixtures = new Set(p.fixtures.map((f) => f.id));
    const selected = state.clip ? state.selectedClips.filter((id) => clips.has(id)) : [];
    const songExists = p.songs.some((s) => s.id === state.song);
    const missing =
      (state.clip && !clips.has(state.clip)) ||
      (state.clip && selected.length < state.selectedClips.length) ||
      (state.song && !songExists);
    state.fixtures = state.fixtures.filter((id) => fixtures.has(id));
    state.selectedClips = selected;
    if (!clips.has(state.clip)) state.clip = selected.at(-1) ?? "";
    if (!songExists) state.song = "";
    state.status = missing
      ? tr("已重载，原选择中有项目已移除", "Reloaded. Some selected items were removed.")
      : tr("已重载，保留当前编辑位置", "Reloaded at the current edit position");
  } else {
    state.fixtures = [];
    state.selectedClips = [];
    state.song = "";
    state.clip = p.tracks[0]?.clips[0]?.id ?? "";
    state.status = path ? "已监听外部修改" : "新工程";
  }
  state.past = [];
  state.future = [];
  clearSnapshots();
  current = serialize(p);
  previousOverlaps = snapshotCrossfades(p);
  persisted = current;
  state.error = "";
  record((path ? tr("载入工程 ", "Loaded ") : tr("新建工程 ", "Created ")) + p.name);
}
function blockSwitch(reload: boolean) {
  if (!snap.value.playing && !snap.value.connected) return false;
  if (reload) state.conflict = true;
  state.status = snap.value.connected
    ? tr("正在输出，断开后可切换或重载工程", "Disconnect output before switching or reloading")
    : tr("播放中，暂停后可切换或重载工程", "Pause before switching or reloading");
  return true;
}
export async function openProject(
  mode: "demo" | "new" | "ch0" | "open" | "reload" | "revert",
  recentPath?: string,
) {
  if (loading) return;
  if (mode !== "reload" && blockSwitch(false)) return;
  loading = true;
  try {
    const path =
      mode === "open"
        ? (recentPath ?? (await pick(["luma"])))
        : mode === "reload" || mode === "revert"
          ? state.path
          : null;
    if (mode === "open" && !path) return;
    let full: string | null = null;
    let p: Project;
    let unchanged = false,
      lockError: string | null = null;
    if (mode === "new" || mode === "ch0") {
      const ch0 = mode === "ch0";
      p = await invoke<Project>("new_project", { ch0 });
      p.name = ch0 ? tr("单棒演出 CH0", "Single Stick CH0") : tr("新建演出", "Untitled Show");
    } else {
      try {
        [full, p, unchanged, lockError] = await invoke<
          [string | null, Project, boolean, string | null]
        >("read_project", { path });
      } catch (e) {
        if (!recentPath || !recent.value.includes(recentPath)) throw e;
        const prompt = tr(
          "无法打开工程，是否从最近工程中移除？",
          "Unable to open this project. Remove it from Recent Projects?",
        );
        if (
          await confirm(prompt + "\n" + displayPath(recentPath) + "\n" + String(e), {
            kind: "warning",
          })
        )
          forget(recentPath);
        return;
      }
    }
    if (mode === "reload") {
      if (
        full !== state.path ||
        (!state.dirty && unchanged) ||
        JSON.stringify(p) === JSON.stringify(restore(persisted))
      )
        return;
      record(tr("发现外部文件修改", "External file change detected"));
      if (lockError) {
        state.conflict = true;
        state.status = tr(
          "外部改动涉及锁定片段，自动重载已阻止",
          "Locked clip changed. Automatic reload blocked.",
        );
        record(lockError, "warning");
        return;
      }
      if (blockSwitch(true)) return;
    }
    if (mode === "revert" && full !== state.path) return;
    const before = revision;
    if (
      state.dirty &&
      !(await confirm(
        tr("放弃当前未保存的修改并切换工程？", "Discard unsaved changes and switch projects?"),
        { title: tr("工程已修改", "Unsaved changes"), kind: "warning" },
      ))
    ) {
      if (mode === "reload") state.conflict = true;
      return;
    }
    if (before !== revision || blockSwitch(mode === "reload")) {
      if (mode === "reload") state.conflict = true;
      return;
    }
    const previous = state.p?.media;
    const sameMedia =
      displayPath(previous?.path ?? "") === displayPath(p.media?.path ?? "") &&
      (!previous?.sha256 || !p.media?.sha256 || previous.sha256 === p.media.sha256);
    if (state.session?.mode === "ai" && mode !== "reload" && mode !== "revert")
      await endSession();
    await update({
      project: p,
      path: full,
      demo: mode === "demo",
      restoreAt: mode === "reload" && sameMedia ? playheadMs.value : undefined,
    });
    if (mode === "open" && full) remember(full);
    return toRaw(state.p) === toRaw(p);
  } finally {
    loading = false;
  }
}
export async function save(as = false, saveTo?: string) {
  const path =
    saveTo || (!as && state.path) || (await destination(state.p!.name + ".luma", "luma"));
  if (!path) return;
  if (
    !as &&
    state.conflict &&
    !(await confirm(
      tr("磁盘上的工程已改变，覆盖外部修改？", "Overwrite the external changes on disk?"),
    ))
  )
    return;
  await updating;
  const saved = current;
  state.path = await invoke<string>("save_project", saveTo ? { path, create: true } : { path });
  state.demo = false;
  remember(state.path);
  persisted = saved;
  state.dirty = current !== saved;
  state.conflict = false;
  state.status = "已保存 · 正在监听";
  record(tr("已保存 ", "Saved ") + displayPath(state.path));
}
export async function pack(mode: "full" | "lite") {
  const path = await destination(state.p!.name + ".lumashow", "lumashow");
  if (!path) return;
  await updating;
  state.status = "正在打包…";
  await invoke("export_show", { path, mode, output: state.output });
  state.status = tr("已导出 ", "Exported ") + path;
}
export function addSong() {
  const ms = Math.round(playheadMs.value),
    id = uid(),
    p = state.p!;
  const previous = p.songs.find((item) => item.start_ms <= ms && ms < item.end_ms);
  if (previous?.start_ms === ms) {
    state.song = previous.id;
    state.clip = "";
    return;
  }
  const end = Math.min(
    previous?.end_ms ?? p.media?.duration_ms ?? ms + 60000,
    ...p.songs.filter((item) => item.start_ms > ms).map((item) => item.start_ms),
  );
  if (ms >= end) return;
  if (previous) previous.end_ms = ms;
  p.songs.push({
    id,
    name: tr("歌曲 ", "Song ") + (p.songs.length + 1),
    start_ms: ms,
    end_ms: end,
    anchor_ms: ms,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [{ qbeat: 0, bpm: 120 }],
  });
  p.songs.sort((a, b) => a.start_ms - b.start_ms);
  state.song = id;
  state.clip = "";
  return edit(true, tr("新增歌曲", "Add song"));
}
export async function startSession(mode: Session["mode"]) {
  if (state.session || loading) throw Error(tr("请先结束当前会话或等待工程载入", "End the current session or wait for the project to load."));
  const project = state.p;
  const info = await invoke<SessionInfo>("cli_session", { on: true });
  if (mode === "ai" && (!info.cli || loading || state.p !== project)) {
    await invoke("cli_session", { on: false });
    if (!info.cli)
      throw Error(tr("未找到 lumaflow.exe。请完整解压或安装同版本的 Studio，源码运行请先构建 lumaflow-cli。", "Missing lumaflow.exe. Extract or install the full Studio package, or build lumaflow-cli from source."));
    throw Error(tr("工程已切换，请重新开启协作", "Project changed. Start collaboration again."));
  }
  state.session = { ...info, mode, checked: false };
  record(mode === "ai" ? tr("已开启 AI 协作", "AI collaboration started") : tr("已启用脚本控制", "Script control enabled"));
}

export async function endSession() {
  const mode = state.session?.mode;
  state.session = null;
  await invoke("cli_session", { on: false });
  record(mode === "ai" ? tr("已结束 AI 协作", "AI collaboration ended") : tr("已停用脚本控制", "Script control disabled"));
}

function checkEditAccess(session: Session) {
  if (state.session !== session || loading) throw Error("Studio 会话已变更");
  if (snap.value.playing) throw Error("请暂停后批量编辑");
  if (session.mode === "ai" && snap.value.connected) throw Error("请断开硬件输出后再让 AI 编辑");
}

type Request = {
  op: string;
  revision?: number;
  on?: boolean;
  level?: number;
  clip?: string;
  locked?: boolean;
  ms?: number;
  changes?: unknown[];
  dry_run?: boolean;
  path?: string;
  start?: number;
  end?: number;
  off?: boolean;
};
export async function cliCommand(request: Request, dir = state.session?.dir): Promise<unknown> {
  const session = state.session;
  if (!session || session.dir !== dir || loading) throw Error("Studio 会话未就绪");
  await updating;
  if (state.session !== session || loading) throw Error("Studio 会话已变更");
  const { op } = request;
  if (session.mode === "ai" && !["status", "read", "analysis", "apply"].includes(op))
    throw Error("AI 协作仅支持 status、read、analysis 和 apply");
  if (op === "read" || op === "export_source") return state.p;
  if (op === "energy_source") {
    if (snap.value.playing) throw Error("请先暂停播放");
    if (!state.p?.media) throw Error("工程未关联媒体");
    return { revision, media: state.p.media };
  }
  if (op === "analysis") {
    if (!activeReport.value) throw Error(state.analysisError || "当前没有可用的分析结果");
    return activeReport.value;
  }
  if (op === "apply") {
    if (request.revision != null && revision !== request.revision)
      throw Error("提取期间工程已变化，请重新操作");
    if (request.dry_run != null && typeof request.dry_run !== "boolean")
      throw Error("dry_run 必须为布尔值");
    if (!request.dry_run) checkEditAccess(session);
    return applyDraft(
      "cli_apply",
      { changes: request.changes },
      session.mode === "ai" ? tr("AI 批量编辑", "AI batch edit") : tr("脚本批量编辑", "Script batch edit"),
      request.dry_run,
      session,
    );
  }
  switch (op) {
    case "status":
      break;
    case "import_csv":
      if (snap.value.playing || snap.value.connected) throw Error("请暂停播放并断开输出");
      await importCsv(request.path!);
      break;
    case "stop":
      await stop(request.off === true);
      break;
    case "blackout":
      if (typeof request.on !== "boolean") throw Error("请指定黑场开关");
      await blackout(request.on);
      break;
    case "master":
      if (typeof request.level !== "number" || !(request.level >= 0 && request.level <= 1))
        throw Error("总亮度范围为 0 到 1");
      state.live.master_dimmer = request.level;
      await live();
      break;
    case "release_overrides":
      await release();
      break;
    case "loop":
      await send("work_area", {
        area: { in_ms: request.start, out_ms: request.end, enabled: true },
      });
      if (!snap.value.playing) await seek(request.start!);
      break;
    case "clear_loop":
      await send("work_area", {
        area: { in_ms: null, out_ms: null, enabled: false },
      });
      break;
    case "seek": {
      const ms = request.ms;
      if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) throw Error("无效播放位置");
      await seek(ms);
      break;
    }
    case "play":
    case "pause":
      if (snap.value.playing !== (op === "play")) await play();
      break;
    case "save":
      if (!state.path || state.conflict) throw Error("请先在 Studio 选择保存路径或确认磁盘冲突");
      await save();
      break;
    case "save_as":
      if (!request.path) throw Error("缺少另存路径");
      await save(true, request.path);
      break;
    case "lock_clip":
      if (snap.value.playing) throw Error("请先暂停播放");
      if (!request.clip || typeof request.locked !== "boolean") throw Error("缺少片段或锁定状态");
      await setLocked(request.clip, request.locked);
      break;
    case "undo":
    case "redo":
      if (snap.value.playing) throw Error("请先暂停播放");
      await undo(op === "redo");
      break;
    default:
      throw Error("未知 Studio 命令");
  }
  if (op !== "status") record(tr("脚本控制 · ", "Script control · ") + op);
  const {
    position,
    playing,
    connected,
    bpm,
    song_id,
    work_area,
    blackout: isBlack,
  } = await invoke<Snapshot>("snapshot", {
    preview: null,
    wire: false,
  });
  if (op === "status") session.checked = true;
  return {
    mode: session.mode,
    name: state.p?.name,
    path: state.path,
    dirty: state.dirty,
    position_ms: position,
    work_area,
    blackout: isBlack,
    master_dimmer: state.live.master_dimmer,
    playing,
    connected,
    bpm,
    song_id,
  };
}
export async function openStartupProject() {
  const path = await invoke<string | null>("startup_project");
  if (path) {
    try {
      await openProject("open", path);
    } catch (error) {
      if (!state.p) await openProject("new");
      fail(error);
    }
  } else if (prefs.start === "recent" && recent.value.length) {
    await openProject("open", recent.value[0]);
  }
  if (!state.p) await openProject(prefs.start === "demo" ? "demo" : "new");
}
export async function init() {
  await openStartupProject();
  let timer = 0;
  await listen<string>("project-file-changed", (e) => {
    if (e.payload !== state.path) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      void openProject("reload").catch(fail);
    }, 250);
  });
  let queued = Promise.resolve();
  await listen<{ dir: string; id: string; request: Request }>(
    "studio-request",
    ({ payload: { dir, id, request } }) => {
      queued = queued
        .then(async () => {
          if (state.session?.dir !== dir) return;
          let result: unknown = null,
            error: string | null = null;
          try {
            result = await cliCommand(request, dir);
          } catch (e) {
            error = String(e);
            const source = state.session?.mode === "ai" ? tr("AI 协作", "AI collaboration") : tr("脚本控制", "Script control");
            record(source + " · " + error, "error");
          }
          if (state.session?.dir === dir) await invoke("cli_reply", { dir, id, result, error });
        })
        .catch(fail);
    },
  );
  setInterval(poll, 33);
}
