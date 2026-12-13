// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import ParamEditorDialog from "../src/components/ParamEditorDialog.vue";
import { invoke } from "../src/api/studio";
import { snap, state } from "../src/stores/studio";
import { closeParamEditor, openParamEditor } from "../src/stores/params";
import type { ParamPreview, Project } from "../src/types/luma";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", () => ({
  invoke: vi.fn(),
  time: (ms: number) => `00:${String(Math.floor(ms / 1000)).padStart(2, "0")}`,
  copy: <T>(v: T): T => JSON.parse(JSON.stringify(v)),
  confirm: vi.fn(),
  pick: vi.fn(),
  destination: vi.fn(),
  uid: () => "uid-1",
}));

let app: App;
let preview: ParamPreview;

function mountEditor(key: string) {
  openParamEditor("c1", key);
  app = createApp(ParamEditorDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
}

function makeProject(): Project {
  return {
    version: 2,
    name: "Test Show",
    media: {
      path: "test.mp4",
      energy: {
        cutoff_hz: 150,
        levels: [0, 128, 255],
        adsr: { threshold: 0.28, attack_ms: 10, decay_ms: 90, sustain: 0.35, release_ms: 140 },
      },
    },
    songs: [],
    fixtures: [{ id: "f1", name: "L1", x: 0.5, y: 0.5 }],
    groups: [{ id: "all", name: "All", fixture_ids: ["f1"] }],
    presets: [
      { id: "blue", name: "Blue", color: "#66CCFF" },
      { id: "pink", name: "Pink", color: "#FF66AA" },
    ],
    tracks: [
      {
        id: "main",
        name: "Main",
        muted: false,
        clips: [
          {
            id: "c1",
            name: "Intro",
            target: "all",
            range: { base: "media", start_ms: 0, duration_ms: 4000 },
            source_offset: 0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            dimmer_envelope: [],
            effect: { type: "solid", color: "#66CCFF", dimmer: 0.8 },
          },
        ],
      },
    ],
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  state.p = makeProject();
  state.clip = "c1";
  preview = {
    values: [0.2, 0.6, 1.0],
    colors: ["#38BDF8", "#9999DD", "#FF66AA"],
    bass: [0.1, 0.8, 0.2],
    adsr: [0.1, 0.9, 0.3],
    beats: [[0, "1"], [0.5, "2"]],
    start_ms: 0,
    end_ms: 4000,
    error: null,
  };
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "param_preview") return preview;
    if (cmd === "bake_param") {
      return [
        { t: 0, v: 0.2, interp: "linear" },
        { t: 1, v: 1.0, interp: "linear" },
      ];
    }
    if (cmd === "project_update") return [];
    return null;
  });
  mountEditor("dimmer");
});

afterEach(() => {
  app.unmount();
  closeParamEditor();
  document.body.replaceChildren();
});

const previews = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "param_preview");

it("opens a fixed color dimmer curve on brightness unless color was requested", async () => {
  app.unmount();
  closeParamEditor();
  state.p!.tracks[0].clips[0].effect = {
    type: "solid",
    color: "preset:blue",
    dimmer: { source: "curve", points: [{ t: 0, v: 0.2 }, { t: 1, v: 1 }] },
  };
  mountEditor("");
  await nextTick();
  const active = () => document.querySelector(".param-item.active .pi-name")?.textContent;
  expect(active()).toBe("亮度");
  expect(document.querySelectorAll(".pt-handle")).toHaveLength(2);
  openParamEditor("c1", "color");
  await nextTick();
  expect(active()).toBe("颜色");
});

it("shows the exact shared dimmer steps even when color also changes", async () => {
  app.unmount();
  closeParamEditor();
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = {
    type: "solid",
    color: {
      stops: [{ at: 0, color: "#FF0000" }, { at: 1, color: "#0000FF" }],
      position: { source: "curve", points: [{ t: 0, v: 0 }, { t: 1, v: 1 }] },
    },
    dimmer: {
      source: "curve",
      points: [
        { t: 0, v: 0, interp: "hold" },
        { t: 0.5, v: 1, interp: "hold" },
        { t: 0.5001, v: 0 },
      ],
    },
  };
  mountEditor("");
  await nextTick();
  expect(document.querySelector(".param-item.active .pi-name")?.textContent).toBe("亮度");
  expect(document.body.textContent).toContain("共用同一组亮度关键帧");
  const shape = document.querySelector('.plot-svg polyline[stroke="#60a5fa"]')!;
  const points = shape.getAttribute("points")!.split(" ").map((p) => p.split(",").map(Number));
  expect(points).toHaveLength(6);
  expect(points[1][0]).toBe(points[2][0]);
  expect(points[2][1]).toBeLessThan(points[1][1]);
  expect(points[3][0]).toBeGreaterThan(points[2][0]);
  expect(points[3][0]).toBe(points[4][0]);
  expect(points[4][1]).toBe(points[1][1]);
  openParamEditor("c1", "color");
  await nextTick();
  expect(document.querySelector(".param-item.active .pi-name")?.textContent).toBe("颜色");
  expect(document.body.textContent).not.toContain("共用同一组亮度关键帧");
});

it("preserves a separate envelope and explains the multiplier before enabling a dimmer curve", async () => {
  const clip = state.p!.tracks[0].clips[0];
  const envelope = [{ time: 400, value: 0.25, interpolation: "hold" as const }];
  clip.dimmer_envelope = envelope;
  await nextTick();
  expect(document.body.textContent).toContain("与包络相乘");
  [...document.querySelectorAll<HTMLButtonElement>(".mode-tabs button")]
    .find((button) => button.textContent?.includes("手绘曲线"))!.click();
  await nextTick();
  expect(clip.effect).toMatchObject({ dimmer: { source: "curve" } });
  expect(clip.dimmer_envelope).toEqual(envelope);
  expect(document.body.textContent).toContain("与包络相乘");
  expect(document.body.textContent).not.toContain("共用同一组亮度关键帧");
});

it("keeps live dimmer overrides separate from the project timeline", async () => {
  const clip = state.p!.tracks[0].clips[0];
  state.live.clip_overrides.c1 = {
    type: "solid",
    color: "#66CCFF",
    dimmer: { source: "curve", points: [{ t: 0, v: 0.2 }, { t: 1, v: 1 }] },
  };
  try {
    await nextTick();
    expect(document.body.textContent).not.toContain("共用同一组亮度关键帧");
    const preset = document.querySelector<HTMLButtonElement>(".preset-btns button")!;
    preset.click();
    await nextTick();
    expect(state.live.clip_overrides.c1).toMatchObject({
      dimmer: { points: [{ t: 0, v: 0.15 }, { t: 1, v: 1 }] },
    });
    expect(clip.effect).toMatchObject({ dimmer: 0.8 });
  } finally {
    delete state.live.clip_overrides.c1;
  }
});

it("keeps a tightly packed dimmer point between its original neighbors when dragging", async () => {
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = {
    type: "solid",
    color: "#66CCFF",
    dimmer: {
      source: "curve",
      points: [{ t: 0.49999, v: 0 }, { t: 0.5, v: 1, interp: "hold" }, { t: 0.50001, v: 0 }],
    },
  };
  await nextTick();
  const svg = document.querySelector<SVGSVGElement>(".plot-svg")!;
  svg.setPointerCapture = vi.fn();
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 640, 200);
  svg.querySelectorAll(".pt-handle")[1].dispatchEvent(
    new MouseEvent("pointerdown", { clientX: 334, clientY: 14 }),
  );
  svg.dispatchEvent(new MouseEvent("pointermove", { clientX: 625, clientY: 96 }));
  svg.dispatchEvent(new MouseEvent("pointerup"));
  await nextTick();
  const d = clip.effect.dimmer;
  if (typeof d !== "object" || d.source !== "curve") throw new Error("Expected dimmer curve");
  expect(d.points[1].t).toBeGreaterThan(d.points[0].t);
  expect(d.points[1].t).toBeLessThan(d.points[2].t);
  expect(d.points[1]).toMatchObject({ v: 0.5, interp: "hold" });
});

it("inserts a dense point once, preserving its full timestamp and preceding hold", async () => {
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = {
    type: "solid",
    color: "#66CCFF",
    dimmer: {
      source: "curve",
      points: [{ t: 0.5, v: 1, interp: "hold" }, { t: 0.50002, v: 0 }],
    },
  };
  await nextTick();
  document.querySelectorAll<HTMLButtonElement>(".sub-bar .seg button")[1].click();
  await nextTick();
  const svg = document.querySelector<SVGSVGElement>(".plot-svg")!;
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 640, 200);
  const add = () => svg.dispatchEvent(new MouseEvent("dblclick", { clientX: 334.006, clientY: 96 }));
  add();
  await nextTick();
  add();
  await nextTick();
  const d = clip.effect.dimmer;
  if (typeof d !== "object" || d.source !== "curve") throw new Error("Expected dimmer curve");
  expect(d.points).toHaveLength(3);
  expect(d.points[1].t).toBeCloseTo((334.006 - 40) / 588, 10);
  expect(d.points[1]).toMatchObject({ v: 0.5, interp: "hold" });
  expect(svg.querySelectorAll(".pt-handle rect")[1].getAttribute("fill")).toBe("#fde047");
});

it("requests one preview with the latest effect per parameter update", async () => {
  await nextTick();
  vi.mocked(invoke).mockClear();
  const input = document.querySelector<HTMLInputElement>(".wide-range")!;
  input.value = "0.45";
  input.dispatchEvent(new Event("input"));
  await nextTick();
  expect(previews()).toHaveLength(1);
  expect(previews()[0][1]).toMatchObject({
    clipId: "c1",
    paramKey: "dimmer",
    effectOverride: { dimmer: 0.45 },
  });
});

it("previews dragged curve points without resampling the same result at release", async () => {
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = {
    type: "solid",
    color: "#66CCFF",
    dimmer: { source: "curve", points: [{ t: 0, v: 0.2 }, { t: 1, v: 1 }] },
  };
  await nextTick();
  const svg = document.querySelector<SVGSVGElement>(".plot-svg")!;
  svg.setPointerCapture = vi.fn();
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 800, 400);
  vi.mocked(invoke).mockClear();
  svg.querySelector(".pt-handle")!.dispatchEvent(new MouseEvent("pointerdown"));
  svg.dispatchEvent(new MouseEvent("pointermove", { clientX: 100, clientY: 160 }));
  await nextTick();
  expect(previews()).toHaveLength(1);
  expect(previews()[0][1]).toMatchObject({ effectOverride: clip.effect });
  svg.dispatchEvent(new MouseEvent("pointerup"));
  await nextTick();
  expect(previews()).toHaveLength(1);
});

it("switches dimmer to math expression, updates formula, and bakes to hand-drawn curve", async () => {
  await nextTick();
  const exprBtn = Array.from(document.querySelectorAll(".mode-tabs button")).find((b) =>
    b.textContent?.includes("数学函数"),
  ) as HTMLButtonElement;
  expect(exprBtn).toBeTruthy();
  exprBtn.click();
  await nextTick();

  const clip = state.p!.tracks[0].clips[0];
  expect(clip.effect.type).toBe("solid");
  if (clip.effect.type === "solid") {
    expect(typeof clip.effect.dimmer).toBe("object");
    if (typeof clip.effect.dimmer === "object") {
      expect(clip.effect.dimmer.source).toBe("expr");
    }
  }

  const input = document.querySelector<HTMLInputElement>(".formula-input")!;
  expect(document.querySelector(".expr-clock")?.textContent).toContain("歌曲范围外");
  expect(document.querySelector(".expr-clock")?.textContent).toContain("120 BPM");
  input.value = "0.2 + 0.8 * u";
  input.dispatchEvent(new Event("input"));
  await nextTick();

  const bakeBtn = Array.from(document.querySelectorAll("button")).find((b) =>
    b.textContent?.includes("烘焙为手绘"),
  ) as HTMLButtonElement;
  bakeBtn.click();
  await vi.waitFor(() => {
    const d = clip.effect.type === "solid" ? clip.effect.dimmer : 0;
    expect(typeof d === "object" && d.source === "curve").toBe(true);
  });
});

function openColorFormula() {
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = {
    type: "solid",
    color: {
      stops: [{ at: 0, color: "#00FFFF" }, { at: 1, color: "#FF6600" }],
      position: { source: "expr", formula: "step(0.5, fract(beat * 0.25))", min: 0, max: 1 },
    },
    dimmer: 1,
  };
  openParamEditor("c1", "color");
  return clip;
}

it("shows the song grid for media clips and offers one- and two-beat switching", async () => {
  state.p!.songs.push({
    id: "song",
    name: "夏虫",
    start_ms: 0,
    end_ms: 6000,
    anchor_ms: 270,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [{ qbeat: 0, bpm: 82 }],
  });
  const clip = openColorFormula();
  await nextTick();
  const hint = document.querySelector(".expr-clock")!;
  expect(hint.textContent).toContain("夏虫 · 82 BPM · 4/4");
  expect(hint.textContent).toContain("beat = bar = 0");
  const templates = [...document.querySelectorAll<HTMLButtonElement>(".expr-templates button")];
  for (const [name, factor] of [["每拍切换", "0.5"], ["每两拍切换", "0.25"]]) {
    templates.find((button) => button.textContent === name)!.click();
    await nextTick();
    const formula = `step(0.5, fract(beat * ${factor}))`;
    expect(clip.effect).toMatchObject({
      color: { position: { source: "expr", formula, min: 0, max: 1 } },
    });
    expect(document.querySelector<HTMLInputElement>(".formula-input")!.value).toBe(formula);
  }
  state.p!.songs[0].tempo_nodes.push({ qbeat: 2, bpm: 100 });
  await nextTick();
  expect(hint.textContent).toContain("变速");
  state.p!.songs[0].end_ms = 3000;
  await nextTick();
  expect(hint.textContent).toContain("歌曲外");
});

it("aligns hard color stops with exact, uneven step positions and retains all beat lines", async () => {
  preview.steps = [[0, 0, "#00FFFF"], [0.125, 1, "#FF6600"], [0.75, 0, "#00FFFF"]];
  preview.beats = Array.from({ length: 65 }, (_, i) => {
    const bar = String(65 + Math.floor(i / 4));
    return [i / 64, i % 4 ? `${bar}.${(i % 4) + 1}` : bar];
  });
  openColorFormula();
  await nextTick();
  const svg = document.querySelector<SVGSVGElement>(".plot-svg")!;
  await vi.waitFor(() => expect(svg.querySelectorAll(".beat-tick line")).toHaveLength(65));
  const labels = [...svg.querySelectorAll(".beat-tick text")].map((node) => node.textContent);
  expect(labels).toContain("65");
  expect(labels).toContain("66");
  expect(labels).not.toContain("65.2");
  expect(svg.getAttribute("preserveAspectRatio")).toBe("none");
  const shape = svg.querySelector('polyline[stroke="#60a5fa"]')!;
  expect(shape.getAttribute("points")).toBe("40,178 113.5,178 113.5,14 481,14 481,178 628,178");
  const ribbon = document.querySelector<HTMLElement>(".color-ribbon")!;
  expect(ribbon.style.marginLeft).toBe("6.25%");
  expect(ribbon.style.width).toBe("91.875%");
  expect(ribbon.style.background).toMatch(/#00FFFF 12\.5%,\s*#FF6600 12\.5%/i);
  expect(ribbon.style.background).toMatch(/#FF6600 75%,\s*#00FFFF 75%/i);
});

it("keeps all regular color samples, including a single-frame flash", async () => {
  preview.colors = Array.from({ length: 180 }, (_, i) => i === 61 ? "#FF6600" : "#00FFFF");
  const clip = openColorFormula();
  if (clip.effect.type !== "solid" || typeof clip.effect.color !== "object" || !("stops" in clip.effect.color)) {
    throw new Error("Expected gradient");
  }
  clip.effect.color.position = { source: "expr", formula: "u" };
  await vi.waitFor(() => {
    const ribbon = document.querySelector<HTMLElement>(".color-ribbon")!;
    expect(ribbon.style.background.match(/#00FFFF/gi)).toHaveLength(179);
    expect(ribbon.style.background).toMatch(/#FF6600/i);
  });
});

it("requests enough bake points for long runs of expression steps", async () => {
  preview.steps = Array.from({ length: 62 }, (_, i) => [i / 62, i % 2, ""]);
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = { type: "solid", color: "#66CCFF", dimmer: { source: "expr", formula: "step(0.5, fract(beat * 0.5))" } };
  await vi.waitFor(() => {
    const line = document.querySelector('.plot-svg polyline[stroke="#60a5fa"]')!;
    expect(line.getAttribute("points")!.split(" ")).toHaveLength(124);
  });
  document.querySelector<HTMLButtonElement>(".expr-row .mini-btn")!.click();
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("bake_param", expect.objectContaining({ maxPoints: 62 }));
});

it("switches color to Audio ADSR gradient with multi-stop controls", async () => {
  const colorTab = Array.from(document.querySelectorAll(".param-item")).find((b) =>
    b.textContent?.includes("颜色"),
  ) as HTMLButtonElement;
  colorTab.click();
  await nextTick();

  const gradBtn = Array.from(document.querySelectorAll(".color-mode-bar .mode-tabs button")).find(
    (b) => b.textContent?.includes("渐变驱动"),
  ) as HTMLButtonElement;
  gradBtn.click();
  await nextTick();

  const clip = state.p!.tracks[0].clips[0];
  expect(clip.effect.type).toBe("solid");
  if (clip.effect.type === "solid") {
    expect(typeof clip.effect.color).toBe("object");
    if (typeof clip.effect.color === "object" && "stops" in clip.effect.color) {
      expect(clip.effect.color.stops).toHaveLength(2);
      expect(clip.effect.color.position).toMatchObject({ source: "audio", mode: "adsr" });
    }
  }
});

it("gates each mini-stage lamp without changing the blink command or color parameter", async () => {
  const original = snap.value;
  const blue = { r: 102, g: 204, b: 255 };
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = { type: "legacy_blink", mode: 3, color: "#66CCFF" };
  state.p!.fixtures.push({ id: "f2", name: "L2", x: 0.7, y: 0.5 });
  try {
    for (const [ms, dark] of [[0, false], [80, true], [160, false]] as const) {
      snap.value = {
        ...original,
        frame: {
          time_ms: ms,
          fixtures: { f1: blue, f2: blue },
          legacy_functions: { f1: 3, f2: 11 },
          legacy_blink_dark: { f1: dark },
        },
      };
      await nextTick();
      const [blink, raw] = document.querySelectorAll<HTMLElement>(".mini-lamp");
      expect(blink.style.backgroundColor).toBe(dark ? "rgb(0, 0, 0)" : "rgb(102, 204, 255)");
      expect(raw.style.backgroundColor).toBe("rgb(102, 204, 255)");
      expect(snap.value.frame.fixtures.f1).toEqual(blue);
      expect(clip.effect).toEqual({ type: "legacy_blink", mode: 3, color: "#66CCFF" });
    }
  } finally {
    snap.value = original;
  }
});

it("modulates the color of a hardware blink without exposing its fixed timing", async () => {
  const clip = state.p!.tracks[0].clips[0];
  clip.effect = { type: "legacy_blink", mode: 3, color: "#66CCFF" };
  await nextTick();
  expect([...document.querySelectorAll(".pi-name")].map((el) => el.textContent)).toEqual(["颜色"]);
  const gradient = [...document.querySelectorAll<HTMLButtonElement>(".color-mode-bar button")]
    .find((el) => el.textContent?.includes("渐变驱动"))!;
  gradient.click();
  await nextTick();
  expect(clip.effect).toMatchObject({
    type: "legacy_blink",
    mode: 3,
    color: { position: { source: "audio", mode: "adsr" } },
  });
});

it("switches color to independent HSV 3-channel modulation (H expr, S ADSR, V const)", async () => {
  const colorTab = Array.from(document.querySelectorAll(".param-item")).find((b) =>
    b.textContent?.includes("颜色"),
  ) as HTMLButtonElement;
  colorTab.click();
  await nextTick();

  const hsvBtn = Array.from(document.querySelectorAll(".color-mode-bar .mode-tabs button")).find(
    (b) => b.textContent?.includes("HSV"),
  ) as HTMLButtonElement;
  hsvBtn.click();
  await nextTick();

  // Default selected channel is H; switch H to math expression
  const exprBtn = Array.from(document.querySelectorAll(".mode-bar .mode-tabs button")).find((b) =>
    b.textContent?.includes("数学函数"),
  ) as HTMLButtonElement;
  exprBtn.click();
  await nextTick();

  // Select S channel card and switch S to Audio ADSR
  expect(document.querySelector(".expr-templates")?.textContent).not.toContain("每拍切换");
  const sCard = Array.from(document.querySelectorAll(".hsv-card")).find((b) =>
    b.textContent?.includes("S 饱和度"),
  ) as HTMLButtonElement;
  sCard.click();
  await nextTick();

  const adsrBtn = Array.from(document.querySelectorAll(".mode-bar .mode-tabs button")).find((b) =>
    b.textContent?.includes("音频·ADSR"),
  ) as HTMLButtonElement;
  adsrBtn.click();
  await nextTick();

  const clip = state.p!.tracks[0].clips[0];
  if (clip.effect.type === "solid" && typeof clip.effect.color === "object" && "h" in clip.effect.color) {
    expect(typeof clip.effect.color.h === "object" && clip.effect.color.h.source === "expr").toBe(true);
    expect(clip.effect.color.s).toMatchObject({ source: "audio", mode: "adsr" });
    expect(typeof clip.effect.color.v).toBe("number");
  } else {
    throw new Error("Expected HSV color param");
  }
});
