import type { Clip, CurvePoint, EnvelopeShape, SongRegion } from "../types/luma";

// A plain solid starts with no points. Once a point is added, the card,
// inspector and parameter editor all edit the same normalized dimmer.
// Existing source envelopes take precedence and stay in their own timebase.
export function cardCurve(clip: Clip): CurvePoint[] | undefined {
  const fx = clip.effect;
  if (clip.dimmer_envelope?.length || fx?.type !== "solid") return;
  if (typeof fx.dimmer === "number") return [];
  if (fx.dimmer?.source === "curve") return fx.dimmer.points;
}

export function setCardCurve(clip: Clip, points: CurvePoint[]) {
  const fx = clip.effect;
  if (clip.locked || fx.type !== "solid") return;
  const previous = cardCurve(clip);
  if (!previous) return;
  // Deleting the last key leaves the visible level as a constant.
  fx.dimmer = points.length
    ? { source: "curve", points }
    : Math.max(0, Math.min(1, previous[0]?.v ?? 1));
}

// Opt-in conversion of a source envelope is exact only when the visible source
// has a linear mapping to elapsed time and no keys are hidden by a trim.
export function envelopeAsCurve(
  clip: Clip,
  songs: SongRegion[],
  mode: "preserve" | "cardOnly" = "preserve",
): CurvePoint[] | undefined {
  const { effect, range, source_offset: start, dimmer_envelope: keys } = clip;
  if (!keys?.length || effect?.type !== "solid") return;
  let level = effect.dimmer;
  if (typeof level !== "number") {
    if (mode !== "cardOnly" || level.source !== "curve") return;
    level = 1;
  }
  if (!(level >= 0 && level <= 1)) return;
  const length = range.base === "media" ? range.duration_ms : range.duration_qbeats;
  if (!(length > 0) || !Number.isFinite(start + length)) return;
  if (range.base === "music") {
    const song = songs.find((s) => s.id === range.song_id);
    if (!song?.tempo_nodes.length || !Number.isFinite(range.start_qbeat + length)) return;
    for (const [i, node] of song.tempo_nodes.entries()) {
      if (!Number.isFinite(node.qbeat) || !Number.isFinite(node.bpm) || node.bpm <= 0) return;
      const prev = song.tempo_nodes[i - 1];
      if (!prev) continue;
      if (node.qbeat <= prev.qbeat) return;
      if (
        node.bpm !== prev.bpm &&
        node.qbeat > range.start_qbeat &&
        node.qbeat < range.start_qbeat + length
      ) return;
    }
  }
  const points: CurvePoint[] = [];
  for (const [i, { time, value, interpolation }] of keys.entries()) {
    if (!(time >= start && time <= start + length && value >= 0 && value <= 1)) return;
    const t = Math.min(1, (time - start) / length);
    const prev = points[i - 1];
    if (prev) {
      if (!(t > prev.t)) return;
      // Rust treats a span <= 1e-9 as a hold in either timebase.
      const held = time - keys[i - 1].time <= 1e-9;
      if (prev.interp !== "hold" && prev.v !== level * value && held !== (t - prev.t <= 1e-9)) return;
    }
    points.push({ t, v: level * value, interp: interpolation });
  }
  return points;
}

export function movePoint(points: CurvePoint[], index: number, t: number, v: number): CurvePoint[] {
  const key = points[index];
  if (!key) return points;
  // Keep even tightly spaced imported keys movable without rounding through
  // their neighbours or drifting horizontally on a vertical drag.
  const lo = index ? Math.min(key.t, points[index - 1].t + 1e-9) : 0;
  const hi = index + 1 < points.length ? Math.max(key.t, points[index + 1].t - 1e-9) : 1;
  const next = points.slice();
  next[index] = { ...key, t: Math.max(lo, Math.min(hi, t)), v };
  return next;
}

function between(a: CurvePoint, b: CurvePoint, f: number) {
  if (a.interp === "hold") return a.v;
  const u = a.interp === "ease_in_out" ? 0.5 - 0.5 * Math.cos(Math.PI * f) : f;
  return a.v + (b.v - a.v) * u;
}

export function levelAt(points: CurvePoint[], t: number) {
  const i = points.findIndex((p) => p.t > t);
  if (i <= 0) return (i === 0 ? points[0] : points.at(-1))?.v ?? 1;
  const a = points[i - 1];
  const b = points[i];
  const span = b.t - a.t;
  return span <= 1e-9 ? a.v : between(a, b, (t - a.t) / span);
}

// Match eval_curve in lumaflow-core. Retain exact knots and both sides of a
// step, including peaks narrower than the normal parameter preview grid.
export function curveShape(keys: CurvePoint[]): EnvelopeShape {
  const points: [number, number][] = [];
  const handles: [number, number][] = [];
  if (keys.length && keys[0].t > 0) points.push([0, keys[0].v]);
  keys.forEach((b, i) => {
    const a = keys[i - 1];
    if (a && a.v !== b.v) {
      if (a.interp === "hold" || b.t - a.t <= 1e-9) {
        points.push([b.t, a.v]);
      } else if (a.interp === "ease_in_out") {
        for (let j = 1; j < 16; j++) {
          points.push([a.t + ((b.t - a.t) * j) / 16, between(a, b, j / 16)]);
        }
      }
    }
    handles.push([i, b.t]);
    points.push([b.t, b.v]);
  });
  const last = keys.at(-1);
  if (last && last.t < 1) points.push([1, last.v]);
  return { points, handles };
}
