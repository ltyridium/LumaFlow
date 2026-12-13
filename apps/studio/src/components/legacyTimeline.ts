import type { Track } from "../types/luma";

export type LegacyFrames = NonNullable<Track["legacy"]>;

// Same upper bound as lumaflow_core::legacy::frame_at. Times are fractional
// milliseconds and a later CSV row wins when two changes share a timestamp.
export function legacyIndexAt(frames: readonly { time_ms: number }[], ms: number) {
  let lo = 0,
    hi = frames.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid].time_ms <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Paint CH0..CH9 in a fresh, transparent 10-row image. Advance the original
// events in order, holding each frame until the next event. Keep the original
// timestamps even when multiple frames fit inside a single pixel.
export function drawLegacy(
  frames: LegacyFrames,
  image: Pick<ImageData, "width" | "data">,
  fromMs: number,
  msPerPixel: number,
) {
  const { width, data } = image;
  let index = legacyIndexAt(frames, fromMs);
  for (let x = 0; x < width; x++) {
    const ms = fromMs + (x + 0.5) * msPerPixel;
    while (index + 1 < frames.length && frames[index + 1].time_ms <= ms) index++;
    if (index < 0) continue;
    const { channels } = frames[index];
    for (let ch = 0; ch < 10; ch++) {
      const c = channels[ch];
      const p = (ch * width + x) * 4;
      // [function, red, green, blue] with 4 bits per color.
      data[p] = c[1] * 17;
      data[p + 1] = c[2] * 17;
      data[p + 2] = c[3] * 17;
      data[p + 3] = 255;
    }
  }
}
