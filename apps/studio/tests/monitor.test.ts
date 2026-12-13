// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import StagePreview from "../src/components/StagePreview.vue";
import TopBar from "../src/components/TopBar.vue";
import { hardware } from "../src/stores/hardware";
import { activeMonitor, audioOnly, channelStrip } from "../src/stores/monitor";
import { snap, state as s, video } from "../src/stores/studio";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));

let app: App;
beforeEach(() => {
  s.media = "asset://localhost/song.mp4";
  s.monitor = "并排";
  s.layout = false;
  s.dirty = false;
  s.fixtures = [];
  s.selectedClips = [];
  s.clip = "";
  s.p = {
    version: 2,
    name: "Monitor",
    media: { path: "song.mp4", duration_ms: 286023 },
    songs: [],
    presets: [],
    groups: [],
    fixtures: [
      { id: "left", name: "Left", x: 0.2, y: 0.5, legacy_channel: 0 },
      { id: "right", name: "Right", x: 0.8, y: 0.5, legacy_channel: 1 },
    ],
    tracks: [],
  };
  hardware.offset_ms = 0;
  app = createApp(StagePreview);
  app.mount(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("uses engine blink state over underlying legacy rows while keeping the transmitted color", async () => {
  const original = snap.value;
  try {
    s.p!.tracks.push({
      name: "Hardware",
      id: "fn",
      muted: false,
      legacy: [
        {
          time_ms: 0,
          channels: [
            [3, 0, 1, 2],
            [3, 1, 2, 3],
          ],
        },
      ],
      clips: [
        {
          id: "a",
          name: "A",
          target: "all",
          range: { base: "media", start_ms: 80, duration_ms: 640 },
          effect: { type: "legacy_blink", color: "#FF0000", mode: 3 },
          source_offset: 0,
          fade_in_ms: 0,
          fade_out_ms: 0,
          dimmer_envelope: [],
          locked: false,
        },
      ],
    });
    snap.value = {
      ...original,
      position: 80,
      sample_ms: 80,
      frame: {
        time_ms: 80,
        fixtures: {
          left: { r: 255, g: 0, b: 0 },
          right: { r: 255, g: 0, b: 0 },
        },
        legacy_functions: { left: 3, right: 3 },
        legacy_blink_dark: { left: false, right: true },
      },
    };
    await nextTick();
    const button = document.querySelector<HTMLButtonElement>(".simulate-blink")!;
    const [left, right] = document.querySelectorAll<HTMLElement>(".lamp");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(left.style.color).toBe("rgb(255, 0, 0)");
    expect(right.style.color).toBe("rgb(0, 0, 0)");
    expect(right.title).toContain("#FF0000");
    s.p!.tracks[0].legacy = undefined;
    s.p!.tracks[0].clips[0].effect = { type: "solid", color: "#FF0000", dimmer: 1 };
    await nextTick();
    expect(document.querySelector(".simulate-blink")).toBeNull();
    s.live.clip_overrides.a = { type: "legacy_blink", color: "#FF0000", mode: 3 };
    await nextTick();
    expect(right.style.color).toBe("rgb(0, 0, 0)");
    document.querySelector<HTMLButtonElement>(".simulate-blink")!.click();
    await nextTick();
    expect(right.style.color).toBe("rgb(255, 0, 0)");
    expect(snap.value.frame.legacy_functions!.right).toBe(3);
    expect(s.dirty).toBe(false);
  } finally {
    delete s.live.clip_overrides.a;
    snap.value = original;
  }
});

it("previews legacy blink at the offset sample time without changing commands or native overlays", async () => {
  const original = snap.value;
  try {
    expect(document.querySelector(".simulate-blink")).toBeNull();
    s.p!.tracks.push({
      name: "FN",
      id: "fn",
      muted: false,
      clips: [],
      legacy: [
        {
          time_ms: 0.75,
          channels: [
            [11, 15, 0, 0],
            [3, 0, 15, 0],
          ],
        },
      ],
    });
    const frame = {
      time_ms: 81,
      fixtures: { left: { r: 255, g: 0, b: 0 }, right: { r: 0, g: 255, b: 0 } },
      legacy_functions: { left: 11 },
    };
    snap.value = { ...original, position: 0, sample_ms: 80.749, frame };
    await nextTick();
    const button = document.querySelector<HTMLButtonElement>(".simulate-blink")!;
    const [left, right] = document.querySelectorAll<HTMLElement>(".lamp");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(left.title).toContain("FN 11 → 3 · 快闪 80/80 ms");
    button.click();
    await nextTick();
    expect(left.style.color).toBe("rgb(255, 0, 0)");
    snap.value = { ...snap.value, sample_ms: 80.75 };
    await nextTick();
    expect(left.style.color).toBe("rgb(0, 0, 0)");
    expect(right.style.color).toBe("rgb(0, 255, 0)");
    expect(left.title).toContain("#FF0000");
    expect(frame.legacy_functions.left).toBe(11);
    expect(s.dirty).toBe(false);
    s.p!.tracks[0].muted = true;
    await nextTick();
    expect(document.querySelector(".simulate-blink")).toBeNull();
    expect(left.style.color).toBe("rgb(255, 0, 0)");
  } finally {
    snap.value = original;
  }
});

it("uses the stage for audio-only MP4 and restores the previous monitor when replacing media", async () => {
  const [stage, reference] = document.querySelectorAll<HTMLElement>(".screens .stage");
  const tabs = document.querySelectorAll<HTMLButtonElement>(".monitor-bar .tabs button");
  const player = video.value!;
  expect(audioOnly.value).toBe(false);
  player.dispatchEvent(new Event("loadedmetadata"));
  await nextTick();
  expect(audioOnly.value).toBe(true);
  expect(activeMonitor.value).toBe("舞台");
  expect(stage.querySelector(".corner")).toBeNull();
  expect(tabs[0].parentElement!.title).toContain("仅音频 · 04:46 · song.mp4");
  expect(reference.style.display).toBe("none");
  expect([...tabs].map((b) => b.disabled)).toEqual([false, true, true]);
  tabs[0].click();
  expect(s.monitor).toBe("并排");
  expect(s.dirty).toBe(false);

  s.media = "asset://localhost/movie.mp4";
  player.dispatchEvent(new Event("loadedmetadata")); // previous source, before the DOM updates
  await nextTick();
  expect(audioOnly.value).toBe(false);
  Object.defineProperty(player, "videoWidth", { value: 1280 });
  Object.defineProperty(player, "videoHeight", { value: 720 });
  player.dispatchEvent(new Event("loadedmetadata"));
  await nextTick();
  expect(activeMonitor.value).toBe("并排");
  expect(reference.style.display).not.toBe("none");
  expect(tabs[2].disabled).toBe(false);
  expect(tabs[0].parentElement!.title).toBe("");
});

it("keeps the media element active, handles late video dimensions and restores import on unlink", async () => {
  const player = video.value!;
  s.monitor = "视频";
  player.dispatchEvent(new Event("loadedmetadata"));
  await nextTick();
  expect(activeMonitor.value).toBe("舞台");
  expect(video.value).toBe(player);
  Object.defineProperty(player, "videoWidth", { value: 1920 });
  Object.defineProperty(player, "videoHeight", { value: 1080 });
  Object.defineProperty(player, "readyState", { value: 2 });
  player.dispatchEvent(new Event("resize"));
  await nextTick();
  expect(activeMonitor.value).toBe("视频");
  s.media = "";
  await nextTick();
  expect(document.querySelector(".screens button")?.textContent).toContain("导入音视频");
});

it("disables unavailable views in the Monitor submenu and keeps the stage checked", async () => {
  const bar = createApp(TopBar);
  bar.mount(document.body.appendChild(document.createElement("div")));
  try {
    video.value!.dispatchEvent(new Event("loadedmetadata"));
    const menu = (label: string) =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === label,
      );
    menu("视图")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(menu("监视器")).toBeTruthy());
    menu("监视器")!.click();
    await vi.waitFor(() => expect(menu("视频")).toBeTruthy());
    expect(menu("舞台")!.querySelector("svg")).toBeTruthy();
    expect(menu("并排")!.hasAttribute("data-disabled")).toBe(true);
    expect(menu("视频")!.hasAttribute("data-disabled")).toBe(true);
  } finally {
    bar.unmount();
  }
});

it("moves preview switches into View without cluttering the stage or modifying the project", async () => {
  const bar = createApp(TopBar);
  bar.mount(document.body.appendChild(document.createElement("div")));
  try {
    expect(document.querySelector(".monitor-bar select, .monitor-bar .compact-btn")).toBeNull();
    expect(document.querySelector(".screens .stage:first-child .corner")).toBeNull();
    expect(document.querySelectorAll(".monitor-bar button")).toHaveLength(3);
    const item = (label: string) =>
      [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]'),
      ].find((el) => el.textContent?.trim() === label);
    item("视图")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(item("监视器")).toBeTruthy());
    item("监视器")!.click();
    await vi.waitFor(() => expect(item("通道预览")).toBeTruthy());
    expect(document.querySelector(".channel-strip")).toBeNull();
    expect(document.querySelectorAll(".lamp em")).toHaveLength(2);
    expect(video.value!.muted).toBe(false);
    item("通道预览")!.click();
    await nextTick();
    expect(document.querySelectorAll(".channel-strip button")).toHaveLength(10);
    item("灯具名称")!.click();
    await nextTick();
    expect(document.querySelector(".lamp em")).toBeNull();
    item("静音参考音频")!.click();
    await nextTick();
    expect(video.value!.muted).toBe(true);
    for (const name of ["通道预览", "灯具名称", "静音参考音频"]) {
      item(name)!.click();
      await nextTick();
    }
    expect(document.querySelector(".channel-strip")).toBeNull();
    expect(document.querySelectorAll(".lamp em")).toHaveLength(2);
    expect(video.value!.muted).toBe(false);
    expect(s.dirty).toBe(false);
  } finally {
    bar.unmount();
  }
});

it("shows the actual lamp color and keeps offset diagnostics out of the monitor", async () => {
  hardware.offset_ms = 244;
  snap.value = {
    ...snap.value,
    position: 246718,
    frame: { time_ms: 246962, fixtures: { left: { r: 241, g: 217, b: 178 } } },
  };
  channelStrip.value = true;
  await nextTick();
  expect(document.querySelector(".corner .sample-time")).toBeNull();
  document.querySelector<HTMLButtonElement>(".channel-strip button")!.click();
  await nextTick();
  const readout = document.querySelector(".channel-readout")!;
  expect(document.body.textContent).not.toMatch(/灯光取样|补偿|04:06\.962|\+244 ms/);
  expect(readout.textContent).toContain("#F1D9B2");
  expect(hardware.offset_ms).toBe(244);

  hardware.offset_ms = -120;
  snap.value = {
    ...snap.value,
    position: 50,
    frame: { time_ms: 0, fixtures: {} },
  };
  await nextTick();
  expect(readout.textContent).toContain("暂无预览");
  expect(document.body.textContent).not.toMatch(/灯光取样|补偿|-120 ms/);
  expect(hardware.offset_ms).toBe(-120);
  expect(s.dirty).toBe(false);
});

it("starts a fresh fixture selection in arrange mode and clears it on an empty click", async () => {
  const stage = document.querySelector<HTMLElement>(".screens .stage")!;
  stage.setPointerCapture = vi.fn();
  const [first, second] = stage.querySelectorAll<HTMLElement>(".lamp");
  s.clip = "previous";
  s.selectedClips = ["previous"];
  first.dispatchEvent(new MouseEvent("pointerdown", { button: 2 }));
  expect(s.selectedClips).toEqual(["previous"]);
  first.dispatchEvent(new MouseEvent("pointerdown"));
  expect(s.clip).toBe("");
  expect(s.selectedClips).toEqual([]);
  expect(s.fixtures).toEqual(["left"]);
  second.dispatchEvent(new MouseEvent("pointerdown", { shiftKey: true }));
  expect(s.fixtures).toEqual(["left", "right"]);
  stage.dispatchEvent(new MouseEvent("pointerdown"));
  expect(s.fixtures).toEqual([]);
  s.layout = true;
  s.clip = "keep";
  s.fixtures = ["left"];
  stage.dispatchEvent(new MouseEvent("pointerdown"));
  expect(s.clip).toBe("keep");
  expect(s.fixtures).toEqual(["left"]);
});
