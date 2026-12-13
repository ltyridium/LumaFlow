import { toRaw } from "vue";
import type { Track } from "../types/luma";
import { legacyIndexAt, type LegacyFrames } from "./legacyTimeline";

// These timings describe the old 10CH glow sticks. Only use them for the
// optional local preview. Other hardware may interpret the raw FN differently.
export const halfCycleMs = [0, 550, 160, 80] as const;
export function glowMode(fn: number) {
  return fn === 11 ? 3 : fn === 10 ? 2 : fn;
}

type Change = { time_ms: number; mode: number };
const cache = new WeakMap<LegacyFrames, Change[][]>();

function transitions(frames: LegacyFrames) {
  const cached = cache.get(frames);
  if (cached) return cached;

  // Legacy frame arrays are immutable. Index only mode changes, so seeking
  // never has to walk backwards through a song's worth of RGB updates.
  const byChannel = Array.from({ length: 10 }, (): Change[] => []);
  for (let i = 0; i < frames.length; i++) {
    const { channels, time_ms } = frames[i];
    if (time_ms === frames[i + 1]?.time_ms) continue;
    for (let ch = 0; ch < byChannel.length; ch++) {
      const list = byChannel[ch];
      const mode = glowMode(channels[ch]?.[0] ?? 0);
      if ((list[list.length - 1]?.mode ?? 0) !== mode)
        list.push({ time_ms, mode });
    }
  }
  cache.set(frames, byChannel);
  return byChannel;
}

// Match core's last unmuted Legacy track *with a frame at this time*.
// The caller checks the final per-fixture FN as native clips can override it.
export function blinkAt(tracks: Track[], ms: number) {
  for (let i = tracks.length - 1; i >= 0; i--) {
    const track = tracks[i];
    if (track.muted || !track.legacy) continue;
    const frames = toRaw(track.legacy);
    if (!frames.length || frames[0].time_ms > ms) continue;
    return transitions(frames).map((list) => {
      const change = list[legacyIndexAt(list, ms)];
      const half = change && halfCycleMs[change.mode];
      if (!half) return 0;
      // Compare against absolute edge times to avoid rounding an exact
      // fractional-millisecond edge back into the preceding half-cycle.
      const count = Math.round((ms - change.time_ms) / half);
      const step = ms < change.time_ms + count * half ? count - 1 : count;
      return step % 2 ? change.mode : 0;
    });
  }
  return [];
}
