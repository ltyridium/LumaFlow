import { shallowReactive, shallowRef, toRaw, watch } from "vue";
import { invoke } from "../api/studio";
import type { Band, Project, Timeline } from "../types/luma";
import { clipTimes } from "./timeBase";

interface TimelineReply extends Timeline {
  revision?: number;
  base?: number;
  removed?: string[];
}

interface Request {
  project: Project;
  reset: boolean;
  active: () => boolean;
  publish: (line: Timeline) => void;
  fail: (error: unknown) => void;
}

function merge(base: TimelineReply, delta: TimelineReply, project: Project): TimelineReply {
  const byId = new Map(base.bands.map((band) => [band.id, band]));
  for (const id of delta.removed ?? []) byId.delete(id);
  for (const band of delta.bands) byId.set(band.id, band);
  // The renderer emits ordinary clips in project order followed by legacy strips.
  const bands: Band[] = [];
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const band = byId.get(clip.id);
      if (band) bands.push(band);
      byId.delete(clip.id);
    }
  }
  for (const track of project.tracks) {
    const legacy = byId.get("legacy:" + track.id);
    if (legacy) bands.push(legacy);
  }
  return {
    revision: delta.revision,
    duration: delta.duration,
    bands,
    ticks: base.ticks,
    markers: base.markers,
  };
}

export function createTimelineCache() {
  const line = shallowRef<Timeline>({ bands: [], ticks: [], duration: 0 });
  // Individual lane components depend on their own keys only. Never use this
  // mutable presentation index as the baseline for a backend delta.
  const bandIndex = shallowReactive(new Map<string, Band>());
  const raw = toRaw(bandIndex);
  watch(
    line,
    ({ bands }) => {
      const stale = new Set(raw.keys());
      for (const band of bands) {
        stale.delete(band.id);
        if (raw.get(band.id) !== band) bandIndex.set(band.id, band);
      }
      for (const id of stale) bandIndex.delete(id);
    },
    { flush: "sync" },
  );

  // Keep the card under the pointer while the exact color and envelope samples
  // are being rendered. Project is the plain snapshot destined for the runtime.
  function preview(project: Project) {
    const times = clipTimes(project.songs);
    for (const track of project.tracks) {
      for (const clip of track.clips) {
        const span = times(clip);
        if (!span) continue;
        const { start, end } = span;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
        const band = raw.get(clip.id);
        if (band && Math.abs(band.start - start) < 1e-6 && Math.abs(band.end - end) < 1e-6)
          continue;
        const effect = clip.effect;
        const rows =
          band?.rows ??
          ("color" in effect && typeof effect.color === "string" ? [[effect.color]] : []);
        bandIndex.set(clip.id, { ...band, id: clip.id, start, end, rows });
      }
    }
  }

  let confirmed: TimelineReply | undefined;
  let pending: Request | undefined;
  let running = false;
  async function refresh(request: Request) {
    pending = request;
    if (running) return;
    running = true;
    try {
      while (pending) {
        const job: Request = pending;
        pending = undefined;
        if (!job.active()) continue;
        try {
          const base = job.reset ? undefined : confirmed;
          let result = await invoke<TimelineReply>("timeline", { since: base?.revision ?? null });
          if (result.base != null) {
            result =
              base && result.base === base.revision
                ? merge(base, result, job.project)
                : await invoke<TimelineReply>("timeline", { since: null });
          }
          // A superseded render is still a valid backend baseline. Publishing
          // it would make the displayed clip jump back during a rapid edit.
          confirmed = result;
          if (job.active()) {
            line.value = result;
            job.publish(result);
          }
        } catch (error) {
          confirmed = undefined;
          if (job.active()) job.fail(error);
        }
      }
    } finally {
      running = false;
    }
  }
  return { line, bandIndex, preview, refresh };
}
