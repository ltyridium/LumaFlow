import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "../src/api/studio";
import { createTimelineCache } from "../src/stores/timelineCache";
import type { Clip, Project } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

function band(id: string, start: number) {
  return { id, start, end: start + 250, rows: [["#00ccff"]] };
}
function project(...ids: string[]): Project {
  const clips = ids.map((id, i): Clip => ({
    id,
    name: id,
    target: "all",
    source_offset: 0,
    fade_in_ms: 0,
    fade_out_ms: 0,
    range: { base: "media", start_ms: 500 * i, duration_ms: 250 },
    effect: { type: "solid", color: "#00ccff", dimmer: 1 },
    dimmer_envelope: [],
  }));
  return {
    version: 2,
    name: "Test",
    songs: [],
    fixtures: [],
    groups: [],
    presets: [],
    tracks: [{ id: "t", name: "t", muted: false, clips }],
  };
}
function job(p: Project) {
  return { project: p, reset: false, active: () => true, publish: vi.fn(), fail: vi.fn() };
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((ready) => (resolve = ready));
  return { promise, resolve };
}

it("updates geometry immediately, then reconciles changes in project and legacy order", async () => {
  const cache = createTimelineCache();
  const a = band("a", 0);
  const b = band("b", 500);
  const ticks = [[0, "1.1"]];
  const markers: unknown[] = [];
  vi.mocked(invoke).mockResolvedValueOnce({
    revision: 1,
    duration: 900,
    ticks,
    markers,
    bands: [a, b, band("d", 700)],
  });
  await cache.refresh(job(project("a", "b", "d")));
  const next = project("c", "b", "a");
  cache.preview(next);
  expect(cache.bandIndex.get("a")?.start).toBe(1000);
  expect(cache.bandIndex.get("a")?.rows).toBe(a.rows);
  expect(cache.bandIndex.get("c")?.start).toBe(0);
  expect(cache.line.value.bands[0]).toBe(a);
  const moved = band("a", 1000),
    pasted = band("c", 0),
    legacy = band("legacy:t", 1);
  vi.mocked(invoke).mockResolvedValueOnce({
    revision: 2,
    base: 1,
    removed: ["d"],
    duration: 1250,
    ticks: [],
    markers: [],
    bands: [pasted, moved, legacy],
  });
  await cache.refresh(job(next));
  expect(invoke).toHaveBeenLastCalledWith("timeline", { since: 1 });
  expect(cache.line.value.bands).toEqual([pasted, b, moved, legacy]);
  expect(cache.bandIndex.get("b")).toBe(b);
  expect(cache.bandIndex.has("d")).toBe(false);
  expect(cache.line.value.ticks).toBe(ticks);
  expect(cache.line.value.markers).toBe(markers);
  expect(cache.line.value.duration).toBe(1250);
});

it("does not flash a stale edit when undo supersedes a slow render", async () => {
  const cache = createTimelineCache();
  const p = project("a");
  const early = job(p),
    skipped = job(p),
    latest = job(p);
  const slow = deferred();
  const last = deferred();
  vi.mocked(invoke).mockReturnValueOnce(slow.promise).mockReturnValueOnce(last.promise);
  const drained = cache.refresh(early);
  early.active = () => false;
  cache.refresh(skipped);
  cache.preview(p);
  cache.refresh(latest);
  slow.resolve({ revision: 12, duration: 900, ticks: [], bands: [band("a", 610)] });
  await Promise.resolve();
  expect(invoke).toHaveBeenLastCalledWith("timeline", { since: 12 });
  expect(cache.bandIndex.get("a")?.start).toBe(0);
  expect(early.publish).not.toHaveBeenCalled();
  expect(skipped.publish).not.toHaveBeenCalled();
  const final = band("a", 0);
  last.resolve({ revision: 13, base: 12, duration: 250, ticks: [], bands: [final] });
  await drained;
  expect(latest.publish).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(cache.bandIndex.get("a")).toBe(final);
});

it("resynchronizes on a missed revision, failed render or project replacement", async () => {
  const cache = createTimelineCache();
  const current = job(project("a"));
  const full = { revision: 2, duration: 250, ticks: [], bands: [band("a", 0)] };
  vi.mocked(invoke)
    .mockResolvedValueOnce(full)
    .mockResolvedValueOnce({ base: 99, revision: 101, bands: [] })
    .mockResolvedValueOnce({ ...full, revision: 102 })
    .mockRejectedValueOnce("render error")
    .mockResolvedValueOnce({ ...full, revision: 103 })
    .mockResolvedValueOnce({ ...full, revision: 104, bands: [] });
  await cache.refresh(current);
  await cache.refresh(current);
  expect(cache.bandIndex.get("a")?.start).toBe(0);
  await cache.refresh(current);
  expect(current.fail).toHaveBeenCalledWith("render error");
  await cache.refresh(current);
  await cache.refresh({ ...current, reset: true });
  expect(cache.bandIndex.size).toBe(0);
  expect(vi.mocked(invoke).mock.calls.map(([, args]) => args)).toEqual(
    [null, 2, null, 102, null, null].map((since) => ({ since })),
  );
});

it("previews an edit across a tempo change with the same beat-to-time mapping", () => {
  const p = project("a");
  p.songs.push({
    id: "s",
    name: "Song",
    start_ms: 1000,
    anchor_ms: 1200,
    end_ms: 6000,
    meter: { numerator: 4, denominator: 4 },
    tempo_nodes: [
      { qbeat: 0, bpm: 120 },
      { qbeat: 2, bpm: 60 },
    ],
  });
  p.tracks[0].clips[0].range = { base: "music", song_id: "s", start_qbeat: 1, duration_qbeats: 2 };
  const cache = createTimelineCache();
  cache.preview(p);
  expect(cache.bandIndex.get("a")).toMatchObject({ start: 1700, end: 3200 });
});
