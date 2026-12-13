import { expect, it } from "vitest";
import { blinkAt, glowMode } from "../src/components/legacyBlink";
import type { Track } from "../src/types/luma";

function track(...events: number[][]): Track {
  return {
    id: "legacy",
    name: "legacy",
    muted: false,
    clips: [],
    legacy: events.map(([time_ms, ...modes]) => ({
      time_ms,
      channels: modes.map((fn) => [fn, 1, 2, 3]),
    })),
  };
}

it("normalizes the two mixed codes without touching unknown hardware functions", () => {
  expect([0, 1, 2, 3, 10, 11, 7].map(glowMode)).toEqual([0, 1, 2, 3, 2, 3, 7]);
  const start = 3440.17412;
  const t = track([start, 0, 1, 10, 11, 7]);
  for (const [ch, half] of [0, 550, 160, 80].entries()) {
    if (!half) continue;
    for (const cycle of [0, 4, 200, 3]) {
      const off = start + half * (2 * cycle + 1);
      expect(blinkAt([t], off - 0.0001)[ch]).toBe(0);
      expect(blinkAt([t], off)[ch]).toBe(ch);
      expect(blinkAt([t], start + 2 * half * (cycle + 1))[ch]).toBe(0);
    }
  }
  expect(blinkAt([t], start + 550)[4]).toBe(0);
});

it("ignores fills and superseded same-time rows and restarts only the channel that changed", () => {
  const a = track(
    [1, 11, 11],
    [70, 0, 0],
    [70, 3, 10],
    [80, 3, 2],
    [239, 3, 2],
  );
  expect(blinkAt([a], 81).slice(0, 2)).toEqual([3, 0]);
  expect(blinkAt([a], 230).slice(0, 2)).toEqual([0, 2]);
  expect(blinkAt([a], 241).slice(0, 2)).toEqual([3, 2]);
  expect(blinkAt([a], 80).slice(0, 2)).toEqual([0, 0]);
});

it("honors muted tracks, future starts, explicit reset and reverse seeks", () => {
  const a = track([0, 3]);
  const b = track([100, 10], [295, 0], [300, 2]);
  const tracks = [a, b];
  expect(blinkAt(tracks, -1)).toEqual([]);
  expect(blinkAt(tracks, 80)[0]).toBe(3);
  expect(blinkAt(tracks, 100)[0]).toBe(0);
  expect(blinkAt(tracks, 260)[0]).toBe(2);
  expect(blinkAt(tracks, 300)[0]).toBe(0);
  b.muted = true;
  expect(blinkAt(tracks, 260)[0]).toBe(3);
});
