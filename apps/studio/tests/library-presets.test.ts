// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import LibraryPane from "../src/components/LibraryPane.vue";
import { copy, invoke } from "../src/api/studio";
import { edit, line, snap, state, undo } from "../src/stores/studio";
import { selectClips } from "../src/stores/clips";
import { insertAtPlayhead } from "../src/stores/insertion";
import { transfer } from "../src/components/timelineTransfer";
import type { Clip } from "../src/types/luma";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
}));
vi.mock("../src/stores/insertion", async (original) => ({
  ...(await original<typeof import("../src/stores/insertion")>()),
  insertAtPlayhead: vi.fn(),
}));

let app: App;
const clips = () => state.p!.tracks[0].clips;
const pink = () => document.querySelector<HTMLElement>(".preset-row.compact")!;
const applyPink = () => pink().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "snapshot") return snap.value;
    if (cmd === "timeline") return line.value;
    return [];
  });
  state.past = [];
  state.future = [];
  state.live.clip_overrides = {};
  state.fixtures = [];
  const clip: Clip = {
    id: "one",
    name: "Blue breath",
    target: "left",
    range: { base: "media", start_ms: 700, duration_ms: 3000 },
    source_offset: 100,
    fade_in_ms: 100,
    fade_out_ms: 500,
    dimmer_envelope: [{ time: 500, value: 0.6, interpolation: "linear" }],
    effect: {
      type: "breathe",
      color: "preset:blue",
      min_dimmer: 0.2,
      max_dimmer: 0.9,
      period_beats: 4,
      phase: 0.5,
    },
  };
  state.p = {
    version: 2,
    name: "Show",
    fixtures: [{ id: "left", name: "Left", x: 0.5, y: 0.5 }],
    groups: [],
    songs: [],
    presets: [
      { id: "pink", name: "Pink", color: "#FF66AA" },
      { id: "blue", name: "Blue", color: "#66CCFF" },
    ],
    tracks: [
      { id: "track", name: "Track", muted: false, clips: [clip, { ...copy(clip), id: "two" }] },
    ],
  };
  selectClips(["one"]);
  await edit(false);
  app = createApp(LibraryPane);
  app.mount(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("recolors the selected breath without changing duration, envelope, shared preset or siblings", async () => {
  const original = copy(state.p!);
  const expected = copy(original);
  Object.assign(expected.tracks[0].clips[0].effect, { color: "preset:pink" });
  applyPink();
  expect(state.p).toEqual(expected);
  expect(insertAtPlayhead).not.toHaveBeenCalled();
  expect(state.past).toHaveLength(1);
  await undo();
  expect(state.p).toEqual(original);
});

it("recolors the secondary slot in a mixed two-color selection and resets it on reselection", async () => {
  clips()[0].effect = {
    type: "alternate",
    color_a: "#FFFFFF",
    color_b: "#888888",
    group_a: "left",
    group_b: "",
    switch_every_beats: 2,
  };
  clips()[1].effect = {
    type: "chase",
    color: "#FFFFFF",
    bg_color: "#888888",
    period_beats: 8,
    direction: "bounce",
    width: 0.4,
  };
  selectClips(["one", "two"]);
  await nextTick();
  const slot = document.querySelector<HTMLSelectElement>(".preset-heading select")!;
  slot.selectedIndex = 1;
  slot.dispatchEvent(new Event("change"));
  applyPink();
  expect(state.past).toHaveLength(1);
  expect(clips()[0].effect).toMatchObject({ color_a: "#FFFFFF", color_b: "preset:pink" });
  expect(clips()[1].effect).toMatchObject({ color: "#FFFFFF", bg_color: "preset:pink" });
  selectClips(["two"]);
  await nextTick();
  expect(slot.selectedIndex).toBe(0);
  applyPink();
  expect(clips()[1].effect).toMatchObject({ color: "preset:pink", width: 0.4 });
});

it("does not partially recolor or insert if any clip is locked or under live control", async () => {
  selectClips(["one", "two"]);
  clips()[1].locked = true;
  await nextTick();
  expect(pink().title).toContain("锁定");
  applyPink();
  clips()[1].locked = false;
  state.live.clip_overrides.two = copy(clips()[1].effect);
  await nextTick();
  expect(pink().title).toContain("现场改参");
  applyPink();
  expect(state.past).toHaveLength(0);
  expect(insertAtPlayhead).not.toHaveBeenCalled();
  for (const c of clips()) expect(c.effect).toMatchObject({ color: "preset:blue" });
});

it("inserts on explicit Add or on double-click without an explicit timeline selection", async () => {
  const button = pink().querySelector("button")!;
  for (const detail of [1, 2])
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
  button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  expect(insertAtPlayhead).toHaveBeenCalledExactlyOnceWith("preset:pink");
  expect(state.past).toHaveLength(0);
  state.selectedClips = []; // the inspector can still point to the first clip
  await nextTick();
  expect(pink().title).toContain("插入常亮");
  applyPink();
  expect(insertAtPlayhead).toHaveBeenCalledTimes(2);
  expect(clips()[0].effect).toMatchObject({ color: "preset:blue" });
});

it("drags effects and swatches internally and cancels on Escape without editing clips", () => {
  const cases = [
    [document.querySelector(".tile svg")!, "solid"],
    [pink().querySelector(".swatch")!, "preset:pink"],
  ] as const;
  for (const [el, value] of cases) {
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }));
    el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 12 }));
    expect(transfer.value).toBeUndefined();
    el.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 50 }));
    expect(transfer.value?.value).toBe(value);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(transfer.value).toBeUndefined();
  }
  expect(state.past).toHaveLength(0);
  expect(insertAtPlayhead).not.toHaveBeenCalled();
});

it("keeps the chosen group visible in both libraries and clears the old clip selection", async () => {
  state.p!.groups = [
    { id: "g1", name: "First", fixture_ids: ["left"] },
    { id: "g2", name: "Second", fixture_ids: ["left"] },
    { id: "empty", name: "Empty", fixture_ids: [] },
  ];
  const tabs = document.querySelectorAll<HTMLButtonElement>(".resources button");
  tabs[4].click();
  await nextTick();
  const groups = document.querySelectorAll<HTMLButtonElement>(".list-btn");
  expect(groups[2].disabled).toBe(true);
  groups[1].click();
  await nextTick();
  expect(state.selectedClips).toEqual([]);
  expect(state.clip).toBe("");
  expect(groups[0].classList.contains("active")).toBe(false);
  expect(groups[1].classList.contains("active")).toBe(true);
  for (const tab of [tabs[0], tabs[1]]) {
    tab.click();
    await nextTick();
    expect(document.querySelector<HTMLSelectElement>(".insertion select")!.value).toBe("g2");
  }
});

it("does not widen a selected fixture to a group with the same identifier", async () => {
  const first = state.p!.fixtures[0];
  state.p!.groups = [{ id: first.id, name: first.name, fixture_ids: [first.id, "other"] }];
  document.querySelectorAll<HTMLButtonElement>(".resources button")[3].click();
  await nextTick();
  document.querySelector<HTMLButtonElement>(".list-btn")!.click();
  expect(state.fixtures).toEqual([first.id]);
  expect(state.selectedClips).toEqual([]);
});

it("explains unavailable analysis and uses the same layout action in both fixture tabs", async () => {
  const tabs = document.querySelectorAll<HTMLButtonElement>(".resources button");
  const action = () => document.querySelector<HTMLButtonElement>(".library > button:last-child")!;
  state.media = "";
  tabs[2].click();
  await nextTick();
  expect(action().disabled).toBe(true);
  expect(action().title).toBe("请先导入媒体");
  state.media = "test.mp4";
  await nextTick();
  expect(action().disabled).toBe(false);
  for (const tab of [tabs[3], tabs[4]]) {
    tab.click();
    await nextTick();
    expect(action().textContent!.trim()).toBe("编辑舞台布局");
  }
});
