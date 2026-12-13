// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import { invoke } from "../src/api/studio";
import {
  state as s,
  snap,
  effect,
  openProject,
  applyAnalysis,
  edit,
  undo,
  save,
} from "../src/stores/studio";
import { insertAtPlayhead } from "../src/stores/insertion";
import { projectIssues, outputIssues, invalidClips } from "../src/stores/validation";
import { convertTimeBase, tempoMap } from "../src/stores/timeBase";
import TimelineView from "../src/components/TimelineView.vue";
import ErrorToast from "../src/components/ErrorToast.vue";
import ClipTimeBase from "../src/components/ClipTimeBase.vue";
import { timecode } from "../src/components/inspectorTime";
import type { Clip, SongRegion } from "../src/types/luma";
vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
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
const song: SongRegion = {
  id: "verse",
  name: "Intro",
  start_ms: 1470,
  end_ms: 20200,
  anchor_ms: 1485,
  meter: { numerator: 4, denominator: 4 },
  tempo_nodes: [{ qbeat: 0, bpm: 170 }],
};
function firstClip(): Clip {
  return {
    id: "intro",
    name: "Intro",
    target: "all",
    range: { base: "media", start_ms: 0, duration_ms: 4000 },
    source_offset: 0,
    fade_in_ms: 0,
    fade_out_ms: 0,
    dimmer_envelope: [],
    effect: effect("breathe"),
  };
}
let app: App | undefined;
const el = (q: string) => document.querySelector<HTMLElement>(q)!;
beforeEach(async () => {
  vi.resetAllMocks();
  Object.assign(s, { layout: false, dirty: false, media: "", zoom: 100 });
  snap.value = {
    ...snap.value,
    position: 0,
    playing: false,
    connected: false,
    issues: [],
    error: null,
  };
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "new_project")
      return {
        name: "Test",
        version: 2,
        songs: [],
        presets: [],
        fixtures: ["a", "b"].map((id, i) => ({ id, name: id, x: i, y: 0.5 })),
        groups: [
          { id: "left", name: "Left", fixture_ids: ["a"] },
          { id: "overlap", name: "Both", fixture_ids: ["a", "b"] },
        ],
        tracks: [
          { id: "main", name: "Main", clips: [firstClip()], muted: false },
          { id: "second", name: "Second", clips: [], muted: false },
        ],
      };
    if (cmd === "snapshot") return snap.value;
    if (cmd === "save_project") return args.path;
    if (cmd === "merge_analysis") return args.songs;
    if (cmd === "project_update") return [];
    if (cmd === "point") return args.ms;
    if (cmd === "timeline")
      return {
        duration: 30000,
        bands: [{ id: "intro", start: 0, end: 4000, rows: [] }],
        ticks: [],
      };
    if (cmd === "control" && args.cmd.op === "seek")
      snap.value = { ...snap.value, position: args.cmd.ms };
  });
  await openProject("new");
});
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});
function mount(a: App) {
  app = a;
  app.mount(document.body.appendChild(document.createElement("div")));
}

it("lands at the analysis downbeat outside songs, then adds an eight-beat clip", async () => {
  await applyAnalysis([song], false);
  expect(snap.value.position).toBe(1485);
  expect(s.song).toBe(song.id);
  vi.mocked(invoke).mockClear();
  await insertAtPlayhead("chase");
  expect(s.p!.tracks[0].clips.at(-1)!.range).toMatchObject({
    base: "music",
    song_id: "verse",
    duration_qbeats: 8,
  });
  expect(invoke).toHaveBeenCalledWith(
    "point",
    expect.objectContaining({ song: "verse", ms: 1485 }),
  );
});
it("rounds the 170 BPM duration and carries milliseconds consistently across minutes", () => {
  expect(timecode((8 * 60000) / 170)).toBe("00:02.824");
  expect(timecode(59999.9)).toBe("01:00.000");
});
it("retains the existing editing position within analyzed music", async () => {
  snap.value = { ...snap.value, position: 9300 };
  await applyAnalysis([song], false);
  expect(snap.value.position).toBe(9300);
});
it("switches a lead-in clip into beats and back with a single undo per action", async () => {
  await applyAnalysis([song], false);
  const c = s.p!.tracks[0].clips[0];
  mount(createApp(() => h(ClipTimeBase, { clip: c })));
  const selector = el(".time-base select") as HTMLSelectElement;
  selector.value = song.id;
  selector.dispatchEvent(new Event("change"));
  expect(c.range).toMatchObject({ base: "music", song_id: song.id });
  expect(c.range.base === "music" && c.range.start_qbeat).toBeCloseTo((-1485 * 170) / 60000);
  expect(s.past).toHaveLength(2);
  await undo();
  expect(s.p!.tracks[0].clips[0].range).toEqual(firstClip().range);
});
it("preserves wall times of trimmed keys across tempo changes, including pickups", () => {
  const tempo = {
    ...song,
    tempo_nodes: [
      { qbeat: -2, bpm: 80 },
      { qbeat: 1, bpm: 120 },
      { qbeat: 4, bpm: 180 },
    ],
  };
  const map = tempoMap(tempo)!;
  expect(map.ms(0)).toBe(1485);
  expect(map.ms(4)).toBe(3735);
  const c = firstClip();
  c.range = { base: "media", start_ms: 1600, duration_ms: 8000 };
  c.source_offset = 1200;
  c.dimmer_envelope = [500, 1600, 4200, 7300].map((time) => ({
    time,
    value: 0.5,
    interpolation: "linear",
  }));
  expect(convertTimeBase(c, tempo)).toBe(true);
  expect(c.source_offset).toBeCloseTo(1.6);
  expect(c.dimmer_envelope[2].time).toBeCloseTo(map.beat(4600) - map.beat(400));
  expect(convertTimeBase(c, tempo)).toBe(true);
  expect(c.range.start_ms).toBeCloseTo(1600);
  expect(c.range.duration_ms).toBeCloseTo(8000);
  expect(c.source_offset).toBeCloseTo(1200);
  expect(c.dimmer_envelope[3].time).toBeCloseTo(7300);
  c.locked = true;
  expect(convertTimeBase(c, tempo)).toBeUndefined();
});
it("uses disjoint alternate groups or color cycling instead of a broken default", () => {
  expect(effect("alternate")).toMatchObject({ group_a: "all", group_b: "" });
  s.p!.groups.push({ id: "right", name: "Right", fixture_ids: ["b"] });
  expect(effect("alternate")).toMatchObject({ group_a: "left", group_b: "right" });
  expect(effect("alternate", undefined, "a")).toMatchObject({ group_b: "" });
});
it("consolidates validation reports, highlights the affected clip, and retains separate output warnings", async () => {
  const message = "alternate group_a and group_b must be disjoint";
  s.issues = [{ path: "$.tracks[0].clips[0].effect", message }];
  snap.value = { ...snap.value, issues: [message, "Output warning"] };
  mount(createApp(TimelineView));
  await nextTick();
  expect(outputIssues.value).toEqual(["Output warning"]);
  expect(projectIssues.value[0].label).toContain("Intro · 交替效果");
  expect(invalidClips.value.has("intro")).toBe(true);
  expect(el('[data-clip="intro"]').classList.contains("invalid")).toBe(true);
  s.issues = [];
  await nextTick();
  expect(el(".clip.invalid")).toBeFalsy();
});
it("targets a clicked track for double-click insertion and reorders without changing the show on selection", async () => {
  mount(createApp(TimelineView));
  await nextTick();
  expect(el(".analyze-btn").getAttribute("disabled")).not.toBeNull();
  expect(el(".songJump").textContent).toContain("暂无歌曲");
  expect(el(".tools button[aria-pressed]").classList.contains("active")).toBe(false);
  const second = el('[data-lane="track:second"] .track-name');
  expect(second.textContent).toContain("L2 覆盖");
  second.click();
  expect(s.dirty).toBe(false);
  await insertAtPlayhead("solid");
  expect(s.p!.tracks[1].clips).toHaveLength(1);
  expect(s.p!.tracks[0].clips).toHaveLength(1);
  function drag(node: Element, name: string, y: number) {
    node.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, clientY: y }));
  }
  const main = el('[data-lane="track:main"] > div');
  drag(second, "pointerdown", 580);
  drag(main, "pointermove", 520);
  drag(main, "pointerup", 520);
  expect(s.p!.tracks.map((t) => t.id)).toEqual(["second", "main"]);
  await undo();
  expect(s.p!.tracks.map((t) => t.id)).toEqual(["main", "second"]);
});
it("keeps saved checkpoints separate from continuous field edits", async () => {
  s.p!.name = "A";
  await edit(true, "Name", "name");
  s.p!.name = "B";
  await edit(true, "Name", "name");
  expect(s.past).toHaveLength(1);
  await save(false, "C:/shows/test.luma");
  s.p!.name = "C";
  await edit(true, "Name", "name");
  expect(s.past).toHaveLength(2);
  await undo();
  expect(s.p!.name).toBe("B");
  expect(s.dirty).toBe(false);
});
it("dismisses a persistent runtime toast once and expires the next error without clearing backend state", async () => {
  vi.useFakeTimers();
  mount(createApp(ErrorToast));
  snap.value = { ...snap.value, error: "First" };
  await nextTick();
  el(".alert button[aria-label]").click();
  await nextTick();
  expect(el(".alert")).toBeFalsy();
  snap.value = { ...snap.value, position: 100 };
  await nextTick();
  expect(el(".alert")).toBeFalsy();
  s.error = "Next";
  await nextTick();
  expect(el(".alert").textContent).toContain("Next");
  await vi.advanceTimersByTimeAsync(8001);
  expect(el(".alert")).toBeFalsy();
  expect(snap.value.error).toBe("First");
});
