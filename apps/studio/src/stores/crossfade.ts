import type { Band, Clip, Project } from "../types/luma";
import { clipTimes } from "./timeBase";

type Entry = { clip: Clip; band: Pick<Band, "start" | "end"> };
type Solid = Clip & {
  effect: { type: "solid"; color: string; dimmer: number };
};
export type Crossfade = {
  left: Solid;
  right: Solid;
  top: Solid;
  duration: number;
};
const epsilon = 1e-5;

function fixed(c: Clip): c is Solid {
  return (
    c.effect?.type === "solid" &&
    typeof c.effect.color === "string" &&
    typeof c.effect.dimmer === "number" &&
    !c.dimmer_envelope?.length &&
    !c.modulation
  );
}

// Only a clean end-to-start overlap can be represented by a single fade.
// Existing stacks, contained accents and three-way overlaps retain painter order.
function pairs(entries: Entry[], resizing?: ReadonlyMap<string, string>) {
  const sorted = entries
    .map((item, order) => ({ ...item, order }))
    .sort((a, b) => a.band.start - b.band.start);
  const result: Crossfade[] = [];
  let previousEnd = -Infinity;
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1],
      b = sorted[i];
    const left = a.clip,
      right = b.clip;
    const duration = a.band.end - b.band.start;
    // A transition may use the entire lower clip (no leading hold). Only
    // recognise a matching explicit fade here, never create one on stacking.
    const fullOverlap =
      a.band.start === b.band.start &&
      a.order < b.order &&
      (Math.abs(right.fade_in_ms - duration) < epsilon || resizing?.get(right.id) === left.id);
    if (
      duration > epsilon &&
      (a.band.start < b.band.start || fullOverlap) &&
      a.band.end < b.band.end &&
      previousEnd <= b.band.start + epsilon &&
      (!sorted[i + 1] || sorted[i + 1].band.start >= a.band.end - epsilon) &&
      left.target === right.target &&
      fixed(left) &&
      fixed(right) &&
      a.band.start + left.fade_in_ms <= b.band.start + epsilon &&
      b.band.end - right.fade_out_ms >= a.band.end - epsilon
    ) {
      result.push({
        left,
        right,
        top: a.order > b.order ? left : right,
        duration,
      });
    }
    previousEnd = Math.max(previousEnd, a.band.end);
  }
  return result;
}

function matches({ left, right, top, duration }: Crossfade) {
  return top === right
    ? left.fade_out_ms === 0 && Math.abs(right.fade_in_ms - duration) < epsilon
    : right.fade_in_ms === 0 && Math.abs(left.fade_out_ms - duration) < epsilon;
}

export function crossfades(entries: Entry[]) {
  return pairs(entries).filter(matches);
}

function affected(project: Project, ids?: Set<string>, resizing?: ReadonlyMap<string, string>) {
  const times = clipTimes(project.songs);
  const result: Crossfade[] = [];
  for (const track of project.tracks) {
    if (track.legacy || !track.clips.some((c) => (!ids || ids.has(c.id)) && fixed(c))) continue;
    // Non-solid clips can still block an otherwise valid two-way overlap.
    const entries: Entry[] = [];
    for (const clip of track.clips) {
      const band = times(clip);
      if (band) entries.push({ clip, band });
    }
    for (const pair of pairs(entries, resizing)) {
      if (!ids || ids.has(pair.left.id) || ids.has(pair.right.id)) result.push(pair);
    }
  }
  return result;
}

// Keep only the overlap decisions, not a second copy of the project or
// mutable references to clips that may already have moved on pointerup.
export function snapshotCrossfades(project: Project, ids?: Set<string>) {
  return affected(project, ids).map((pair) => ({
    left: pair.left.id,
    right: pair.right.id,
    incoming: pair.top === pair.right,
    duration: pair.duration,
    active: matches(pair),
  }));
}

// Bake only the upper clip's opacity. Fading both clips would mix in black.
// This runs inside the geometry edit so undo, the engine and exported shows
// all see the same ordinary fade_in_ms / fade_out_ms values.
export function syncCrossfades(
  before: Project | ReturnType<typeof snapshotCrossfades>,
  next: Project,
  ids: Set<string>,
  lookup?: (id: string) => Clip | undefined,
) {
  const previous = Array.isArray(before)
    ? before.filter(({ left, right }) => ids.has(left) || ids.has(right))
    : snapshotCrossfades(before, ids);
  // A pre-existing hard cut can be deliberate (including setting the slider
  // back to zero). Do not convert it on the next trim or tempo adjustment.
  const cuts = new Map(previous.filter((p) => !p.active).map(({ left, right }) => [left, right]));
  const old = previous.filter((pair) => pair.active);
  // A shaped fade belongs to a particular pair. Keep the normalized keys
  // through a resize, but never transfer them to a different neighbour.
  const incoming = new Map<string, string>();
  if (old.length) {
    if (!lookup) {
      const clips = new Map(next.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
      lookup = (id) => clips.get(id);
    }
    for (const { left, right, incoming: fadeIn, duration } of old) {
      const clip = lookup(fadeIn ? right : left);
      const key = fadeIn ? "fade_in_ms" : "fade_out_ms";
      if (clip && !clip.locked && Math.abs(clip[key] - duration) < epsilon) {
        if (fadeIn) incoming.set(clip.id, left);
        clip[key] = 0;
      }
    }
  }
  for (const { left, right, top, duration } of affected(next, ids, incoming)) {
    if (top.locked || left.fade_out_ms || right.fade_in_ms || cuts.get(left.id) === right.id)
      continue;
    const clip = lookup?.(top.id) ?? top;
    if (top === right) {
      clip.fade_in_ms = duration;
      if (incoming.get(top.id) === left.id) incoming.delete(top.id);
    } else clip.fade_out_ms = duration;
  }
  for (const id of incoming.keys()) {
    const clip = lookup?.(id);
    if (clip) delete clip.fade_in_curve;
  }
}
