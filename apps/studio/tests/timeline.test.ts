// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import TimelineView from "../src/components/TimelineView.vue";
import { invoke } from "../src/api/studio";
import {
  state as s,
  line,
  snap,
  video,
  playheadMs,
  selection,
  openProject,
  undo,
} from "../src/stores/studio";
import { clipboard, selectClip, selectClips } from "../src/stores/clips";
import { hardware } from "../src/stores/hardware";
import { prefs, timelineLanes } from "../src/stores/preferences";
import { onKey } from "../src/actions";
vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
    unobserve() {}
  },
);
HTMLElement.prototype.setPointerCapture = vi.fn();
HTMLElement.prototype.scrollIntoView = vi.fn();
let app: App;
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const emptyArea = { in_ms: null, out_ms: null, enabled: false };
function pointer(node: HTMLElement, type: string, x: number, y: number, opts: MouseEventInit = {}) {
  node.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...opts }),
  );
}
// Captured pointer events still target the source. jsdom has no layout hit testing.
function dropOn(element: HTMLElement) {
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => element });
}
beforeEach(async () => {
  vi.resetAllMocks();
  localStorage.clear();
  prefs.timelineWheel = "standard";
  Object.assign(timelineLanes, { wave: true, spectrum: true, sections: true });
  s.zoom = 100;
  s.dirty = false;
  clipboard.value = [];
  s.layout = false;
  snap.value = {
    ...snap.value,
    playing: false,
    connected: false,
    work_area: emptyArea,
    song_id: null,
    position: 0,
  };
  vi.mocked(invoke).mockImplementation(async (op, args: any) => {
    if (op === "new_project")
      return {
        version: 2,
        name: "test",
        songs: [],
        fixtures: [],
        groups: [],
        presets: [],
        tracks: ["a", "b"].map((id, i) => ({
          id,
          name: id,
          muted: false,
          clips: [
            {
              id,
              name: id,
              target: "all",
              range: { base: "media", start_ms: 1000 + i * 500, duration_ms: 1000 },
              effect: { type: "solid", color: "#ff8811", dimmer: 1 },
              dimmer_envelope: [],
              fade_in_ms: 0,
              fade_out_ms: 0,
              source_offset: 0,
            },
          ],
        })),
      };
    if (op === "snapshot") return snap.value;
    if (op === "control" && args.cmd.op === "work_area")
      snap.value = { ...snap.value, work_area: args.cmd.area };
    if (op === "control" && args.cmd.op === "seek") {
      const position = args.cmd.ms;
      const song = s.p!.songs.find((item) => item.start_ms <= position && position < item.end_ms);
      snap.value = { ...snap.value, position, song_id: song?.id ?? null };
    }
    if (op === "point") return args.ms;
    if (op === "timeline")
      return {
        duration: 60000,
        ticks: [],
        bands: [
          { id: "a", start: 1000, end: 2000, rows: [] },
          { id: "b", start: 1500, end: 2500, rows: [] },
        ],
      };
    return [];
  });
  await openProject("new");
  app = createApp(TimelineView);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const scroll = $(".scroll");
  Object.defineProperty(scroll, "clientWidth", { value: 1124 });
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  vi.mocked(invoke).mockClear();
});
afterEach(() => {
  Reflect.deleteProperty(document, "elementFromPoint");
  app.unmount();
  document.body.replaceChildren();
});
it("labels a fixed color brightness curve separately from a constant solid", async () => {
  s.p!.tracks[0].clips[0].effect = {
    type: "solid",
    color: "#00BBFF",
    dimmer: {
      source: "curve",
      points: [
        { t: 0, v: 0.2 },
        { t: 1, v: 1 },
      ],
    },
  };
  await nextTick();
  expect($('[data-clip="a"] strong').textContent).toBe("手绘 a · 亮度曲线");
  expect($('[data-clip="b"] strong').textContent).toBe("b · 常亮");
  const language = prefs.language;
  try {
    prefs.language = "en";
    await nextTick();
    expect($('[data-clip="a"]').title).toBe("Curve a · Dimmer curve");
  } finally {
    prefs.language = language;
  }
});
it("holds exact step colors up to each unequal boundary on detailed cards", async () => {
  const [first, second] = line.value.bands;
  const rows = [["#00ffff", "#ff6600"]];
  line.value = {
    ...line.value,
    bands: [
      {
        ...first,
        rows,
        color_steps: [
          [0, "#ff6600"],
          [0.125, "#00ffff"],
          [0.625, "#ff6600"],
        ],
      },
      { ...second, rows },
    ],
  };
  await nextTick();
  expect($('[data-clip="a"] .bands div').style.backgroundImage).toBe(
    "linear-gradient(to right,#ff6600 0% 12.5%,#00ffff 12.5% 62.5%,#ff6600 62.5% 100%)",
  );
  const sampled = "linear-gradient(to right,#00ffff,#ff6600)";
  expect($('[data-clip="b"] .bands div').style.backgroundImage).toBe(sampled);
  selectClip("b", false);
  s.zoom = 17;
  await nextTick();
  expect($('[data-clip="a"]').style.backgroundImage).toBe(sampled);
});
function overlapSolids() {
  const [track, other] = s.p!.tracks;
  const left = track.clips[0];
  const right = other.clips.pop()!;
  s.p!.presets.push({ id: "red", name: "Red", color: "#ff0000" });
  left.effect = { type: "solid", color: "preset:red", dimmer: 1 };
  right.effect = { type: "solid", color: "#0000ff", dimmer: 1 };
  track.clips.push(right);
  return { track, left, right };
}
it("previews both colors on the upper fade and keeps compact transitions selectable", async () => {
  const { right } = overlapSolids();
  right.fade_in_ms = 500;
  right.fade_out_ms = 100;
  await nextTick();
  const card = $('[data-clip="b"]');
  const blend = $('[data-clip="b"] .crossfade');
  expect(card.title).toContain("交叉淡化 · 500 ms");
  expect(blend.style.backgroundImage).toBe("linear-gradient(to right, #ff0000, #0000ff)");
  expect(blend.style.left).toBe("0px");
  expect(blend.style.width).toBe("50px");
  expect(blend.querySelector("svg")).toBeTruthy();
  expect(card.querySelector(".fade-in")).toBeNull();
  expect(card.querySelector(".fade-out")).toBeTruthy();

  s.zoom = 16;
  await nextTick();
  expect(card.classList.contains("compact")).toBe(true);
  expect(blend.style.width).toBe("8px");
  pointer(card, "pointerdown", 30, 0, { ctrlKey: true });
  await nextTick();
  expect(s.clip).toBe("b");
  expect(card.querySelector(".crossfade")).toBe(blend);
});
it("draws the hold, interpolation and easing of an incoming fade across its full overlap", async () => {
  const { right } = overlapSolids();
  right.fade_in_ms = 500;
  right.fade_in_curve = [
    { t: 0, v: 0, interp: "hold" },
    { t: 0.25, v: 0.5, interp: "linear" },
    { t: 0.5, v: 0.75, interp: "ease_in_out" },
    { t: 1, v: 1 },
  ];
  await nextTick();
  const card = $('[data-clip="b"]');
  const blend = $('[data-clip="b"] .crossfade');
  expect(card.title).toContain("进度曲线");
  expect(blend.querySelector("svg")).toBeTruthy();
  const gradient = blend.style.backgroundImage;
  expect(gradient).toContain("#ff0000 25%, #800080 25%, #4000bf 50%");
  expect(gradient).toContain("#2000df 75%");
  expect(gradient).toContain("#0000ff 100%");
  expect(gradient.match(/%/g)).toHaveLength(20);
  const paint = vi.spyOn(blend.style, "backgroundImage", "set");
  try {
    s.zoom = 200;
    await nextTick();
    expect(blend.style.width).toBe("100px");
    expect(blend.style.backgroundImage).toBe(gradient);
    expect(paint).not.toHaveBeenCalled();
    right.fade_in_curve[1].v = 0.25;
    await nextTick();
    expect(paint).toHaveBeenCalledOnce();
    expect(blend.style.backgroundImage).toContain("#bf0040 25%");
  } finally {
    paint.mockRestore();
  }
  delete right.fade_in_curve;
  await nextTick();
  expect(blend.style.backgroundImage).toBe("linear-gradient(to right, #ff0000, #0000ff)");
  expect(card.title).not.toContain("进度曲线");
});
it("defers distant fade curves and reuses visible paint across an unrelated drag and band update", async () => {
  const { track, left, right } = overlapSolids();
  const near = vi.fn(() => 0.25);
  const far = vi.fn(() => 0.75);
  const keys = (read: () => number) => [
    { t: 0, v: 0 },
    { t: 0.5, get v() { return read(); } },
    { t: 1, v: 1 },
  ];
  right.fade_in_ms = 500;
  right.fade_in_curve = keys(near);
  track.clips.push(
    { ...left, id: "move" },
    { ...left, id: "distant-a" },
    { ...right, id: "distant-b", fade_in_curve: keys(far) },
  );
  line.value = {
    ...line.value,
    bands: [
      ...line.value.bands,
      { id: "move", start: 3000, end: 4000, rows: [] },
      { id: "distant-a", start: 30000, end: 31000, rows: [] },
      { id: "distant-b", start: 30500, end: 31500, rows: [] },
    ],
  };
  await nextTick();
  expect(near).toHaveBeenCalled();
  expect(far).not.toHaveBeenCalled();
  near.mockClear();
  const card = $('[data-clip="move"]');
  card.getBoundingClientRect = () => new DOMRect(422, 220, 100, 60);
  pointer(card, "pointerdown", 450, 240);
  pointer(card, "pointermove", 480, 240);
  await nextTick();
  expect(card.classList.contains("dragging")).toBe(true);
  pointer(card, "lostpointercapture", 480, 240);
  await nextTick();
  line.value = {
    ...line.value,
    bands: line.value.bands.map((b) => b.id === "move" ? { ...b, end: 4200 } : b),
  };
  await nextTick();
  expect(near).not.toHaveBeenCalled();
  expect(far).not.toHaveBeenCalled();
  const scroll = $(".scroll");
  scroll.scrollLeft = 3000;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(far).toHaveBeenCalled();
  expect($('[data-clip="distant-b"] .crossfade').style.backgroundImage).toContain("#4000bf 50%");
});
it("marks an immediate fade to black even with no leading hold on the lower color", async () => {
  const { right } = overlapSolids();
  right.effect = { type: "solid", color: "#000000", dimmer: 1 };
  right.fade_in_ms = 1000;
  right.fade_in_curve = [{ t: 0, v: 0 }, { t: 0.5, v: 0.8 }, { t: 1, v: 1 }];
  right.range = { base: "media", start_ms: 1000, duration_ms: 1500 };
  const [a, b] = line.value.bands;
  line.value = { ...line.value, bands: [a, { ...b, start: 1000 }] };
  await nextTick();
  const blend = $('[data-clip="b"] .crossfade');
  expect(blend.querySelector("svg")).toBeTruthy();
  expect(blend.style.backgroundImage).toContain("#330000 50%");
  expect(blend.style.width).toBe("100px");
});
it("keeps chronological colors when the earlier clip fades out on top", async () => {
  const { track, left, right } = overlapSolids();
  track.clips.reverse();
  left.fade_out_ms = 500;
  right.effect = { type: "solid", color: "#0000ff", dimmer: 0.5 };
  await nextTick();
  const blend = $('[data-clip="a"] .crossfade');
  expect(blend.style.right).toBe("0px");
  expect(blend.style.backgroundImage).toContain("0.5");
  expect(blend.style.backgroundImage).toContain("linear-gradient(to right, #ff0000, #0000ff)");
  expect($(".fade-out")).toBeNull();
  s.p!.presets[0].color = "#00aa44";
  await nextTick();
  expect(blend.style.backgroundImage).toContain("#00aa44");
});
it("leaves unmatched fades and three-way overlaps as ordinary ramps", async () => {
  const { track, left, right } = overlapSolids();
  right.fade_in_ms = 450;
  await nextTick();
  expect($(".crossfade")).toBeNull();
  expect($(".fade-in")).toBeTruthy();
  right.fade_in_ms = 500;
  track.clips.push({ ...left, id: "third" });
  line.value = {
    ...line.value,
    bands: [...line.value.bands, { id: "third", start: 1600, end: 1700, rows: [] }],
  };
  await nextTick();
  expect($(".crossfade")).toBeNull();
  expect($(".fade-in")).toBeTruthy();
});
it("temporarily hides a crossfade when one participant is dragged away", async () => {
  const { right } = overlapSolids();
  right.fade_in_ms = 500;
  await nextTick();
  const card = $('[data-clip="a"]');
  card.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  pointer(card, "pointerdown", 250, 240);
  pointer(card, "pointermove", 150, 240);
  await nextTick();
  expect(card.classList.contains("dragging")).toBe(true);
  expect($(".crossfade")).toBeNull();
  pointer(card, "lostpointercapture", 150, 240);
  await nextTick();
  expect($(".crossfade")).toBeTruthy();
  expect(s.dirty).toBe(false);
});
it("keeps the Legacy strip free of extra clocks and swatches even with a hardware offset", async () => {
  const mock = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const before = snap.value;
  const offset = hardware.offset_ms;
  try {
    s.p!.tracks.push({
      id: "csv",
      name: "CSV",
      muted: false,
      clips: [],
      legacy: [
        { time_ms: 0, channels: Array.from({ length: 10 }, () => [0, 15, 4, 9]) },
        { time_ms: 1128.346419, channels: Array.from({ length: 10 }, () => [3, 15, 15, 15]) },
      ],
    });
    hardware.offset_ms = 244;
    snap.value = {
      ...before,
      position: 884.375,
      sample_ms: 1128.375,
      frame: { time_ms: 1128, fixtures: {} },
    };
    await nextTick();
    expect($(".legacy-band").textContent?.trim()).toBe("Legacy 10CH · 2 帧 · CSV");
    expect(document.querySelector(".legacy-band .source, .sample-line")).toBeNull();
    expect($(".legacy-band canvas").getAttribute("height")).toBe("10");
    expect(hardware.offset_ms).toBe(244);
  } finally {
    hardware.offset_ms = offset;
    snap.value = before;
    mock.mockRestore();
  }
});
async function menu(selector: string, x = 180) {
  pointer($(selector), "contextmenu", x, 100, { button: 2 });
  await vi.waitFor(() => expect($(".menu")).toBeTruthy());
  expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
  return Array.from(document.querySelectorAll<HTMLElement>('.menu [role="menuitem"]'));
}
it.each(["menu", "tool"])("leaves fade-in keys on the head only after splitting via %s", async (method) => {
  const clips = s.p!.tracks[0].clips;
  const keys = [{ t: 0, v: 0 }, { t: 0.5, v: 0.25 }, { t: 1, v: 1 }];
  clips[0].fade_in_ms = 250;
  clips[0].fade_in_curve = keys;
  const selector = '[data-clip="a"]';
  if (method === "menu") {
    const items = await menu(selector, 272);
    items.find((item) => item.textContent?.includes("切分片段"))!.click();
  } else {
    const tool = s.tool;
    try {
      s.tool = "切分";
      pointer($(selector), "pointerdown", 272, 240);
      pointer($(selector), "pointerup", 272, 240);
    } finally {
      s.tool = tool;
    }
  }
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  expect(clips[0]).toMatchObject({ fade_in_ms: 250, fade_in_curve: keys });
  expect(clips[1].fade_in_ms).toBe(0);
  expect(clips[1]).not.toHaveProperty("fade_in_curve");
});
it("offers only the two LP cutoffs and custom cutoff on the waveform label", async () => {
  const items = await menu('[data-lane="wave"] b');
  expect(items.map((i) => i.textContent?.trim())).toEqual([
    "LP ≤ 100 Hz",
    "LP ≤ 180 Hz",
    "设置低通截止频率 (100 Hz)…",
  ]);
  items[1].click();
  await nextTick();
  expect($(".wave-toggle").title).toContain("180 Hz");
  expect(s.dirty).toBe(false);
});
it("applies a custom cutoff from the waveform body", async () => {
  (await menu('[data-lane="wave"] > div'))[2].click();
  await vi.waitFor(() => expect($(".audio-options")).toBeTruthy());
  const input = $(".audio-options input") as HTMLInputElement;
  input.value = "138";
  input.dispatchEvent(new Event("input"));
  $(".audio-options [type=submit]").click();
  await nextTick();
  expect($(".wave-toggle").title).toContain("138 Hz");
});
it("exposes bass, vocals, custom range/palette and hide action on the spectrum body", async () => {
  const items = await menu(".spectrum > div");
  expect(items).toHaveLength(4);
  expect(items[0].textContent).toContain("鼓点/低频");
  expect(items[1].textContent).toContain("人声/旋律");
  expect(items[2].textContent).toContain("频率范围与配色");
  expect(items[3].textContent).toContain("关闭频谱显示");
  items[1].click();
  await nextTick();
  expect($(".spectrum .band-toggle").dataset.band).toBe("1");
  expect(document.querySelector(".freq-labels")).toBeNull();
  expect($(".spectrum .mode-badge").textContent).toBe("250–4000 Hz");
  $(".spectrum .band-toggle").click();
  await nextTick();
  expect($(".spectrum .mode-badge").textContent).toBe("2000–12000 Hz");
  expect(invoke).not.toHaveBeenCalledWith("control", expect.anything());
  (await menu(".spectrum > div"))[3].click();
  await nextTick();
  expect(timelineLanes.spectrum).toBe(false);
  expect(document.querySelector(".spectrum")).toBeNull();
  expect(s.dirty).toBe(false);
});
it("validates and stores custom spectrum range and palette apart from project edits", async () => {
  (await menu(".spectrum b"))[2].click();
  await vi.waitFor(() => expect($(".audio-options")).toBeTruthy());
  const [low, high] = document.querySelectorAll<HTMLInputElement>(
    ".audio-options input[type=number]",
  );
  const update = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  update(low, "800");
  update(high, "700");
  await nextTick();
  expect(high.validity.valid).toBe(false);
  update(high, "1700");
  await nextTick();
  $('.palettes input[value="ocean"]').click();
  $(".audio-options [type=submit]").click();
  await nextTick();
  expect($(".spectrum .mode-badge").textContent).toBe("800–1700 Hz");
  expect(JSON.parse(localStorage.getItem("lumaflow.studio.audioLanes.v2")!)).toMatchObject({
    palette: "ocean",
    low: 800,
    high: 1700,
  });
  expect(s.dirty).toBe(false);
});
it("resizes each label independently and resets just that row on double-click", async () => {
  const grip = $('[data-lane="track:a"] .lane-resize');
  pointer(grip, "pointerdown", 40, 70);
  pointer(grip, "pointermove", 40, 130);
  pointer(grip, "pointerup", 40, 130);
  await nextTick();
  expect($('[data-lane="track:a"]').style.height).toBe("110px");
  expect($('[data-lane="track:b"]').style.height).toBe("50px");
  pointer(grip, "dblclick", 40, 130);
  await nextTick();
  expect($('[data-lane="track:a"]').style.height).toBe("50px");
  expect(s.dirty).toBe(false);
});
it("pans in time, anchors Ctrl+wheel at the cursor and keeps live controls accessible", async () => {
  const scroll = $(".scroll");
  scroll.scrollLeft = 500;
  const wheel = (ctrlKey: boolean, deltaY: number) =>
    new WheelEvent("wheel", { clientX: 322, ctrlKey, deltaY, bubbles: true, cancelable: true });
  const ordinary = wheel(false, 100);
  $(".track").dispatchEvent(ordinary);
  expect(ordinary.defaultPrevented).toBe(true);
  expect(scroll.scrollLeft).toBe(600);
  $(".track").dispatchEvent(wheel(false, -100));
  expect(scroll.scrollLeft).toBe(500);
  expect(s.zoom).toBe(100);
  const zoom = wheel(true, -100);
  $(".track").dispatchEvent(zoom);
  await nextTick();
  expect(zoom.defaultPrevented).toBe(true);
  expect(s.zoom).toBe(125);
  expect((scroll.scrollLeft + 200) / s.zoom).toBeCloseTo(7);
  $(".track").dispatchEvent(wheel(true, 100));
  await nextTick();
  expect(scroll.scrollLeft).toBeCloseTo(500);
  expect($(".tools .master")).toBeNull();
  expect($(".tools .blackout")).toBeNull();
  expect($(".tools .analyze-btn").textContent).toContain("BPM");
  // Zooming out clamps to full-show fit instead of shrinking to 0.01 px/s
  for (let i = 0; i < 40; i++) $(".track").dispatchEvent(wheel(true, 300));
  await nextTick();
  const expectedMin = (1000 * 1000) / 61000;
  expect(s.zoom).toBeCloseTo(expectedMin, 1);
  expect($(".track").dispatchEvent(wheel(false, 100))).toBe(true);
});
it("keeps track headers vertical and honors standard, Premiere and legacy wheel mappings", async () => {
  const scroll = $(".scroll");
  const wheel = (options: WheelEventInit = {}, target = ".track") =>
    $(target).dispatchEvent(
      new WheelEvent("wheel", {
        clientX: 322,
        deltaY: 100,
        bubbles: true,
        cancelable: true,
        ...options,
      }),
    );
  expect(wheel({}, ".track > b .track-name")).toBe(true);
  expect(wheel({ shiftKey: true })).toBe(false);
  expect(scroll.scrollTop).toBe(100);
  expect(scroll.scrollLeft).toBe(0);
  prefs.timelineWheel = "vertical";
  expect(wheel()).toBe(true);
  wheel({ shiftKey: true });
  wheel({ deltaX: 15, deltaY: 0 });
  expect(scroll.scrollLeft).toBe(115);
  prefs.timelineWheel = "premiere";
  wheel({ deltaMode: 1, deltaY: 3 });
  expect(scroll.scrollLeft).toBe(211);
  expect(wheel({ ctrlKey: true })).toBe(false);
  expect(scroll.scrollTop).toBe(200);
  expect(s.zoom).toBe(100);
  wheel({ altKey: true, deltaY: -100 });
  await nextTick();
  expect(s.zoom).toBe(125);
  expect((scroll.scrollLeft + 200) / s.zoom).toBeCloseTo(4.11);
  expect($(".zoom-slider").title).toContain("Alt");
  expect($(".zoom-slider").title).not.toContain("Ctrl");
  wheel({ metaKey: true });
  await nextTick();
  expect(s.zoom).toBe(100);
  expect(s.dirty).toBe(false);
});
it("allows manual panning during playback and resumes following once playback re-enters", async () => {
  const scroll = $(".scroll");
  snap.value = { ...snap.value, playing: true, position: 10 };
  await nextTick();
  scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: 300, cancelable: true }));
  snap.value = { ...snap.value, position: 20 };
  await nextTick();
  expect(scroll.scrollLeft).toBe(300);
  snap.value = { ...snap.value, position: 5000 };
  await nextTick();
  snap.value = { ...snap.value, position: 16000 };
  await nextTick();
  expect(scroll.scrollLeft).toBe(1550);
  expect(invoke).not.toHaveBeenCalledWith("control", expect.anything());
});
it("culls dense bar lines when zoomed out so grid never becomes a solid wall", async () => {
  s.zoom = 3; // 2s bar = 6px => must thin bars to >= 36px spacing
  line.value = {
    ...line.value,
    ticks: Array.from({ length: 60 }, (_, i) => [i * 2000, `${i + 1}.1`] as [number, string]),
  };
  await nextTick();
  const barLines = document.querySelectorAll(".lanes > .beat-grid .bar");
  expect(barLines.length).toBeGreaterThan(3);
  expect(barLines.length).toBeLessThan(15);
});
it("shows context-aware menus for clips, tracks, and ruler", async () => {
  const clipItems = await menu('[data-clip="a"]');
  expect(clipItems.map((i) => i.textContent)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("切分"),
      expect.stringContaining("剪切片段"),
      expect.stringContaining("锁定"),
      expect.stringContaining("删除"),
    ]),
  );
  const trackItems = await menu('[data-lane="track:a"] > div');
  expect(trackItems.map((i) => i.textContent)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("插入效果"),
      expect.stringContaining("静音此轨道"),
    ]),
  );
  const rulerItems = await menu(".time-strip");
  expect(rulerItems.map((i) => i.textContent)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("设为入点"),
      expect.stringContaining("分析歌曲结构"),
    ]),
  );
});
it.each(['[data-lane="track:b"] > div', '[data-clip="b"]'])(
  "cuts from a clip menu and pastes at the right-click position on %s",
  async (selector) => {
    const source = await menu('[data-clip="a"]');
    source.find((item) => item.textContent?.includes("剪切片段"))!.click();
    await vi.waitFor(() => expect(s.p!.tracks[0].clips).toHaveLength(0));
    const destination = await menu(selector);
    destination.find((item) => item.textContent?.includes("粘贴到此处"))!.click();
    await vi.waitFor(() => expect(s.p!.tracks[1].clips).toHaveLength(2));
    expect(s.p!.tracks[1].clips[1]).toMatchObject({
      name: "a",
      range: { start_ms: 580, duration_ms: 1000 },
    });
    expect(s.activeTrack).toBe("b");
    expect(s.p!.tracks[0].clips).toHaveLength(0);
  },
);
it("scrubs without dropping selected clips, uses Shift drag for In/Out and drags the out edge", async () => {
  selectClip("a", false);
  const ruler = $(".time-strip");
  pointer(ruler, "pointerdown", 222, 0);
  pointer(ruler, "pointerup", 322, 0);
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 2000 } });
  expect(s.clip).toBe("a");
  vi.mocked(invoke).mockClear();
  pointer(ruler, "pointerdown", 422, 0, { shiftKey: true });
  pointer(ruler, "pointermove", 222, 0);
  pointer(ruler, "pointerup", 222, 0);
  await nextTick();
  expect(snap.value.work_area).toEqual({ in_ms: 1000, out_ms: 3000, enabled: false });
  const out = $(".bound.out_ms");
  pointer(out, "pointerdown", 422, 36);
  pointer(out, "pointerup", 522, 36);
  expect(snap.value.work_area!.out_ms).toBe(4000);
  expect(invoke).not.toHaveBeenCalledWith("control", {
    cmd: expect.objectContaining({ op: "seek" }),
  });
  expect(s.dirty).toBe(false);
});
it("marquee-selects across light tracks, moves together, undoes once and clears without a seek", async () => {
  const lane = $(".track > div");
  const a = $('[data-clip="a"]'),
    b = $('[data-clip="b"]');
  a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  b.getBoundingClientRect = () => new DOMRect(272, 286, 100, 60);
  Object.defineProperty(a, "offsetWidth", { value: 100 });
  pointer(lane, "pointerdown", 180, 240);
  pointer(lane, "pointermove", 400, 330);
  await nextTick();
  expect($(".marquee")).toBeTruthy();
  pointer(lane, "pointerup", 400, 330);
  expect(selection.value.map((c) => c.id)).toEqual(["a", "b"]);
  pointer(a, "pointerdown", 266, 245);
  pointer(a, "pointermove", 316, 245);
  pointer(a, "pointerup", 316, 245);
  await vi.waitFor(() => expect(s.past).toHaveLength(1));
  expect(selection.value.map((c) => c.range)).toMatchObject([
    { start_ms: 1500 },
    { start_ms: 2000 },
  ]);
  await undo();
  expect(selection.value.map((c) => c.range)).toMatchObject([
    { start_ms: 1000 },
    { start_ms: 1500 },
  ]);
  pointer(lane, "pointerdown", 200, 245);
  pointer(lane, "pointerup", 200, 245);
  expect(selection.value).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalledWith("control", {
    cmd: expect.objectContaining({ op: "seek" }),
  });
});
it("keeps a dropped card at its new position while the renderer is busy", async () => {
  const a = $('[data-clip="a"]');
  a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  const old = vi.mocked(invoke).getMockImplementation()!;
  let complete!: () => void;
  const wait = new Promise<void>((resolve) => (complete = resolve));
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op !== "timeline") return old(op, args);
    await wait;
    return {
      ...line.value,
      bands: line.value.bands.map((b) =>
        b.id === "a" ? { ...b, start: 1500, end: 2500, rows: [["#ffffff"]] } : b,
      ),
    };
  });
  pointer(a, "pointerdown", 265, 240);
  pointer(a, "pointermove", 315, 240);
  await nextTick();
  pointer(a, "pointerup", 315, 240);
  try {
    await nextTick();
    expect(a.style.left).toBe("150px");
    expect(a.classList.contains("dragging")).toBe(false);
    expect(line.value.bands[0].start).toBe(1000);
  } finally {
    complete();
  }
  await vi.waitFor(() => expect(line.value.bands[0].start).toBe(1500));
  expect(a.style.left).toBe("150px");
  expect(s.past).toHaveLength(1);
});
it("moves onto an occupied track without snapping minor pointer jitter and undoes once", async () => {
  const a = $('[data-clip="a"]');
  a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  dropOn($('[data-clip="b"]'));
  pointer(a, "pointerdown", 282, 245);
  pointer(a, "pointermove", 284, 300);
  await nextTick();
  expect($('[data-lane="track:b"] .move-preview')).toBeTruthy();
  expect(s.p!.tracks[0].clips[0].id).toBe("a");
  expect(s.dirty).toBe(false);
  pointer(a, "pointerup", 284, 300);
  await vi.waitFor(() => expect(s.past).toHaveLength(1));
  expect($(".move-preview")).toBeNull();
  expect(s.p!.tracks[0].clips).toHaveLength(0);
  expect(s.p!.tracks[1].clips).toMatchObject([
    { id: "b" },
    { id: "a", range: { start_ms: 1000, duration_ms: 1000 }, fade_out_ms: 500 },
  ]);
  expect($('[data-clip="a"] .crossfade')).toBeTruthy();
  expect(s.activeTrack).toBe("b");
  expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
  await undo();
  expect(s.p!.tracks.map((t) => t.clips.map((clip) => clip.id))).toEqual([["a"], ["b"]]);
  expect(s.p!.tracks[0].clips[0].fade_out_ms).toBe(0);
  expect(s.activeTrack).toBe("a");
  expect(s.dirty).toBe(false);
  await undo(true);
  expect(s.activeTrack).toBe("b");
  expect(s.p!.tracks[1].clips[1].fade_out_ms).toBe(500);
});
it("offsets a multi-track selection from the grabbed clip and skips Legacy rows", async () => {
  s.p!.tracks.splice(1, 0, { id: "csv", name: "CSV", legacy: [], muted: false, clips: [] });
  s.p!.tracks.push({ id: "c", name: "C", muted: false, clips: [] });
  selectClip("b", false);
  selectClip("a", true);
  await nextTick();
  const b = $('[data-clip="b"]');
  b.getBoundingClientRect = () => new DOMRect(272, 286, 100, 60);
  dropOn($('[data-lane="track:c"] > div'));
  pointer(b, "pointerdown", 302, 300);
  pointer(b, "pointermove", 352, 360);
  await nextTick();
  expect($('[data-lane="track:b"] .move-preview')).toBeTruthy();
  expect($('[data-lane="track:c"] .move-preview')).toBeTruthy();
  pointer(b, "pointerup", 352, 360);
  await vi.waitFor(() => expect(s.past).toHaveLength(1));
  expect(s.p!.tracks.map((t) => t.clips.map((clip) => clip.id))).toEqual([[], [], ["a"], ["b"]]);
  expect(selection.value).toMatchObject([
    { id: "a", range: { start_ms: 1500 } },
    { id: "b", range: { start_ms: 2000 } },
  ]);
  expect(s.activeTrack).toBe("c");
});
it("discards a cross-track preview on lost pointer capture", async () => {
  const a = $('[data-clip="a"]');
  a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  dropOn($('[data-lane="track:b"] > div'));
  pointer(a, "pointerdown", 266, 245);
  pointer(a, "pointermove", 316, 300);
  await nextTick();
  expect($('[data-lane="track:b"] .move-preview')).toBeTruthy();
  pointer(a, "lostpointercapture", 316, 300);
  pointer(a, "pointerup", 316, 300);
  await nextTick();
  expect($(".move-preview")).toBeNull();
  expect(s.p!.tracks[0].clips[0]).toMatchObject({ id: "a", range: { start_ms: 1000 } });
  expect(s.past).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
});
it.each(["legacy", "overflow", "locked"])(
  "rejects the entire cross-track move for %s without shifting time",
  async (reason) => {
    s.p!.tracks.push({ id: "c", name: "C", muted: false, clips: [] });
    s.p!.tracks.push({ id: "csv", name: "CSV", legacy: [], muted: false, clips: [] });
    if (reason === "locked") s.p!.tracks[1].clips[0].locked = true;
    selectClip("a", false);
    selectClip("b", true);
    await nextTick();
    const a = $('[data-clip="a"]');
    a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
    const target = reason === "legacy" ? "csv" : reason === "overflow" ? "c" : "b";
    dropOn($('[data-lane="track:' + target + '"] > div'));
    const before = JSON.stringify(s.p!.tracks);
    pointer(a, "pointerdown", 266, 245);
    pointer(a, "pointermove", 316, 360);
    pointer(a, "pointerup", 316, 360);
    await nextTick();
    expect($(".move-preview")).toBeNull();
    expect(JSON.stringify(s.p!.tracks)).toBe(before);
    expect(s.past).toHaveLength(0);
    expect(s.dirty).toBe(false);
    expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
  },
);
it("supports select all, Escape and I/O shortcuts", async () => {
  const press = (key: string, ctrlKey = false, shiftKey = false) =>
    onKey(new KeyboardEvent("keydown", { key, ctrlKey, shiftKey }));
  press("a", true);
  expect(selection.value).toHaveLength(2);
  press("Escape");
  expect(selection.value).toHaveLength(0);
  snap.value = { ...snap.value, position: 300 };
  press("i");
  snap.value = { ...snap.value, position: 550 };
  press("o");
  expect(snap.value.work_area).toEqual({ in_ms: 300, out_ms: 550, enabled: false });
  press("x", true, true);
  expect(snap.value.work_area).toEqual(emptyArea);
});
it("uses the player time between light frames for the cursor and edit points", async () => {
  const player = document.createElement("video");
  player.currentTime = 2.125;
  video.value = player;
  s.media = "concert.mp4";
  snap.value = { ...snap.value, position: 2080, playing: true };
  await nextTick();
  expect(playheadMs.value).toBe(2125);
  expect($(".clock").textContent?.trim()).toBe("00:02.125");
  onKey(new KeyboardEvent("keydown", { key: "i" }));
  expect(snap.value.work_area?.in_ms).toBe(2125);
  snap.value = { ...snap.value, playing: false, position: 2200 };
  await nextTick();
  expect(playheadMs.value).toBe(2200);
  video.value = undefined;
  s.media = "";
});
it("draws the same grid across sections, waveform, spectrum and light tracks", async () => {
  line.value = {
    ...line.value,
    markers: [{ song_id: "song", id: "intro", name: "intro", start_ms: 1000, end_ms: 3000 }],
    ticks: [
      [1000, "12.1"],
      [1500, "12.2"],
      [2000, "12.3"],
      [2500, "12.4"],
    ],
  };
  await nextTick();
  const ticks = Array.from(document.querySelectorAll<HTMLElement>(".beat-strip span"));
  expect(ticks.map((e) => e.textContent)).toEqual(["12", ".2", ".3", ".4"]);
  expect(document.querySelectorAll(".sections .beat-grid div")).toHaveLength(4);
  for (const tick of ticks) {
    const grid = $('.lanes>.beat-grid [data-ms="' + tick.dataset.ms + '"]');
    expect(parseFloat(grid.style.left) - parseFloat(tick.style.left)).toBe(122);
  }
  expect(
    Array.from(document.querySelectorAll<HTMLElement>("[data-lane]")).map((e) => e.dataset.lane),
  ).toEqual(["media-ruler", "song-meter", "sections", "wave", "spectrum", "track:a", "track:b"]);
});
it("brings a distant song into view and refocuses the playing song without seeking", async () => {
  s.p!.songs = Array.from({ length: 46 }, (_, i) => ({
    id: "song" + i,
    name: "歌曲 " + (i + 1),
    start_ms: i * 250000,
    end_ms: i * 250000 + 210000,
    anchor_ms: i * 250000,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [{ qbeat: 0, bpm: 120 }],
  }));
  line.value = { ...line.value, duration: 11704216.7 };
  await nextTick();
  const select = $(".songJump") as HTMLSelectElement;
  select.value = "song45";
  select.dispatchEvent(new Event("change"));
  await nextTick();
  expect(s.song).toBe("song45");
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 11250000 } });
  expect(s.zoom * 210).toBeCloseTo(1002 * 0.9);
  expect($(".scroll").scrollLeft).toBeCloseTo(11250 * s.zoom - 1002 * 0.05);
  s.zoom = 100;
  await nextTick();
  vi.mocked(invoke).mockClear();
  $(".bpm").click();
  await nextTick();
  expect(s.song).toBe("song45");
  expect(s.zoom * 210).toBeCloseTo(1002 * 0.9);
  expect($(".scroll").scrollLeft).toBeCloseTo(11250 * s.zoom - 1002 * 0.05);
  expect(invoke).not.toHaveBeenCalledWith("control", expect.anything());
  expect(s.dirty).toBe(false);
});
it("navigates matching verses or choruses across songs using Rust marker times", async () => {
  const spans = [
    { song_id: "a", id: "v", name: "主歌 A", qbeat: 0, start_ms: 1000, end_ms: 3200 },
    { song_id: "a", id: "c", name: "副歌 1", qbeat: 8, start_ms: 3200, end_ms: 8400 },
    { song_id: "a", id: "bridge", name: "桥段", qbeat: 12, start_ms: 8400, end_ms: 15000 },
    { song_id: "b", id: "v", name: "Verse 2", qbeat: 4, start_ms: 7100400, end_ms: 7112345 },
    { song_id: "b", id: "p", name: "预副歌", qbeat: 12, start_ms: 7112345, end_ms: 7123456.7 },
    { song_id: "b", id: "c", name: "Chorus", qbeat: 20, start_ms: 7123456.7, end_ms: 7140900 },
  ];
  line.value = { ...line.value, duration: 11704216.7, markers: spans.slice().reverse() };
  snap.value = { ...snap.value, position: 6200 };
  await nextTick();
  const select = $(".section-nav select") as HTMLSelectElement;
  select.value = "chorus";
  select.dispatchEvent(new Event("change"));
  await nextTick();
  expect(document.querySelectorAll(".sections .marker")).toHaveLength(3);
  expect($(".sections .current").textContent).toContain("副歌 1");
  $(".section-nav button:last-child").click();
  await vi.waitFor(() =>
    expect(($(".section-nav button:last-child") as HTMLButtonElement).disabled).toBe(true),
  );
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 7123456.7 } });
  expect(s.song).toBe("b");
  expect($(".scroll").scrollLeft).toBeCloseTo(7123.4567 * s.zoom - 1002 * 0.05);
  $(".section-nav button:first-child").click();
  await vi.waitFor(() =>
    expect(($(".section-nav button:first-child") as HTMLButtonElement).disabled).toBe(true),
  );
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 3200 } });
  select.value = "verse";
  select.dispatchEvent(new Event("change"));
  await nextTick();
  $(".section-nav button:last-child").click();
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 7100400 } });
  expect(s.dirty).toBe(false);
});
it("releases a manual loop outside the target section but preserves its bounds", async () => {
  line.value = {
    ...line.value,
    markers: [{ song_id: "a", id: "chorus", name: "副歌", qbeat: 0, start_ms: 5000, end_ms: 8200 }],
  };
  snap.value = {
    ...snap.value,
    work_area: { in_ms: 100, out_ms: 1200, enabled: true },
    position: 570,
  };
  await nextTick();
  $(".section-nav button:last-child").click();
  await vi.waitFor(() => expect(snap.value.position).toBe(5000));
  expect(snap.value.work_area).toEqual({ in_ms: 100, out_ms: 1200, enabled: false });
});
it("uses the viewport to mount clip strips while preserving offscreen project data", async () => {
  const track = s.p!.tracks[0];
  track.clips.push({ ...track.clips[0], id: "distant" });
  line.value = {
    ...line.value,
    bands: [
      ...line.value.bands,
      { id: "distant", start: 38000, end: 40500, rows: [["#ff0000", "#00ff00"]] },
    ],
  };
  s.clip = "";
  await nextTick();
  expect($('[data-clip="distant"]')).toBeNull();
  $(".scroll").scrollLeft = 3800;
  $(".scroll").dispatchEvent(new Event("scroll"));
  await nextTick();
  expect($('[data-clip="distant"] .bands div')).toBeTruthy();
  expect($('[data-clip="a"]')).toBeNull();
  expect(track.clips).toHaveLength(2);
  expect(s.dirty).toBe(false);
});
it("keeps compact clips selectable and restores their keyframes on selection or zoom", async () => {
  const clip = s.p!.tracks[1].clips[0];
  clip.dimmer_envelope = [{ time: 500, value: 0.75, interpolation: "linear" }];
  line.value = {
    ...line.value,
    bands: [
      line.value.bands[0],
      {
        id: "b",
        start: 1500,
        end: 2500,
        rows: [Array.from({ length: 512 }, (_, i) => (i % 2 ? "#ff0000" : "#00ff00"))],
        envelope: { handles: [[0, 0.5]], points: [[0.5, 0.75]] },
      },
    ],
  };
  s.zoom = 17;
  await nextTick();
  const strip = $('[data-clip="b"]');
  expect(strip.classList.contains("compact")).toBe(true);
  expect(strip.title).toContain(clip.name);
  expect(strip.querySelector(".diamond")).toBeNull();
  pointer(strip, "pointerdown", 155, 0, { ctrlKey: true });
  await nextTick();
  expect(s.clip).toBe("b");
  expect(strip.querySelector(".diamond")).toBeTruthy();
  expect(strip.style.background).toBe("");
  selectClip("a", false);
  await nextTick();
  expect(strip.querySelector(".clip-envelope")).toBeNull();
  s.zoom = 100;
  await nextTick();
  expect(strip.querySelector(".diamond")).toBeTruthy();
  expect(strip.querySelector(".bands div")).toBeTruthy();
  expect(clip.dimmer_envelope[0].value).toBe(0.75);
  expect(s.dirty).toBe(false);
});
it("reuses the clip layer while playing and panning inside the preloaded area", async () => {
  const clip = s.p!.tracks[0].clips[0];
  const name = vi.fn(() => "Clip name");
  Object.defineProperty(clip, "name", { configurable: true, get: name });
  // Refresh this lane once. Updates in another lane must leave its title alone.
  const refreshBand = (id: string) => {
    line.value = {
      ...line.value,
      bands: line.value.bands.map((b) => (b.id === id ? { ...b, end: b.end + 1 } : b)),
    };
  };
  refreshBand("a");
  await nextTick();
  const strip = $('[data-clip="a"]');
  expect(strip.textContent).toContain("Clip name");
  name.mockClear();
  refreshBand("b");
  await nextTick();
  expect(name).not.toHaveBeenCalled();
  const scroll = $(".scroll");
  for (let i = 1; i <= 10; i++) {
    snap.value = { ...snap.value, position: 1100 + i * 30, playing: true };
    scroll.scrollLeft = i * 8;
    scroll.dispatchEvent(new Event("scroll"));
    await nextTick();
  }
  expect(name).not.toHaveBeenCalled();
  expect($(".clock").textContent?.trim()).toBe("00:01.400");
  expect($('[data-clip="a"]')).toBe(strip);
});
it("lays out clip titles and section names at the live zoom without stretching glyphs", async () => {
  vi.useFakeTimers();
  try {
    line.value = {
      ...line.value,
      markers: [{ song_id: "song", id: "intro", name: "intro", start_ms: 1000, end_ms: 3000 }],
    };
    await nextTick();
    const scroll = $(".scroll");
    const layer = $(".track > div");
    const clip = $('[data-clip="a"]');
    const wheel = () =>
      scroll.dispatchEvent(
        new WheelEvent("wheel", { clientX: 322, ctrlKey: true, deltaY: -100, cancelable: true }),
      );
    wheel();
    wheel();
    await nextTick();
    expect((scroll.scrollLeft + 200) / s.zoom).toBeCloseTo(2);
    expect($(".lanes").classList.contains("zooming")).toBe(true);
    expect(layer.style.transform).toBe("");
    expect(clip.style.width).toBe("156.25px");
    expect(clip.style.left).toBe("156.25px");
    const title = clip.querySelector("strong");
    expect(title).toBeTruthy();
    expect($(".sections .marker").style.width).toBe("312.5px");
    expect($(".sections .marker").parentElement!.style.transform).toBe("");
    await vi.advanceTimersByTimeAsync(150);
    expect($(".lanes").classList.contains("zooming")).toBe(false);
    expect(clip.querySelector("strong")).toBe(title);
    expect(clip.style.width).toBe("156.25px");
    expect(s.dirty).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps the pointer anchored through device rounding and playback during a long zoom", async () => {
  vi.useFakeTimers();
  try {
    const scroll = $(".scroll");
    let offset = 0;
    Object.defineProperty(scroll, "scrollLeft", {
      get: () => offset,
      set: (value: number) => (offset = Math.round(value * 1.5) / 1.5),
    });
    const anchor = 517;
    for (const deltaY of [...Array(10).fill(-100), ...Array(10).fill(100)]) {
      scroll.dispatchEvent(
        new WheelEvent("wheel", { clientX: 122 + anchor, ctrlKey: true, deltaY }),
      );
      await nextTick();
      scroll.dispatchEvent(new Event("scroll"));
      snap.value = { ...snap.value, playing: true, position: snap.value.position + 25 };
      await nextTick();
      expect(Math.abs(scroll.scrollLeft + anchor - 5.17 * s.zoom)).toBeLessThan(0.34);
    }
    await vi.advanceTimersByTimeAsync(150);
    expect($(".track > div").style.transform).toBe("");
    expect(s.zoom).toBeCloseTo(100);
    snap.value = { ...snap.value, position: 30000 };
    await nextTick();
    expect(scroll.scrollLeft).toBe(2950);
  } finally {
    vi.useRealTimers();
  }
});

async function mountBroadcastTrack() {
  const ctx = { fillRect: vi.fn(), clearRect: vi.fn() };
  const mock = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as any);
  const track = s.p!.tracks[1];
  const sample = track.clips[0];
  track.clips = Array.from({ length: 100 }, (_, i) => ({
    ...sample,
    name: "Broadcast " + i,
    id: "c" + i,
    range: { base: "media" as const, start_ms: i * 100, duration_ms: 50 },
  }));
  line.value = {
    ...line.value,
    bands: [
      line.value.bands[0],
      ...track.clips.map(({ id }, i) => ({
        id,
        start: i * 100,
        end: i * 100 + 50,
        rows: [
          ["#ff0000", "#ff0000"],
          ["#ff0000", i === 2 ? "#0000ff" : "#ff0000"],
        ],
      })),
    ],
  };
  await nextTick();
  const canvas = $("canvas.clip-strip") as HTMLCanvasElement;
  canvas.getBoundingClientRect = () => new DOMRect(122, 200, parseFloat(canvas.style.width), 41);
  return { canvas, ctx, mock, lane: canvas.parentElement! };
}

it("shows a title as soon as a dense clip crosses 24px, without repainting the strip", async () => {
  const { mock, ctx, canvas } = await mountBroadcastTrack();
  try {
    const band = line.value.bands.at(-1)!;
    line.value = {
      ...line.value,
      bands: [...line.value.bands.slice(0, -1), { ...band, end: band.start + 200 }],
    };
    await nextTick();
    ctx.fillRect.mockClear();
    expect($('[data-clip="c99"] strong')).toBeNull();
    const zoom = (deltaY: number) =>
      $(".scroll").dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, clientX: 1100, deltaY }));
    zoom(-100);
    await nextTick();
    const heading = $('[data-clip="c99"] strong');
    expect(heading.textContent).toContain("Broadcast 99");
    expect(heading.parentElement!.style.width).toBe("25px");
    expect($("canvas.clip-strip")).toBe(canvas);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    const clip = s.p!.tracks[1].clips[99];
    clip.name = "歪歪";
    clip.locked = true;
    await nextTick();
    expect(heading.textContent).toContain("🔒 歪歪");
    zoom(100);
    await nextTick();
    expect($('[data-clip="c99"] strong')).toBeNull();
    expect(ctx.fillRect).not.toHaveBeenCalled();
  } finally {
    mock.mockRestore();
  }
});

it("batches identical channel rows, keeping different channels and the primary clip editable", async () => {
  const { canvas, ctx, mock, lane } = await mountBroadcastTrack();
  try {
    const before = line.value;
    expect(ctx.fillRect).toHaveBeenCalled();
    expect(lane.querySelectorAll("[data-clip]")).toHaveLength(1);
    expect($('[data-clip="c2"]')).toBeTruthy();
    pointer(canvas, "pointermove", 174, 210);
    expect(canvas.title).toContain("Broadcast 5");
    pointer(canvas, "pointerdown", 174, 210);
    await nextTick();
    expect(s.clip).toBe("c5");
    expect($('[data-clip="c5"] .clip-envelope')).toBeTruthy();
    pointer(lane, "pointermove", 204, 210);
    pointer(lane, "pointerup", 204, 210);
    await vi.waitFor(() => expect(line.value).not.toBe(before));
    expect(s.past).toHaveLength(1);
    expect(selection.value[0].range).toMatchObject({ start_ms: 800, duration_ms: 50 });
    expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
  } finally {
    mock.mockRestore();
  }
});

it("keeps secondary selections highlighted and batched during horizontal and vertical moves", async () => {
  const { canvas, ctx, mock, lane } = await mountBroadcastTrack();
  try {
    const other = $('[data-lane="track:a"] > div');
    const colors: string[] = [];
    Object.defineProperty(ctx, "fillStyle", { set: (color) => colors.push(color) });
    selectClips(s.p!.tracks[1].clips.map((clip) => clip.id));
    await nextTick();
    expect(colors).toContain("#6cbaff");
    expect(lane.querySelectorAll(".clip.selected")).toHaveLength(2); // primary + multicolor
    expect($('[data-clip="c99"] .clip-envelope')).toBeTruthy();
    pointer(canvas, "pointerdown", 174, 210);
    pointer(lane, "pointermove", 194, 210);
    await nextTick();
    const tile = lane.querySelector("canvas.group-preview");
    expect(tile).toBeTruthy();
    expect(lane.querySelectorAll(".clip.dragging")).toHaveLength(2);
    ctx.fillRect.mockClear();
    pointer(lane, "pointermove", 204, 210);
    await nextTick();
    expect(lane.querySelector("canvas.group-preview")).toBe(tile);
    expect(ctx.fillRect).not.toHaveBeenCalled();
    dropOn(other);
    pointer(lane, "pointermove", 204, 160);
    await nextTick();
    expect(other.querySelector("canvas.group-preview")).toBeTruthy();
    expect(other.querySelectorAll(".move-preview")).toHaveLength(2);
    pointer(lane, "lostpointercapture", 204, 160);
    await nextTick();
    expect($(".group-preview")).toBeNull();
    expect(selection.value).toHaveLength(100);
    expect(s.past).toHaveLength(0);
  } finally {
    mock.mockRestore();
  }
});

it("moves the active card across lanes without repainting the dense strip", async () => {
  const { canvas, ctx, mock, lane } = await mountBroadcastTrack();
  try {
    const other = $('[data-lane="track:a"] > div');
    pointer(canvas, "pointerdown", 174, 210);
    await nextTick();
    const card = $('[data-clip="c5"]');
    ctx.clearRect.mockClear();
    ctx.fillRect.mockClear();
    for (const dx of [30, 60, -10]) {
      pointer(lane, "pointermove", 174 + dx, 210);
      await nextTick();
      expect(lane.style.getPropertyValue("--clip-dx")).toBe(dx + "px");
      expect($('[data-clip="c5"].dragging')).toBe(card);
    }
    dropOn(other);
    pointer(lane, "pointermove", 204, 160);
    await nextTick();
    expect(other.style.getPropertyValue("--clip-dx")).toBe("30px");
    expect(other.querySelector(".move-preview")).toBeTruthy();
    dropOn(lane);
    pointer(lane, "pointermove", 194, 210);
    await nextTick();
    expect($(".move-preview")).toBeNull();
    expect($('[data-clip="c5"].dragging')).toBe(card);
    pointer(lane, "lostpointercapture", 194, 210);
    await nextTick();
    expect(lane.style.getPropertyValue("--clip-dx")).toBe("");
    expect(ctx.clearRect).not.toHaveBeenCalled();
    expect(ctx.fillRect).not.toHaveBeenCalled();
    expect(s.past).toHaveLength(0);
  } finally {
    mock.mockRestore();
  }
});

it("previews both trim edges without repainting adjacent tracks or invoking media snapping", async () => {
  const { ctx, mock } = await mountBroadcastTrack();
  try {
    const before = line.value;
    const a = $('[data-clip="a"]');
    const lane = a.parentElement!;
    a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
    for (const x of [223, 321]) {
      pointer(a, "pointerdown", x, 245);
      await nextTick();
      ctx.fillRect.mockClear();
      pointer(a, "pointermove", x + 20, 245);
      await nextTick();
      expect(lane.style.getPropertyValue("--clip-dx")).toBe(x === 223 ? "20px" : "0px");
      expect(lane.style.getPropertyValue("--clip-dw")).toBe(x === 223 ? "-20px" : "20px");
      expect(a.style.width).toContain("--clip-dw");
      expect(ctx.fillRect).not.toHaveBeenCalled();
      pointer(a, x === 223 ? "lostpointercapture" : "pointerup", x + 20, 245);
      await nextTick();
    }
    await vi.waitFor(() => expect(line.value).not.toBe(before));
    expect(s.past).toHaveLength(1);
    expect(selection.value[0].range).toMatchObject({ start_ms: 1000, duration_ms: 1200 });
    expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
  } finally {
    mock.mockRestore();
  }
});

it.each([2, 4])("passes the selected %i-beat interval when moving a beat-based clip", async (beats) => {
  const select = $(".snap-sel") as HTMLSelectElement;
  expect([...select.options].map((o) => o.text)).toEqual([
    "不吸附", "1/4 拍", "1/2 拍", "1 拍", "2 拍", "4 拍",
  ]);
  const previous = s.snap;
  try {
    select.value = String(beats);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const clip = s.p!.tracks[0].clips[0];
    clip.range = { base: "music", song_id: "intro", start_qbeat: 2, duration_qbeats: 8 };
    const a = $('[data-clip="a"]');
    a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
    pointer(a, "pointerdown", 266, 245);
    pointer(a, "pointerup", 296, 245);
    await vi.waitFor(() => expect(s.past).toHaveLength(1));
    expect(invoke).toHaveBeenCalledWith(
      "point",
      expect.objectContaining({ ms: 1300, song: "intro", snap: beats }),
    );
  } finally {
    s.snap = previous;
  }
});

it("holds the horizontal preview until the beat mapping responds", async () => {
  const clip = s.p!.tracks[0].clips[0];
  clip.range = { base: "music", song_id: "intro", start_qbeat: 10, duration_qbeats: 8 };
  const a = $('[data-clip="a"]');
  a.getBoundingClientRect = () => new DOMRect(222, 220, 100, 60);
  pointer(a, "pointerdown", 266, 245);
  pointer(a, "pointermove", 296, 245);
  await nextTick();
  let snapTo!: (value: number) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise<number>((resolve) => (snapTo = resolve)));
  pointer(a, "pointerup", 296, 245);
  await nextTick();
  expect(invoke).toHaveBeenCalledWith(
    "point",
    expect.objectContaining({ ms: 1300, song: "intro" }),
  );
  expect(a.parentElement!.style.getPropertyValue("--clip-dx")).toBe("30px");
  expect(clip.range.start_qbeat).toBe(10);
  snapTo(12);
  await vi.waitFor(() => expect(s.past).toHaveLength(1));
  expect(clip.range.start_qbeat).toBe(12);
  expect($(".clip.dragging")).toBeNull();
});

it("keeps capture on the lane while moving a painted strip clip vertically", async () => {
  const { canvas, mock, lane } = await mountBroadcastTrack();
  try {
    const before = line.value;
    dropOn($('[data-lane="track:a"] > div'));
    pointer(canvas, "pointerdown", 174, 210);
    await nextTick();
    expect(s.clip).toBe("c5");
    pointer(lane, "pointermove", 174, 160);
    await nextTick();
    expect($('[data-lane="track:a"] .move-preview')).toBeTruthy();
    pointer(lane, "pointerup", 174, 160);
    // Keep the canvas mock installed through the asynchronous timeline redraw.
    await vi.waitFor(() => expect(line.value).not.toBe(before));
    expect(s.past).toHaveLength(1);
    expect($(".move-preview")).toBeNull();
    expect(s.p!.tracks[0].clips.at(-1)).toMatchObject({
      id: "c5",
      range: { start_ms: 500, duration_ms: 50 },
    });
    expect(s.p!.tracks[1].clips).toHaveLength(99);
    expect(invoke).not.toHaveBeenCalledWith("point", expect.anything());
  } finally {
    mock.mockRestore();
  }
});
it("uses the transformed strip for marquee selection, blank space and the clip menu", async () => {
  const { canvas, mock, lane } = await mountBroadcastTrack();
  try {
    canvas.getBoundingClientRect = () =>
      new DOMRect(122, 200, 2 * parseFloat(canvas.style.width), 41);
    pointer(canvas, "pointerdown", 195, 210); // gap after c3
    pointer(lane, "pointermove", 234, 230);
    pointer(lane, "pointerup", 234, 230);
    expect(selection.value.map((c) => c.id)).toEqual(["c4", "c5"]);
    await nextTick();
    pointer(canvas, "contextmenu", 267, 210, { button: 2 });
    await vi.waitFor(() => expect($(".menu")).toBeTruthy());
    expect(s.clip).toBe("c7");
    expect($(".menu").textContent).toContain("锁定片段");
    expect(s.dirty).toBe(false);
  } finally {
    mock.mockRestore();
  }
});

it("keeps clips available if a strip canvas cannot acquire a context", async () => {
  const { mock, lane } = await mountBroadcastTrack();
  try {
    mock.mockReturnValue(null);
    s.zoom *= 1.25;
    await nextTick();
    expect(lane.querySelector("canvas.clip-strip")).toBeNull();
    expect(lane.querySelectorAll("[data-clip]").length).toBeGreaterThan(80);
  } finally {
    mock.mockRestore();
  }
});

it("restores the original stacking order when a broadcast track gains overlaps", async () => {
  const { mock, lane } = await mountBroadcastTrack();
  try {
    const [first, second] = line.value.bands.slice(1);
    line.value = {
      ...line.value,
      bands: line.value.bands.map((item) =>
        item === second ? { ...second, start: first.start, end: first.end } : item,
      ),
    };
    await nextTick();
    expect(lane.querySelector("canvas.clip-strip")).toBeTruthy();
    expect(lane.querySelectorAll(".clip.stacked")).toHaveLength(2);
    expect(lane.querySelectorAll("[data-clip]")).toHaveLength(3);
  } finally {
    mock.mockRestore();
  }
});

it("batches a tiny crossfade underlay but preserves the X and both hit targets", async () => {
  const { mock, canvas, lane } = await mountBroadcastTrack();
  try {
    const incoming = s.p!.tracks[1].clips[6];
    incoming.fade_in_ms = 25;
    line.value = {
      ...line.value,
      bands: line.value.bands.map((b) => b.id === "c6" ? { ...b, start: 525 } : b),
    };
    await nextTick();
    expect(lane.querySelector('[data-clip="c5"]')).toBeNull();
    expect(lane.querySelector('[data-clip="c6"] .crossfade')).toBeTruthy();
    pointer(canvas, "pointerdown", 174, 210);
    pointer(canvas, "pointerup", 174, 210);
    await nextTick();
    expect(s.clip).toBe("c5");
    expect(lane.querySelector('[data-clip="c5"].selected')).toBeTruthy();
    expect(lane.querySelector('[data-clip="c6"] .crossfade')).toBeTruthy();
  } finally {
    mock.mockRestore();
  }
});

it("retains long clips and painter order when scrolling an unsorted track", async () => {
  const track = s.p!.tracks[0];
  const original = track.clips[0];
  const spans: [string, number, number][] = [
    ["later", 34000, 37500],
    ["long", 0, 52000],
    ["past", 200, 7000],
    ["a", 1000, 2000],
    ["early", 31000, 32000],
  ];
  track.clips = spans.map(([id]) => ({ ...original, id }));
  line.value = {
    ...line.value,
    bands: spans.map(([id, start, end]) => ({ id, start, end, rows: [] })),
  };
  selectClips(["a"]);
  const scroll = $(".scroll");
  scroll.scrollLeft = 3000;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(Array.from(document.querySelectorAll<HTMLElement>(".track [data-clip]"), (c) =>
    c.dataset.clip,
  )).toEqual(["later", "long", "a", "early"]);
});

it("keeps thinned bars anchored across a pan and updates their labels on a grid edit", async () => {
  s.zoom = 10;
  line.value = {
    ...line.value,
    ticks: Array.from({ length: 40 }, (_, i) => [i * 1600, `${i + 1}.1`] as [number, string]),
  };
  const bars = () => Array.from(document.querySelectorAll(".beat-strip .bar"), (e) => e.textContent);
  await nextTick();
  expect(bars().slice(0, 4)).toEqual(["1", "4", "7", "10"]);
  const scroll = $(".scroll");
  scroll.scrollLeft = 5;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(bars().slice(0, 3)).toEqual(["4", "7", "10"]);
  expect($(".lanes>.beat-grid [data-ms]").dataset.ms).toBe("4800");
  const edited = line.value.ticks.slice();
  edited[3] = [4800, "21.1"];
  line.value = { ...line.value, ticks: edited };
  await nextTick();
  expect(bars()[0]).toBe("21");
});

it("finds the visible beats when songs arrive in a different order from media time", async () => {
  line.value = {
    ...line.value,
    ticks: [
      [30000, "10.1"],
      [30500, "10.2"],
      [0, "1.1"],
      [500, "1.2"],
    ],
  };
  const scroll = $(".scroll");
  scroll.scrollLeft = 3000;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(Array.from(document.querySelectorAll(".beat-strip span"), (e) => e.textContent)).toEqual([
    "10",
    ".2",
  ]);
  expect(line.value.ticks[0][0]).toBe(30000);
});
it("sets a section loop from the clicked marker and moves it with section navigation", async () => {
  line.value = {
    ...line.value,
    markers: [
      { song_id: "song", id: "part1", name: "主歌", qbeat: 0, start_ms: 1250.25, end_ms: 4123.5 },
      { song_id: "song", id: "part2", name: "副歌", qbeat: 4, start_ms: 4123.5, end_ms: 9000 },
    ],
  };
  const oldMonitor = s.monitor;
  const player = document.createElement("video");
  video.value = player;
  s.media = "concert.mp4";
  s.monitor = "舞台";
  await nextTick();
  try {
    const items = await menu('.sections [data-section="part1"]');
    items.find((item) => item.textContent?.includes("循环此段"))!.click();
    await vi.waitFor(() => expect(player.currentTime).toBeCloseTo(1.25025));
    expect(snap.value.work_area).toEqual({ in_ms: 1250.25, out_ms: 4123.5, enabled: true });
    expect(s.monitor).toBe("并排");
    expect(snap.value.playing).toBe(false);
    await nextTick();
    $(".section-nav button:last-child").click();
    await vi.waitFor(() => expect(player.currentTime).toBeCloseTo(4.1235));
    expect(snap.value.work_area).toEqual({ in_ms: 4123.5, out_ms: 9000, enabled: true });
    expect(s.dirty).toBe(false);
  } finally {
    s.monitor = oldMonitor;
    s.media = "";
    video.value = undefined;
  }
});
it("hides and restores sections and audio rows independently of the lighting tracks", async () => {
  line.value = {
    ...line.value,
    markers: [{ song_id: "song", id: "intro", name: "intro", start_ms: 1000, end_ms: 3000 }],
  };
  const lanes = () =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-lane]"), (e) => e.dataset.lane);
  const rulers = ["media-ruler", "song-meter"],
    tracks = ["track:a", "track:b"];
  timelineLanes.wave = false;
  await nextTick();
  expect(lanes()).toEqual([...rulers, "sections", "spectrum", ...tracks]);
  timelineLanes.spectrum = false;
  await nextTick();
  expect($(".audio-lanes")).toBeNull();
  expect(lanes()).toEqual([...rulers, "sections", ...tracks]);
  timelineLanes.sections = false;
  await nextTick();
  expect(lanes()).toEqual([...rulers, ...tracks]);
  timelineLanes.wave = true;
  await nextTick();
  expect(lanes()).toEqual([...rulers, "wave", ...tracks]);
  timelineLanes.sections = true;
  timelineLanes.spectrum = true;
  await nextTick();
  expect(lanes()).toEqual([...rulers, "sections", "wave", "spectrum", ...tracks]);
  expect($(".sections .marker").textContent?.trim()).toBe("intro");
  expect(s.dirty).toBe(false);
  expect(s.past).toHaveLength(0);
});
it("keeps the playhead and beat grid out of the fixed track column while panning", async () => {
  line.value = {
    ...line.value,
    ticks: [
      [11000, "6.3"],
      [12000, "7.1"],
      [14000, "8.1"],
    ],
  };
  snap.value = { ...snap.value, position: 11523 };
  const scroll = $(".scroll");
  scroll.scrollLeft = 1230;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect($(".head")).toBeNull();
  expect($(".pin-cursor")).toBeNull();
  expect(
    Array.from(
      document.querySelectorAll<HTMLElement>(".lanes>.beat-grid [data-ms]"),
      (e) => e.dataset.ms,
    ),
  ).toEqual(["14000"]);
  expect(parseFloat($(".time-strip span").style.left)).toBeGreaterThanOrEqual(scroll.scrollLeft);
  scroll.scrollLeft = 1100;
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(parseFloat($(".head").style.left)).toBeCloseTo(1274.3);
  expect($(".pin-cursor").style.left).toBe($(".head").style.left);
});
it("zooms from both navigator ends and pans from its center", async () => {
  const rail = $(".rail");
  rail.getBoundingClientRect = () => new DOMRect(122, 0, 1000, 11);
  const pull = async (mode: string, dx: number) => {
    pointer($('[data-mode="' + mode + '"]'), "pointerdown", 220, 0);
    pointer(rail, "pointerup", 220 + dx, 0);
    await nextTick();
    await nextTick();
  };
  await pull("right", -50);
  expect(s.zoom).toBeGreaterThan(100);
  expect($(".scroll").scrollLeft).toBe(0);
  const zoom = s.zoom;
  await pull("pan", 100);
  expect(s.zoom).toBeCloseTo(zoom);
  expect($(".scroll").scrollLeft).toBeCloseTo((6100 * 0.1 * s.zoom) / 100);
  const right = ($(".scroll").scrollLeft + 1002) / s.zoom;
  await pull("left", 20);
  expect(s.zoom).toBeGreaterThan(zoom);
  expect(($(".scroll").scrollLeft + 1002) / s.zoom).toBeCloseTo(right);
});
it("commits a dimmer handle drag once and leaves the clip range untouched", async () => {
  const clip = s.p!.tracks[0].clips[0];
  clip.dimmer_envelope = [{ time: 100, value: 0.5, interpolation: "linear" }];
  const shape = {
    handles: [[0, 0.1]] as [number, number][],
    points: [[0.1, 0.5]] as [number, number][],
  };
  line.value = {
    ...line.value,
    bands: line.value.bands.map((b) => (b.id === "a" ? { ...b, envelope: shape } : b)),
  };
  await nextTick();
  $(".clip-envelope").getBoundingClientRect = () => new DOMRect(222, 200, 100, 40);
  const handle = $(".diamond");
  const keys = [{ time: 600, value: 0.75, interpolation: "linear" }];
  vi.mocked(invoke).mockResolvedValueOnce({ keys, shape });
  pointer(handle, "pointerdown", 232, 220);
  pointer(handle, "pointerup", 282, 210);
  await vi.waitFor(() => expect(s.past).toHaveLength(1));
  expect(invoke).toHaveBeenCalledWith("preview_envelope", {
    id: "a",
    index: 0,
    atMs: 1600,
    level: 0.75,
  });
  expect(clip.dimmer_envelope).toEqual(keys);
  expect(clip.range).toMatchObject({ start_ms: 1000, duration_ms: 1000 });
  expect(s.clip).toBe("a");
});
