// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import WorkAreaControls from "../src/components/WorkAreaControls.vue";
import StagePreview from "../src/components/StagePreview.vue";
import { invoke } from "../src/api/studio";
import { audioOnly, videoMuted } from "../src/stores/monitor";
import {
  play,
  playheadMs,
  poll,
  send,
  snap,
  state,
  stop,
  syncMedia,
  video,
} from "../src/stores/studio";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
}));

let app: App;
const area = { in_ms: 1200, out_ms: 2800, enabled: true };
beforeEach(() => {
  vi.resetAllMocks();
  state.media = "";
  snap.value = {
    ...snap.value,
    position: 1200,
    playing: false,
    work_area: undefined,
    media_seek_ms: null,
  };
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "snapshot") return snap.value;
    if (cmd === "control" && args.cmd.op === "work_area") {
      snap.value = { ...snap.value, work_area: args.cmd.area };
    }
  });
  app = createApp(WorkAreaControls);
  app.mount(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  app.unmount();
  video.value = undefined;
  videoMuted.value = false;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it("marks in/out at the playhead, cues the in point on enable and clears the workspace", async () => {
  const [markIn, markOut, loop] = document.querySelectorAll("button");
  expect(loop.disabled).toBe(true);
  markIn.click();
  await vi.waitFor(() => expect(markOut.disabled).toBe(true));
  snap.value = { ...snap.value, position: 2800 };
  await nextTick();
  markOut.click();
  await vi.waitFor(() => expect(loop.disabled).toBe(false));
  loop.click();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("control", {
      cmd: { op: "seek", ms: 1200 },
    }),
  );
  expect(snap.value.work_area).toEqual(area);
  document.querySelector<HTMLButtonElement>('button[title="清除工作区"]')!.click();
  await nextTick();
  expect(snap.value.work_area).toEqual({
    in_ms: null,
    out_ms: null,
    enabled: false,
  });
  expect(state.dirty).toBe(false);
  expect(state.past).toHaveLength(0);
});

it("honors a Rust media seek request and resumes at file end, while stop stays at zero", async () => {
  const player = {
    currentTime: 2.8,
    seeking: false,
    paused: true,
    ended: true,
    readyState: 4,
    play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn(),
  };
  video.value = player as unknown as HTMLVideoElement;
  state.media = "demo.wav";
  snap.value = {
    ...snap.value,
    work_area: area,
    media_seek_ms: 1200,
    playing: true,
  };
  await syncMedia();
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "media", ms: 2800, running: true },
  });
  expect(player.currentTime).toBe(1.2);
  expect(player.play).toHaveBeenCalledOnce();
  player.ended = false;
  await stop(false);
  await poll();
  expect(player.currentTime).toBe(0);
  expect(player.play).toHaveBeenCalledOnce();
});

async function withMonitor() {
  app.unmount();
  state.media = "asset://localhost/show.mp4";
  state.p = {
    version: 2,
    name: "Loop",
    media: { path: "show.mp4", duration_ms: 6000 },
    tracks: [],
    songs: [],
    groups: [],
    fixtures: [],
    presets: [],
  };
  app = createApp(StagePreview);
  app.mount(document.body.appendChild(document.createElement("div")));
  const first = video.value!;
  expect(document.querySelectorAll("video")).toHaveLength(1);
  snap.value = { ...snap.value, work_area: area };
  await nextTick();
  const second = [...document.querySelectorAll("video")].find((el) => el !== first)!;
  for (const el of [first, second]) {
    let paused = true;
    Object.defineProperties(el, {
      readyState: { configurable: true, value: 4 },
      paused: { get: () => paused },
    });
    vi.spyOn(el, "play").mockImplementation(async () => {
      paused = false;
    });
    vi.spyOn(el, "pause").mockImplementation(() => {
      paused = true;
    });
    el.dispatchEvent(new Event("loadedmetadata"));
  }
  await nextTick();
  return { first, second };
}

it("hands off at the media boundary without waiting for a poll or pausing the clock", async () => {
  const { first, second } = await withMonitor();
  expect(second.currentTime).toBe(1.2);
  expect(audioOnly.value).toBe(true);
  let frame!: FrameRequestCallback;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    frame = cb;
    return 1;
  });
  await play();
  expect(first.currentTime).toBe(1.2);
  snap.value = { ...snap.value, playing: true };
  await nextTick();
  vi.mocked(invoke).mockClear();
  first.currentTime = 2.799;
  frame(0);
  expect(video.value).toBe(first);
  first.currentTime = 2.8;
  frame(1);
  await nextTick();
  expect(first.paused).toBe(true);
  expect(first.currentTime).toBe(1.2);
  expect(video.value).toBe(second);
  expect(second.play).toHaveBeenCalledOnce();
  expect(second.muted).toBe(false);
  expect(first.muted).toBe(true);
  expect(audioOnly.value).toBe(true);
  expect(playheadMs.value).toBe(1200);
  for (const event of ["waiting", "seeking", "seeked", "timeupdate", "ended"])
    first.dispatchEvent(new Event(event));
  expect(invoke).not.toHaveBeenCalled();
  second.dispatchEvent(new Event("playing"));
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "media", ms: 1200, running: true },
  });
  await nextTick();
  second.currentTime = 1.32;
  snap.value = { ...snap.value, media_seek_ms: 1200 };
  await poll();
  expect(second.currentTime).toBe(1.32);
  expect(second.play).toHaveBeenCalledOnce();
  await send("work_area", { area: { ...area, enabled: false } });
  await nextTick();
  expect([...document.querySelectorAll("video")]).toEqual([second]);
  expect(second.paused).toBe(false);
});

it("preserves mute through consecutive loops, including the file end, and re-cues a moved in point", async () => {
  videoMuted.value = true;
  const { first, second } = await withMonitor();
  first.currentTime = 1.2;
  await play();
  snap.value = {
    ...snap.value,
    playing: true,
    work_area: { ...area, out_ms: 6000 },
  };
  await nextTick();
  Object.defineProperty(first, "ended", { configurable: true, value: true });
  first.currentTime = 6;
  first.pause();
  first.dispatchEvent(new Event("ended"));
  await nextTick();
  expect(video.value).toBe(second);
  expect(second.muted).toBe(true);
  Object.defineProperty(first, "ended", { value: false });
  await send("work_area", { area: { ...area, in_ms: 0 } });
  expect(first.currentTime).toBe(0);
  second.currentTime = 2.8;
  second.dispatchEvent(new Event("timeupdate"));
  await nextTick();
  expect(video.value).toBe(first);
  expect(first.muted).toBe(true);
  expect(second.paused).toBe(true);
  await stop(false);
  second.dispatchEvent(new Event("ended"));
  expect(first.paused).toBe(true);
});

it("falls back to seeking if the next decoder is not ready and respects paused scrubbing", async () => {
  const { first, second } = await withMonitor();
  Object.defineProperty(second, "readyState", { value: 1 });
  await play();
  first.currentTime = 2.8;
  first.dispatchEvent(new Event("timeupdate"));
  expect(first.currentTime).toBe(1.2);
  expect(second.play).not.toHaveBeenCalled();
  first.pause();
  Object.defineProperty(first, "ended", { value: true });
  first.currentTime = 6;
  first.dispatchEvent(new Event("seeked"));
  expect(first.currentTime).toBe(6);
  expect(first.paused).toBe(true);
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "media", ms: 6000, running: false },
  });
});

it("does not restore the previous range when its snapshot arrives after a range edit", async () => {
  const old = { ...snap.value, work_area: area, media_seek_ms: area.in_ms };
  let resolve!: () => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = () => done(old);
      }),
  );
  const pending = poll();
  const next = { ...area, in_ms: 3500, out_ms: 5000 };
  await send("work_area", { area: next });
  resolve();
  await pending;
  expect(snap.value.work_area).toEqual(next);
  expect(snap.value.media_seek_ms).toBeNull();
});
