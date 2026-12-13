import type { Project } from "../types/luma";

// The runtime already has every unchanged clip. For a large show send only
// the middle of each changed lane, identified against the last successful
// write. Keep strings, not mutable project references or lossy hashes.
type TrackSnapshot = { id: string; clips: string[] };
interface ClipSplice {
  track: number;
  count: number;
  prefix: number;
  suffix: number;
}

export function projectEdits(project: Project, previous?: TrackSnapshot[]) {
  const splices: ClipSplice[] = [];
  if (project.tracks.reduce((n, t) => n + t.clips.length, 0) < 256)
    return { project, splices, snapshot: undefined };

  const snapshot = project.tracks.map(({ id, clips }) => ({
    id,
    clips: clips.map((clip) => JSON.stringify(clip)),
  }));
  if (!previous) return { project, splices, snapshot };

  const tracks = project.tracks.map((t, track) => {
    const old = previous[track];
    if (!old || old.id !== t.id) return t;
    const before = old.clips;
    const after = snapshot[track].clips;
    const count = before.length;
    const limit = Math.min(count, after.length);
    let prefix = 0;
    while (prefix < limit && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (
      prefix + suffix < limit &&
      before[count - 1 - suffix] === after[after.length - 1 - suffix]
    )
      suffix++;
    if (!prefix && !suffix) return t;
    splices.push({ track, count, prefix, suffix });
    return { ...t, clips: t.clips.slice(prefix, after.length - suffix) };
  });
  return { project: { ...project, tracks }, splices, snapshot };
}
