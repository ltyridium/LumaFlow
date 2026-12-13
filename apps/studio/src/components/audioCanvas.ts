export interface Viewport {
  left: number;
  width: number;
  scale: number;
}
export type WaveMode = "full" | "lowpass" | "overlay";

// Cache the first maximum in each complete block. Retaining the sample offset
// keeps transients aligned with media time, even at whole-show zoom.
const block = 32;
export class WavePeaks {
  private readonly offsets: Uint8Array;
  constructor(readonly samples: Uint8Array) {
    this.offsets = new Uint8Array(Math.floor(samples.length / block));
  }

  set(values: Uint8Array, start: number) {
    this.samples.set(values, start);
    this.offsets.fill(0, Math.floor(start / block), Math.ceil((start + values.length) / block));
  }

  peak(start: number, end: number) {
    const { samples, offsets } = this;
    let peak = start;
    for (let i = start; i < end;) {
      if (i % block || i + block > end) {
        if (samples[i] > samples[peak]) peak = i;
        i++;
        continue;
      }
      const index = i / block;
      // Zero marks an unvisited block or one invalidated by streaming data.
      if (!offsets[index]) {
        let best = i;
        for (let j = i + 1; j < i + block; j++) if (samples[j] > samples[best]) best = j;
        offsets[index] = best - i + 1;
      }
      const best = i + offsets[index] - 1;
      if (samples[best] > samples[peak]) peak = best;
      i += block;
    }
    return peak;
  }
}

function surface(canvas: HTMLCanvasElement, width: number, height: number) {
  const ratio = window.devicePixelRatio;
  const w = Math.round(width * ratio);
  const h = Math.round(height * ratio);
  const ctx = canvas.getContext("2d")!;
  if (canvas.width !== w || canvas.height !== h) {
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  } else {
    // Clear the previous image, media-end clip and DPR transform together.
    if (ctx.reset) ctx.reset();
    else canvas.width = w;
  }
  ctx.scale(ratio, ratio);
  return ctx;
}

export function paintWave(
  canvas: HTMLCanvasElement,
  full: WavePeaks | undefined,
  low: WavePeaks | undefined,
  mode: WaveMode,
  duration: number,
  view: Viewport,
  height = canvas.clientHeight,
) {
  const { width, left, scale } = view;
  const ctx = surface(canvas, width, height);
  const span = (duration * scale) / 1000;
  const end = Math.min(span - left, width);
  if (end <= 0) return;
  if (end < width) {
    const ratio = window.devicePixelRatio;
    ctx.beginPath();
    ctx.rect(0, 0, Math.round(end * ratio) / ratio, height);
    ctx.clip();
  }
  const mid = height / 2;
  ctx.beginPath();
  ctx.moveTo(0, mid);
  ctx.lineTo(end, mid);
  ctx.strokeStyle = "#60708365";
  ctx.stroke();
  ctx.lineJoin = "round";
  function mirror(data: WavePeaks, fill: string, stroke: string) {
    const bins = data.samples;
    if (!bins.length) return;
    const step = span / bins.length;
    const chunk = Math.max(1, Math.floor(1 / step));
    const start = Math.max(0, Math.floor(left / step / chunk) - 1) * chunk;
    const stop = Math.min(bins.length, Math.ceil((left + end) / step) + chunk);
    const points: [number, number][] = [];
    for (let i = start; i < stop; i += chunk) {
      const last = Math.min(bins.length, i + chunk);
      const peak = data.peak(i, last);
      points.push([(peak + 0.5) * step - left, (bins[peak] * height * 0.43) / 255]);
    }
    if (!points.length) return;
    if (start === 0) points.unshift([-left, 0]);
    if (stop === bins.length) points.push([span - left, 0]);
    ctx.beginPath();
    ctx.moveTo(points[0][0], mid - points[0][1]);
    for (const [x, y] of points) ctx.lineTo(x, mid - y);
    for (let i = points.length - 1; i >= 0; i--) ctx.lineTo(points[i][0], mid + points[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  if (mode !== "lowpass" && full)
    mirror(
      full,
      mode === "overlay" ? "#2dd4bf30" : "#2dd4bf56",
      mode === "overlay" ? "#62e7d27d" : "#42ddc7",
    );
  if (mode !== "full" && low) mirror(low, "#fb923c70", "#ffa154");
}
