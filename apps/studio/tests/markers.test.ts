// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import MarkerInspector from "../src/components/MarkerInspector.vue";
import { point } from "../src/api/studio";
import { edit, line, seek, playheadMs } from "../src/stores/studio";
import type { SongRegion } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({
  point: vi.fn(),
  uid: () => "new",
  time: (ms: number) => String(ms),
}));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/studio", async () => {
  const { ref } = await import("vue");
  return {
    playheadMs: ref(0),
    line: ref({}),
    state: { snap: 0.5 },
    edit: vi.fn(),
    seek: vi.fn(),
    fail: vi.fn(),
  };
});

let app: App;
let song: SongRegion;
const formInput = () => document.querySelector<HTMLInputElement>("form input")!;
const add = () => document.querySelector<HTMLButtonElement>("form button")!;

beforeEach(() => {
  vi.resetAllMocks();
  playheadMs.value = 2222;
  line.value.markers = [];
  song = reactive({
    id: "song",
    name: "Live",
    start_ms: 1000,
    end_ms: 20000,
    anchor_ms: 1500,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [{ qbeat: 0, bpm: 120 }],
  });
  app = createApp(MarkerInspector, { song });
  app.mount(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("adds a custom marker at the Rust snap point and lets the user rename and remove it", async () => {
  expect(Array.from(document.querySelectorAll("option"), (o) => o.value)).toContain("副歌");
  vi.mocked(point).mockResolvedValue(1.5);
  formInput().value = "灯墙亮起";
  formInput().dispatchEvent(new Event("input"));
  add().click();
  await vi.waitFor(() => expect(song.markers).toHaveLength(1));
  expect(point).toHaveBeenCalledWith(2222, "song", 0.5);
  expect(song.markers![0]).toEqual({ id: "new", name: "灯墙亮起", qbeat: 1.5 });
  const name = document.querySelector<HTMLInputElement>("div.section-row input")!;
  name.value = "副歌";
  name.dispatchEvent(new Event("change"));
  expect(song.markers![0].name).toBe("副歌");
  document.querySelector<HTMLButtonElement>("[title='删除段落标记']")!.click();
  expect(song.markers).toHaveLength(0);
  expect(edit).toHaveBeenCalledTimes(3);
});

it("jumps to the Rust media time for the selected song and rejects duplicate beats", async () => {
  const marker = { id: "m", name: "副歌", qbeat: 4 };
  song.markers = [marker];
  line.value.markers = [
    { ...marker, song_id: "other", start_ms: 99, end_ms: 999 },
    { ...marker, song_id: "song", start_ms: 3500, end_ms: 20000 },
  ];
  await nextTick();
  document.querySelector<HTMLButtonElement>("[title='跳到段落']")!.click();
  expect(seek).toHaveBeenCalledWith(3500);
  vi.mocked(point).mockResolvedValue(4);
  add().click();
  await nextTick();
  expect(song.markers).toHaveLength(1);
  expect(edit).not.toHaveBeenCalled();
  playheadMs.value = song.end_ms;
  await nextTick();
  expect(add().disabled).toBe(true);
});
