<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  X,
  Play,
  Pause,
  Pencil,
  Diamond,
  Sparkles,
  Plus,
  Trash2,
  ArrowLeftRight,
  Wand2,
} from "lucide-vue-next";
import { tr } from "../stores/preferences";
import {
  state as s,
  snap,
  playheadMs,
  edit,
  live,
  play,
  seek,
  send,
  extractEnergy,
  bandIndex,
  clipIndex,
} from "../stores/studio";
import {
  paramEditor,
  closeParamEditor,
  effectParamList,
  paramSourceKind,
  colorSourceKind,
  colorModeKind,
  sourceLabel,
  formatParamValue,
  isGradientColor,
  isHsvColor,
  isDimmerCurve,
  isModParam,
  hexToHsv,
  resolveColorHex,
  gradientCss,
  liveParams,
  fetchParamPreview,
  bakeParamToCurve,
  simplifyDrawnStroke,
  type ColorModeKind,
  type HsvChannel,
  type ParamSourceKind,
} from "../stores/params";
import { curveShape, movePoint } from "../stores/brightnessCurve";
import { clipTimes } from "../stores/timeBase";
import { copy, time } from "../api/studio";
import type {
  Adsr,
  ColorGradient,
  ColorHsv,
  ColorParam,
  CurvePoint,
  Effect,
  Interpolation,
  Param,
  ParamPreview,
} from "../types/luma";

const clip = computed(() => clipIndex.value.get(paramEditor.clipId)?.clip);
const manual = computed(() => !!clip.value && !!s.live.clip_overrides[clip.value.id]);
const fx = computed<Effect | undefined>(() =>
  clip.value ? (s.live.clip_overrides[clip.value.id] ?? clip.value.effect) : undefined,
);
const locked = computed(() => !!clip.value?.locked && !manual.value);
const paramsList = computed(() => (fx.value ? effectParamList(fx.value) : []));
const activeKey = ref("");
const activeHsvChannel = ref<HsvChannel>("h");

watch(
  [() => paramEditor.clipId, () => paramEditor.paramKey, paramsList],
  ([id, requested, list], previous) => {
    if (!list.length) {
      activeKey.value = "";
      return;
    }
    if (requested) {
      const [base, sub] = requested.split(".");
      if (list.some((p) => p.key === base)) {
        activeKey.value = base;
        if (sub === "h" || sub === "s" || sub === "v") {
          activeHsvChannel.value = sub;
        }
        return;
      }
    }
    if (id !== previous?.[0] || !list.some((p) => p.key === activeKey.value)) {
      activeKey.value = fx.value && isDimmerCurve(fx.value) ? "dimmer" : list[0].key;
    }
  },
  { immediate: true },
);

const activeMeta = computed(() => paramsList.value.find((p) => p.key === activeKey.value));
const editingDimmer = computed(() => fx.value?.type === "solid" && activeKey.value === "dimmer");
const hasEnvelope = computed(() => !!clip.value?.dimmer_envelope?.length);
const rawValue = computed<Param | ColorParam | undefined>(() =>
  fx.value && activeKey.value
    ? ((fx.value as Record<string, unknown>)[activeKey.value] as Param | ColorParam)
    : undefined,
);

const activeColorMode = computed<ColorModeKind>(() => {
  if (activeMeta.value?.kind !== "color" || rawValue.value === undefined) return "fixed";
  return colorModeKind(rawValue.value as ColorParam);
});

const activeHsv = computed<ColorHsv | undefined>(() =>
  activeMeta.value?.kind === "color" && isHsvColor(rawValue.value)
    ? (rawValue.value as ColorHsv)
    : undefined,
);

const previewParamKey = computed(() => {
  if (!activeKey.value) return "";
  if (activeMeta.value?.kind === "color" && activeColorMode.value === "hsv") {
    return `${activeKey.value}.${activeHsvChannel.value}`;
  }
  return activeKey.value;
});

const activeMode = computed<ParamSourceKind>(() => {
  const meta = activeMeta.value;
  const val = rawValue.value;
  if (!meta || val === undefined) return "const";
  if (meta.kind === "color") {
    if (isHsvColor(val)) return paramSourceKind(val[activeHsvChannel.value]);
    return colorSourceKind(val as ColorParam);
  }
  return paramSourceKind(val as Param);
});

const driverParam = computed<Param | undefined>(() => {
  const meta = activeMeta.value;
  const val = rawValue.value;
  if (!meta || val === undefined) return undefined;
  if (meta.kind === "color") {
    if (isHsvColor(val)) return val[activeHsvChannel.value];
    return isGradientColor(val) ? val.position : 0;
  }
  return val as Param;
});

const range = computed(() => {
  if (activeMeta.value?.kind === "color") {
    if (activeColorMode.value === "hsv" && activeHsvChannel.value === "h") {
      return { min: 0, max: 360, step: 1, isPercent: false, unit: "°", positive: false };
    }
    return { min: 0, max: 1, step: 0.01, isPercent: true, unit: "%", positive: false };
  }
  return (
    activeMeta.value?.range ?? {
      min: 0,
      max: 1,
      step: 0.01,
      isPercent: true,
      unit: "%",
      positive: false,
    }
  );
});

// Preview data fetched from Rust
const preview = ref<ParamPreview | null>(null);
const previewErr = ref("");
let previewSeq = 0;

async function refreshPreview() {
  const c = clip.value;
  const eff = fx.value;
  const key = previewParamKey.value;
  if (!c || !eff || !key) return;
  const seq = ++previewSeq;
  try {
    const res = await fetchParamPreview(c.id, key, 180, copy(eff));
    if (seq !== previewSeq) return;
    preview.value = res;
    previewErr.value = res.error ?? "";
  } catch (e) {
    if (seq === previewSeq) previewErr.value = String(e);
  }
}

// A single watcher covers both committed edits and intermediate curve drags.
// The preview receives the updated effect directly, including live overrides.
watch(
  [clip, previewParamKey, () => JSON.stringify(fx.value), () => s.p?.media?.energy],
  () => {
    void refreshPreview();
  },
  { immediate: true },
);

function commitChange(label: string) {
  if (!clip.value) return;
  if (manual.value) {
    void live();
  } else {
    void edit(true, `${label} · ${clip.value.name}`);
  }
}

function setParamValue(next: Param | ColorParam, label = tr("调整参数调制", "Edit parameter")) {
  if (!fx.value || !activeKey.value || locked.value) return;
  (fx.value as Record<string, unknown>)[activeKey.value] = next;
  commitChange(label);
}

function setDriverParam(next: Param, label = tr("调整调制源", "Update modulation")) {
  const meta = activeMeta.value;
  if (!meta || !fx.value || locked.value) return;
  if (meta.kind === "color") {
    const cur = rawValue.value as ColorParam;
    if (isHsvColor(cur)) {
      setParamValue({ ...cur, [activeHsvChannel.value]: next }, label);
      return;
    }
    const baseHex = resolveColorHex(s.p, cur);
    const stops = isGradientColor(cur)
      ? cur.stops
      : [
          { at: 0, color: baseHex },
          { at: 1, color: baseHex.toUpperCase() === "#FF66AA" ? "#66CCFF" : "#FF66AA" },
        ];
    setParamValue({ stops, position: next }, label);
  } else {
    setParamValue(next, label);
  }
}

function switchColorMode(target: ColorModeKind) {
  const meta = activeMeta.value;
  const val = rawValue.value as ColorParam | undefined;
  if (!meta || meta.kind !== "color" || val === undefined || locked.value) return;
  if (target === activeColorMode.value) return;
  const baseHex = liveParams.value?.colors[meta.key] ?? resolveColorHex(s.p, val);
  if (target === "fixed") {
    setParamValue(baseHex, tr("切换固定颜色", "Fixed color"));
  } else if (target === "gradient") {
    const second = baseHex.toUpperCase() === "#FF66AA" ? "#66CCFF" : "#FF66AA";
    setParamValue(
      {
        stops: [
          { at: 0, color: baseHex },
          { at: 1, color: second },
        ],
        position: s.p?.media?.energy
          ? { source: "audio", mode: "adsr", min: 0, max: 1 }
          : { source: "expr", formula: "u", min: 0, max: 1 },
      },
      tr("启用渐变颜色", "Enable color gradient"),
    );
  } else {
    const { h, s: sat, v } = hexToHsv(baseHex);
    setParamValue({ h, s: sat, v }, tr("启用 HSV 颜色调制", "Enable HSV color"));
  }
}

// Switch between the 5 modes
function switchMode(target: ParamSourceKind) {
  const meta = activeMeta.value;
  const val = rawValue.value;
  if (!meta || val === undefined || locked.value) return;
  if (target === activeMode.value) return;

  const isHsv = meta.kind === "color" && isHsvColor(val);
  const isHue = isHsv && activeHsvChannel.value === "h";
  const r = range.value;
  const curNum = isHsv
    ? typeof val[activeHsvChannel.value] === "number"
      ? (val[activeHsvChannel.value] as number)
      : (liveParams.value?.numbers[`${meta.key}.${activeHsvChannel.value}`] ?? (isHue ? 200 : 0.8))
    : meta.kind === "color"
      ? 0
      : typeof val === "number"
        ? val
        : (liveParams.value?.numbers[meta.key] ?? (r.min + r.max) * 0.5);

  if (target === "const") {
    if (isHsv) {
      const clamped = Math.max(r.min, Math.min(r.max, Number(curNum.toFixed(isHue ? 0 : 3))));
      setDriverParam(clamped, tr("切换常量通道", "Constant HSV channel"));
    } else if (meta.kind === "color") {
      setParamValue(resolveColorHex(s.p, val as ColorParam), tr("切换固定颜色", "Fixed color"));
    } else {
      const clamped = Math.max(r.min, Math.min(r.max, Number(curNum.toFixed(3))));
      setParamValue(clamped, tr("切换常量参数", "Constant param"));
    }
    return;
  }

  if (target === "direct" || target === "adsr") {
    const defaultLo = isHue
      ? curNum
      : r.positive
        ? Math.max(r.min, r.min + (r.max - r.min) * 0.1)
        : 0.25;
    const defaultHi = isHue
      ? (curNum + 120) % 360
      : r.positive
        ? Math.min(r.max, r.min + (r.max - r.min) * 0.5)
        : 1.0;
    const existing = driverParam.value;
    const lo =
      isModParam(existing) && existing.source === "audio"
        ? existing.min
        : meta.kind === "color" && !isHsv
          ? 0
          : defaultLo;
    const hi =
      isModParam(existing) && existing.source === "audio"
        ? existing.max
        : meta.kind === "color" && !isHsv
          ? 1
          : defaultHi;
    setDriverParam(
      { source: "audio", mode: target === "direct" ? "direct" : "adsr", min: lo, max: hi },
      tr("启用音频调制", "Enable audio modulation"),
    );
    return;
  }

  if (target === "curve") {
    const lo = isHue
      ? Math.max(0, curNum - 40)
      : meta.kind === "color" && !isHsv
        ? 0
        : r.positive
          ? Math.max(r.min, curNum * 0.5)
          : 0.2;
    const hi = isHue
      ? Math.min(360, curNum + 100)
      : meta.kind === "color" && !isHsv
        ? 1
        : Math.min(r.max, Math.max(lo + r.step, curNum));
    setDriverParam(
      {
        source: "curve",
        points: [
          { t: 0, v: Number(lo.toFixed(isHue ? 0 : 3)), interp: "linear" },
          { t: 1, v: Number(hi.toFixed(isHue ? 0 : 3)), interp: "linear" },
        ],
      },
      tr("启用手绘曲线", "Enable curve"),
    );
    return;
  }

  if (target === "expr") {
    const hasAudio = !!s.p?.media?.energy;
    const formula = isHue
      ? hasAudio
        ? `lerp(${Math.round(curNum)}, ${Math.round((curNum + 140) % 360)}, adsr)`
        : "mod(beat * 45, 360)"
      : meta.kind === "color" && !isHsv
        ? hasAudio
          ? "clamp(adsr, 0, 1)"
          : "u"
        : r.positive
          ? `lerp(${Number(Math.max(r.min, curNum * 0.5).toFixed(2))}, ${Number(Math.min(r.max, curNum * 1.5).toFixed(2))}, u)`
          : hasAudio
            ? "clamp(0.25 + 0.75 * adsr, 0, 1)"
            : "0.2 + 0.8 * u";
    setDriverParam(
      {
        source: "expr",
        formula,
        min: isHue ? 0 : r.positive ? r.min : 0,
        max: isHue ? 360 : r.max,
      },
      tr("启用函数调制", "Enable expression"),
    );
  }
}

// ============================================================================
// Canvas coordinate mapping & interactive curve drawing / keyframe editing
// ============================================================================
const W = 640;
const H = 200;
const PAD_L = 40;
const PAD_R = 12;
const PAD_T = 14;
const PAD_B = 22;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

const canvasEl = ref<SVGSVGElement>();
const curveTool = ref<"pen" | "point">("pen");
const selectedPointIdx = ref(0);
const drawingStroke = ref<[number, number][]>([]);
const draggingPointIdx = ref<number | null>(null);

const previewSteps = computed(() => {
  const steps = preview.value?.steps;
  if (!steps?.length || steps[0][0] !== 0) return;
  if (activeMode.value !== "expr" && activeMode.value !== "curve") return;
  return steps;
});

const plotBounds = computed(() => {
  const r = range.value;
  let lo = r.min;
  let hi = r.max;
  const vals = preview.value?.values;
  if (vals && vals.length && !r.isPercent) {
    const vmin = Math.min(...vals);
    const vmax = Math.max(...vals);
    lo = Math.min(lo, vmin);
    hi = Math.max(hi, vmax);
  }
  if (previewSteps.value && !r.isPercent) {
    for (const [, value] of previewSteps.value) {
      lo = Math.min(lo, value);
      hi = Math.max(hi, value);
    }
  }
  const d = driverParam.value;
  if (isModParam(d) && d.source === "curve") {
    for (const pt of d.points) {
      lo = Math.min(lo, pt.v);
      hi = Math.max(hi, pt.v);
    }
  } else if (isModParam(d) && d.source === "audio") {
    lo = Math.min(lo, d.min, d.max);
    hi = Math.max(hi, d.min, d.max);
  }
  if (hi - lo < 1e-4) hi = lo + 1;
  return { lo, hi };
});

function toX(u: number) {
  return PAD_L + Math.max(0, Math.min(1, u)) * PLOT_W;
}
function toY(v: number) {
  const { lo, hi } = plotBounds.value;
  const norm = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  return PAD_T + (1 - norm) * PLOT_H;
}

// Keep every grid line at its actual timestamp, even across tempo changes.
// Omit subdivisions first when labels would crowd the next downbeat.
const beatGrid = computed(() => {
  const beats = preview.value?.beats ?? [];
  let right = -Infinity;
  return beats.map(([t, label], i) => {
    const x = toX(t);
    const major = !label.includes(".");
    const halfWidth = label.length * 3 + 3;
    const next = beats[i + 1];
    const spaced = !next || toX(next[0]) - x >= halfWidth + next[1].length * 3 + 3;
    const visible = (major || spaced) && x - halfWidth >= right;
    if (visible) right = x + halfWidth;
    return { x, major, label: visible ? label : "" };
  });
});

function fromClient(e: PointerEvent | MouseEvent): [number, number] {
  const rect = canvasEl.value!.getBoundingClientRect();
  const sx = ((e.clientX - rect.left) / rect.width) * W;
  const sy = ((e.clientY - rect.top) / rect.height) * H;
  const u = Math.max(0, Math.min(1, (sx - PAD_L) / PLOT_W));
  const normY = Math.max(0, Math.min(1, 1 - (sy - PAD_T) / PLOT_H));
  const { lo, hi } = plotBounds.value;
  const v = lo + normY * (hi - lo);
  return [u, v];
}

const bassPolygon = computed(() => {
  const arr = preview.value?.bass;
  if (!arr || arr.length < 2) return "";
  const pts = arr.map((v, i) => {
    const x = toX(i / (arr.length - 1));
    const y = PAD_T + (1 - Math.max(0, Math.min(1, v))) * PLOT_H;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `${PAD_L},${PAD_T + PLOT_H} ${pts.join(" ")} ${PAD_L + PLOT_W},${PAD_T + PLOT_H}`;
});

const adsrPolyline = computed(() => {
  const arr = preview.value?.adsr;
  if (!arr || arr.length < 2) return "";
  return arr
    .map((v, i) => {
      const x = toX(i / (arr.length - 1));
      const y = PAD_T + (1 - Math.max(0, Math.min(1, v))) * PLOT_H;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
});

const curvePoints = computed<CurvePoint[]>(() => {
  const d = driverParam.value;
  return isModParam(d) && d.source === "curve" ? d.points : [];
});

const outputPolyline = computed(() => {
  // Fixed-rate samples miss short peaks and turn hold steps into sloping lines.
  if (editingDimmer.value && activeMode.value === "curve") {
    return curveShape(curvePoints.value).points
      .map(([t, v]) => `${toX(t)},${toY(v)}`)
      .join(" ");
  }
  const steps = previewSteps.value;
  if (steps) {
    return steps.map(([t, v], i) => {
      const y = toY(v);
      return `${toX(t)},${y} ${toX(steps[i + 1]?.[0] ?? 1)},${y}`;
    }).join(" ");
  }
  const arr = preview.value?.values;
  if (!arr || arr.length < 2) return "";
  return arr
    .map((v, i) => `${toX(i / (arr.length - 1)).toFixed(1)},${toY(v).toFixed(1)}`)
    .join(" ");
});

const strokePolyline = computed(() =>
  drawingStroke.value
    .map(([u, v]) => `${toX(u).toFixed(1)},${toY(v).toFixed(1)}`)
    .join(" "),
);

const playheadU = computed(() => {
  const p = preview.value;
  if (!p || p.end_ms <= p.start_ms) return -1;
  return (playheadMs.value - p.start_ms) / (p.end_ms - p.start_ms);
});

const colorRibbonCss = computed(() => {
  const steps = previewSteps.value;
  if (steps?.every(([, , color]) => color)) {
    const stops = steps.map(([t, , color], i) => {
      const end = steps[i + 1]?.[0] ?? 1;
      return `${color} ${t * 100}%, ${color} ${end * 100}%`;
    });
    return `linear-gradient(to right, ${stops.join(",")})`;
  }
  const cols = preview.value?.colors;
  if (!cols || cols.length < 2) return "";
  return `linear-gradient(to right, ${cols.join(",")})`;
});

function onCanvasPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !canvasEl.value) return;
  const [u, v] = fromClient(e);
  if (activeMode.value === "curve" && curveTool.value === "pen" && !locked.value) {
    canvasEl.value.setPointerCapture(e.pointerId);
    drawingStroke.value = [[u, v]];
    return;
  }
  // Otherwise clicking canvas seeks playhead inside clip
  if (preview.value && preview.value.end_ms > preview.value.start_ms) {
    const ms = preview.value.start_ms + u * (preview.value.end_ms - preview.value.start_ms);
    void seek(ms);
  }
}

function onCanvasPointerMove(e: PointerEvent) {
  if (drawingStroke.value.length > 0 && canvasEl.value) {
    const [u, v] = fromClient(e);
    const last = drawingStroke.value[drawingStroke.value.length - 1];
    if (Math.abs(u - last[0]) > 0.004 || Math.abs(v - last[1]) > 0.004) {
      drawingStroke.value.push([u, v]);
    }
    return;
  }
  if (draggingPointIdx.value !== null && !locked.value) {
    const idx = draggingPointIdx.value;
    if (!curvePoints.value[idx]) return;
    const [u, v] = fromClient(e);
    const clampedV = Math.max(range.value.min, Math.min(range.value.max, v));
    const cur = driverParam.value;
    if (isModParam(cur) && cur.source === "curve") {
      cur.points = movePoint(cur.points, idx, u, clampedV);
      if (manual.value) void live();
    }
  }
}

async function onCanvasPointerUp() {
  if (drawingStroke.value.length > 0) {
    const raw = [...drawingStroke.value];
    drawingStroke.value = [];
    if (raw.length < 2) return;
    // Sort monotonically by X and collapse overlapping backtrack samples
    const buckets = new Map<number, number>();
    for (const [u, v] of raw) {
      const clampedV = Math.max(range.value.min, Math.min(range.value.max, v));
      buckets.set(Math.round(u * 200), clampedV);
    }
    const sorted = [...buckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([k, v]): [number, number] => [k / 200, v]);
    if (sorted.length < 2) return;
    // Anchor endpoints if stroke spanned most of canvas or preserve drawn range
    const simplified = await simplifyDrawnStroke(sorted, 32);
    if (simplified.length >= 2) {
      setDriverParam({ source: "curve", points: simplified }, tr("手绘参数曲线", "Draw curve"));
      selectedPointIdx.value = 0;
    }
    return;
  }
  if (draggingPointIdx.value !== null) {
    draggingPointIdx.value = null;
    commitChange(tr("调整曲线控制点", "Move curve point"));
  }
}

function startPointDrag(e: PointerEvent, idx: number) {
  if (locked.value || e.button !== 0) return;
  selectedPointIdx.value = idx;
  draggingPointIdx.value = idx;
  canvasEl.value?.setPointerCapture(e.pointerId);
}

function onCanvasDblClick(e: MouseEvent) {
  if (activeMode.value !== "curve" || curveTool.value !== "point" || locked.value) return;
  const [u, v] = fromClient(e);
  const clampedV = Math.max(range.value.min, Math.min(range.value.max, v));
  const pts = curvePoints.value.slice();
  if (pts.some((p) => Math.abs(p.t - u) <= 1e-9)) return;
  const next = pts.findIndex((p) => p.t > u);
  const index = next < 0 ? pts.length : next;
  pts.splice(index, 0, { t: u, v: clampedV, interp: pts[index - 1]?.interp ?? "linear" });
  selectedPointIdx.value = index;
  setDriverParam({ source: "curve", points: pts }, tr("添加曲线点", "Add curve point"));
}

function removeCurvePoint(idx: number) {
  if (locked.value || curvePoints.value.length <= 1) return;
  const pts = curvePoints.value.filter((_, i) => i !== idx);
  selectedPointIdx.value = Math.min(selectedPointIdx.value, pts.length - 1);
  setDriverParam({ source: "curve", points: pts }, tr("删除曲线点", "Delete curve point"));
}

function setPointInterp(interp: Interpolation) {
  if (locked.value || !curvePoints.value[selectedPointIdx.value]) return;
  const pts = curvePoints.value.map((p, i) =>
    i === selectedPointIdx.value ? { ...p, interp } : { ...p },
  );
  setDriverParam({ source: "curve", points: pts }, tr("调整插值方式", "Change interpolation"));
}

function applyCurvePreset(kind: "rampUp" | "rampDown" | "wave" | "pulse" | "steps" | "flat") {
  if (locked.value) return;
  const { min, max, isPercent } = range.value;
  const lo = isPercent ? 0.15 : min + (max - min) * 0.15;
  const hi = isPercent ? 1.0 : min + (max - min) * 0.8;
  const mid = (lo + hi) * 0.5;
  const presets: Record<typeof kind, CurvePoint[]> = {
    rampUp: [
      { t: 0, v: lo, interp: "ease_in_out" },
      { t: 1, v: hi, interp: "linear" },
    ],
    rampDown: [
      { t: 0, v: hi, interp: "ease_in_out" },
      { t: 1, v: lo, interp: "linear" },
    ],
    wave: [
      { t: 0, v: lo, interp: "ease_in_out" },
      { t: 0.25, v: hi, interp: "ease_in_out" },
      { t: 0.5, v: lo, interp: "ease_in_out" },
      { t: 0.75, v: hi, interp: "ease_in_out" },
      { t: 1, v: lo, interp: "linear" },
    ],
    pulse: [
      { t: 0, v: hi, interp: "hold" },
      { t: 0.25, v: lo, interp: "hold" },
      { t: 0.5, v: hi, interp: "hold" },
      { t: 0.75, v: lo, interp: "hold" },
      { t: 1, v: lo, interp: "hold" },
    ],
    steps: [
      { t: 0, v: lo, interp: "hold" },
      { t: 0.25, v: lo + (hi - lo) * 0.33, interp: "hold" },
      { t: 0.5, v: lo + (hi - lo) * 0.66, interp: "hold" },
      { t: 0.75, v: hi, interp: "hold" },
      { t: 1, v: hi, interp: "hold" },
    ],
    flat: [
      { t: 0, v: mid, interp: "linear" },
      { t: 1, v: mid, interp: "linear" },
    ],
  };
  setDriverParam({ source: "curve", points: presets[kind] }, tr("应用曲线预设", "Apply curve preset"));
}

// ============================================================================
// Formula editor helpers & Baking to curve
// ============================================================================
const formulaInputEl = ref<HTMLInputElement>();
const activeExpr = computed(() => {
  const param = driverParam.value;
  return isModParam(param) && param.source === "expr" ? param : undefined;
});
const beatClockHint = computed(() => {
  const c = clip.value;
  if (!c) return "";
  const songs = s.p?.songs ?? [];
  const span = clipTimes(songs)(c);
  const song = span && songs.find((item) => item.start_ms <= span.start && span.end <= item.end_ms);
  if (song) {
    const { numerator, denominator } = song.meter;
    const tempo = song.tempo_nodes.length === 1
      ? `${song.tempo_nodes[0].bpm} BPM`
      : tr("变速", "Variable tempo");
    const origin = tr("第 1 小节第 1 拍时 beat = bar = 0", "beat = bar = 0 at bar 1, beat 1");
    return `${song.name} · ${tempo} · ${numerator}/${denominator} · ${origin}`;
  }
  if (span && songs.some((item) => item.start_ms < span.end && span.start < item.end_ms)) {
    return tr("各曲从第 1 小节第 1 拍计起，歌曲外按片段源时间 120 BPM 计拍", "Each song starts at bar 1, beat 1. Outside songs, clip source time runs at 120 BPM.");
  }
  return tr("歌曲范围外 · 按片段源时间 120 BPM 计拍", "Outside songs · 120 BPM from clip source");
});

const exprTokens = [
  "u",
  "t",
  "beat",
  "bar",
  "bass",
  "adsr",
  "sin()",
  "cos()",
  "lerp(,,)",
  "clamp(,0,1)",
  "smoothstep(0,1,)",
  "step(0.5,)",
  "fract()",
];

const exprTemplates = computed(() => {
  if (range.value.unit === "°") {
    return [
      { name: tr("彩虹循环", "Rainbow"), expr: "mod(beat * 45, 360)" },
      { name: tr("鼓点蓝→粉", "Bass Blue→Pink"), expr: "lerp(200, 340, adsr)" },
      { name: tr("色相摇摆", "Hue swing"), expr: "210 + 70 * sin(beat * pi / 2)" },
      { name: tr("整段扫描", "Full sweep"), expr: "360 * u" },
    ];
  }
  if (range.value.positive) {
    return [
      { name: tr("线性加速", "Ramp speed"), expr: "lerp(2, 12, u)" },
      { name: tr("二次爆发", "Quad boost"), expr: "lerp(2, 16, u * u)" },
      { name: tr("鼓点加速", "Bass boost"), expr: "lerp(2, 10, adsr)" },
      { name: tr("拍点切速", "Beat toggle"), expr: "lerp(1, 4, step(0.5, fract(beat / 4)))" },
    ];
  }
  return [
    { name: tr("每拍切换", "Toggle every beat"), expr: "step(0.5, fract(beat * 0.5))" },
    { name: tr("每两拍切换", "Toggle every 2 beats"), expr: "step(0.5, fract(beat * 0.25))" },
    { name: tr("渐强 × 鼓点", "Ramp × ADSR"), expr: "clamp(lerp(0.2, 1, u) * (0.3 + 0.7 * adsr), 0, 1)" },
    { name: tr("拍点正弦", "Beat sine"), expr: "0.5 - 0.5 * cos(beat * pi)" },
    { name: tr("鼓点脉冲", "ADSR pulse"), expr: "clamp(0.2 + 0.8 * adsr, 0, 1)" },
    { name: tr("低频反相", "Invert bass"), expr: "clamp(1 - 0.8 * bass, 0, 1)" },
    { name: tr("半拍门控", "Half-beat gate"), expr: "step(0.5, fract(beat))" },
  ];
});

function updateExpr(formula: string) {
  const cur = activeExpr.value;
  if (!cur || locked.value) return;
  setDriverParam({ ...cur, formula }, tr("编辑函数表达式", "Edit formula"));
}

function insertToken(token: string) {
  const cur = activeExpr.value;
  if (!cur || locked.value) return;
  const el = formulaInputEl.value;
  const str = cur.formula;
  const start = el?.selectionStart ?? str.length;
  const end = el?.selectionEnd ?? str.length;
  const next = str.slice(0, start) + token + str.slice(end);
  updateExpr(next);
}

async function bakeToCurve() {
  if (!clip.value || !fx.value || !previewParamKey.value || locked.value) return;
  try {
    const maxPoints = Math.max(32, previewSteps.value?.length ?? 0);
    const pts = await bakeParamToCurve(clip.value.id, previewParamKey.value, maxPoints, copy(fx.value));
    if (pts.length) {
      setDriverParam({ source: "curve", points: pts }, tr("烘焙函数为手绘曲线", "Bake to curve"));
      curveTool.value = "point";
    }
  } catch (e) {
    previewErr.value = String(e);
  }
}

// ============================================================================
// Color gradient stops editor
// ============================================================================
const selectedStopIdx = ref(0);
const activeGradient = computed<ColorGradient | undefined>(() =>
  activeMeta.value?.kind === "color" && isGradientColor(rawValue.value)
    ? (rawValue.value as ColorGradient)
    : undefined,
);

function updateStop(idx: number, patch: Partial<{ at: number; color: string }>) {
  const g = activeGradient.value;
  if (!g || locked.value) return;
  const stops = g.stops.map((st, i) => (i === idx ? { ...st, ...patch } : { ...st }));
  stops.sort((a, b) => a.at - b.at);
  setParamValue({ ...g, stops }, tr("调整渐变色标", "Edit gradient stop"));
}

function addStop() {
  const g = activeGradient.value;
  if (!g || locked.value) return;
  const stops = [...g.stops.map((st) => ({ ...st })), { at: 0.5, color: "#FFFFFF" }];
  stops.sort((a, b) => a.at - b.at);
  selectedStopIdx.value = stops.findIndex((st) => Math.abs(st.at - 0.5) < 1e-4);
  setParamValue({ ...g, stops }, tr("添加渐变色标", "Add gradient stop"));
}

function removeStop(idx: number) {
  const g = activeGradient.value;
  if (!g || locked.value || g.stops.length <= 2) return;
  const stops = g.stops.filter((_, i) => i !== idx);
  selectedStopIdx.value = Math.min(selectedStopIdx.value, stops.length - 1);
  setParamValue({ ...g, stops }, tr("删除渐变色标", "Delete gradient stop"));
}

const gradientPresets = [
  { name: tr("蓝→粉", "Blue→Pink"), stops: [{ at: 0, color: "#38BDF8" }, { at: 1, color: "#FF66AA" }] },
  { name: tr("青→炽红", "Cyan→Red"), stops: [{ at: 0, color: "#00E5FF" }, { at: 1, color: "#FF1E56" }] },
  { name: tr("琥珀→白", "Amber→White"), stops: [{ at: 0, color: "#F59E0B" }, { at: 1, color: "#FFFFFF" }] },
  { name: tr("蓝→紫→粉", "Blue→Violet→Pink"), stops: [{ at: 0, color: "#2563EB" }, { at: 0.5, color: "#A855F7" }, { at: 1, color: "#FF4D94" }] },
];

function applyGradientPreset(stops: { at: number; color: string }[]) {
  const g = activeGradient.value;
  if (!g || locked.value) return;
  setParamValue({ ...g, stops: stops.map((st) => ({ ...st })) }, tr("应用渐变预设", "Apply gradient preset"));
}

// ============================================================================
// Audio low-pass energy extraction & inline ADSR controls
// ============================================================================
const extracting = ref(false);
const adsrOpen = ref(false);
const adsrDraft = ref<Adsr>({
  threshold: 0.28,
  attack_ms: 10,
  decay_ms: 90,
  sustain: 0.35,
  release_ms: 140,
});
const cutoffDraft = ref(150);

watch(
  () => s.p?.media?.energy,
  (e) => {
    if (e) {
      adsrDraft.value = { ...e.adsr };
      cutoffDraft.value = e.cutoff_hz;
    }
  },
  { immediate: true },
);

async function applyAudioSource() {
  const media = s.p?.media;
  if (!media || extracting.value) return;
  extracting.value = true;
  previewErr.value = "";
  try {
    const hz = Math.max(26, Math.min(7900, Math.round(cutoffDraft.value)));
    const levels =
      media.energy?.cutoff_hz === hz ? media.energy.levels : await extractEnergy(media.path, hz);
    media.energy = { cutoff_hz: hz, adsr: { ...adsrDraft.value }, levels };
    await edit(true, tr("更新低频调制源", "Update low-frequency source"));
    void refreshPreview();
  } catch (e) {
    previewErr.value = String(e);
  } finally {
    extracting.value = false;
  }
}

// ============================================================================
// Loop audition & keyboard shortcuts inside dialog
// ============================================================================
async function toggleLoopPlay() {
  const b = clip.value && bandIndex.get(clip.value.id);
  if (snap.value.playing) {
    await play();
    return;
  }
  if (b) {
    await send("work_area", { area: { in_ms: b.start, out_ms: b.end, enabled: true } });
    if (playheadMs.value < b.start || playheadMs.value >= b.end) {
      await seek(b.start);
    }
  }
  await play();
}

function handleKey(e: KeyboardEvent) {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeParamEditor();
    return;
  }
  if (e.code === "Space") {
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, select")) return;
    e.preventDefault();
    e.stopPropagation();
    void toggleLoopPlay();
  }
}

onMounted(() => window.addEventListener("keydown", handleKey, true));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleKey, true);
  // Prevent stray focus on menu buttons after closing dialog
  (document.activeElement as HTMLElement | null)?.blur?.();
});

function fixtureRgb(id: string) {
  const { frame } = snap.value;
  if (frame.legacy_blink_dark?.[id] === true) return "rgb(0,0,0)";
  const c = frame.fixtures[id];
  return c ? `rgb(${c.r},${c.g},${c.b})` : "rgb(20,24,33)";
}

function liveDisplayFor(meta: { key: string; kind: "color" | "number" }) {
  const lp = liveParams.value;
  if (meta.kind === "color") {
    return lp?.colors[meta.key] ?? resolveColorHex(s.p, (fx.value as Record<string, unknown>)[meta.key] as ColorParam);
  }
  const val = lp?.numbers[meta.key];
  if (val !== undefined) return formatParamValue(meta.key, val);
  const raw = (fx.value as Record<string, unknown>)[meta.key];
  return typeof raw === "number" ? formatParamValue(meta.key, raw) : "—";
}

function paramKindFor(meta: { key: string; kind: "color" | "number" }): ParamSourceKind {
  if (!fx.value) return "const";
  const v = (fx.value as Record<string, unknown>)[meta.key];
  return meta.kind === "color" ? colorSourceKind(v as ColorParam) : paramSourceKind(v as Param);
}

function paramBadgeLabel(meta: { key: string; kind: "color" | "number" }): string {
  if (!fx.value) return sourceLabel("const");
  const v = (fx.value as Record<string, unknown>)[meta.key];
  if (meta.kind === "color" && isHsvColor(v)) return "HSV";
  return sourceLabel(paramKindFor(meta));
}

function hsvChannelLive(ch: HsvChannel): string {
  if (!activeMeta.value || !activeHsv.value) return "—";
  const liveVal = liveParams.value?.numbers[`${activeMeta.value.key}.${ch}`];
  const raw = activeHsv.value[ch];
  const num = liveVal ?? (typeof raw === "number" ? raw : undefined);
  return num !== undefined ? formatParamValue(ch, num) : "—";
}

const activeLiveNum = computed(() => {
  const meta = activeMeta.value;
  if (!meta) return undefined;
  if (meta.kind === "color") {
    if (activeColorMode.value === "hsv") {
      return liveParams.value?.numbers[`${meta.key}.${activeHsvChannel.value}`];
    }
    return liveParams.value?.numbers[meta.key + ".position"];
  }
  return liveParams.value?.numbers[meta.key];
});

const activeLiveHex = computed(() => {
  const meta = activeMeta.value;
  if (!meta || meta.kind !== "color") return "";
  return liveParams.value?.colors[meta.key] ?? resolveColorHex(s.p, rawValue.value as ColorParam);
});
</script>

<template>
  <div class="param-backdrop" role="dialog" aria-modal="true" @mousedown.self="closeParamEditor">
    <div class="param-modal" v-if="clip && fx">
      <header class="pm-head">
        <div class="pm-title">
          <Sparkles class="ico" />
          <b>{{ clip.name || tr("未命名片段", "Untitled clip") }}</b>
          <span class="pill">{{ fx.type }}</span>
          <span v-if="manual" class="pill amber">{{ tr("现场覆盖", "Live override") }}</span>
          <span v-if="locked" class="pill danger">{{ tr("已锁定只读", "Locked") }}</span>
        </div>
        <div class="pm-actions">
          <button
            type="button"
            class="audition-btn"
            :class="{ playing: snap.playing }"
            :title="tr('循环试播当前片段 (Space)', 'Loop clip preview (Space)')"
            @click="toggleLoopPlay"
          >
            <Pause v-if="snap.playing" /><Play v-else />
            {{ snap.playing ? tr("暂停", "Pause") : tr("循环试播", "Loop clip") }}
          </button>
          <div class="mini-stage" :title="tr('实时 2D 舞台预览', 'Live mini stage preview')">
            <span
              v-for="f in s.p?.fixtures ?? []"
              :key="f.id"
              class="mini-lamp"
              :style="{
                left: 8 + f.x * 84 + '%',
                top: 15 + f.y * 70 + '%',
                backgroundColor: fixtureRgb(f.id),
                boxShadow: `0 0 8px ${fixtureRgb(f.id)}`,
              }"
            />
          </div>
          <button type="button" class="close-btn" :title="tr('关闭 (Esc)', 'Close (Esc)')" @click="closeParamEditor">
            <X />
          </button>
        </div>
      </header>

      <div class="pm-body">
        <!-- Left parameter selector -->
        <aside class="pm-sidebar">
          <div class="sb-label">{{ tr("效果参数", "Parameters") }}</div>
          <button
            v-for="item in paramsList"
            :key="item.key"
            type="button"
            class="param-item"
            :class="{ active: activeKey === item.key }"
            @click="activeKey = item.key"
          >
            <div class="pi-top">
              <span class="pi-name">{{ item.label }}</span>
              <span class="src-tag" :class="'src-' + paramKindFor(item)">
                {{ paramBadgeLabel(item) }}
              </span>
            </div>
            <div class="pi-val">
              <span
                v-if="item.kind === 'color'"
                class="live-dot"
                :style="{ background: liveDisplayFor(item) }"
              />
              <small>{{ liveDisplayFor(item) }}</small>
            </div>
          </button>
          <div class="sb-footer" v-if="preview">
            <small>{{ time(preview.start_ms) }} – {{ time(preview.end_ms) }}</small>
            <small v-if="liveParams">
              {{ tr("低频", "Bass") }} {{ Math.round(liveParams.bass * 100) }}% · ADSR
              {{ Math.round(liveParams.adsr * 100) }}%
            </small>
          </div>
        </aside>

        <!-- Right visual editor -->
        <main class="pm-main" v-if="activeMeta">
          <!-- Top-level Color Mode Bar (Fixed / Gradient / HSV 3-channel) -->
          <div v-if="activeMeta.kind === 'color'" class="color-mode-bar">
            <span class="editing-name">{{ activeMeta.label }}</span>
            <div class="mode-tabs">
              <button
                type="button"
                :disabled="locked"
                :class="{ active: activeColorMode === 'fixed' }"
                @click="switchColorMode('fixed')"
              >
                {{ tr("固定色", "Fixed") }}
              </button>
              <button
                type="button"
                :disabled="locked"
                :class="{ active: activeColorMode === 'gradient' }"
                @click="switchColorMode('gradient')"
              >
                {{ tr("渐变驱动", "Gradient") }}
              </button>
              <button
                type="button"
                :disabled="locked"
                :class="{ active: activeColorMode === 'hsv' }"
                @click="switchColorMode('hsv')"
              >
                {{ tr("HSV 三通道", "HSV Channels") }}
              </button>
            </div>
            <div class="live-badge">
              <span class="live-dot" :style="{ background: activeLiveHex }" />
              <span>{{ tr("实时", "Live") }}</span>
              <b>{{ activeLiveHex }}</b>
            </div>
          </div>

          <!-- HSV 3-Channel Selector Cards -->
          <div v-if="activeMeta.kind === 'color' && activeColorMode === 'hsv' && activeHsv" class="hsv-channels">
            <button
              v-for="ch in ([
                { k: 'h' as HsvChannel, name: tr('H 色相 (0–360°)', 'H Hue (0–360°)') },
                { k: 's' as HsvChannel, name: tr('S 饱和度', 'S Saturation') },
                { k: 'v' as HsvChannel, name: tr('V 明度', 'V Value') },
              ])"
              :key="ch.k"
              type="button"
              class="hsv-card"
              :class="{ active: activeHsvChannel === ch.k }"
              @click="activeHsvChannel = ch.k"
            >
              <div class="hc-top">
                <b>{{ ch.name }}</b>
                <span class="src-tag" :class="'src-' + paramSourceKind(activeHsv[ch.k])">
                  {{ sourceLabel(paramSourceKind(activeHsv[ch.k])) }}
                </span>
              </div>
              <small class="hc-val">{{ hsvChannelLive(ch.k) }}</small>
            </button>
          </div>

          <!-- Driver Mode Bar (shown for numeric params, Gradient color, and selected HSV channel) -->
          <div v-if="activeMeta.kind !== 'color' || activeColorMode !== 'fixed'" class="mode-bar">
            <span class="editing-name" v-if="activeMeta.kind !== 'color'">{{ activeMeta.label }}</span>
            <span class="editing-sub" v-else-if="activeColorMode === 'hsv'">
              {{
                activeHsvChannel === "h"
                  ? tr("H 色相调制源", "Hue driver")
                  : activeHsvChannel === "s"
                    ? tr("S 饱和度调制源", "Saturation driver")
                    : tr("V 明度调制源", "Value driver")
              }}
            </span>
            <span class="editing-sub" v-else>{{ tr("渐变位置驱动", "Gradient driver") }}</span>
            <div class="mode-tabs">
              <button
                v-for="m in (activeColorMode === 'gradient'
                  ? (['direct', 'adsr', 'curve', 'expr'] as ParamSourceKind[])
                  : (['const', 'direct', 'adsr', 'curve', 'expr'] as ParamSourceKind[]))"
                :key="m"
                type="button"
                :disabled="locked"
                :class="{ active: activeMode === m }"
                @click="switchMode(m)"
              >
                {{
                  m === "const"
                    ? tr("常量", "Const")
                    : m === "direct"
                      ? tr("音频·直连", "Audio Direct")
                      : m === "adsr"
                        ? tr("音频·ADSR", "Audio ADSR")
                        : m === "curve"
                          ? tr("手绘曲线", "Hand Curve")
                          : tr("数学函数", "Math Expr")
                }}
              </button>
            </div>
            <div v-if="activeMeta.kind !== 'color'" class="live-badge">
              <span>{{ tr("实时", "Live") }}</span>
              <b>
                {{
                  activeLiveNum !== undefined
                    ? formatParamValue(activeMeta.key, activeLiveNum)
                    : "—"
                }}
              </b>
            </div>
          </div>

          <p v-if="editingDimmer && hasEnvelope" class="hint envelope-warning">
            {{
              tr(
                "时间线黄线是独立的亮度包络。这里的亮度会与包络相乘，切换到手绘曲线后仍会保留包络。",
                "The yellow timeline line is a separate envelope. It multiplies this dimmer value and stays in place when you switch to a hand-drawn curve.",
              )
            }}
          </p>
          <p v-else-if="editingDimmer && activeMode === 'curve' && !manual" class="hint">
            {{
              tr(
                "这里与时间线黄线共用同一组亮度关键帧。在任一处调整，另一处会同步更新。",
                "This curve and the yellow timeline line share dimmer keyframes. Edits in either view update both.",
              )
            }}
          </p>

          <!-- CONST MODE (Fixed Color, Constant Numeric Param, or Constant HSV Channel) -->
          <section
            v-if="
              (activeMeta.kind === 'color' && activeColorMode === 'fixed') ||
              activeMode === 'const'
            "
            class="const-panel"
          >
            <template v-if="activeMeta.kind === 'color' && activeColorMode === 'fixed'">
              <div class="row-ctrl">
                <label>{{ tr("固定颜色", "Fixed color") }}</label>
                <input
                  type="color"
                  :disabled="locked"
                  :value="resolveColorHex(s.p, rawValue as ColorParam)"
                  @input="setParamValue(($event.target as HTMLInputElement).value, tr('修改颜色', 'Color'))"
                />
                <code>{{ resolveColorHex(s.p, rawValue as ColorParam).toUpperCase() }}</code>
              </div>
              <div class="swatches">
                <button
                  v-for="p in s.p?.presets ?? []"
                  :key="p.id"
                  type="button"
                  class="swatch"
                  :disabled="locked"
                  :class="{ chosen: rawValue === 'preset:' + p.id }"
                  :style="{ background: p.color }"
                  :title="p.name"
                  @click="setParamValue('preset:' + p.id, tr('应用配色预设', 'Color preset'))"
                />
              </div>
              <p class="hint">
                {{
                  tr(
                    "切换到「渐变驱动」可让颜色在多色带间过渡；切换到「HSV 三通道」可分别对色相 H、饱和度 S、明度 V 独立接入音频、手绘或数学函数。",
                    "Switch to Gradient for multi-stop transitions, or HSV Channels to modulate Hue, Saturation, and Value independently.",
                  )
                }}
              </p>
            </template>
            <template v-else>
              <div
                v-if="activeMeta.kind === 'color' && activeColorMode === 'hsv' && colorRibbonCss"
                class="color-ribbon standalone-ribbon"
                :style="{ background: colorRibbonCss }"
              />
              <div class="row-ctrl">
                <label>
                  {{
                    activeMeta.kind === "color" && activeColorMode === "hsv"
                      ? activeHsvChannel === "h"
                        ? tr("H 色相", "Hue")
                        : activeHsvChannel === "s"
                          ? tr("S 饱和度", "Saturation")
                          : tr("V 明度", "Value")
                      : activeMeta.label
                  }}
                </label>
                <input
                  class="wide-range"
                  :class="{ 'hue-range': activeColorMode === 'hsv' && activeHsvChannel === 'h' }"
                  type="range"
                  :disabled="locked"
                  :min="range.min"
                  :max="range.max"
                  :step="range.step"
                  :value="typeof driverParam === 'number' ? driverParam : range.min"
                  @input="setDriverParam(Number(($event.target as HTMLInputElement).value), activeMeta.label)"
                />
                <input
                  class="num-box"
                  type="number"
                  :disabled="locked"
                  :min="range.min"
                  :max="range.max"
                  :step="range.step"
                  :value="typeof driverParam === 'number' ? driverParam : range.min"
                  @change="setDriverParam(Number(($event.target as HTMLInputElement).value), activeMeta.label)"
                />
                <small>{{ range.unit }}</small>
              </div>
            </template>
          </section>

          <!-- DYNAMIC MODES (Audio / Curve / Expr) -->
          <template v-else>
            <!-- Color Gradient Stop Editor -->
            <section v-if="activeMeta.kind === 'color' && activeGradient" class="gradient-box">
              <div class="grad-head">
                <span>{{ tr("渐变色带（下方驱动源输出 0–1 决定取色位置）", "Color gradient (0–1 driver selects color)") }}</span>
                <div class="grad-presets">
                  <button
                    v-for="gp in gradientPresets"
                    :key="gp.name"
                    type="button"
                    class="mini-btn"
                    :disabled="locked"
                    @click="applyGradientPreset(gp.stops)"
                  >
                    {{ gp.name }}
                  </button>
                  <button type="button" class="mini-btn accent" :disabled="locked" @click="addStop">
                    <Plus />{{ tr("加色标", "Stop") }}
                  </button>
                </div>
              </div>
              <div class="grad-bar" :style="{ background: gradientCss(s.p, activeGradient) }">
                <div
                  v-if="activeLiveNum !== undefined"
                  class="grad-needle"
                  :style="{ left: activeLiveNum * 100 + '%' }"
                />
                <button
                  v-for="(st, i) in activeGradient.stops"
                  :key="i"
                  type="button"
                  class="grad-stop"
                  :class="{ selected: selectedStopIdx === i }"
                  :style="{ left: st.at * 100 + '%', background: resolveColorHex(s.p, st.color) }"
                  @click="selectedStopIdx = i"
                />
              </div>
              <div class="stop-editor" v-if="activeGradient.stops[selectedStopIdx]">
                <label>
                  {{ tr("位置", "Pos") }}
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    :disabled="locked"
                    :value="activeGradient.stops[selectedStopIdx].at"
                    @input="updateStop(selectedStopIdx, { at: Number(($event.target as HTMLInputElement).value) })"
                  />
                  <small>{{ Math.round(activeGradient.stops[selectedStopIdx].at * 100) }}%</small>
                </label>
                <input
                  type="color"
                  :disabled="locked"
                  :value="resolveColorHex(s.p, activeGradient.stops[selectedStopIdx].color)"
                  @input="updateStop(selectedStopIdx, { color: ($event.target as HTMLInputElement).value })"
                />
                <button
                  v-for="p in s.p?.presets ?? []"
                  :key="p.id"
                  type="button"
                  class="swatch sm"
                  :disabled="locked"
                  :style="{ background: p.color }"
                  :title="p.name"
                  @click="updateStop(selectedStopIdx, { color: 'preset:' + p.id })"
                />
                <button
                  type="button"
                  class="mini-btn danger"
                  :disabled="locked || activeGradient.stops.length <= 2"
                  @click="removeStop(selectedStopIdx)"
                >
                  <Trash2 />
                </button>
              </div>
            </section>

            <!-- Audio Energy Missing Notice -->
            <div
              v-if="
                !s.p?.media?.energy &&
                (activeMode === 'direct' || activeMode === 'adsr' || activeMode === 'expr')
              "
              class="energy-notice"
            >
              <span v-if="!s.p?.media">{{ tr("工程尚未导入音视频，音频变量 bass/adsr 为 0。", "No media linked yet; bass/adsr evaluate to 0.") }}</span>
              <template v-else>
                <span>{{ tr("尚未提取低频能量，点击即可自动提取并联动底鼓：", "Extract low-pass audio energy to drive bass/adsr:") }}</span>
                <button type="button" class="mini-btn accent" :disabled="extracting" @click="applyAudioSource">
                  {{ extracting ? tr("提取中…", "Extracting…") : tr("提取低频能量", "Extract bass energy") }}
                </button>
              </template>
            </div>

            <!-- Curve Toolbar (only in Curve mode) -->
            <div v-if="activeMode === 'curve'" class="sub-bar">
              <div class="seg">
                <button
                  type="button"
                  :class="{ active: curveTool === 'pen' }"
                  @click="curveTool = 'pen'"
                >
                  <Pencil />{{ tr("画笔涂鸦", "Pen draw") }}
                </button>
                <button
                  type="button"
                  :class="{ active: curveTool === 'point' }"
                  @click="curveTool = 'point'"
                >
                  <Diamond />{{ tr("拖关键帧", "Edit points") }}
                </button>
              </div>
              <select
                v-if="curvePoints[selectedPointIdx]"
                class="interp-sel"
                :disabled="locked"
                :value="curvePoints[selectedPointIdx].interp ?? 'linear'"
                @change="setPointInterp(($event.target as HTMLSelectElement).value as Interpolation)"
              >
                <option value="linear">{{ tr("线性", "Linear") }}</option>
                <option value="ease_in_out">{{ tr("缓入缓出", "Ease in/out") }}</option>
                <option value="hold">{{ tr("保持阶梯", "Hold step") }}</option>
              </select>
              <div class="preset-btns">
                <button type="button" class="mini-btn" :disabled="locked" @click="applyCurvePreset('rampUp')">{{ tr("渐强", "Ramp ↗") }}</button>
                <button type="button" class="mini-btn" :disabled="locked" @click="applyCurvePreset('rampDown')">{{ tr("渐弱", "Ramp ↘") }}</button>
                <button type="button" class="mini-btn" :disabled="locked" @click="applyCurvePreset('wave')">{{ tr("波浪", "Wave") }}</button>
                <button type="button" class="mini-btn" :disabled="locked" @click="applyCurvePreset('pulse')">{{ tr("脉冲", "Pulse") }}</button>
                <button type="button" class="mini-btn" :disabled="locked" @click="applyCurvePreset('steps')">{{ tr("阶梯", "Steps") }}</button>
              </div>
            </div>

            <!-- Audio Mapping Controls (Direct / ADSR) -->
            <div
              v-if="(activeMode === 'direct' || activeMode === 'adsr') && isModParam(driverParam) && driverParam.source === 'audio'"
              class="sub-bar"
            >
              <label class="inline-num">
                {{ tr("静默值 (min)", "Low (min)") }}
                <input
                  type="number"
                  :disabled="locked"
                  :min="range.min"
                  :max="range.max"
                  :step="range.step"
                  :value="driverParam.min"
                  @change="
                    setDriverParam(
                      { ...driverParam, min: Number(($event.target as HTMLInputElement).value) },
                      tr('修改调制下限', 'Audio min'),
                    )
                  "
                />
              </label>
              <label class="inline-num">
                {{ tr("峰值 (max)", "Peak (max)") }}
                <input
                  type="number"
                  :disabled="locked"
                  :min="range.min"
                  :max="range.max"
                  :step="range.step"
                  :value="driverParam.max"
                  @change="
                    setDriverParam(
                      { ...driverParam, max: Number(($event.target as HTMLInputElement).value) },
                      tr('修改调制上限', 'Audio max'),
                    )
                  "
                />
              </label>
              <button
                type="button"
                class="mini-btn"
                :disabled="locked"
                :title="tr('反转低/高映射（如鼓点越强周期越短）', 'Invert min and max')"
                @click="
                  setDriverParam(
                    { ...driverParam, min: driverParam.max, max: driverParam.min },
                    tr('反转映射区间', 'Invert audio range'),
                  )
                "
              >
                <ArrowLeftRight />{{ tr("反转", "Invert") }}
              </button>
              <button
                type="button"
                class="mini-btn"
                :disabled="locked || !s.p?.media?.energy"
                @click="bakeToCurve"
              >
                <Wand2 />{{ tr("烘焙为手绘", "Bake to curve") }}
              </button>
              <button
                type="button"
                class="mini-btn"
                :class="{ active: adsrOpen }"
                @click="adsrOpen = !adsrOpen"
              >
                {{ tr("ADSR 设置", "ADSR Setup") }}
              </button>
            </div>

            <!-- Formula Controls (Expr mode) -->
            <div v-if="activeExpr" class="expr-box">
              <div class="expr-clock">
                <strong>{{ tr("歌曲拍线", "Song grid") }}</strong>
                <small>{{ beatClockHint }}</small>
              </div>
              <div class="expr-row">
                <span class="fn-prefix">f =</span>
                <input
                  ref="formulaInputEl"
                  class="formula-input"
                  type="text"
                  spellcheck="false"
                  :disabled="locked"
                  :value="activeExpr.formula"
                  :placeholder="tr('例如: clamp(0.25 + 0.75 * u * adsr, 0, 1)', 'e.g. clamp(0.25 + 0.75 * u * adsr, 0, 1)')"
                  @input="updateExpr(($event.target as HTMLInputElement).value)"
                />
                <button
                  type="button"
                  class="mini-btn accent"
                  :disabled="locked || !!previewErr"
                  :title="tr('将公式采样转为可手画修改的曲线', 'Bake formula into editable hand-drawn curve')"
                  @click="bakeToCurve"
                >
                  <Wand2 />{{ tr("烘焙为手绘", "Bake to curve") }}
                </button>
              </div>
              <div class="expr-chips">
                <button
                  v-for="tok in exprTokens"
                  :key="tok"
                  type="button"
                  class="chip"
                  :disabled="locked"
                  @click="insertToken(tok)"
                >
                  {{ tok }}
                </button>
              </div>
              <div class="expr-templates">
                <small>{{ tr("常用模板：", "Templates:") }}</small>
                <button
                  v-for="tpl in exprTemplates"
                  :key="tpl.name"
                  type="button"
                  class="mini-btn"
                  :disabled="locked"
                  @click="updateExpr(tpl.expr)"
                >
                  {{ tpl.name }}
                </button>
              </div>
            </div>

            <!-- Large Interactive Visual Canvas -->
            <div class="canvas-wrap">
              <div
                v-if="activeMeta.kind === 'color' && colorRibbonCss"
                class="color-ribbon"
                :style="{
                  background: colorRibbonCss,
                  marginLeft: (PAD_L / W) * 100 + '%',
                  width: (PLOT_W / W) * 100 + '%',
                }"
              />
              <svg
                ref="canvasEl"
                class="plot-svg"
                :class="{ pen: activeMode === 'curve' && curveTool === 'pen' && !locked }"
                :viewBox="`0 0 ${W} ${H}`"
                preserveAspectRatio="none"
                @pointerdown="onCanvasPointerDown"
                @pointermove="onCanvasPointerMove"
                @pointerup="onCanvasPointerUp"
                @pointercancel="onCanvasPointerUp"
                @dblclick="onCanvasDblClick"
              >
                <!-- Horizontal reference lines + Y axis labels -->
                <g v-for="frac in [0, 0.5, 1]" :key="frac">
                  <line
                    :x1="PAD_L"
                    :x2="PAD_L + PLOT_W"
                    :y1="PAD_T + (1 - frac) * PLOT_H"
                    :y2="PAD_T + (1 - frac) * PLOT_H"
                    stroke="#242c3c"
                    stroke-width="1"
                  />
                  <text
                    :x="PAD_L - 6"
                    :y="PAD_T + (1 - frac) * PLOT_H + 3.5"
                    text-anchor="end"
                    class="axis-txt"
                  >
                    {{
                      formatParamValue(
                        activeColorMode === "hsv"
                          ? activeHsvChannel
                          : activeMeta.kind === "color"
                            ? "dimmer"
                            : activeMeta.key,
                        plotBounds.lo + frac * (plotBounds.hi - plotBounds.lo),
                      )
                    }}
                  </text>
                </g>

                <!-- Beat / bar grid lines -->
                <g v-for="{ x, major, label } in beatGrid" :key="x" class="beat-tick">
                  <line
                    :x1="x"
                    :x2="x"
                    :y1="PAD_T"
                    :y2="PAD_T + PLOT_H"
                    :stroke="major ? '#2a3750' : '#1c2433'"
                    :stroke-width="major ? 1 : 0.7"
                  />
                  <text v-if="label" :x="Math.min(x, W - label.length * 3)" :y="H - 5" text-anchor="middle" class="axis-txt">
                    {{ label }}
                  </text>
                </g>

                <!-- Low-pass bass waveform reference underlay -->
                <polygon
                  v-if="bassPolygon"
                  :points="bassPolygon"
                  fill="#38bdf822"
                  stroke="#38bdf866"
                  stroke-width="0.9"
                />

                <!-- ADSR reference trace (visible in Audio modes or when formula uses adsr) -->
                <polyline
                  v-if="adsrPolyline && (activeMode === 'adsr' || activeMode === 'direct')"
                  :points="adsrPolyline"
                  fill="none"
                  stroke="#f59e0b88"
                  stroke-width="1.2"
                  stroke-dasharray="3 2"
                />

                <!-- ADSR threshold line in Audio mode -->
                <line
                  v-if="s.p?.media?.energy && activeMode === 'adsr'"
                  :x1="PAD_L"
                  :x2="PAD_L + PLOT_W"
                  :y1="PAD_T + (1 - s.p.media.energy.adsr.threshold) * PLOT_H"
                  :y2="PAD_T + (1 - s.p.media.energy.adsr.threshold) * PLOT_H"
                  stroke="#f59e0b66"
                  stroke-dasharray="4 4"
                />

                <!-- Final Parameter Output Curve -->
                <polyline
                  v-if="outputPolyline"
                  :points="outputPolyline"
                  fill="none"
                  stroke="#60a5fa"
                  stroke-width="2.2"
                  stroke-linejoin="round"
                />

                <!-- Freehand drawing stroke preview -->
                <polyline
                  v-if="strokePolyline"
                  :points="strokePolyline"
                  fill="none"
                  stroke="#fde047"
                  stroke-width="2.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />

                <!-- Interactive Curve Keyframe Handles -->
                <g v-if="activeMode === 'curve'">
                  <g
                    v-for="(pt, i) in curvePoints"
                    :key="i"
                    class="pt-handle"
                    :transform="`translate(${toX(pt.t)}, ${toY(pt.v)})`"
                    @pointerdown.stop="startPointDrag($event, i)"
                    @dblclick.stop
                    @contextmenu.prevent.stop="removeCurvePoint(i)"
                  >
                    <rect
                      x="-5.5"
                      y="-5.5"
                      width="11"
                      height="11"
                      transform="rotate(45)"
                      :fill="selectedPointIdx === i ? '#fde047' : '#38bdf8'"
                      stroke="#0d1117"
                      stroke-width="1.5"
                    />
                  </g>
                </g>

                <!-- Live Playhead Cursor -->
                <line
                  v-if="playheadU >= 0 && playheadU <= 1"
                  :x1="toX(playheadU)"
                  :x2="toX(playheadU)"
                  :y1="PAD_T"
                  :y2="PAD_T + PLOT_H"
                  stroke="#ffffffcc"
                  stroke-width="1.4"
                />
              </svg>
              <div class="canvas-legend">
                <span class="lg-out">━ {{ editingDimmer ? tr("参数亮度", "Dimmer") : tr("最终输出", "Output") }}</span>
                <span class="lg-bass">■ {{ tr("低通鼓点底图", "Bass underlay") }}</span>
                <span v-if="activeMode === 'curve' && curveTool === 'pen'">
                  {{ tr("按住鼠标直接涂画曲线，松手自动抽稀为可微调关键帧", "Drag to draw freehand; release to simplify into keyframes") }}
                </span>
                <span v-else-if="activeMode === 'curve'">
                  {{ tr("拖动菱形调点 · 双击空白加点 · 右键菱形删点", "Drag diamonds · Double-click to add · Right-click to delete") }}
                </span>
                <span v-else>{{ tr("点击画布任意位置跳转播放头", "Click canvas to seek playhead") }}</span>
              </div>
            </div>

            <!-- Inline ADSR Tuning Drawer -->
            <div v-if="adsrOpen && s.p?.media" class="adsr-drawer">
              <div class="adsr-grid">
                <label>
                  <span>{{ tr("截止 Hz", "Cutoff") }}</span>
                  <input type="number" min="26" max="7900" v-model.number="cutoffDraft" />
                </label>
                <label>
                  <span>{{ tr("门限", "Gate") }} {{ Math.round(adsrDraft.threshold * 100) }}%</span>
                  <input type="range" min="0.01" max="1" step="0.01" v-model.number="adsrDraft.threshold" />
                </label>
                <label>
                  <span>A {{ adsrDraft.attack_ms }}ms</span>
                  <input type="range" min="0" max="500" step="10" v-model.number="adsrDraft.attack_ms" />
                </label>
                <label>
                  <span>D {{ adsrDraft.decay_ms }}ms</span>
                  <input type="range" min="0" max="1200" step="10" v-model.number="adsrDraft.decay_ms" />
                </label>
                <label>
                  <span>S {{ Math.round(adsrDraft.sustain * 100) }}%</span>
                  <input type="range" min="0" max="1" step="0.01" v-model.number="adsrDraft.sustain" />
                </label>
                <label>
                  <span>R {{ adsrDraft.release_ms }}ms</span>
                  <input type="range" min="0" max="2000" step="10" v-model.number="adsrDraft.release_ms" />
                </label>
              </div>
              <button type="button" class="mini-btn accent" :disabled="extracting" @click="applyAudioSource">
                {{ extracting ? tr("处理中…", "Applying…") : tr("应用 ADSR 到工程", "Apply ADSR to project") }}
              </button>
            </div>

            <div v-if="previewErr" class="err-banner" role="alert">{{ previewErr }}</div>
          </template>
        </main>
      </div>
    </div>
  </div>
</template>

<style scoped>
.param-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(7, 10, 16, 0.72);
  display: grid;
  place-items: center;
  padding: 24px;
}
.param-modal {
  width: min(980px, 94vw);
  max-height: 88vh;
  background: #141923;
  border: 1px solid #2b3548;
  border-radius: 10px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: #e4eaf4;
}
.pm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: #10141c;
  border-bottom: 1px solid #242d3e;
  gap: 12px;
}
.pm-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.pm-title .ico {
  width: 16px;
  height: 16px;
  color: #60a5fa;
}
.pm-title b {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pill {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 99px;
  background: #1f293c;
  color: #93c5fd;
}
.pill.amber {
  background: #3d2c0b;
  color: #fbbf24;
}
.pill.danger {
  background: #3d141b;
  color: #fca5a5;
}
.pm-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.audition-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  font-size: 12px;
  background: #1d2b44;
  border: 1px solid #355284;
  color: #dbeafe;
  border-radius: 6px;
  cursor: pointer;
}
.audition-btn.playing {
  background: #2563eb;
  border-color: #60a5fa;
  color: #fff;
}
.audition-btn svg {
  width: 13px;
  height: 13px;
}
.mini-stage {
  position: relative;
  width: 84px;
  height: 30px;
  background: #080b10;
  border: 1px solid #263042;
  border-radius: 5px;
  overflow: hidden;
}
.mini-lamp {
  position: absolute;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  border: 1px solid rgba(255, 255, 255, 0.25);
}
.close-btn {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  background: transparent;
  border: 1px solid transparent;
  color: #9aa7bd;
  border-radius: 6px;
  cursor: pointer;
}
.close-btn:hover {
  background: #222a3a;
  color: #fff;
}
.pm-body {
  display: grid;
  grid-template-columns: 205px minmax(0, 1fr);
  min-height: 440px;
  overflow: hidden;
}
.pm-sidebar {
  background: #111620;
  border-right: 1px solid #242d3e;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
}
.sb-label {
  font-size: 11px;
  color: #7c8aa3;
  padding: 2px 4px 4px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.param-item {
  text-align: left;
  padding: 8px 9px;
  border-radius: 6px;
  background: #171d29;
  border: 1px solid #232c3d;
  color: #dbe4f2;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.param-item:hover {
  border-color: #364560;
}
.param-item.active {
  background: #1a2740;
  border-color: #4f8ef7;
}
.pi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.pi-name {
  font-size: 12px;
  font-weight: 600;
}
.src-tag {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #232b3b;
  color: #9aa7bd;
}
.src-tag.src-direct,
.src-tag.src-adsr {
  background: #3a290a;
  color: #fbbf24;
}
.src-tag.src-curve {
  background: #133128;
  color: #34d399;
}
.src-tag.src-expr {
  background: #291c42;
  color: #c084fc;
}
.pi-val {
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: Consolas, monospace;
  font-size: 11px;
  color: #9eb0cb;
}
.live-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.35);
  display: inline-block;
}
.sb-footer {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid #212a3a;
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: #7c8aa3;
  font-size: 11px;
  font-family: Consolas, monospace;
}
.pm-main {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow-y: auto;
}
.mode-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.editing-name {
  font-size: 14px;
  font-weight: 600;
}
.mode-tabs {
  display: inline-flex;
  background: #0d1118;
  border: 1px solid #242d3e;
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}
.mode-tabs button {
  padding: 4px 9px;
  font-size: 12px;
  background: transparent;
  border: none;
  color: #94a3b8;
  border-radius: 4px;
  cursor: pointer;
}
.mode-tabs button.active {
  background: #2563eb;
  color: #fff;
}
.live-badge {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #101622;
  border: 1px solid #273247;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
  color: #94a3b8;
}
.live-badge b {
  color: #f8fafc;
  font-family: Consolas, monospace;
}
.const-panel {
  background: #10151f;
  border: 1px solid #232c3d;
  border-radius: 8px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.row-ctrl {
  display: flex;
  align-items: center;
  gap: 10px;
}
.wide-range {
  flex: 1;
}
.num-box {
  width: 78px;
}
.swatches {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.swatch {
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 2px solid transparent;
  cursor: pointer;
}
.swatch.sm {
  width: 18px;
  height: 18px;
}
.swatch.chosen {
  border-color: #fff;
}
.hint {
  margin: 0;
  font-size: 12px;
  color: #8b99b2;
}
.envelope-warning {
  color: #fcd674;
}
.gradient-box {
  background: #10151f;
  border: 1px solid #232c3d;
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.grad-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #94a3b8;
}
.grad-presets {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.grad-bar {
  position: relative;
  height: 22px;
  border-radius: 5px;
  border: 1px solid #334155;
}
.grad-needle {
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 2px;
  background: #fff;
  box-shadow: 0 0 6px #000;
  pointer-events: none;
}
.grad-stop {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  min-width: 14px;
  min-height: 14px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  border: 2px solid #0f172a;
  box-shadow: 0 0 0 1px #94a3b8;
  cursor: pointer;
  padding: 0;
}
.grad-stop.selected {
  box-shadow: 0 0 0 2px #fde047;
  transform: translate(-50%, -50%) scale(1.18);
}
.stop-editor {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.stop-editor label {
  display: flex;
  align-items: center;
  gap: 6px;
}
.energy-notice {
  background: #2b210c;
  border: 1px solid #6b4e16;
  color: #fcd34d;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sub-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.seg {
  display: inline-flex;
  background: #0d1118;
  border: 1px solid #242d3e;
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}
.seg button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  font-size: 12px;
  background: transparent;
  border: none;
  color: #94a3b8;
  border-radius: 4px;
  cursor: pointer;
}
.seg button.active {
  background: #1d4ed8;
  color: #fff;
}
.seg button svg,
.mini-btn svg {
  width: 12px;
  height: 12px;
}
.interp-sel {
  font-size: 12px;
  padding: 4px 6px;
}
.preset-btns {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-left: auto;
}
.inline-num {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #b8c4d9;
}
.inline-num input {
  width: 70px;
}
.mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  font-size: 11px;
  background: #1b2230;
  border: 1px solid #2c364b;
  color: #d4deef;
  border-radius: 5px;
  cursor: pointer;
}
.mini-btn:hover:not(:disabled) {
  border-color: #4b5d7e;
}
.mini-btn.accent {
  background: #1e3a5f;
  border-color: #3b82f6;
  color: #dbeafe;
}
.mini-btn.active {
  background: #2563eb;
  color: #fff;
}
.mini-btn.danger {
  color: #fca5a5;
}
.expr-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  background: #10151f;
  border: 1px solid #232c3d;
  border-radius: 8px;
  padding: 9px 11px;
}
.expr-row,
.expr-clock {
  display: flex;
  align-items: center;
  gap: 8px;
}
.expr-clock {
  flex-wrap: wrap;
  color: #9eb0cb;
}
.expr-clock small {
  flex: 1 1 210px;
  font-size: 11px;
  overflow-wrap: anywhere;
}
.fn-prefix {
  font-family: Consolas, monospace;
  font-weight: 700;
  color: #c084fc;
}
.formula-input {
  flex: 1;
  font-family: Consolas, monospace;
  font-size: 13px;
  padding: 6px 8px;
  background: #0a0e16;
  border: 1px solid #2d3a52;
  color: #f1f5f9;
  border-radius: 5px;
}
.expr-chips,
.expr-templates {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.chip {
  font-family: Consolas, monospace;
  font-size: 11px;
  padding: 2px 6px;
  background: #192130;
  border: 1px solid #2a354a;
  color: #93c5fd;
  border-radius: 4px;
  cursor: pointer;
}
.chip:hover {
  border-color: #60a5fa;
}
.canvas-wrap {
  background: #0b0f17;
  border: 1px solid #232d40;
  border-radius: 8px;
  overflow: hidden;
}
.color-ribbon {
  height: 12px;
  border-bottom: 1px solid #1e2738;
}
.plot-svg {
  display: block;
  width: 100%;
  height: 215px;
  user-select: none;
  touch-action: none;
  cursor: crosshair;
}
.plot-svg.pen {
  cursor: crosshair;
}
.axis-txt {
  font-size: 10px;
  fill: #64748b;
  font-family: Consolas, monospace;
}
.pt-handle {
  cursor: grab;
}
.canvas-legend {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 10px;
  font-size: 11px;
  color: #7c8aa3;
  background: #0e131d;
  border-top: 1px solid #1d2536;
}
.lg-out {
  color: #60a5fa;
}
.lg-bass {
  color: #38bdf8;
}
.adsr-drawer {
  background: #10151f;
  border: 1px solid #242f44;
  border-radius: 8px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.adsr-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.adsr-grid label {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: #9eb0cb;
}
.err-banner {
  background: #3a141b;
  border: 1px solid #991b1b;
  color: #fecaca;
  padding: 7px 10px;
  border-radius: 6px;
  font-size: 12px;
}
.color-mode-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.editing-sub {
  font-size: 12px;
  color: #9eb0cb;
  font-weight: 600;
}
.hsv-channels {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.hsv-card {
  text-align: left;
  padding: 7px 10px;
  border-radius: 7px;
  background: #10151f;
  border: 1px solid #242e42;
  color: #dbe4f2;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.hsv-card:hover {
  border-color: #3a4c6b;
}
.hsv-card.active {
  background: #19263e;
  border-color: #60a5fa;
}
.hc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 12px;
}
.hc-val {
  font-family: Consolas, monospace;
  font-size: 11px;
  color: #93c5fd;
}
.standalone-ribbon {
  border-radius: 5px;
  border: 1px solid #2a354a;
}
.hue-range {
  accent-color: #f8fafc;
  background: linear-gradient(
    to right,
    #ff0000 0%,
    #ffff00 17%,
    #00ff00 33%,
    #00ffff 50%,
    #0000ff 67%,
    #ff00ff 83%,
    #ff0000 100%
  );
  height: 10px;
  border-radius: 99px;
}
</style>
