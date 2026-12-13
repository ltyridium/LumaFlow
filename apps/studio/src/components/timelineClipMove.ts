import { toRaw } from "vue";
import { point } from "../api/studio";
import { tr } from "../stores/preferences";
import { editTiming, state } from "../stores/studio";
import type { Band, Clip, Track } from "../types/luma";

export type MovePreview = { item: Clip; band: Band };

// Resolve membership once at pointer-down, even on very dense concert timelines.
export function planMove(
  anchor: Clip,
  source: Track,
  group: Clip[],
  tracks: Track[],
  bands: Map<string, Band>,
) {
  const project = state.p;
  const origin = tracks.indexOf(source);
  // The store may patch the band index during the gesture. Keep only the
  // selected origins so those updates cannot move the pointer's anchor.
  const selected = new Map(group.map((item) => [item, { item, band: bands.get(item.id)! }]));
  const rows = tracks.flatMap((track, index) => {
    const clips =
      group.length === 1
        ? track === source
          ? group
          : []
        : track.clips.filter((clip) => selected.has(clip));
    return clips.length
      ? [{ track, index, clips, preview: clips.map((item) => selected.get(item)!) }]
      : [];
  });
  if (origin < 0 || rows.reduce((n, row) => n + row.clips.length, 0) !== group.length) return;

  function shiftTo(target: Track) {
    const targetIndex = tracks.indexOf(target);
    const shift = targetIndex - origin;
    if (targetIndex < 0 || rows.some(({ index }) => !tracks[index + shift])) return;
    return shift;
  }

  function preview(shift: number) {
    const landing = new Map<string, MovePreview[]>();
    for (const { index, preview } of rows) landing.set(tracks[index + shift].id, preview);
    return landing;
  }

  async function commit(shift: number, dx: number, minDelta: number, clear: () => void) {
    const range = anchor.range;
    const song = range.base === "music" ? range.song_id : null;
    const start = selected.get(anchor)!.band.start;
    let starts: number[] | undefined;
    // A vertical move must not quantize unsnapped times, even at overview zoom.
    if (dx !== 0) {
      const at =
        song === null
          ? Math.round(start + dx)
          : await point(start + dx, song, state.snap, group.length > 1);
      if (group.length === 1) starts = [at];
      else {
        const delta = Math.max(minDelta, at - start);
        const positions = group.map((item) => {
          const ms = selected.get(item)!.band.start + delta;
          return item.range.base === "music" ? point(ms, item.range.song_id, 0) : Math.round(ms);
        });
        starts = positions.every((value) => typeof value === "number")
          ? positions
          : await Promise.all(positions);
      }
    }
    // Keep the preview until snapping completes, then switch to the edited bands in one render.
    clear();
    // A reload, track reorder or lock change during snapping cancels the whole move.
    const current = state.p?.tracks.filter((t) => !t.legacy);
    if (
      project !== state.p ||
      !current ||
      tracks.some((t, i) => current[i] !== t) ||
      rows.some(({ track, clips }) => {
        if (clips.length === 1) return clips[0].locked || !track.clips.includes(clips[0]);
        const members = new Set(track.clips);
        return clips.some((c) => c.locked || !members.has(c));
      })
    )
      return;

    starts?.forEach((value, i) => {
      const r = group[i].range;
      if (r.base === "music") r.start_qbeat = value;
      else r.start_ms = value;
    });
    if (shift) {
      // Detach all sources before appending. A destination can itself be a source.
      const ids = new Set(group.map((item) => item.id));
      for (const { track } of rows)
        track.clips = toRaw(track.clips).filter((item) => !ids.has(item.id));
      for (const { index, clips } of rows) tracks[index + shift].clips.push(...clips);
      state.clip = anchor.id;
      state.activeTrack = tracks[origin + shift].id;
    }
    await editTiming(
      group.map((item) => item.id),
      group.length > 1 ? tr("移动选中片段", "Move selection") : tr("移动片段", "Move clip"),
    );
  }

  return { shiftTo, preview, commit };
}
