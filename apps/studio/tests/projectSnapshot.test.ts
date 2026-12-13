import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { reactive } from "vue";
import { createProjectSnapshots } from "../src/stores/projectSnapshot";
import type { Project } from "../src/types/luma";

it("round-trips a full show and isolates editable fields across snapshots and restores", () => {
  const file = new URL("../../../examples/2025-liuguang-official-replay.luma", import.meta.url);
  const project: Project = JSON.parse(readFileSync(file, "utf8"));
  const state = reactive(project);
  const { serialize, restore } = createProjectSnapshots();
  const original = serialize(state);
  expect(original).toBe(JSON.stringify(project));
  const name = state.tracks[0].clips[0].name;
  state.tracks[0].clips[0].name = "new name";
  // Studio omits the optional envelope when saving a flat clip.
  const envelope = (state.tracks[0].clips[0].dimmer_envelope ??= []);
  envelope.push({ time: 0, value: 0.5, interpolation: "hold" });
  const edited = serialize(state);
  expect(edited).not.toBe(original);
  const undo = restore(original);
  expect(undo.tracks[0].clips[0].name).toBe(name);
  undo.tracks[0].clips.length = 0;
  expect(serialize(restore(original))).toBe(original);
  expect(serialize(restore(edited))).toBe(edited);
});

it("keeps legacy frames and energy samples by raw identity while snapshotting mutable ADSR", () => {
  const frames = [{ time_ms: 35.125, channels: [[11, 3, 4, 5]] }];
  const levels = [0, 128, 255];
  const track = { name: "Legacy", muted: false, clips: [] };
  const project: Project = {
    version: 2,
    name: "Test",
    media: {
      path: "live.mp4",
      energy: {
        cutoff_hz: 150,
        levels: reactive(levels),
        adsr: { threshold: 0, attack_ms: 5, decay_ms: 0, sustain: 1, release_ms: 30 },
      },
    },
    tracks: [
      { ...track, id: "first", legacy: reactive(frames) },
      { ...track, id: "second", legacy: frames },
      { ...track, id: "third", legacy: [] },
    ],
    songs: [],
    fixtures: [],
    groups: [],
    presets: [],
  };
  const state = reactive(project);
  const { serialize, restore, clear } = createProjectSnapshots();
  const first = serialize(state);
  expect(first).not.toContain("channels");
  expect(first).not.toContain("0,128,255");
  expect(JSON.parse(first).tracks.map((t: { legacy: number }) => t.legacy)).toEqual([0, 0, 1]);
  expect(serialize(project)).toBe(first);
  const replacement = [0, 128, 255];
  state.media!.energy!.levels = replacement;
  state.media!.energy!.adsr.attack_ms = 70;
  state.tracks[0].legacy = [];
  const second = serialize(state);
  const prior = restore(first);
  const next = restore(second);
  expect(prior.tracks[0].legacy).toBe(frames);
  expect(prior.tracks[1].legacy).toBe(frames);
  expect(prior.media!.energy!.levels).toBe(levels);
  expect(prior.media!.energy!.adsr.attack_ms).toBe(5);
  expect(next.media!.energy!.levels).toBe(replacement);
  expect(next.media!.energy!.adsr.attack_ms).toBe(70);
  expect(next.tracks[0].legacy).toEqual([]);
  expect(next.tracks[1].legacy).toBe(frames);
  expect(serialize(prior)).toBe(first);
  clear();
  const reset = serialize(state);
  expect(JSON.parse(reset).media.energy.levels).toBe(0);
  expect(JSON.parse(reset).tracks[0].legacy).toBe(0);
  expect(restore(reset).media!.energy!.levels).toBe(replacement);
});
