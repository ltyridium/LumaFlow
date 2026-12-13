// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import SongInspector from "../src/components/SongInspector.vue";
import { point } from "../src/api/studio";
import { edit, editTiming, playheadMs, state } from "../src/stores/studio";
import type { Project, SongRegion } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({ point: vi.fn() }));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/studio", async () => ({
  playheadMs: (await import("vue")).ref(0),
  state: { snap: 0.5 },
  edit: vi.fn(),
  editTiming: vi.fn(),
  fail: vi.fn(),
}));

let app: App;
let song: SongRegion;
const buttons = () => document.querySelectorAll("button");
const addButton = () => Array.from(buttons()).at(-1)!;

beforeEach(() => {
  vi.resetAllMocks();
  playheadMs.value = 2250.5;
  song = reactive({
    id: "song",
    name: "Test",
    start_ms: 1000,
    end_ms: 20000,
    anchor_ms: 1500,
    meter: { numerator: 6, denominator: 8 },
    tempo_nodes: [
      { qbeat: 0, bpm: 112.5 },
      { qbeat: 8, bpm: 144 },
    ],
  });
  app = createApp(SongInspector, { song });
  app.mount(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  state.p = null;
  app.unmount();
  document.body.replaceChildren();
});

it("updates the overlaps of clips timed to this song when changing BPM", () => {
  state.p = {
    tracks: [
      {
        clips: [
          { id: "beat", range: { base: "music", song_id: "song" } },
          { id: "other", range: { base: "music", song_id: "other" } },
          { id: "media", range: { base: "media" } },
        ],
      },
    ],
  } as Project;
  const input = document.querySelectorAll("input")[1];
  input.value = "120";
  input.dispatchEvent(new Event("change"));
  expect(editTiming).toHaveBeenCalledWith(["beat"], expect.any(String), "song:bpm:0");
  expect(edit).not.toHaveBeenCalled();
});

it("anchors beat zero to the precise playhead inside the selected song", async () => {
  buttons()[0].click();
  expect(song.anchor_ms).toBe(2250.5);
  expect(song.start_ms).toBe(1000);
  expect(edit).toHaveBeenCalledOnce();
  await nextTick();
  expect(addButton().disabled).toBe(true);
  playheadMs.value = song.end_ms;
  await nextTick();
  expect(buttons()[0].disabled).toBe(true);
});

it("inserts at the Rust grid point, edits the BPM and preserves the first node", async () => {
  vi.mocked(point).mockResolvedValue(1.5);
  addButton().click();
  await vi.waitFor(() => expect(song.tempo_nodes.length).toBe(3));
  expect(point).toHaveBeenCalledWith(2250.5, "song", 0.5);
  expect(song.tempo_nodes[1]).toEqual({ qbeat: 1.5, bpm: 112.5 });
  const input = document.querySelectorAll("input")[2];
  input.value = "123.25";
  input.dispatchEvent(new Event("change"));
  expect(song.tempo_nodes[1].bpm).toBe(123.25);
  expect(buttons()[1].disabled).toBe(true);
  buttons()[2].click();
  expect(song.tempo_nodes.map((node) => node.qbeat)).toEqual([0, 8]);
  expect(edit).toHaveBeenCalledTimes(3);
});

it("keeps existing nodes when snapping to a duplicate or clearing a BPM", async () => {
  vi.mocked(point).mockResolvedValue(8);
  addButton().click();
  await nextTick();
  const input = document.querySelectorAll("input")[1];
  input.value = "";
  input.dispatchEvent(new Event("change"));
  expect(input.value).toBe("112.5");
  expect(song.tempo_nodes.length).toBe(2);
  expect(edit).not.toHaveBeenCalled();
});
