import { expect, it } from "vitest";
import { crossfades, syncCrossfades } from "../src/stores/crossfade";
import { clipTimes } from "../src/stores/timeBase";
import type { Clip, Project } from "../src/types/luma";

const shape: Clip["fade_in_curve"] = [
  { t: 0, v: 0, interp: "hold" },
  { t: 0.25, v: 0.6, interp: "ease_in_out" },
  { t: 1, v: 1 },
];

function clip(id: string, start: number, end: number, overrides: Partial<Clip> = {}): Clip {
  return {
    id,
    name: id,
    target: "all",
    range: { base: "media", start_ms: start, duration_ms: end - start },
    effect: {
      type: "solid",
      color: id === "a" ? "#FF0000" : "#0000FF",
      dimmer: 1,
    },
    source_offset: 0,
    fade_in_ms: 0,
    fade_out_ms: 0,
    dimmer_envelope: [],
    ...overrides,
  };
}

function project(...tracks: Clip[][]): Project {
  return {
    version: 2,
    name: "test",
    songs: [],
    fixtures: [],
    groups: [],
    presets: [],
    tracks: tracks.map((clips, i) => ({
      id: String(i),
      name: String(i),
      muted: false,
      clips,
    })),
  };
}

function visible(p: Project) {
  const times = clipTimes(p.songs);
  return crossfades(p.tracks[0].clips.map((clip) => ({ clip, band: times(clip)! })));
}

it.each([false, true])(
  "fades only the last painted clip on insertion (left on top: %s)",
  (reverse) => {
    const a = clip("a", 0, 1000);
    const b = clip("b", 800, 1800);
    const [bottom, top] = reverse ? [b, a] : [a, b];
    const next = project([bottom, top]);
    expect(visible(next)).toHaveLength(0);
    syncCrossfades(project([bottom]), next, new Set([top.id]));
    expect([a.fade_out_ms, b.fade_in_ms]).toEqual(reverse ? [200, 0] : [0, 200]);
    expect(visible(next)).toEqual([{ left: a, right: b, top, duration: 200 }]);
  },
);

it("resizes a neighbour's fade and clears it on separation or deletion", () => {
  const before = project([clip("a", 0, 1000), clip("b", 800, 1800, { fade_in_ms: 200 })]);
  const ids = new Set(["a"]);
  const after = project([clip("a", 0, 1200), clip("b", 800, 1800, { fade_in_ms: 200 })]);
  syncCrossfades(before, after, ids);
  expect(after.tracks[0].clips[1].fade_in_ms).toBe(400);
  for (const remaining of [[clip("a", 0, 800)], []]) {
    const b = clip("b", 800, 1800, { fade_in_ms: 400 });
    syncCrossfades(after, project([...remaining, b]), ids);
    expect(b.fade_in_ms).toBe(0);
  }
  expect(before.tracks[0].clips[1].fade_in_ms).toBe(200);
});

it.each([0, 800])("retains normalized opacity on resize and clears it on separation (start %i)", (start) => {
  const a = clip("a", 0, 1000);
  const b = clip("b", start, 1800, { fade_in_ms: 1000 - start, fade_in_curve: shape });
  const before = project([a, b]);
  expect(visible(before)).toHaveLength(1);
  const resized = project([clip("a", 0, 1200), { ...b }]);
  const ids = new Set(["a"]);
  syncCrossfades(before, resized, ids);
  const right = resized.tracks[0].clips[1];
  expect(right.fade_in_ms).toBe(1200 - start);
  expect(right.fade_in_curve).toEqual(shape);
  expect(visible(resized)).toHaveLength(1);
  const isolated = { ...right };
  syncCrossfades(resized, project([isolated]), ids);
  expect(isolated.fade_in_ms).toBe(0);
  expect(isolated).not.toHaveProperty("fade_in_curve");
  expect(b.fade_in_curve).toEqual(shape);
});

it("recognizes an explicit fade over the full lower clip without creating one on ordinary stacks", () => {
  const a = clip("a", 0, 1000);
  const b = clip("b", 0, 1800);
  const stack = project([a, b]);
  syncCrossfades(project([a]), stack, new Set(["b"]));
  expect(b.fade_in_ms).toBe(0);
  expect(visible(stack)).toHaveLength(0);
  b.fade_in_ms = 1000;
  expect(visible(stack)).toHaveLength(1);
  expect(visible(project([b, a]))).toHaveLength(0);
  expect(visible(project([a, { ...b, fade_in_ms: 800 }]))).toHaveLength(0);
});

it("recomputes the fade only against the destination track when moving a clip", () => {
  const a = clip("a", 0, 1000);
  const b = clip("b", 800, 1800, { fade_in_ms: 200, fade_in_curve: shape });
  const c = clip("c", 0, 1100);
  const before = project([a, b], [c]);
  const moved = { ...b };
  const destination = project([a], [c, moved]);
  syncCrossfades(before, destination, new Set(["b"]));
  expect(moved.fade_in_ms).toBe(300);
  expect(moved).not.toHaveProperty("fade_in_curve");
  expect([a.fade_out_ms, c.fade_out_ms]).toEqual([0, 0]);
  const isolated = { ...moved };
  syncCrossfades(destination, project([a], [c], [isolated]), new Set(["b"]));
  expect(isolated.fade_in_ms).toBe(0);
});

it("measures the overlap across a tempo change in milliseconds", () => {
  const a = clip("a", 0, 0, {
    range: { base: "music", song_id: "s", start_qbeat: 0, duration_qbeats: 3 },
  });
  const b = clip("b", 1500, 4000);
  const next = project([a, b]);
  next.songs.push({
    id: "s",
    name: "s",
    start_ms: 0,
    end_ms: 5000,
    anchor_ms: 1000,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [
      { qbeat: 0, bpm: 120 },
      { qbeat: 2, bpm: 60 },
    ],
  });
  syncCrossfades(project(), next, new Set(["a"]));
  expect(b.fade_in_ms).toBe(1500); // 500 ms at 120 BPM and 1000 ms at 60 BPM
  expect(visible(next)[0].duration).toBe(1500);
  const faster = structuredClone(next);
  faster.songs[0].tempo_nodes[1].bpm = 120;
  syncCrossfades(next, faster, new Set(["a"]));
  expect(faster.tracks[0].clips[1].fade_in_ms).toBe(1000);
  expect(visible(faster)[0].duration).toBe(1000);
});

it("leaves an existing hard cut alone when the overlap length changes", () => {
  const before = project([clip("a", 0, 1000), clip("b", 800, 1800)]);
  const after = project([clip("a", 0, 1200), clip("b", 800, 1800)]);
  syncCrossfades(before, after, new Set(["a"]));
  expect(after.tracks[0].clips[1].fade_in_ms).toBe(0);
});

it("preserves manual edits, locked fades and the outer edges of a transition", () => {
  const a = clip("a", 0, 1000, { fade_in_ms: 80 });
  const b = clip("b", 800, 1800, { fade_out_ms: 90 });
  const ids = new Set(["a"]);
  const before = project([a, { ...b, fade_in_ms: 200 }]);
  for (const right of [
    { ...b, fade_in_ms: 65 },
    { ...b, fade_in_ms: 200, locked: true },
  ]) {
    const next = project([right]);
    const original = structuredClone(next);
    syncCrossfades(before, next, ids);
    expect(next).toEqual(original);
  }
  syncCrossfades(project(), project([a, b]), ids);
  expect([a.fade_in_ms, b.fade_in_ms, b.fade_out_ms]).toEqual([80, 200, 90]);
});

it("skips protected, dynamic and incompatible overlaps", () => {
  const a = clip("a", 0, 1000);
  const b = clip("b", 800, 1800);
  const cases: Clip[][] = [
    [a, { ...b, locked: true }],
    [a, { ...b, target: "other" }],
    [a, { ...b, fade_in_ms: 50 }],
    [{ ...a, fade_out_ms: 50 }, b],
    [{ ...a, fade_in_ms: 900 }, b],
    [a, { ...b, fade_out_ms: 900 }],
    [
      a,
      {
        ...b,
        effect: {
          type: "solid",
          color: "#00BBFF",
          dimmer: { source: "curve", points: [] },
        },
      },
    ],
    [a, clip("b", 200, 600)],
    [a, b, clip("c", 900, 1100)],
  ];
  for (const clips of cases) {
    const next = project(clips);
    const original = structuredClone(next);
    syncCrossfades(project(), next, new Set(clips.map((c) => c.id)));
    expect(next).toEqual(original);
    expect(visible(next)).toHaveLength(0);
  }
});

it("retains the underlying fade when a temporary accent covers it", () => {
  const before = project([clip("a", 0, 1000), clip("b", 800, 1800, { fade_in_ms: 200 })]);
  const next = structuredClone(before);
  next.tracks[0].clips.push(clip("accent", 850, 950));
  syncCrossfades(before, next, new Set(["accent"]));
  expect(next.tracks[0].clips.slice(0, 2)).toEqual(before.tracks[0].clips);
  expect(visible(next)).toHaveLength(0);
});
