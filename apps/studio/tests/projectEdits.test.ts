import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { projectEdits } from "../src/stores/projectEdits";
import type { Project } from "../src/types/luma";

function show(): Project {
  const path = new URL("../../../examples/2025-liuguang-official-replay.luma", import.meta.url);
  return JSON.parse(readFileSync(path, "utf8"));
}

function replay(before: Project, next: Project) {
  const { project, splices } = projectEdits(next, projectEdits(before).snapshot);
  const tracks = [...project.tracks];
  for (const { track, count, prefix, suffix } of splices) {
    const old = before.tracks[track];
    const t = tracks[track];
    expect(old.id).toBe(t.id);
    expect(old.clips).toHaveLength(count);
    expect(prefix + suffix).toBeLessThanOrEqual(count);
    tracks[track] = {
      ...t,
      clips: [...old.clips.slice(0, prefix), ...t.clips, ...old.clips.slice(count - suffix)],
    };
  }
  expect(JSON.stringify({ ...project, tracks })).toBe(JSON.stringify(next));
  return { project, splices };
}

it("sends only one changed clip and keeps the entire snapshot for the next edit", () => {
  const p = show();
  const originalCount = p.tracks[0].clips.length;
  const before = projectEdits(p);
  expect(before.splices).toEqual([]);
  p.tracks[0].clips[3].name += " edited";
  const changed = projectEdits(p, before.snapshot);
  expect(changed.project.tracks.flatMap((t) => t.clips)).toEqual([p.tracks[0].clips[3]]);
  expect(changed.splices[0].prefix).toBe(3);
  expect(p.tracks[0].clips).toHaveLength(originalCount);
  expect(projectEdits(p, changed.snapshot).project.tracks.flatMap((t) => t.clips)).toEqual([]);
  replay(show(), p);
});

it("reconstructs inserts, cuts, transfers, track reorder and undo without mutating either side", () => {
  const original = show();
  const next = show();
  const [top, second, third] = next.tracks;
  const moved = top.clips.splice(0, 2);
  second.clips.splice(20, 0, ...moved);
  third.clips.pop();
  next.tracks[3].muted = true;
  const { project } = replay(original, next);
  expect(project.tracks.flatMap((t) => t.clips)).toEqual(moved);
  replay(next, original);
  next.tracks.reverse();
  replay(original, next);
  next.tracks = [{ ...top, clips: [moved[0]] }];
  expect(projectEdits(next, projectEdits(original).snapshot).splices).toEqual([]);
});
