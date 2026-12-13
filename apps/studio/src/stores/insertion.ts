import { computed, shallowRef } from "vue";
import { point, uid } from "../api/studio";
import type { Effect, Track } from "../types/luma";
import { tr } from "./preferences";
import { state as s, playheadMs, editTiming, effect, effects, fail, clipIndex } from "./studio";

export const targetOptions = computed(() => {
  const p = s.p;
  if (!p) return [];
  const groups = p.groups.filter((g) => g.id !== "all");
  const reserved = new Set(["all", ...groups.map((g) => g.id)]);
  return [
    { id: "all", name: tr("全场", "All"), ids: [] as string[] },
    ...groups
      .filter((g) => g.fixture_ids.length)
      .map((g) => ({
        id: g.id,
        name: g.name,
        ids: g.fixture_ids,
      })),
    ...p.fixtures
      .filter((f) => !reserved.has(f.id))
      .map((f) => ({
        id: f.id,
        name: f.name,
        ids: [f.id],
      })),
  ];
});

// Several groups can share membership. Keep the explicit choice until the stage selection changes.
const chosen = shallowRef<{ id: string; ids: string[] }>();
export const insertionTarget = computed(() => {
  const ids = s.fixtures;
  const matches = targetOptions.value.filter(
    (t) => t.ids.length === ids.length && t.ids.every((id, i) => id === ids[i]),
  );
  const preferred = chosen.value?.ids === ids ? chosen.value.id : ids.length === 1 ? ids[0] : "";
  return matches.find((t) => t.id === preferred) ?? matches[0];
});

export function chooseTarget(id: string) {
  const t = targetOptions.value.find((t) => t.id === id);
  if (!t) return;
  s.clip = "";
  s.selectedClips = [];
  s.fixtures = [...t.ids];
  chosen.value = { id, ids: s.fixtures };
}
export function songAt(ms: number) {
  return s.p?.songs.find((a) => a.start_ms <= ms && ms < a.end_ms);
}
export function durationHint(ms: number) {
  const song = songAt(ms);
  if (!song) return tr("4 秒 · 固定 120 BPM", "4 s · fixed 120 BPM");
  const tempo = song.tempo_nodes;
  if (tempo.length !== 1 || tempo[0].bpm <= 0) return tr("8 拍 · 跟随变速", "8 beats · tempo map");
  const seconds = +(480 / tempo[0].bpm).toFixed(3);
  return tr("8 拍 ≈ " + seconds + " 秒", "8 beats ≈ " + seconds + " s");
}

export function insertAtPlayhead(value: string) {
  return insertItem(value, playheadMs.value);
}
export const insertionTrack = computed(() => {
  const owner = s.clip && clipIndex.value.get(s.clip)?.track;
  if (owner && !owner.legacy) return owner;
  const tracks = s.p?.tracks.filter((t) => !t.legacy);
  return tracks?.find((t) => t.id === s.activeTrack) ?? tracks?.[0];
});
export async function insertItem(value: string, ms: number, track?: Track) {
  const p = s.p;
  if (!p || s.layout || track?.legacy || !Number.isFinite(ms) || ms < 0) return;
  const preset = p.presets.find((item) => "preset:" + item.id === value);
  if (!preset && !Object.hasOwn(effects.value, value)) return;
  const target = insertionTarget.value;
  if (!target) {
    s.status = tr(
      "请先在资源库将选中的灯建组，或选择作用区",
      "Group the selected lights or choose a target in Library",
    );
    return;
  }
  const type = preset ? "solid" : (value as Effect["type"]);
  const song = songAt(ms);
  const lane = track ?? insertionTrack.value;
  try {
    const start = await point(ms, song?.id ?? null, s.snap);
    if (
      s.p !== p ||
      (lane && !p.tracks.includes(lane)) ||
      (song && !p.songs.includes(song)) ||
      (preset && !p.presets.includes(preset)) ||
      !targetOptions.value.some((t) => t.id === target.id)
    )
      return;
    const dest = lane ?? {
      id: uid(),
      name: tr("灯光轨", "Lighting"),
      muted: false,
      clips: [],
    };
    const id = uid();
    const name = preset?.name ?? effects.value[type];
    dest.clips.push({
      id,
      name,
      target: target.id,
      range: song
        ? {
            base: "music",
            song_id: song.id,
            start_qbeat: start,
            duration_qbeats: 8,
          }
        : { base: "media", start_ms: start, duration_ms: 4000 },
      source_offset: 0,
      fade_in_ms: 0,
      fade_out_ms: 0,
      dimmer_envelope: [],
      effect: effect(type, preset ? value : undefined, target.id),
    });
    if (!lane) p.tracks.push(dest);
    s.activeTrack = dest.id;
    s.clip = id;
    s.selectedClips = [id];
    await editTiming([id], tr("添加片段", "Add clip"));
    s.status = [
      name,
      target.name,
      dest.name,
      durationHint(ms),
      dest.muted ? tr("轨道已静音", "Track muted") : "",
    ]
      .filter(Boolean)
      .join(" · ");
  } catch (error) {
    fail(error);
  }
}
