// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import ClipEnvelope from "../src/components/ClipEnvelope.vue";
import { invoke } from "../src/api/studio";
import { crossfades, syncCrossfades } from "../src/stores/crossfade";
import { edit, state } from "../src/stores/studio";
import { clipTimes } from "../src/stores/timeBase";
import type { Clip, Project } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({ invoke: vi.fn() }));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/clips", () => ({ selectClip: vi.fn() }));
vi.mock("../src/stores/studio", () => ({
  state: { tool: "选择", clip: "" },
  edit: vi.fn(),
  fail: vi.fn(),
}));

const file = resolve(__dirname, "../../../examples/2025-liuguang-official-replay.luma");
const show: Project = JSON.parse(readFileSync(file, "utf8"));
const clips = show.tracks.flatMap((track) => track.clips);
let app: App | undefined;

function points(clip: Clip) {
  const fx = clip.effect;
  if (fx.type !== "solid" || typeof fx.dimmer === "number" || fx.dimmer.source !== "curve")
    throw Error(clip.id + " needs a dimmer curve");
  return fx.dimmer.points;
}

function mount(id: string) {
  const clip = reactive(structuredClone(clips.find((c) => c.id === id)!));
  const range = clip.range;
  if (range.base !== "media") throw Error(id + " needs media timing");
  const start = range.start_ms;
  const band = { id, start, end: start + range.duration_ms, rows: [] };
  state.clip = id;
  app = createApp(ClipEnvelope, { clip, band });
  app.mount(document.body.appendChild(document.createElement("div")));
  const strip = document.querySelector<HTMLElement>(".clip-envelope")!;
  strip.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 100);
  return { clip, strip, handles: strip.querySelectorAll<HTMLElement>(".diamond") };
}

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it.each([
  ["flow_0005", "breath"],
  ["flow_0046", "breath"],
  ["flow_0010", "mixed"],
  ["flow_0122", "mixed"],
  ["flow_0198", "breath"],
  ["flow_0205", "breath"],
])("shows the brightness curve on the replay card for %s", (id, kind) => {
  const { clip, strip, handles } = mount(id);
  const keys = points(clip);
  expect(clip.dimmer_envelope ?? []).toEqual([]);
  const line = strip.querySelector("polyline")?.getAttribute("points") ?? "";
  expect(line.length).toBeGreaterThan(0);
  expect(handles.length).toBeGreaterThan(0);
  if (kind === "mixed") expect(clip.effect).toMatchObject({ color: { stops: expect.any(Array) } });
  else expect(clip.effect).toMatchObject({ color: expect.any(String) });

  const vertices = line
    .trim()
    .split(/\s+/)
    .map((pair) => pair.split(",").map(Number));
  expect(handles).toHaveLength(keys.length);
  keys.forEach(({ t, v }, i) => {
    expect(parseFloat(handles[i].style.left)).toBeCloseTo(t * 100);
    expect(parseFloat(handles[i].style.top)).toBeCloseTo((1 - v) * 100);
    expect(
      vertices.some(([x, y]) => Math.abs(x / 1000 - t) < 1e-5 && Math.abs(1 - y / 100 - v) < 1e-5),
    ).toBe(true);
  });
  const levels = keys.map(({ v }) => v);
  expect(levels.some((v, i) => i && v > levels[i - 1])).toBe(true);
  expect(levels.some((v, i) => i && v < levels[i - 1])).toBe(true);
});

it("drags a brightness key directly on the 夏虫 breathing clip", async () => {
  const { clip, handles } = mount("flow_0046");
  const { t, v, interp } = points(clip)[2];
  const handle = handles[2];
  expect(handle).toBeDefined();
  handle.setPointerCapture = vi.fn();
  handle.dispatchEvent(new MouseEvent("pointerdown", { clientX: 486, clientY: 61 }));
  handle.dispatchEvent(new MouseEvent("pointerup", { clientX: 536, clientY: 36 }));
  await nextTick();
  expect(points(clip)[2]).toMatchObject({
    t: expect.closeTo(t + 0.05),
    v: expect.closeTo(v + 0.25),
    interp,
  });
  expect(clip.dimmer_envelope ?? []).toEqual([]);
  expect(edit).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
});

function transitions(project: Project) {
  const times = clipTimes(project.songs);
  return crossfades(project.tracks[0].clips.map((clip) => ({ clip, band: times(clip)! })));
}

it("keeps all 101 transitions on L1 and only the multicolor sequences on L2", () => {
  const [base, cycles] = show.tracks;
  expect(base.id).toBe("hold");
  expect(cycles.id).toBe("flow");
  expect(cycles.clips).toHaveLength(24);
  for (const clip of cycles.clips) {
    expect(clip.fade_in_ms).toBe(0);
    const fx = clip.effect;
    if (fx.type !== "solid" || typeof fx.color === "string") throw Error(clip.id + " needs color changes");
    const driver = "stops" in fx.color ? fx.color.position : fx.color.h;
    expect(driver).toMatchObject({ source: "curve" });
  }

  const before = transitions(show);
  expect(before).toHaveLength(101);
  expect(before.filter(({ right }) => right.fade_in_curve?.length)).toHaveLength(92);
  const next = structuredClone(show);
  syncCrossfades(show, next, new Set(base.clips.map((clip) => clip.id)));
  const signature = (pairs: typeof before) =>
    pairs.map(({ left, right }) => [left.id, right.id, right.fade_in_curve]);
  expect(signature(transitions(next))).toEqual(signature(before));
});

it.each([
  ["flow_0102", "hold_0624", "preset:rgbF60", "#000000", 1833.264],
  ["hold_0625", "hold_0626", "#000000", "preset:rgb05F", 666.92],
  ["flow_0078", "hold_0286", "preset:rgb02F", "#000000", 2700],
  ["hold_0964", "flow_0186_to", "preset:rgbF34", "#000000", 3335.45],
  ["flow_0186_to", "hold_0965", "#000000", "preset:rgb02F", 757.186],
] as const)("uses the incoming L1 clip to crossfade %s to %s", (from, to, a, b, ms) => {
  const pair = transitions(show).find(({ right }) => right.id === to);
  if (!pair) throw Error("Missing transition to " + to);
  expect(pair.left.id).toBe(from);
  expect(pair.top).toBe(pair.right);
  expect(pair.left.effect.color).toBe(a);
  expect(pair.right.effect.color).toBe(b);
  expect(pair.duration).toBeCloseTo(ms, 3);
  expect(pair.left.fade_out_ms).toBe(0);
  expect(pair.right.fade_in_ms).toBeCloseTo(ms, 3);
  const keys = pair.right.fade_in_curve!;
  expect(keys[0].t).toBe(0);
  // Normalizing a descending fade can produce -0, which has the same opacity.
  expect(Math.abs(keys[0].v)).toBe(0);
  expect(keys.at(-1)).toMatchObject({ t: 1, v: 1 });
  expect(keys.every(({ t, v }, i) => (!i || t > keys[i - 1].t) && v >= 0 && v <= 1)).toBe(true);
});
