import { tr } from "../stores/preferences";
import type { TimeSignature } from "../types/luma";

export function timecode(ms: number) {
  if (!Number.isFinite(ms)) return "—";
  const t = Math.round(Math.abs(ms));
  const min = String(Math.floor(t / 60000)).padStart(2, "0");
  const sec = String(Math.floor(t / 1000) % 60).padStart(2, "0");
  return (ms < 0 && t ? "−" : "") + min + ":" + sec + "." + String(t % 1000).padStart(3, "0");
}

// Follow the timeline ruler: storage uses quarter notes from zero, the ruler uses meter beats from one.
export function barBeat(qbeat: number, meter?: TimeSignature) {
  if (!meter?.numerator || !meter.denominator || !Number.isFinite(qbeat)) return "";
  const position = Number(((qbeat * meter.denominator) / 4).toFixed(4));
  const bar = Math.floor(position / meter.numerator);
  const beat = Number((position - bar * meter.numerator + 1).toFixed(4));
  return tr(`${bar + 1} 小节 · ${beat} 拍`, `Bar ${bar + 1} · Beat ${beat}`);
}
