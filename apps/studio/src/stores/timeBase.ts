import type { Clip, SongRegion } from "../types/luma";

// The editor converts absolute positions, including the trimmed source and each
// envelope key. A single BPM ratio would shift keys across tempo changes.
export function tempoMap(song: SongRegion) {
  const nodes = song.tempo_nodes;
  if (
    !nodes.length ||
    nodes.some(
      (n, i) =>
        !(n.bpm > 0) || !Number.isFinite(n.qbeat) || (i > 0 && n.qbeat <= nodes[i - 1].qbeat),
    )
  )
    return;
  const elapsed = [0];
  for (let i = 1; i < nodes.length; i++) {
    const prev = nodes[i - 1];
    elapsed.push(elapsed[i - 1] + ((nodes[i].qbeat - prev.qbeat) * 60000) / prev.bpm);
  }
  function fromStart(beat: number) {
    let i = 0;
    while (i + 1 < nodes.length && nodes[i + 1].qbeat < beat) i++;
    return elapsed[i] + ((beat - nodes[i].qbeat) * 60000) / nodes[i].bpm;
  }
  const origin = song.anchor_ms - fromStart(0);
  return {
    ms: (beat: number) => origin + fromStart(beat),
    beat: (ms: number) => {
      let i = 0;
      while (i + 1 < nodes.length && origin + elapsed[i + 1] < ms) i++;
      return nodes[i].qbeat + ((ms - origin - elapsed[i]) * nodes[i].bpm) / 60000;
    },
  };
}

// Share a tempo map across all clips of a song during a single layout pass.
export function clipTimes(songs: SongRegion[]) {
  const maps = new Map<string, ReturnType<typeof tempoMap>>();
  return (clip: Clip) => {
    const r = clip.range;
    if (r.base === "media") return { start: r.start_ms, end: r.start_ms + r.duration_ms };
    if (!maps.has(r.song_id)) {
      const song = songs.find((item) => item.id === r.song_id);
      maps.set(r.song_id, song && tempoMap(song));
    }
    const map = maps.get(r.song_id);
    if (map) return { start: map.ms(r.start_qbeat), end: map.ms(r.start_qbeat + r.duration_qbeats) };
  };
}

export function convertTimeBase(clip: Clip, song: SongRegion) {
  const r = clip.range;
  if (clip.locked || (r.base === "music" && r.song_id !== song.id)) return;
  const map = tempoMap(song);
  if (!map) return;
  const convert = r.base === "media" ? map.beat : map.ms;
  const start = r.base === "media" ? r.start_ms : r.start_qbeat;
  const duration = r.base === "media" ? r.duration_ms : r.duration_qbeats;
  const source = start - clip.source_offset;
  const a = convert(start);
  const b = convert(start + duration);
  const zero = convert(source);
  const keys = (clip.dimmer_envelope ?? []).map((key) => ({
    ...key,
    time: convert(source + key.time) - zero,
  }));
  if (
    ![zero, a, b, ...keys.map((k) => k.time)].every(Number.isFinite) ||
    !(b > a) ||
    keys.some((k, i) => i && k.time <= keys[i - 1].time)
  )
    return;
  clip.range =
    r.base === "media"
      ? { base: "music", song_id: song.id, start_qbeat: a, duration_qbeats: b - a }
      : { base: "media", start_ms: a, duration_ms: b - a };
  clip.source_offset = a - zero;
  clip.dimmer_envelope = keys;
  return true;
}
