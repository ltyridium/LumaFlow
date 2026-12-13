// @vitest-environment jsdom
import { afterAll, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive } from "vue";
import { WavePeaks } from "../src/components/audioCanvas";
import WaveformLanes from "../src/components/WaveformLanes.vue";
import { audio } from "../src/stores/studio";
import { timelineLanes } from "../src/stores/preferences";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
afterAll(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("preserves exact peak positions for partial blocks, ties and streamed updates", () => {
  const samples = Uint8Array.from({ length: 2119 }, (_, i) => (i * 47) % 251);
  const wave = new WavePeaks(samples);
  function checkRanges() {
    for (const chunk of [1, 7, 31, 32, 33, 127, 1000, 2119]) {
      for (let start = 0; start < samples.length; start += chunk) {
        const end = Math.min(samples.length, start + chunk);
        let expected = start;
        for (let i = start + 1; i < end; i++) if (samples[i] > samples[expected]) expected = i;
        expect(wave.peak(start, end)).toBe(expected);
      }
    }
  }
  checkRanges();
  wave.set(new Uint8Array([255, 255]), 63);
  expect(wave.peak(0, samples.length)).toBe(63);
  wave.set(new Uint8Array([0]), 63);
  expect(wave.peak(0, samples.length)).toBe(64);
  checkRanges();
});

function mountWave() {
  let resizeWave!: (height: number) => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(el: Element) {
        if (el instanceof HTMLCanvasElement)
          resizeWave = (height) =>
            this.callback(
              [{ target: el, contentRect: { height } } as ResizeObserverEntry],
              this as ResizeObserver,
            );
      }
      disconnect() {}
      unobserve() {}
    },
  );
  const ctx = {
    reset: vi.fn(),
    scale() {},
    rect: vi.fn(),
    clip: vi.fn(),
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    closePath() {},
    fill: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as any);
  const measure = vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(60);
  measure.mockClear();
  localStorage.setItem("lumaflow.studio.audioLanes.v2", JSON.stringify({ mode: "full" }));
  timelineLanes.spectrum = false;
  audio.value = {
    report: { duration_ms: 10800000, songs: [], gaps: [], confidence: {} },
    waveform: { full: new Array(1080000).fill(100) },
  };
  const view = reactive({
    left: 0,
    width: 900,
    scale: 0.2,
    layerStyle: undefined as { transform: string } | undefined,
  });
  const app = createApp(() => h(WaveformLanes, { ...view }));
  const host = document.body.appendChild(document.createElement("div"));
  app.mount(host);
  function unmount() {
    app.unmount();
    host.remove();
    audio.value = undefined;
    timelineLanes.spectrum = true;
    vi.restoreAllMocks();
  }
  return { view, host, ctx, measure, resizeWave: (height: number) => resizeWave(height), unmount };
}

it("reuses a bounded waveform canvas for small pans and redraws after a jump or zoom", async () => {
  const { view, host, ctx, unmount } = mountWave();
  try {
    await nextTick();
    const canvas = host.querySelector("canvas")!;
    expect(ctx.fill).toHaveBeenCalledOnce();
    for (let i = 1; i <= 240; i++) {
      view.left = i;
      await nextTick();
    }
    expect(ctx.fill).toHaveBeenCalledOnce();
    view.left = 800;
    await nextTick();
    expect(ctx.fill).toHaveBeenCalledTimes(2);
    expect(parseFloat(canvas.style.left)).toBeLessThanOrEqual(view.left);
    expect(parseFloat(canvas.style.left) + parseFloat(canvas.style.width)).toBeGreaterThanOrEqual(
      view.left + view.width,
    );
    expect(parseFloat(canvas.style.width)).toBeLessThanOrEqual(2 * view.width);
    view.left -= 100;
    await nextTick();
    expect(ctx.fill).toHaveBeenCalledTimes(2);
    view.scale = 0.3;
    await nextTick();
    expect(ctx.fill).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
  }
});

it("keeps the painted samples anchored during a zoom and repaints only on a miss or settle", async () => {
  const { view, host, ctx, unmount } = mountWave();
  try {
    await nextTick();
    view.left = 800;
    await nextTick();
    const canvas = host.querySelector("canvas")!;
    const initial = canvas.style.cssText;
    const anchor = 675;
    const sample = view.left + anchor;
    for (const stretch of [1.1, 1.25, 1.5625, 1.25, 0.9, 0.8]) {
      view.layerStyle = { transform: `scaleX(${stretch})` };
      view.width = 900 / stretch;
      view.left = sample - anchor / stretch;
      await nextTick();
      expect(canvas.style.cssText).toBe(initial);
      expect(ctx.fill).toHaveBeenCalledTimes(2);
    }
    view.left = 100;
    await nextTick();
    expect(ctx.fill).toHaveBeenCalledTimes(3);
    expect(parseFloat(canvas.style.left)).toBeLessThanOrEqual(view.left);
    expect(parseFloat(canvas.style.left) + parseFloat(canvas.style.width)).toBeGreaterThanOrEqual(
      view.left + view.width,
    );
    view.scale *= 0.8;
    view.width = 900;
    view.left *= 0.8;
    view.layerStyle = undefined;
    await nextTick();
    expect(ctx.fill).toHaveBeenCalledTimes(4);
  } finally {
    unmount();
  }
});

it("keeps fast pans bounded and restores detailed peaks at the final offset", async () => {
  vi.useFakeTimers();
  const { view, host, unmount } = mountWave();
  try {
    view.width = 2000;
    view.scale = 55;
    await nextTick();
    const canvas = host.querySelector("canvas")!;
    for (const left of [5000, 14000, 13500]) {
      view.left = left;
      await nextTick();
      expect(canvas.width).toBe(1280);
      await vi.advanceTimersByTimeAsync(60);
    }
    const start = parseFloat(canvas.style.left);
    expect(start).toBeLessThanOrEqual(view.left);
    expect(start + parseFloat(canvas.style.width)).toBeGreaterThanOrEqual(view.left + view.width);
    await vi.advanceTimersByTimeAsync(70);
    expect(canvas.width).toBe(parseFloat(canvas.style.width));
    // The preview can still cover the last 500px move. The final bitmap
    // recenters its padding on the actual destination.
    expect(parseFloat(canvas.style.left)).toBe(view.left - 512);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("limits preview samples and restores full resolution even when the final scale matches", async () => {
  const { view, host, unmount } = mountWave();
  try {
    await nextTick();
    view.layerStyle = { transform: "scaleX(1)" };
    view.width = 2400;
    view.scale = 0.5;
    await nextTick();
    const canvas = host.querySelector("canvas")!;
    const width = parseFloat(canvas.style.width);
    expect(width).toBeGreaterThanOrEqual(2400);
    expect(canvas.width).toBe(1280);
    view.layerStyle = undefined;
    await nextTick();
    expect(canvas.width).toBe(width);
  } finally {
    unmount();
  }
});

it("reuses the backing store and observed lane height on same-size canvas updates", async () => {
  const { view, host, ctx, measure, resizeWave, unmount } = mountWave();
  try {
    await nextTick();
    const canvas = host.querySelector("canvas")!;
    const write = vi.spyOn(canvas, "width", "set");
    resizeWave(60);
    view.left = 800;
    view.scale = 0.3;
    await nextTick();
    view.scale = 0.4;
    await nextTick();
    expect(ctx.reset).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    resizeWave(80);
    expect(canvas.height).toBe(80);
    expect(ctx.fill).toHaveBeenCalledTimes(4);
    expect(measure).toHaveBeenCalledOnce();
  } finally {
    unmount();
  }
});

it("resets the media-end clip when the next zoom fills the same bitmap", async () => {
  const { view, ctx, unmount } = mountWave();
  try {
    await nextTick();
    view.scale = 0.08;
    await nextTick();
    expect(ctx.rect).toHaveBeenCalledWith(0, 0, 864, 60);
    expect(ctx.clip).toHaveBeenCalledOnce();
    view.scale = 1 / 12;
    await nextTick();
    expect(ctx.reset).toHaveBeenCalledOnce();
    expect(ctx.clip).toHaveBeenCalledOnce();
    expect(ctx.fill).toHaveBeenCalledTimes(3);
  } finally {
    unmount();
  }
});

it("hides the spectrum lane from its right-click context menu", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  timelineLanes.wave = true;
  timelineLanes.spectrum = true;
  const app = createApp(() => h(WaveformLanes, { left: 0, width: 900, scale: 10 }));
  const host = document.body.appendChild(document.createElement("div"));
  app.mount(host);
  try {
    await nextTick();
    const waveLane = host.querySelector<HTMLElement>('[data-lane="wave"]')!;
    waveLane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await nextTick();
    await vi.waitFor(() => expect(document.querySelector(".audio-menu")).not.toBeNull());
    expect(document.querySelector(".audio-menu")?.textContent).not.toContain("关闭频谱显示");

    // Close menu via Escape then open on spectrum lane
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();

    const spectrumLane = host.querySelector<HTMLElement>('[data-lane="spectrum"]')!;
    spectrumLane.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await nextTick();
    const hideItem = await vi.waitFor(() => {
      const item = Array.from(
        document.querySelectorAll<HTMLElement>('.audio-menu [role="menuitem"]'),
      ).find((el) => el.textContent?.includes("关闭频谱显示"));
      expect(item).toBeTruthy();
      return item!;
    });
    hideItem.click();
    await nextTick();
    expect(timelineLanes.spectrum).toBe(false);
    expect(host.querySelector('[data-lane="spectrum"]')).toBeNull();
  } finally {
    app.unmount();
    host.remove();
    timelineLanes.wave = true;
    timelineLanes.spectrum = true;
  }
});
