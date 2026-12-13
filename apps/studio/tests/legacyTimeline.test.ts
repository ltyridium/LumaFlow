// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive } from "vue";
import LegacyBand from "../src/components/LegacyBand.vue";
import { drawLegacy, legacyIndexAt } from "../src/components/legacyTimeline";

vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));

function frame(time_ms: number, channel: number[]) {
  return { time_ms, channels: Array.from({ length: 10 }, () => [...channel]) };
}
function image(width: number) {
  return { width, data: new Uint8ClampedArray(width * 10 * 4) };
}
function pixel(img: ReturnType<typeof image>, x: number, ch = 0) {
  const offset = (ch * img.width + x) * 4;
  return Array.from(img.data.slice(offset, offset + 4));
}

const pink = [0, 15, 4, 9];
const white = [3, 15, 15, 15];
const events = [
  frame(0, [0, 0, 0, 0]),
  frame(4290413.0497503625, pink),
  frame(4291128.346419036, white),
  frame(4291853.26299228, pink),
];

it("uses absolute, fractional milliseconds with a last-row-wins hold", () => {
  const frames = [frame(5.25, pink), frame(5.25, white), frame(7.75001, pink)];
  expect(legacyIndexAt([], 0)).toBe(-1);
  expect(legacyIndexAt(frames, 5.24999)).toBe(-1);
  expect(legacyIndexAt(frames, 5.25)).toBe(1);
  expect(legacyIndexAt(frames, 7.75)).toBe(1);
  expect(legacyIndexAt(frames, 7.75001)).toBe(2);
  const img = image(9);
  drawLegacy(frames, img, 4.5, 0.5);
  expect(pixel(img, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(img, 1)).toEqual([255, 255, 255, 255]);
  expect(pixel(img, 6)).toEqual([255, 255, 255, 255]);
  expect(pixel(img, 7)).toEqual([255, 68, 153, 255]);
});

it("keeps ten separate RGB444 rows, ignores FN for color and holds a single frame", () => {
  const single = frame(0, pink);
  single.channels = single.channels.map((_, i) => [255, i, 15 - i, 6]);
  const img = image(3);
  drawLegacy([single], img, 8_000_000, 2000);
  for (let ch = 0; ch < 10; ch++) {
    expect(pixel(img, 2, ch)).toEqual([ch * 17, (15 - ch) * 17, 102, 255]);
  }
});

it("retains the 725 ms flash at 71:31 across zoom and pan in a long show", () => {
  const frames = [
    ...Array.from({ length: 34_817 }, (_, i) => ({ ...events[0], time_ms: i * 100 })),
    ...events.slice(1),
    frame(11_704_216.667, white),
  ];
  expect(legacyIndexAt(frames, 4291044)).toBe(34817);
  expect(legacyIndexAt(frames, 4291288)).toBe(34818);
  for (const scale of [8.5, 85, 1000]) {
    const step = 1000 / scale;
    const left = Math.floor(4290800 / step);
    const img = image(Math.ceil(1500 / step));
    drawLegacy(frames, img, left * step, step);
    const whiteColumns = Array.from({ length: img.width }, (_, x) => x).filter(
      (x) => pixel(img, x)[1] === 255,
    );
    const first = Math.round(events[2].time_ms / step) - left;
    const end = Math.round(events[3].time_ms / step) - left;
    expect(whiteColumns).toEqual(Array.from({ length: end - first }, (_, i) => first + i));
    expect(pixel(img, Math.floor(4291044 / step) - left)).toEqual([255, 68, 153, 255]);
    const panned = image(2);
    drawLegacy(frames, panned, 4291288, step);
    expect(pixel(panned, 0, 9)).toEqual([255, 255, 255, 255]);
  }
});

it("pins the compact track title while scrolling without repainting the timeline", async () => {
  const ctx = { createImageData: vi.fn(image), putImageData: vi.fn() };
  const mock = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const state = reactive({
    name: "CSV",
    frames: events,
    view: { from: 4290000, to: 4294000, scale: 8.5 },
    endMs: 11_705_216.667,
    scrollLeft: 36_465,
  });
  const root = document.createElement("div");
  const app = createApp({ render: () => h(LegacyBand, { ...state }) });
  try {
    app.mount(root);
    await nextTick();
    expect(root.querySelector("canvas")?.width).toBe(34);
    expect(root.textContent?.trim()).toBe("Legacy 10CH · 4 帧 · CSV");
    expect(root.querySelector("strong i")).toBeNull();
    expect(root.querySelector("strong")?.style.left).toBe("36465px");
    expect(pixel(ctx.putImageData.mock.calls[0][0], 8)).toEqual([255, 68, 153, 255]);
    expect(pixel(ctx.putImageData.mock.calls[0][0], 11)).toEqual([255, 255, 255, 255]);
    expect(ctx.putImageData).toHaveBeenCalledTimes(1);
    state.scrollLeft += 10;
    await nextTick();
    expect(root.querySelector("strong")?.style.left).toBe("36475px");
    expect(ctx.putImageData).toHaveBeenCalledTimes(1);
    state.view = { from: 4291200, to: 4291600, scale: 1000 };
    await nextTick();
    expect(root.querySelector("canvas")?.width).toBe(400);
    expect(pixel(ctx.putImageData.mock.calls.at(-1)![0], 0)).toEqual([255, 255, 255, 255]);
  } finally {
    app.unmount();
    mock.mockRestore();
  }
});
