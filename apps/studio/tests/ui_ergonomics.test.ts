// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { invoke, point } from "../src/api/studio";
import { state as s, snap, line, effect } from "../src/stores/studio";
import { chooseTarget, durationHint, insertionTarget, insertItem } from "../src/stores/insertion";
import LibraryPane from "../src/components/LibraryPane.vue";
import StagePreview from "../src/components/StagePreview.vue";
import TopBar from "../src/components/TopBar.vue";
import { channelStrip } from "../src/stores/monitor";
import { dialog } from "../src/stores/preferences";
import InspectorPane from "../src/components/InspectorPane.vue";
import TimelineView from "../src/components/TimelineView.vue";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
  point: vi.fn(),
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
HTMLElement.prototype.scrollIntoView = vi.fn();

let app: App | undefined;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  s.layout = false;
  dialog.value = null;
  s.preview = "";
  s.clip = "";
  s.selectedClips = [];
  s.song = "";
  s.fixtures = [];
  s.p = {
    version: 2,
    name: "UI Test",
    fixtures: [
      {
        id: "f1",
        name: "Left",
        x: 0.3,
        y: 0.5,
        dmx_channel: 0,
        legacy_channel: 0,
      },
      {
        id: "f2",
        name: "Right",
        x: 0.7,
        y: 0.5,
        dmx_channel: 2,
        legacy_channel: 1,
      },
    ],
    groups: [
      { id: "all", name: "All", fixture_ids: ["f1", "f2"] },
      { id: "g1", name: "Front", fixture_ids: ["f1"] },
    ],
    presets: [{ id: "blue", name: "Blue", color: "#66ccff" }],
    songs: [
      {
        id: "s1",
        name: "Song 1",
        start_ms: 0,
        end_ms: 30000,
        anchor_ms: 0,
        meter: { numerator: 4, denominator: 4 },
        tempo_nodes: [{ qbeat: 0, bpm: 120 }],
      },
    ],
    tracks: [
      {
        id: "t1",
        name: "Main",
        muted: false,
        clips: [
          {
            id: "c1",
            name: "Intro",
            target: "all",
            range: {
              base: "music",
              song_id: "s1",
              start_qbeat: 0,
              duration_qbeats: 8,
            },
            source_offset: 0,
            fade_in_ms: 500,
            fade_out_ms: 1000,
            dimmer_envelope: [],
            effect: { type: "solid", color: "preset:blue", dimmer: 1 },
          },
        ],
      },
    ],
  };
  snap.value = {
    ...snap.value,
    position: 2000,
    playing: false,
    connected: false,
    frame: { time_ms: 2000, fixtures: { f1: { r: 102, g: 204, b: 255 } } },
  };
  line.value = {
    duration: 30000,
    ticks: [],
    bands: [{ id: "c1", start: 0, end: 4000, rows: [["#66ccff", "#66ccff"]] }],
  };
  vi.mocked(point).mockResolvedValue(4);
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "snap_point") return 4;
    if (cmd === "extract_energy") return Uint8Array.of(0, 255, 50).buffer;
    if (cmd === "energy_preview")
      return [
        [0, 0],
        [1, 0.4],
        [0.2, 0.8],
      ];
    if (cmd === "project_update") return [];
    if (cmd === "timeline") return line.value;
    if (cmd === "snapshot") return snap.value;
    return null;
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

it("shows a single CH0 glow stick and its actual output without nine empty cells", async () => {
  s.p!.fixtures.pop();
  app = createApp(StagePreview);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  expect(document.querySelectorAll(".lamp.stick")).toHaveLength(1);
  expect(document.querySelector(".solo-strip")?.textContent).toContain("CH0 #66CCFF");
  expect(document.querySelector(".channel-strip")).toBeNull();
  s.layout = true;
  await nextTick();
  expect(document.querySelector(".lamp.stick")).toBeNull();
});

it("extracts bass once, previews ADSR, switches to direct and skips locked clips in bulk", async () => {
  s.p!.media = { path: "live.mp4" };
  s.clip = "c1";
  const clips = s.p!.tracks[0].clips;
  clips.push(
    { ...clips[0], id: "c2" },
    { ...clips[0], id: "c3", locked: true },
    { ...clips[0], id: "c4", effect: effect("legacy_blink") },
  );
  s.selectedClips = ["c1", "c2", "c3", "c4"];
  app = createApp(InspectorPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  const panel = document.querySelector<HTMLDetailsElement>(".modulation")!;
  panel.open = true;
  panel.dispatchEvent(new Event("toggle"));
  await nextTick();
  panel.querySelector<HTMLButtonElement>(".commit")!.click();
  await vi.waitFor(() =>
    expect(panel.querySelector("polyline")?.getAttribute("points")).toContain("1,34.2"),
  );
  expect(s.p!.media!.energy!.levels).toEqual([0, 255, 50]);
  expect(clips[0].modulation).toEqual({ am: 0.65, fm: 0, use_adsr: true });
  expect(panel.querySelector('[aria-label="FM"]')).toBeNull();
  panel.querySelector<HTMLButtonElement>('[data-mode="direct"]')!.click();
  await nextTick();
  expect(clips[0].modulation!.use_adsr).toBe(false);
  clips[0].effect = { type: "strobe", color: "#ffffff", rate_hz: 4, duty: 0.5 };
  await nextTick();
  const fm = panel.querySelector<HTMLInputElement>('[aria-label="FM"]')!;
  fm.value = "0.75";
  fm.dispatchEvent(new Event("input"));
  fm.dispatchEvent(new Event("change"));
  await nextTick();
  expect(clips[0].modulation!.fm).toBe(0.75);
  panel.querySelector<HTMLButtonElement>('[data-mode="off"]')!.click();
  await nextTick();
  expect(clips[0].modulation).toBeUndefined();
  panel.querySelector<HTMLButtonElement>('[data-mode="direct"]')!.click();
  await nextTick();
  expect(clips[0].modulation!.fm).toBe(0.75);
  panel.querySelector<HTMLButtonElement>(".controls > button")!.click();
  await nextTick();
  expect(clips[1].modulation).toEqual({ am: 0.65, fm: 0, use_adsr: false });
  expect(clips[2].modulation).toBeUndefined();
  expect(clips[3].modulation).toEqual({ am: 0.65, fm: 0, use_adsr: false });
  const attack = panel.querySelector<HTMLInputElement>('[aria-label="attack_ms"]')!;
  attack.value = "40";
  attack.dispatchEvent(new Event("input"));
  panel.querySelector<HTMLButtonElement>(".commit")!.click();
  await vi.waitFor(() => expect(s.p!.media!.energy!.adsr.attack_ms).toBe(40));
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "extract_energy")).toHaveLength(1);
  s.clip = "c4";
  await nextTick();
  const blink = document.querySelector(".modulation")!;
  expect(blink.querySelector('[aria-label="AM"]')).not.toBeNull();
  expect(blink.querySelector('[aria-label="FM"]')).toBeNull();
});

it("inserts a hardware blink at the playhead, selects it and retains the mode on recolor", async () => {
  app = createApp(LibraryPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  const tile = [...document.querySelectorAll<HTMLElement>(".tile")].find((el) =>
    el.textContent?.includes("硬件闪烁"),
  )!;
  tile.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  const clips = s.p!.tracks[0].clips;
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  expect(s.selectedClips).toEqual([clips[1].id]);
  expect(clips[1].range).toMatchObject({ base: "music", start_qbeat: 4 });
  expect(clips[1].effect).toEqual({ type: "legacy_blink", mode: 1, color: "#66CCFF" });
  document.querySelector(".preset-row.compact")!.dispatchEvent(new MouseEvent("dblclick"));
  expect(clips[1].effect).toEqual({ type: "legacy_blink", mode: 1, color: "preset:blue" });
});

it("inserts an effect at playhead on double-click and resolves preset colors on preset delete", async () => {
  app = createApp(LibraryPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const tile = document.querySelector<HTMLElement>(".tile")!;
  tile.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await vi.waitFor(() => expect(s.p!.tracks[0].clips).toHaveLength(2));
  expect(s.clip).toBe(s.p!.tracks[0].clips[1].id);

  const colorTab = Array.from(document.querySelectorAll<HTMLButtonElement>(".resources button"))[1];
  colorTab.click();
  await nextTick();
  document.querySelector<HTMLButtonElement>(".icon-del")!.click();
  await nextTick();
  expect(s.p!.presets).toHaveLength(0);
  expect((s.p!.tracks[0].clips[0].effect as { color: string }).color).toBe("#66ccff");
});

it("provides one-click exit from layout mode and opens output settings for BLE preview without source", async () => {
  s.layout = true;
  app = createApp(() => [h(TopBar), h(StagePreview)]);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  document.querySelector<HTMLButtonElement>(".exit-layout")!.click();
  await nextTick();
  expect(s.layout).toBe(false);

  expect(document.querySelector(".preview-select")).toBeNull();
  const item = (text: string) =>
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) =>
      el.textContent?.trim().startsWith(text),
    );
  item("视图")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(item("预览格式")).toBeTruthy());
  item("预览格式")!.click();
  await vi.waitFor(() => expect(item("BLE v1")).toBeTruthy());
  item("BLE v1")!.click();
  await nextTick();
  expect(s.preview).toBe("ble-state");
  expect(dialog.value).toBe("hardware");
});

it("shows the live Rust preview and function for every fixture sharing a legacy channel", async () => {
  s.p!.fixtures[1].legacy_channel = 0;
  s.p!.tracks.push({
    id: "legacy",
    name: "CSV",
    legacy: [],
    muted: false,
    clips: [],
  });
  snap.value = {
    ...snap.value,
    frame: {
      time_ms: 2000,
      fixtures: { f1: { r: 102, g: 204, b: 255 }, f2: { r: 25, g: 13, b: 0 } },
      legacy_functions: { f1: 7 },
    },
  };
  app = createApp(StagePreview);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const buttons = document.querySelectorAll<HTMLButtonElement>(".channel-strip button");
  expect(buttons).toHaveLength(10);
  expect(buttons[1].disabled).toBe(true);
  expect(buttons[1].title).toContain("未映射");
  const colors = buttons[0].querySelectorAll("span");
  expect(colors).toHaveLength(2);
  expect(colors[0].style.backgroundColor).toBe("rgb(102, 204, 255)");
  expect(colors[1].style.backgroundColor).toBe("rgb(25, 13, 0)");
  buttons[0].click();
  await nextTick();
  const readout = document.querySelector<HTMLElement>(".channel-readout")!;
  expect(readout.textContent).toContain("Left · #66CCFF · RGB 102, 204, 255 · FN 7");
  expect(readout.textContent).toContain("Right · #190D00 · RGB 25, 13, 0 · FN 0");
  snap.value = {
    ...snap.value,
    frame: { time_ms: 2100, fixtures: { f1: { r: 0, g: 0, b: 0 } } },
  };
  await nextTick();
  expect(readout.textContent).toContain("Left · #000000 · RGB 0, 0, 0 · FN 0");
  expect(readout.textContent).toContain("Right · 暂无预览");
  channelStrip.value = false;
  await nextTick();
  expect(document.querySelector(".channel-strip")).toBeNull();
});

it("protects referenced songs from deletion and cleans up group references on fixture delete", async () => {
  s.song = "s1";
  app = createApp(InspectorPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const delSong = document.querySelector<HTMLButtonElement>(".delete-btn")!;
  expect(delSong.disabled).toBe(true);

  s.p!.tracks[0].clips = [];
  await nextTick();
  expect(delSong.disabled).toBe(false);
  delSong.click();
  await nextTick();
  expect(s.p!.songs).toHaveLength(0);

  s.layout = true;
  s.fixtures = ["f1"];
  await nextTick();
  document.querySelector<HTMLButtonElement>(".inspector button.danger")!.click();
  await nextTick();
  expect(s.p!.fixtures.map((f) => f.id)).toEqual(["f2"]);
  expect(s.p!.groups.find((g) => g.id === "all")!.fixture_ids).toEqual(["f2"]);
  expect(s.p!.groups.find((g) => g.id === "g1")!.fixture_ids).toEqual([]);
});

it("renders fade ramps on clips and supports inline track renaming", async () => {
  app = createApp(TimelineView);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  expect(document.querySelector(".fade-in")).toBeTruthy();
  expect(document.querySelector(".fade-out")).toBeTruthy();

  const label = document.querySelector<HTMLElement>(".track > b span")!;
  label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await nextTick();
  const input = document.querySelector<HTMLInputElement>(".track-rename")!;
  input.value = "Lead Lights";
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await nextTick();
  expect(s.p!.tracks[0].name).toBe("Lead Lights");
});

it("moves selection from a timeline clip to a stage light before inserting at the playhead", async () => {
  s.clip = "c1";
  s.selectedClips = ["c1"];
  HTMLElement.prototype.setPointerCapture = vi.fn();
  app = createApp({
    render: () => h("div", [h(StagePreview), h(LibraryPane)]),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  const lamp = document.querySelector<HTMLElement>(".lamp")!;
  lamp.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
  await nextTick();
  expect(s.selectedClips).toEqual([]);
  expect(document.querySelector<HTMLSelectElement>(".insertion select")!.value).toBe("f1");
  document.querySelectorAll(".tile")[1].dispatchEvent(new MouseEvent("dblclick"));
  const clips = s.p!.tracks[0].clips;
  await vi.waitFor(() => expect(clips).toHaveLength(2));
  expect(clips[1]).toMatchObject({
    target: "f1",
    effect: { type: "breathe" },
    range: { base: "music", start_qbeat: 4, duration_qbeats: 8 },
  });
  expect(clips[0].target).toBe("all");
  lamp.parentElement!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  expect(insertionTarget.value?.id).toBe("all");
});

it("requires confirmation to group a custom selection, preserving chase order", async () => {
  s.fixtures = ["f2", "f1"];
  app = createApp(LibraryPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  await insertItem("solid", 0);
  expect(point).not.toHaveBeenCalled();
  expect(s.p!.groups).toHaveLength(2);
  document.querySelector<HTMLButtonElement>(".insertion label button")!.click();
  const group = s.p!.groups.at(-1)!;
  expect(group.fixture_ids).toEqual(["f2", "f1"]);
  await insertItem("chase", 0);
  expect(s.p!.tracks[0].clips.at(-1)?.target).toBe(group.id);
  chooseTarget("all");
  expect(s.fixtures).toEqual([]);
});

it("shows media timing and seeks to the first beat without inserting a clip", async () => {
  Object.assign(s.p!.songs[0], {
    start_ms: 3100,
    anchor_ms: 3370,
    tempo_nodes: [{ qbeat: 0, bpm: 170 }],
  });
  app = createApp(LibraryPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  expect(document.querySelector(".timing")?.textContent).toContain("固定 120 BPM");
  expect(durationHint(3370)).toContain("2.824");
  document.querySelector<HTMLButtonElement>(".timing button")!.click();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "control",
      expect.objectContaining({
        cmd: expect.objectContaining({ op: "seek", ms: 3370 }),
      }),
    ),
  );
  expect(s.p!.tracks[0].clips).toHaveLength(1);
  vi.mocked(point).mockResolvedValue(2000);
  await insertItem("solid", 2000);
  expect(s.p!.tracks[0].clips.at(-1)?.range).toEqual({
    base: "media",
    start_ms: 2000,
    duration_ms: 4000,
  });
});

it("previews and accepts library drops only, on the indicated lane and lighting group", async () => {
  s.zoom = 100;
  chooseTarget("g1");
  s.p!.tracks.push({ id: "second", name: "Second", muted: false, clips: [] });
  app = createApp({
    render: () => h("div", [h(LibraryPane), h(TimelineView)]),
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  function dispatch(node: Element, type: string, clientX = 222) {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
    node.dispatchEvent(e);
    return e;
  }
  const lane = document.querySelector('[data-lane="track:second"] > div')!;
  dispatch(lane, "drop");
  expect(point).not.toHaveBeenCalled();
  dispatch(document.querySelector(".preset-row")!, "pointerdown", 20);
  dispatch(lane, "pointermove");
  await nextTick();
  expect(lane.querySelector(".insert-guide")?.textContent).toContain("Front");
  dispatch(lane, "pointerup");
  await vi.waitFor(() => expect(s.p!.tracks[1].clips).toHaveLength(1));
  expect(point).toHaveBeenCalledWith(1000, "s1", s.snap);
  expect(s.p!.tracks[1].clips[0]).toMatchObject({
    target: "g1",
    effect: { type: "solid", color: "preset:blue" },
  });
  expect(lane.querySelector(".insert-guide")).toBeNull();
  expect(s.p!.tracks[0].clips).toHaveLength(1);
});

it("protects legacy tracks and ignores stale drops after switching projects", async () => {
  const old = s.p!;
  await insertItem("preset:missing", 1000);
  await insertItem("chase", 500, { ...old.tracks[0], legacy: [] });
  expect(point).not.toHaveBeenCalled();
  const pending = insertItem("chase", 500);
  s.p = { ...old, tracks: [] };
  await pending;
  expect(old.tracks[0].clips).toHaveLength(1);
  expect(s.p.tracks).toHaveLength(0);
});

it("offers bounce only when a two-light chase is synchronized and waits for an explicit click", async () => {
  s.clip = "c1";
  const c = s.p!.tracks[0].clips[0];
  c.effect = effect("chase");
  app = createApp(InspectorPane);
  app.mount(document.body.appendChild(document.createElement("div")));
  expect(c.effect).toMatchObject({ direction: "forward" });
  expect(document.querySelector(".chase-hint")).toBeTruthy();
  c.target = "f1";
  await nextTick();
  expect(document.querySelector(".chase-hint")).toBeNull();
  c.target = "all";
  await nextTick();
  document.querySelector<HTMLButtonElement>(".chase-hint button")!.click();
  await nextTick();
  expect(c.effect).toMatchObject({ direction: "bounce" });
  expect(document.querySelector(".chase-hint")).toBeNull();
});
