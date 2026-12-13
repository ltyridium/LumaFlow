// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { invoke } from "../src/api/studio";
import InspectorPane from "../src/components/InspectorPane.vue";
import { barBeat } from "../src/components/inspectorTime";
import { effectParamList } from "../src/stores/params";
import { edit, line, snap, state as s, undo } from "../src/stores/studio";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
}));

let app: App;
const panel = () => document.querySelector<HTMLElement>(".inspector")!;
const clip = () => s.p!.tracks[0].clips[0];
function change(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input"));
  el.dispatchEvent(new Event("change"));
}
beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "snapshot") return snap.value;
    if (cmd === "timeline") return line.value;
    return [];
  });
  s.past = [];
  s.future = [];
  s.live.clip_overrides = {};
  s.layout = false;
  s.clip = "intro";
  s.selectedClips = [s.clip];
  s.song = "song";
  s.fixtures = [];
  s.p = {
    version: 2,
    name: "Test",
    songs: [
      {
        id: "song",
        name: "Song",
        start_ms: 1100,
        end_ms: 285770,
        anchor_ms: 1485,
        meter: { numerator: 4, denominator: 4 },
        tempo_nodes: [
          { qbeat: 0, bpm: 120 },
          { qbeat: 8, bpm: 240 },
        ],
      },
    ],
    presets: [],
    fixtures: [
      { id: "r", name: "Right", x: 0.7, y: 0.5 },
      { id: "l", name: "Left", x: 0.3, y: 0.5 },
    ],
    groups: [
      { id: "left", name: "Left", fixture_ids: ["l"] },
      { id: "right", name: "Right", fixture_ids: ["r"] },
      { id: "both", name: "Both", fixture_ids: ["l", "r"] },
    ],
    tracks: [
      {
        id: "main",
        name: "Main",
        muted: false,
        clips: [
          {
            id: s.clip,
            name: "Intro",
            target: "all",
            source_offset: 0,
            range: { base: "music", song_id: "song", start_qbeat: 676, duration_qbeats: 8 },
            fade_in_ms: 0,
            fade_out_ms: 0,
            dimmer_envelope: [],
            effect: {
              type: "alternate",
              color_a: "#ffffff",
              color_b: "#888888",
              group_a: "left",
              group_b: "right",
              switch_every_beats: 1,
            },
          },
        ],
      },
    ],
  };
  await edit(false);
  app = createApp(InspectorPane);
  app.mount(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("resets a fade-in curve to linear without changing duration and undoes the reset", async () => {
  const shape = [{ t: 0, v: 0 }, { t: 0.75, v: 0.2 }, { t: 1, v: 1 }];
  clip().fade_in_ms = 450;
  clip().fade_in_curve = shape;
  await edit(false);
  const progress = () => panel().querySelector<HTMLElement>(".fade-progress");
  expect(progress()?.textContent).toContain("淡入进度曲线 · 3 点");
  const button = progress()!.querySelector("button")!;
  expect(button.textContent?.trim()).toBe("改为线性");
  button.click();
  await nextTick();
  expect(clip().fade_in_ms).toBe(450);
  expect(clip()).not.toHaveProperty("fade_in_curve");
  expect(progress()).toBeNull();
  await undo();
  expect(clip().fade_in_curve).toEqual(shape);
  const duration = panel().querySelector<HTMLInputElement>(".slider-row input[type=range]")!;
  change(duration, "600");
  expect(clip().fade_in_curve).toEqual(shape);
  change(duration, "0");
  expect(clip()).not.toHaveProperty("fade_in_curve");
  await undo();
  expect(clip().fade_in_curve).toEqual(shape);
});

it("edits, undoes and clears multiline project notes independently of the name", async () => {
  s.clip = "";
  s.selectedClips = [];
  s.song = "";
  await nextTick();
  const field = panel().querySelector("textarea")!;
  expect(field.value).toBe("");
  const note = "官方回放\nhttps://www.bilibili.com/video/BV1B4n4zGEuv";
  change(field, note);
  expect(s.p!.description).toBe(note);
  expect(s.p!.name).toBe("Test");
  expect(s.past.map((item) => item.mergeKey)).toEqual(["project:description"]);
  await undo();
  expect(field.value).toBe("");
  await undo(true);
  expect(field.value).toBe(note);
  change(field, "");
  expect(s.p!.description).toBeUndefined();
});

it("spaces new lights and preserves left-to-right ordering without changing fixture or group order", async () => {
  s.layout = true;
  await nextTick();
  const add = panel().querySelector<HTMLButtonElement>("button.flex1")!;
  add.click();
  add.click();
  const { fixtures, groups } = s.p!;
  expect(new Set(fixtures.map((f) => [f.x, f.y].join(","))).size).toBe(4);
  expect(fixtures.every((f) => f.x > 0 && f.x < 1 && f.y > 0 && f.y < 1)).toBe(true);
  const ids = fixtures.map((f) => f.id);
  s.fixtures = [...ids];
  await nextTick();
  const [lineButton, arcButton] =
    panel().querySelectorAll<HTMLButtonElement>(".arrange-row button");
  for (const button of [arcButton, lineButton]) {
    button.click();
    expect(fixtures.map((f) => f.id)).toEqual(ids);
    expect(groups[2].fixture_ids).toEqual(["l", "r"]);
    expect(fixtures[1].x).toBeLessThan(fixtures[2].x);
    expect(fixtures[0].x).toBeGreaterThan(fixtures[3].x);
  }
});

it("shows the ruler position, tempo-aware timecode and resets scrolling only on object switches", async () => {
  expect(panel().textContent).toContain("170 小节 · 1 拍");
  expect(panel().textContent).toContain("02:52.485");
  expect(panel().textContent).toContain("00:02.000");
  expect(barBeat(3.5, { numerator: 6, denominator: 8 })).toBe("2 小节 · 2 拍");
  expect(barBeat(-0.5, { numerator: 6, denominator: 8 })).toBe("0 小节 · 6 拍");
  panel().scrollTop = 370;
  clip().name = "Renamed";
  await nextTick();
  expect(panel().scrollTop).toBe(370);
  s.clip = "";
  await nextTick();
  expect(panel().scrollTop).toBe(0);
  expect(panel().textContent).toContain("00:01.100");
  expect(panel().textContent).toContain("00:01.485");
  expect(panel().textContent).toContain("04:45.770");
  expect(panel().querySelector(".delete-hint")!.textContent).toContain("按毫秒");
  panel().scrollTop = 100;
  s.layout = true;
  await nextTick();
  expect(panel().scrollTop).toBe(0);
});

it("identifies groups and fixtures separately and prevents overlap in either alternate slot", async () => {
  const targets = [...panel().querySelectorAll("select")].filter((el) =>
    el.querySelector("optgroup"),
  );
  const [target, a, b] = targets;
  const option = (el: HTMLSelectElement, id: string) =>
    el.querySelector<HTMLOptionElement>(`[value="${id}"]`)!;
  expect([...target.querySelectorAll("optgroup")].map((g) => g.label)).toEqual(["分组", "单灯"]);
  expect(option(target, "left").textContent).toContain("Left (1 灯)");
  expect(option(target, "l").textContent!.trim()).toBe("Left");
  expect(option(a, "all").disabled).toBe(true);
  expect(option(a, "r").disabled).toBe(true);
  expect(option(b, "both").disabled).toBe(true);
  expect(option(b, "l").disabled).toBe(true);
  change(b, "left");
  expect(b.value).toBe("right");
  expect(s.past).toHaveLength(0);
  change(b, "");
  await nextTick();
  expect(clip().effect).toMatchObject({ group_b: "" });
  expect(option(a, "all").disabled).toBe(false);
  change(target, "l");
  expect(clip().target).toBe("l");
  expect(s.past.at(-1)?.label).toContain("作用区");
});

it("labels and coalesces a color gesture without folding a duration change into it", () => {
  const color = panel().querySelector<HTMLInputElement>("input[type=color]")!;
  change(color, "#112233");
  change(color, "#112244");
  expect(s.past).toHaveLength(1);
  expect(s.past[0]).toMatchObject({ label: "修改颜色 A · Intro", mergeKey: "intro:color_a" });
  change(panel().querySelectorAll<HTMLInputElement>(".beat-position input")[1], "4");
  expect(s.past.map((item) => item.mergeKey)).toEqual(["intro:color_a", "intro:duration_qbeats"]);
  expect(s.past[1].label).toContain("持续拍数");
});

const slider = () => panel().querySelector<HTMLInputElement>(".param-num-row input[type=range]")!;
function slide(input: HTMLInputElement, value: number) {
  input.value = String(value);
  input.dispatchEvent(new Event("input"));
}

it("previews a dimmer drag locally and commits one undoable update at release", async () => {
  clip().effect = { type: "solid", color: "#ffffff", dimmer: 1 };
  await edit(false);
  vi.mocked(invoke).mockClear();
  const input = slider();
  input.dispatchEvent(new MouseEvent("pointerdown"));
  for (let n = 1; n <= 24; n++) {
    slide(input, n / 100);
    await nextTick();
    expect(panel().querySelector(".param-num-row .val")!.textContent).toBe(n + "%");
  }
  expect(clip().effect).toMatchObject({ dimmer: 1 });
  expect(s.past).toHaveLength(0);
  expect(invoke).not.toHaveBeenCalled();
  input.dispatchEvent(new MouseEvent("pointerup"));
  input.dispatchEvent(new Event("change"));
  expect(clip().effect).toMatchObject({ dimmer: 0.24 });
  expect(s.past.map((item) => item.mergeKey)).toEqual(["intro:dimmer"]);
  const calls = (cmd: string) => vi.mocked(invoke).mock.calls.filter(([op]) => op === cmd);
  await vi.waitFor(() => expect(calls("timeline")).toHaveLength(1));
  expect(calls("project_update")).toHaveLength(1);
  await undo();
  expect(clip().effect).toMatchObject({ dimmer: 1 });
});

it.each(["change", "blur", "pointercancel"])("commits a slider once on %s", (event) => {
  const input = slider();
  input.dispatchEvent(new MouseEvent("pointerdown"));
  slide(input, 4);
  input.dispatchEvent(new Event(event));
  expect(clip().effect).toMatchObject({ switch_every_beats: 4 });
  expect(s.past.map((item) => item.mergeKey)).toEqual(["intro:switch_every_beats"]);
  slide(input, 5); // Keyboard input without pointerdown still commits immediately.
  expect(clip().effect).toMatchObject({ switch_every_beats: 5 });
});

it("finishes the original slider on selection change and ignores events from the detached input", async () => {
  s.p!.tracks[0].clips.push({ ...clip(), id: "second", effect: { ...clip().effect } });
  await edit(false);
  const input = slider();
  input.dispatchEvent(new MouseEvent("pointerdown"));
  slide(input, 4);
  s.clip = "second";
  s.selectedClips = [s.clip];
  await nextTick();
  slide(input, 7);
  input.dispatchEvent(new Event("change"));
  expect(clip().effect).toMatchObject({ switch_every_beats: 4 });
  expect(s.p!.tracks[0].clips[1].effect).toMatchObject({ switch_every_beats: 1 });
  expect(s.past.map((item) => item.mergeKey)).toEqual(["intro:switch_every_beats"]);
});

it("drops a draft when the clip is replaced under the same id or becomes locked", async () => {
  for (const replace of [true, false]) {
    const input = slider();
    input.dispatchEvent(new MouseEvent("pointerdown"));
    slide(input, 4);
    if (replace) s.p!.tracks[0].clips[0] = { ...clip(), effect: { ...clip().effect } };
    else clip().locked = true;
    await nextTick();
    window.dispatchEvent(new Event("blur"));
    expect(clip().effect).toMatchObject({ switch_every_beats: 1 });
    expect(s.past).toHaveLength(0);
  }
});

it("flushes a pending drag if playback starts and sends subsequent inputs immediately", async () => {
  const original = snap.value;
  try {
    const input = slider();
    input.dispatchEvent(new MouseEvent("pointerdown"));
    slide(input, 4);
    snap.value = { ...original, playing: true };
    await nextTick();
    expect(clip().effect).toMatchObject({ switch_every_beats: 4 });
    slide(input, 5);
    expect(clip().effect).toMatchObject({ switch_every_beats: 5 });
  } finally {
    snap.value = original;
  }
});

it.each(["playing", "connected"] as const)("keeps slider updates immediate when %s", async (mode) => {
  const original = snap.value;
  try {
    snap.value = { ...original, [mode]: true };
    await nextTick();
    const input = slider();
    input.dispatchEvent(new MouseEvent("pointerdown"));
    slide(input, 3);
    expect(clip().effect).toMatchObject({ switch_every_beats: 3 });
    expect(s.past).toHaveLength(1);
  } finally {
    snap.value = original;
  }
});

it("protects a locked effect and keeps its manual slider live without touching history", async () => {
  clip().locked = true;
  await nextTick();
  const input = slider();
  input.dispatchEvent(new MouseEvent("pointerdown"));
  slide(input, 2);
  expect(clip().effect).toMatchObject({ switch_every_beats: 1 });
  panel().querySelector<HTMLButtonElement>(".inspector-head .compact-action")!.click();
  await nextTick();
  vi.mocked(invoke).mockClear();
  slider().dispatchEvent(new MouseEvent("pointerdown"));
  slide(slider(), 3);
  expect(s.live.clip_overrides.intro).toMatchObject({ switch_every_beats: 3 });
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "live", state: s.live } });
  expect(clip().effect).toMatchObject({ switch_every_beats: 1 });
  expect(s.past).toHaveLength(0);
});

const typeSelect = () => panel().querySelector<HTMLOptionElement>('[value="legacy_blink"]')!
  .closest("select")!;
const modeSelect = () => panel().querySelector<HTMLSelectElement>('[aria-label="闪烁档位"]')!;

it("keeps hardware blink on three numeric modes and exposes only color for modulation", async () => {
  clip().effect = { type: "strobe", color: "#123456", rate_hz: 7, duty: 0.7 };
  clip().modulation = { am: 0.25, fm: 0.5, use_adsr: false };
  await nextTick();
  change(typeSelect(), "legacy_blink");
  await nextTick();
  expect(clip().effect).toEqual({ type: "legacy_blink", mode: 1, color: "#123456" });
  expect(clip().modulation).toEqual({ am: 0.25, fm: 0, use_adsr: false });
  expect(effectParamList(clip().effect).map((param) => param.key)).toEqual(["color"]);
  expect(panel().querySelector(".param-num-row")).toBeNull();
  expect([...modeSelect().options].map((o) => o.value)).toEqual(["1", "2", "3"]);
  for (const [mode, hz, ms] of [[1, 0.909, 550], [2, 3.125, 160], [3, 6.25, 80]]) {
    change(modeSelect(), String(mode));
    await nextTick();
    expect(clip().effect).toMatchObject({ mode });
    expect(panel().querySelector(".blink-timing")!.textContent).toBe(
      `${hz} Hz · 亮 ${ms} ms · 灭 ${ms} ms`,
    );
  }
  expect(s.past.at(-1)?.label).toContain("闪烁档位");
  change(panel().querySelector<HTMLInputElement>("input[type=color]")!, "#ff0044");
  expect(clip().effect).toEqual({ type: "legacy_blink", mode: 3, color: "#ff0044" });
  await undo();
  expect(clip().effect).toEqual({ type: "legacy_blink", mode: 3, color: "#123456" });
});

it("keeps live blink changes separate until applied and clears old FM on write-back", async () => {
  clip().modulation = { am: 0.25, fm: 0.5, use_adsr: false };
  panel().querySelector<HTMLButtonElement>(".inspector-head .compact-action")!.click();
  await nextTick();
  change(typeSelect(), "legacy_blink");
  await nextTick();
  change(modeSelect(), "2");
  expect(clip().effect.type).toBe("alternate");
  expect(clip().modulation!.fm).toBe(0.5);
  expect(s.live.clip_overrides.intro).toEqual({ type: "legacy_blink", mode: 2, color: "#ffffff" });
  panel().querySelector<HTMLButtonElement>(".override-banner button")!.click();
  expect(clip().effect).toEqual({ type: "legacy_blink", mode: 2, color: "#ffffff" });
  expect(clip().modulation!.fm).toBe(0);
  expect(s.live.clip_overrides.intro).toBeUndefined();
});
