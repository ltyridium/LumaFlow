import { computed, shallowRef, watch, type ShallowRef } from "vue";
import type { Snapshot } from "../types/luma";

// Keep one decoder parked at the in point. The two DOM nodes keep their
// identities when their roles switch, including when looping is turned off.
export function createMediaLoop(
  snap: ShallowRef<Snapshot>,
  source: () => string,
  failedPlay: (player: HTMLVideoElement, error: unknown) => void,
) {
  const video = shallowRef<HTMLVideoElement>();
  const standby = shallowRef<HTMLVideoElement>();
  const active = shallowRef(0);
  const start = computed(() => {
    const area = snap.value.work_area;
    return area?.enabled && area.in_ms != null && area.out_ms != null ? area.in_ms : null;
  });
  const slots = computed(() => (source() && start.value != null ? [0, 1] : [active.value]));
  // A separate device start for each play() can stall the media clock for
  // tens of milliseconds, even with the first video frame already decoded.
  let audio: AudioContext | undefined;
  const outputs = new WeakMap<HTMLVideoElement, MediaElementAudioSourceNode>();
  async function prepareAudio() {
    if (typeof AudioContext === "undefined" || (!audio && !standby.value)) return;
    try {
      const context = (audio ??= new AudioContext({
        latencyHint: "interactive",
      }));
      if (context.state !== "running") await context.resume();
      if (context.state !== "running" || !standby.value) return;
      for (const player of [video.value, standby.value]) {
        if (!player || outputs.has(player)) continue;
        const node = context.createMediaElementSource(player);
        node.connect(context.destination);
        outputs.set(player, node);
      }
    } catch {
      // Leave playback on the element's native output if Web Audio is unavailable.
    }
  }
  watch([standby, () => snap.value.playing], ([next, playing]) => {
    if (next && playing && !outputs.has(next)) void prepareAudio();
  });
  const bind = [0, 1].map((slot) => (node: unknown) => {
    const target = slot === active.value ? video : standby;
    if (!node && target.value) {
      const old = target.value;
      outputs.get(old)?.disconnect();
      if (!old.paused) old.pause();
    }
    target.value = node instanceof HTMLVideoElement ? node : undefined;
    if (!video.value && !standby.value && audio) {
      void audio.close();
      audio = undefined;
    }
  });

  // HTML media times can be rounded to whole microseconds by the decoder.
  const at = (player: HTMLVideoElement, ms: number) =>
    Math.abs(player.currentTime * 1000 - ms) <= 0.01;

  function cue() {
    const next = standby.value;
    if (!next || start.value == null || !next.readyState || next.error) return;
    if (!at(next, start.value)) next.currentTime = start.value / 1000;
  }
  watch([standby, start], cue, { flush: "post" });

  function outside(player: HTMLVideoElement) {
    const ms = start.value,
      end = snap.value.work_area?.out_ms;
    if (ms == null || end == null) return false;
    const now = player.currentTime * 1000;
    // A pending Rust request may arrive after we already switched, or a
    // little early due to clock drift. Always check the actual media clock.
    return !at(player, ms) && (now < ms || now >= end || player.ended);
  }

  function preparePlay(player: HTMLVideoElement) {
    void prepareAudio();
    if (start.value != null && outside(player)) player.currentTime = start.value / 1000;
  }

  function resume(player: HTMLVideoElement) {
    void player.play().catch((error) => {
      if (video.value === player && error?.name !== "AbortError") failedPlay(player, error);
    });
  }

  function wrap(player: HTMLVideoElement) {
    const ms = start.value;
    if (
      ms == null ||
      player !== video.value ||
      player.seeking ||
      (player.paused && !(player.ended && snap.value.playing)) ||
      !outside(player)
    )
      return false;
    const next = standby.value;
    if (
      next &&
      next.readyState >= 3 &&
      !next.seeking &&
      !next.error &&
      next.src === player.src &&
      at(next, ms)
    ) {
      player.pause();
      next.muted = player.muted;
      active.value = 1 - active.value;
      video.value = next;
      standby.value = player;
      resume(next);
    } else {
      // Very short loops or a decoder that cannot preload a second stream.
      const restart = player.ended;
      player.currentTime = ms / 1000;
      if (restart) resume(player);
    }
    return true;
  }

  return { video, slots, active, bind, cue, wrap, preparePlay };
}
