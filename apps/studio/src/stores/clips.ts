import { computed, shallowRef, toRaw } from "vue";
import { copy, invoke, point, uid } from "../api/studio";
import { tr } from "./preferences";
import {
  applyDraft,
  bandIndex,
  clipIndex,
  editTiming,
  line,
  play,
  playheadMs,
  remove,
  seek,
  selection,
  snap,
  state,
} from "./studio";
import type { Clip } from "../types/luma";

function selectedItems() {
  const index = clipIndex.value;
  return selection.value.map((c) => {
    const owner = index.get(c.id);
    if (!owner || owner.lane < 0)
      throw Error(tr("旧版轨道只读，请选择灯光片段", "Select clips on editable lighting tracks"));
    const band = bandIndex.get(c.id);
    if (!band) throw Error(tr("时间轴正在更新", "Timeline is updating"));
    return {
      track: owner.track.id,
      lane: owner.lane,
      primary: c.id === state.clip,
      clip: copy(toRaw(c)),
      start: band.start,
      end: band.end,
      rows: band.rows,
    };
  });
}
export const clipboard = shallowRef<ReturnType<typeof selectedItems>>([]);
export function copyClips() {
  clipboard.value = selectedItems();
  state.status = tr("已复制片段", "Copied clips") + " · " + clipboard.value.length;
}
// The inspector can show the first clip on open without an explicit timeline selection.
export const canCutClips = computed(
  () =>
    !state.layout &&
    state.selectedClips.includes(state.clip) &&
    selection.value.length > 0 &&
    !selection.value.some((c) => c.locked),
);
export async function cutClips() {
  if (!canCutClips.value) return;
  const items = selectedItems();
  clipboard.value = items;
  await remove("cut");
  if (clipboard.value === items)
    state.status = tr("已剪切片段", "Cut clips") + " · " + items.length;
}
export function selectClip(id: string, additive: boolean) {
  if (!additive) return selectClips([id]);
  const ids = selection.value.map((c) => c.id);
  selectClips(ids.includes(id) ? ids.filter((c) => c !== id) : [...ids, id]);
}
export function selectClips(ids: string[]) {
  const prior = toRaw(state.selectedClips);
  if (prior.length !== ids.length || ids.some((id, i) => prior[i] !== id))
    state.selectedClips = ids;
  state.clip = ids.at(-1) ?? "";
  if (state.clip) {
    const track = clipIndex.value.get(state.clip)?.track;
    if (track && !track.legacy) state.activeTrack = track.id;
  }
}
export async function pasteClips(duplicate = false, atMs?: number, targetTrackId?: string) {
  const p = state.p;
  if (!p || state.layout) return;
  const items = duplicate ? selectedItems() : clipboard.value;
  if (!items.length) return;
  const primary = items.find((item) => item.primary)!;
  const target = duplicate
    ? primary.track
    : (targetTrackId ?? (state.activeTrack || primary.track));
  const lanes = p.tracks.filter((t) => !t.legacy);
  const index = lanes.findIndex((t) => t.id === target);
  if (index < 0) throw Error(tr("请选择可编辑的灯光轨道", "Choose an editable lighting track"));
  // Preserve gaps between tracks and anchor the clip the user selected last.
  const targets = items.map((item) => lanes[index + item.lane - primary.lane]);
  if (targets.some((t) => !t))
    throw Error(
      tr(
        "目标上下方的灯光轨道不足，请换一条轨道或添加轨道",
        "Not enough lighting tracks around the target. Choose another track or add tracks.",
      ),
    );

  const start = Math.min(...items.map((v) => v.start));
  let at = duplicate ? Math.max(...items.map((v) => v.end)) : (atMs ?? playheadMs.value);
  if (!Number.isFinite(at) || at < 0) throw Error(tr("无效的粘贴位置", "Invalid paste position"));
  function songAt(ms: number) {
    const song = p!.songs.find((s) => s.start_ms <= ms && ms < s.end_ms);
    if (!song) throw Error(tr("按拍片段需粘贴到歌曲内", "Paste beat-based clips inside a song"));
    return song;
  }
  // Snap a group once. Independently rounding every beat clip would change their spacing.
  const snapStep = duplicate ? 0 : state.snap;
  if (
    snapStep &&
    items.length > 1 &&
    items.some((item) => item.start === start && item.clip.range.base === "music")
  ) {
    at = await point(at, songAt(at).id, snapStep, true);
  }
  const beats: (() => Promise<void>)[] = [];
  const pasted = items.map((item) => {
    const ms = at + (item.start - start);
    const clip: Clip = { ...copy(item.clip), id: uid(), locked: false };
    const range = clip.range;
    if (range.base === "music") {
      const song = songAt(ms);
      range.song_id = song.id;
      beats.push(async () => {
        range.start_qbeat = await point(ms, song.id, items.length === 1 ? snapStep : 0);
      });
    } else range.start_ms = ms;
    return clip;
  });
  // Validate the whole destination before starting asynchronous beat lookups.
  if (beats.length) await Promise.all(beats.map((resolve) => resolve()));
  if (p !== state.p) return;
  const current = p.tracks.filter((t) => !t.legacy);
  if (targets.some((t, i) => t !== current[index + items[i].lane - primary.lane]))
    throw Error(tr("目标轨道已变化，请重新粘贴", "Tracks changed. Paste again."));
  pasted.forEach((clip, i) => {
    const { rows, start: from, end } = items[i];
    const ms = at + (from - start);
    bandIndex.set(clip.id, { id: clip.id, rows, start: ms, end: ms + (end - from) });
    targets[i].clips.push(clip);
  });
  state.selectedClips = pasted.map((clip) => clip.id);
  state.clip = pasted[items.indexOf(primary)].id;
  state.activeTrack = target;
  await editTiming(
    state.selectedClips,
    duplicate ? tr("克隆片段", "Duplicate clips") : tr("粘贴片段", "Paste clips"),
  );
}

export function stretch(factor: number) {
  const changes = selection.value.map((c) => ({ op: "stretch", id: c.id, factor }));
  return applyDraft(
    "cli_apply",
    { changes },
    tr("时间伸缩", "Time stretch") + " " + Math.round(factor * 100) + "%",
  );
}
let stepping = false;
export async function navigate(forward: boolean, cut: boolean) {
  if (stepping) return;
  stepping = true;
  try {
    if (snap.value.playing) await play();
    const ms = playheadMs.value;
    if (cut) {
      const edges = line.value.bands.flatMap((b) => [b.start, b.end]).sort((a, b) => a - b);
      const target = forward
        ? edges.find((t) => t > ms + 0.01)
        : edges.reverse().find((t) => t < ms - 0.01);
      if (target !== undefined) await seek(target);
    } else await seek(await invoke<number>("adjacent_frame", { ms, forward }));
  } finally {
    stepping = false;
  }
}
