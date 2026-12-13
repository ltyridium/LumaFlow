import { reactive, shallowRef } from "vue";
import { invoke } from "../api/studio";
import { tr } from "./preferences";
import type {
  Clip,
  ClipParamValues,
  ColorGradient,
  ColorHsv,
  ColorParam,
  CurvePoint,
  Effect,
  ModParam,
  Param,
  ParamPreview,
  Project,
} from "../types/luma";

export type ParamSourceKind = "const" | "direct" | "adsr" | "curve" | "expr";
export type ColorModeKind = "fixed" | "gradient" | "hsv";
export type HsvChannel = "h" | "s" | "v";

export interface ParamRangeSpec {
  min: number;
  max: number;
  step: number;
  isPercent: boolean;
  unit: string;
  positive: boolean;
}

export interface EffectParamMeta {
  key: string;
  label: string;
  kind: "color" | "number";
  range: ParamRangeSpec;
}

export function isModParam(v: unknown): v is ModParam {
  return typeof v === "object" && v !== null && "source" in v;
}

export function isGradientColor(v: unknown): v is ColorGradient {
  return typeof v === "object" && v !== null && "stops" in v && "position" in v;
}

export function isHsvColor(v: unknown): v is ColorHsv {
  return typeof v === "object" && v !== null && "h" in v && "s" in v && "v" in v;
}

export function colorModeKind(c: ColorParam): ColorModeKind {
  if (typeof c === "string") return "fixed";
  if (isHsvColor(c)) return "hsv";
  return "gradient";
}

export function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return { h: 200, s: 0.6, v: 1 };
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return { h: Math.round(h), s: Number(s.toFixed(3)), v: Number(max.toFixed(3)) };
}

export function hsvToHex(hDeg: number, s: number, v: number): string {
  const h = ((hDeg % 360) + 360) % 360;
  const sc = Math.max(0, Math.min(1, s));
  const vc = Math.max(0, Math.min(1, v));
  const c = vc * sc;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = vc - c;
  let r = 0,
    g = 0,
    b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (n: number) =>
    Math.round(Math.max(0, Math.min(1, n + m)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function paramSourceKind(p: Param): ParamSourceKind {
  if (typeof p === "number") return "const";
  if (p.source === "audio") return p.mode === "direct" ? "direct" : "adsr";
  return p.source;
}

export function colorSourceKind(c: ColorParam): ParamSourceKind {
  if (typeof c === "string") return "const";
  if (isHsvColor(c)) {
    for (const ch of [c.h, c.s, c.v]) {
      const k = paramSourceKind(ch);
      if (k !== "const") return k;
    }
    return "const";
  }
  return paramSourceKind(c.position);
}

export function sourceLabel(kind: ParamSourceKind): string {
  switch (kind) {
    case "const":
      return tr("常量", "Const");
    case "direct":
      return tr("低频", "Bass");
    case "adsr":
      return "ADSR";
    case "curve":
      return tr("手绘", "Curve");
    case "expr":
      return tr("函数", "Func");
  }
}

export function paramRangeSpec(key: string): ParamRangeSpec {
  if (key === "h" || key.endsWith(".h")) {
    return { min: 0, max: 360, step: 1, isPercent: false, unit: "°", positive: false };
  }
  if (key === "rate_hz") {
    return { min: 0.2, max: 24, step: 0.1, isPercent: false, unit: "Hz", positive: true };
  }
  if (key === "period_beats" || key === "switch_every_beats") {
    return { min: 0.25, max: 16, step: 0.25, isPercent: false, unit: tr("拍", "beats"), positive: true };
  }
  return { min: 0, max: 1, step: 0.01, isPercent: true, unit: "%", positive: false };
}

export function formatParamValue(key: string, v: number): string {
  if (!Number.isFinite(v)) return "—";
  const spec = paramRangeSpec(key);
  if (spec.unit === "°") return Math.round(((v % 360) + 360) % 360) + "°";
  if (spec.isPercent) return Math.round(v * 100) + "%";
  const text = v.toFixed(2).replace(/\.?0+$/, "");
  return spec.unit ? `${text} ${spec.unit}` : text;
}

export function supportsFm(type: Effect["type"]) {
  return type !== "solid" && type !== "legacy_blink";
}

export function isDimmerCurve(effect: Effect): boolean {
  return (
    effect.type === "solid" &&
    isModParam(effect.dimmer) &&
    effect.dimmer.source === "curve"
  );
}

export function effectParamList(effect: Effect): EffectParamMeta[] {
  const mkColor = (key: string, zh: string, en: string): EffectParamMeta => ({
    key,
    label: tr(zh, en),
    kind: "color",
    range: { min: 0, max: 1, step: 0.01, isPercent: true, unit: "%", positive: false },
  });
  const mkNum = (key: string, zh: string, en: string): EffectParamMeta => ({
    key,
    label: tr(zh, en),
    kind: "number",
    range: paramRangeSpec(key),
  });
  switch (effect.type) {
    case "solid":
      return [mkColor("color", "颜色", "Color"), mkNum("dimmer", "亮度", "Dimmer")];
    case "breathe":
      return [
        mkColor("color", "颜色", "Color"),
        mkNum("min_dimmer", "最低亮度", "Minimum"),
        mkNum("max_dimmer", "最高亮度", "Maximum"),
        mkNum("period_beats", "周期 / 拍", "Period (beats)"),
        mkNum("phase", "相位", "Phase"),
      ];
    case "alternate":
      return [
        mkColor("color_a", "颜色 A", "Color A"),
        mkColor("color_b", "颜色 B", "Color B"),
        mkNum("switch_every_beats", "切换 / 拍", "Interval (beats)"),
      ];
    case "chase":
      return [
        mkColor("color", "颜色", "Color"),
        mkColor("bg_color", "背景色", "Background"),
        mkNum("period_beats", "周期 / 拍", "Period (beats)"),
        mkNum("width", "宽度", "Width"),
      ];
    case "strobe":
      return [
        mkColor("color", "颜色", "Color"),
        mkNum("rate_hz", "频率 Hz", "Rate (Hz)"),
        mkNum("duty", "占空比", "Duty"),
      ];
    case "legacy_blink":
      return [mkColor("color", "颜色", "Color")];
  }
}

export function resolveColorHex(p: Project | null, c: ColorParam): string {
  if (isHsvColor(c)) {
    const h = typeof c.h === "number" ? c.h : 200;
    const s = typeof c.s === "number" ? c.s : 0.8;
    const v = typeof c.v === "number" ? c.v : 1;
    return hsvToHex(h, s, v);
  }
  const raw = typeof c === "string" ? c : c.stops[0]?.color ?? "#ffffff";
  if (raw.startsWith("preset:") && p) {
    const id = raw.slice(7);
    return p.presets.find((item) => item.id === id)?.color ?? "#ffffff";
  }
  return raw;
}

export function gradientCss(p: Project | null, c: ColorGradient): string {
  const stops = c.stops
    .map((s) => `${resolveColorHex(p, s.color)} ${Math.round(s.at * 100)}%`)
    .join(", ");
  return `linear-gradient(to right, ${stops})`;
}

export function clipDynamicSummary(clip: Clip): string[] {
  const tags = new Set<string>();
  const m = clip.modulation;
  if (m) {
    if (m.am) tags.add("AM");
    if (m.fm && supportsFm(clip.effect.type)) tags.add("FM");
    if (m.use_adsr) tags.add("ADSR");
  }
  const fx = clip.effect as Record<string, unknown>;
  for (const [k, v] of Object.entries(fx)) {
    if (k === "type" || k === "group_a" || k === "group_b" || k === "direction") continue;
    if (isHsvColor(v)) {
      tags.add("HSV");
      for (const ch of [v.h, v.s, v.v]) {
        const kind = paramSourceKind(ch);
        if (kind !== "const") tags.add(sourceLabel(kind));
      }
      continue;
    }
    const kind = isGradientColor(v)
      ? colorSourceKind(v)
      : isModParam(v)
        ? paramSourceKind(v)
        : "const";
    if (kind !== "const") tags.add(sourceLabel(kind));
  }
  return [...tags];
}

export function effectHasDynamicParams(effect: Effect): boolean {
  for (const [k, v] of Object.entries(effect as Record<string, unknown>)) {
    if (k === "type" || k === "group_a" || k === "group_b" || k === "direction") continue;
    if (isModParam(v) || isGradientColor(v) || isHsvColor(v)) return true;
  }
  return false;
}

export const paramEditor = reactive({
  open: false,
  clipId: "",
  paramKey: "",
});

export function openParamEditor(clipId: string, paramKey = "") {
  paramEditor.clipId = clipId;
  paramEditor.paramKey = paramKey;
  paramEditor.open = true;
}

export function closeParamEditor() {
  paramEditor.open = false;
}

export const liveParams = shallowRef<ClipParamValues | null>(null);

export async function fetchClipParamsLive(
  clipId: string,
  timeMs: number,
  effectOverride?: Effect,
) {
  try {
    liveParams.value = await invoke<ClipParamValues>("clip_params_live", {
      clipId,
      timeMs,
      effectOverride: effectOverride ?? null,
    });
  } catch {
    liveParams.value = null;
  }
}

export function fetchParamPreview(
  clipId: string,
  paramKey: string,
  samples = 160,
  effectOverride?: Effect,
) {
  return invoke<ParamPreview>("param_preview", {
    clipId,
    paramKey,
    samples,
    effectOverride: effectOverride ?? null,
  });
}

export function bakeParamToCurve(
  clipId: string,
  paramKey: string,
  maxPoints = 32,
  effectOverride?: Effect,
) {
  return invoke<CurvePoint[]>("bake_param", {
    clipId,
    paramKey,
    maxPoints,
    effectOverride: effectOverride ?? null,
  });
}

export function simplifyDrawnStroke(samples: [number, number][], maxPoints = 36) {
  return invoke<CurvePoint[]>("simplify_drawn_curve", {
    samples,
    maxPoints,
  });
}
