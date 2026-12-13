import { toRaw } from "vue";
import type { Project, Track } from "../types/luma";

function reference<T extends object>(sources: T[], value: T) {
  const raw = toRaw(value);
  const index = sources.indexOf(raw);
  return index < 0 ? sources.push(raw) - 1 : index;
}

// Only the immutable sample arrays are shared across undo steps. All editable
// fields go through native JSON without walking the Vue proxies or a reviver.
export function createProjectSnapshots() {
  const frames: NonNullable<Track["legacy"]>[] = [];
  const levels: number[][] = [];

  function serialize(project: Project) {
    const p = toRaw(project);
    const energy = p.media?.energy;
    if (!energy && !p.tracks.some((track) => track.legacy)) return JSON.stringify(p);
    return JSON.stringify({
      ...p,
      media: energy
        ? { ...p.media, energy: { ...energy, levels: reference(levels, energy.levels) } }
        : p.media,
      tracks: p.tracks.map((track) =>
        track.legacy ? { ...track, legacy: reference(frames, track.legacy) } : track,
      ),
    });
  }

  function restore(text: string): Project {
    const project: Project = JSON.parse(text);
    for (const track of project.tracks) {
      if (typeof track.legacy === "number") track.legacy = frames[track.legacy];
    }
    const energy = project.media?.energy;
    if (energy && typeof energy.levels === "number") energy.levels = levels[energy.levels];
    return project;
  }

  function clear() {
    frames.length = 0;
    levels.length = 0;
  }

  return { serialize, restore, clear };
}
