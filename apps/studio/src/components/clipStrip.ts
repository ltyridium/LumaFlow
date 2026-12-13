import type { Band, Clip } from "../types/luma";

// A strip and its hit regions share the same painted coordinate system.
// CSS can scale it during a wheel gesture, including just before pointerdown.
export interface StripItem {
  clip: Clip;
  band: Band;
  x: number;
  width: number;
  selected?: boolean;
}
export interface Strip {
  left: number;
  width: number;
  items: StripItem[];
}

const strips = new WeakMap<HTMLCanvasElement, Strip>();

// A moving group may span hours and extend far beyond the visible timeline.
// Bound the width of each bitmap and allocate only the occupied ranges.
export function tileStrips(items: StripItem[]) {
  const tiles = new Map<number, Strip>();
  for (const item of items) {
    const key = Math.floor(item.x / 2048);
    const left = Math.floor(item.x);
    const right = Math.ceil(item.x + item.width);
    const tile = tiles.get(key);
    if (!tile) tiles.set(key, { items: [item], left, width: right - left });
    else {
      const start = Math.min(left, tile.left);
      tile.width = Math.max(right, tile.left + tile.width) - start;
      tile.left = start;
      tile.items.push(item);
    }
  }
  return [...tiles.values()];
}

export function paintStrip(canvas: HTMLCanvasElement, strip: Strip) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  strips.set(canvas, strip);
  // Static strips cover the padded viewport. Moving strips use individual tiles.
  const pixels = Math.min(16384, Math.ceil(strip.width * (window.devicePixelRatio || 1)));
  if (canvas.width !== pixels) canvas.width = pixels;
  else ctx.clearRect(0, 0, pixels, canvas.height);
  const ratio = pixels / strip.width;
  const edge = Math.max(1, Math.round(ratio * 0.75));
  const height = canvas.height;
  for (const { band, x, width, selected } of strip.items) {
    const start = Math.round((x - strip.left) * ratio);
    const end = Math.max(start + 1, Math.round((x + width - strip.left) * ratio));
    ctx.fillStyle = selected ? "#6cbaff" : "#404759";
    ctx.fillRect(start, 0, end - start, height);
    // The broadcast rows are identical. Sample only columns which can be seen.
    const row = band.rows[0];
    const inset = Math.min(selected ? edge * 2 : edge, Math.floor((end - start - 1) / 2));
    const top = selected ? 2 : 1;
    const last = end - inset;
    const sample = (p: number) => row[Math.floor(((p + 0.5 - start) * row.length) / (end - start))];
    let col = start + inset;
    while (col < last) {
      const color = sample(col);
      let next = col + 1;
      while (next < last && sample(next) === color) next++;
      ctx.fillStyle = color;
      ctx.fillRect(col, top, next - col, height - 2 * top);
      col = next;
    }
  }
  return true;
}

export function stripHit(canvas: HTMLCanvasElement, clientX: number) {
  const strip = strips.get(canvas);
  if (!strip) return;
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / strip.width;
  const x = (clientX - rect.left) / scale + strip.left;
  // Later cards cover earlier ones when several 3px minimum widths overlap.
  for (let i = strip.items.length - 1; i >= 0; i--) {
    const item = strip.items[i];
    if (x >= item.x && x < item.x + item.width) {
      return {
        clip: item.clip,
        left: rect.left + (item.x - strip.left) * scale,
        width: item.width * scale,
      };
    }
  }
}

export function stripBoxes(canvas: HTMLCanvasElement) {
  const strip = strips.get(canvas);
  if (!strip) return [];
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const scale = width / strip.width;
  return strip.items.map((item) => ({
    id: item.band.id,
    x: left + (item.x - strip.left) * scale,
    y: top,
    w: item.width * scale,
    h: height,
  }));
}
