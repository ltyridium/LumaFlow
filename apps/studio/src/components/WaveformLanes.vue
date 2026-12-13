<script setup lang="ts">
import {
  computed,
  reactive,
  ref,
  shallowRef,
  watch,
  watchEffect,
  triggerRef,
  type CSSProperties,
} from "vue";
import {
  AudioLines,
  BarChart3,
  Check,
  Filter,
  Layers,
  Mic,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-vue-next";
import {
  ContextMenuRoot,
  ContextMenuTrigger,
  ContextMenuPortal,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { invoke } from "../api/studio";
import { audio, record, state } from "../stores/studio";
import { timelineLanes, tr } from "../stores/preferences";
import { Channel } from "@tauri-apps/api/core";
import SpectrumCanvas from "./SpectrumCanvas.vue";
import TimelineLane from "./TimelineLane.vue";
import { paintWave, WavePeaks, type WaveMode, type Viewport } from "./audioCanvas";
const props = defineProps<Viewport & { layerStyle?: CSSProperties }>();
defineEmits<{ scrub: [event: PointerEvent] }>();
const palettes = {
  ember: ["#090819", "#822a81", "#fb8061", "#fff6ad"],
  ocean: ["#440154", "#30678d", "#35b779", "#fde725"],
  mono: ["#10121b", "#f7f8ff"],
};
const colorsById = { ember: "magma", ocean: "viridis", mono: "channel" };
const key = "lumaflow.studio.audioLanes.v2";
const settings = reactive({
  cutoff: 100,
  mode: "lowpass" as WaveMode,
  fscale: "log",
  low: 20,
  high: 250,
  palette: "ember" as keyof typeof palettes,
});
const saved = localStorage.getItem(key);
if (saved) {
  const stored = JSON.parse(saved) ?? {};
  for (const key of Object.keys(settings)) {
    if (Object.hasOwn(stored, key)) Object.assign(settings, { [key]: stored[key] });
  }
}
watch(settings, () => localStorage.setItem(key, JSON.stringify(settings)));
const wave = ref<HTMLCanvasElement>();
const lowpass = shallowRef<WavePeaks>();
const full = computed(() => {
  const samples = audio.value?.waveform.full;
  return samples && new WavePeaks(new Uint8Array(samples));
});
const waveError = ref("");
const isWave = ref(true);
const form = ref(false);
const draft = reactive({ ...settings });
const presets = computed(() => [
  { low: 20, high: 250, name: tr("频谱 · 20–250 Hz 鼓点/低频", "20–250 Hz · Drums / Bass") },
  {
    low: 250,
    high: 4000,
    name: tr("频谱 · 250 Hz–4 kHz 人声/旋律", "250 Hz–4 kHz · Vocals / Melody"),
  },
  { low: 2000, high: 12000, name: tr("频谱 · 2–12 kHz 军鼓/高频", "2–12 kHz · Treble") },
]);
const selectedBand = computed(() =>
  presets.value.findIndex((p) => p.low === settings.low && p.high === settings.high),
);
const waveModes: WaveMode[] = ["lowpass", "overlay", "full"];
const waveBadge = computed(() => {
  if (settings.mode === "full") return tr("全频", "Full");
  const mode = settings.mode === "overlay" ? tr("叠加", "Mix") : tr("低通", "LP");
  return mode + " ≤" + settings.cutoff + " Hz";
});
function cycleWaveMode() {
  const idx = waveModes.indexOf(settings.mode);
  settings.mode = waveModes[(idx + 1) % waveModes.length];
}
const waveTitle = computed(() => {
  const modeText =
    settings.mode === "full"
      ? tr("全频波形", "Full waveform")
      : settings.mode === "overlay"
        ? tr("叠加波形", "Overlay") + ` (LP ≤ ${settings.cutoff} Hz)`
        : tr("低通波形", "Low-pass") + ` (≤ ${settings.cutoff} Hz)`;
  return `${modeText} · ${tr("点击切换，右键自定义", "Click to cycle, right-click for options")}`;
});
function cycleBand() {
  const next = presets.value[(selectedBand.value + 1) % presets.value.length];
  chooseBand(next.low, next.high);
}
const bandTitle = computed(() => {
  const current =
    selectedBand.value >= 0
      ? presets.value[selectedBand.value].name
      : `${tr("自定义频谱", "Custom")} ${settings.low}–${settings.high} Hz`;
  return `${current} · ${tr("点击切换频段，右键自定义", "Click to cycle band, right-click for options")}`;
});
const colors = computed(() => ({
  ember: tr("暖焰", "Ember"),
  ocean: tr("海蓝", "Ocean"),
  mono: tr("灰度", "Grayscale"),
}));
function chooseCutoff(cutoff: number) {
  settings.cutoff = cutoff;
  if (settings.mode === "full") settings.mode = "lowpass";
}
function chooseBand(low: number, high: number) {
  settings.low = low;
  settings.high = high;
}
function configure() {
  Object.assign(draft, settings);
  form.value = true;
}
function hideSpectrum() {
  timelineLanes.spectrum = false;
  state.status = tr(
    "已关闭频谱显示 · 可在「视图 → 时间轴轨道」重新开启",
    "Spectrum hidden · Re-enable in View → Timeline tracks",
  );
}
function apply() {
  if (isWave.value) chooseCutoff(draft.cutoff);
  else {
    chooseBand(draft.low, draft.high);
    settings.palette = draft.palette;
    settings.fscale = draft.fscale;
  }
  form.value = false;
}
const path = computed(() => state.p?.media?.path);
const duration = computed(
  () => state.p?.media?.duration_ms || audio.value?.report.duration_ms || 0,
);
// At high zoom a small movement of the navigator can uncover an entire
// viewport per frame. Reuse the zoom preview's peak sampling until it settles.
const fastPan = ref(false);
watch(
  () => props.left,
  (left, previous, cleanup) => {
    if (props.layerStyle || (!fastPan.value && Math.abs(left - previous) < 128)) {
      fastPan.value = false;
      return;
    }
    fastPan.value = true;
    const timer = window.setTimeout(() => (fastPan.value = false), 120);
    cleanup(() => clearTimeout(timer));
  },
);
// Keep the painted canvas at an absolute position. While it covers the visible
// audio, scrolling only moves the browser's viewport, with no sample reads.
const waveView = computed<Viewport & { preview: boolean }>((previous) => {
  const { left, width, scale } = props;
  const span = (duration.value * scale) / 1000;
  const pad = Math.min(512, Math.ceil(width / 2));
  const preview = !!props.layerStyle || fastPan.value;
  // A CSS zoom narrows the viewport in painted coordinates. Keep the larger
  // bitmap while it covers the preview, then reapply the size bound at rest.
  if (
    previous?.scale === scale &&
    (preview || (!previous.preview && previous.width <= width + 2 * pad + 1)) &&
    previous.left <= left &&
    previous.left + previous.width >= Math.min(left + width, span)
  )
    return previous;
  const start = previous ? Math.max(0, left - pad) : left;
  const extra = Math.max(0, Math.min(pad, Math.ceil(span - left - width)));
  return { left: start, width: left + width + extra - start, scale, preview };
});
const partial = ref(false);
const wantsLow = computed(() => timelineLanes.wave && settings.mode !== "full");
watch(
  [path, duration, () => settings.cutoff, wantsLow, () => timelineLanes.wave],
  async (
    [path, mediaDurationMs, cutoff, needed, enabled],
    [previous, prevMs, prevCutoff],
    cleanup,
  ) => {
    if (
      !enabled ||
      partial.value ||
      path !== previous ||
      prevMs !== mediaDurationMs ||
      cutoff !== prevCutoff
    )
      lowpass.value = undefined;
    partial.value = false;
    waveError.value = "";
    if (!needed || !path || !mediaDurationMs || lowpass.value) return;
    let active = true;
    let running = true;
    let pendingPaint = 0;
    cleanup(() => {
      active = false;
      if (pendingPaint) cancelAnimationFrame(pendingPaint);
      if (running) void invoke("cancel_audio", { lane: "wave" });
    });
    const progress = mediaDurationMs > 90000 ? new Channel<ArrayBuffer>() : undefined;
    if (progress) {
      let offset = 0;
      progress.onmessage = (chunk) => {
        if (!active || !running) return;
        const values = new Uint8Array(chunk);
        // Initial assignment paints immediately. Coalesce further chunks
        // without dropping any samples or delaying the completed waveform.
        const first = !lowpass.value;
        lowpass.value ??= new WavePeaks(new Uint8Array(Math.ceil(mediaDurationMs / 5)));
        lowpass.value.set(values, offset);
        const { left, width, scale } = waveView.value;
        const x = (offset * scale) / 200;
        offset += values.length;
        partial.value = true;
        if (!first && !pendingPaint && x <= left + width && (offset * scale) / 200 >= left) {
          pendingPaint = requestAnimationFrame(() => {
            pendingPaint = 0;
            if (active && running) triggerRef(lowpass);
          });
        }
      };
    }
    try {
      const raw = await invoke<ArrayBuffer>("lowpass", { path, cutoff, mediaDurationMs, progress });
      if (active) {
        lowpass.value = new WavePeaks(new Uint8Array(raw));
        partial.value = false;
      }
    } catch (e) {
      if (active) {
        waveError.value = String(e);
        lowpass.value = undefined;
        record(waveError.value, "error");
      }
    } finally {
      running = false;
      if (pendingPaint) cancelAnimationFrame(pendingPaint);
      pendingPaint = 0;
    }
  },
  { immediate: true },
);
const ready = computed(() =>
  settings.mode === "full"
    ? audio.value
    : lowpass.value || (settings.mode === "overlay" && audio.value),
);
const canvasStyle = computed(() => ({
  left: waveView.value.left + "px",
  width: waveView.value.width + "px",
}));
// Only the first paint needs a layout read. ResizeObserver tracks lane height
// independently of the canvas width and horizontal preview transform.
let waveHeight: number | undefined;
function paint() {
  if (!wave.value) return;
  waveHeight ??= wave.value.clientHeight;
  // Reduce the number of vertices only on a cache miss during a gesture.
  // Scaling all three coordinates keeps peaks at their media times.
  const view = waveView.value;
  const ratio = view.preview ? Math.min(1, 1280 / view.width) : 1;
  paintWave(
    wave.value,
    settings.mode !== "lowpass" ? full.value : undefined,
    settings.mode !== "full" ? lowpass.value : undefined,
    settings.mode,
    duration.value,
    { width: view.width * ratio, left: view.left * ratio, scale: view.scale * ratio },
    waveHeight,
  );
}
watchEffect(paint, { flush: "post" });
watch(
  wave,
  (el, _, cleanup) => {
    waveHeight = undefined;
    if (!el) return;
    const resize = new ResizeObserver(([entry]) => {
      if (el !== wave.value) return;
      waveHeight = Math.round(entry.contentRect.height);
      if (el.height !== Math.round(waveHeight * window.devicePixelRatio)) paint();
    });
    resize.observe(el);
    cleanup(() => resize.disconnect());
  },
  { flush: "sync" },
);
const status = computed(() =>
  state.analyzing
    ? tr("正在解析音频…", "Analyzing audio…")
    : state.analysisError
      ? tr("分析失败，详见「帮助 → 运行日志」", "Analysis failed. See Help → Event Log.")
      : tr("导入音视频后显示波形", "Import media to display the waveform"),
);
</script>
<template>
  <ContextMenuRoot>
    <ContextMenuTrigger as-child>
      <section class="audio-lanes" @contextmenu.stop>
        <TimelineLane
          v-if="timelineLanes.wave"
          lane-id="wave"
          :initial="54"
          :min="44"
          @contextmenu="isWave = true"
        >
          <template #label>
            <div class="track-label">
              <span>{{ tr("波形", "Wave") }}</span>
              <button
                class="icon-btn wave-toggle"
                :class="settings.mode"
                :data-mode="settings.mode"
                :aria-label="waveTitle"
                :title="waveTitle"
                @click="cycleWaveMode"
              >
                <Filter v-if="settings.mode === 'lowpass'" />
                <Layers v-else-if="settings.mode === 'overlay'" />
                <AudioLines v-else />
              </button>
              <div class="mode-badge" :class="settings.mode">
                {{ waveBadge }}
              </div>
            </div>
          </template>
          <div :style="layerStyle" @pointerdown="$emit('scrub', $event)">
            <canvas v-if="ready" ref="wave" :style="canvasStyle" />
            <small
              v-else
              :style="{ left: left + 'px' }"
              :title="waveError || state.analysisError"
              >{{
                waveError || (!audio ? status : tr("正在计算低通波形…", "Filtering waveform…"))
              }}</small
            >
            <small v-if="partial" :style="{ left: left + 'px' }">{{
              tr("正在提取波形…", "Loading waveform…")
            }}</small>
          </div>
        </TimelineLane>
        <TimelineLane
          v-if="timelineLanes.spectrum"
          lane-id="spectrum"
          :initial="72"
          :min="44"
          class="spectrum"
          @contextmenu="isWave = false"
        >
          <template #label>
            <div class="track-label">
              <span>{{ tr("频谱", "Spec") }}</span>
              <div class="icon-actions">
                <button
                  class="icon-btn band-toggle"
                  :data-band="selectedBand"
                  :aria-label="bandTitle"
                  :title="bandTitle"
                  @click="cycleBand"
                >
                  <BarChart3 v-if="selectedBand === 0" />
                  <Mic v-else-if="selectedBand === 1" />
                  <Sparkles v-else />
                </button>
                <button
                  class="icon-btn spec-config"
                  :aria-label="tr('频谱范围与配色设置', 'Spectrum range and palette')"
                  :title="tr('频谱范围与配色设置…', 'Spectrum range and palette…')"
                  @click="
                    isWave = false;
                    configure();
                  "
                >
                  <SlidersHorizontal />
                </button>
              </div>
              <div class="mode-badge">{{ settings.low }}–{{ settings.high }} Hz</div>
            </div>
          </template>
          <div :style="layerStyle" @pointerdown="$emit('scrub', $event)">
            <SpectrumCanvas
              v-if="path && duration"
              :path="path"
              :duration="duration"
              :scale="scale"
              :left="left"
              :width="width"
              :low="settings.low"
              :high="settings.high"
              :fscale="settings.fscale"
              :color="colorsById[settings.palette]"
            />
          </div>
        </TimelineLane>
      </section>
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent class="menu audio-menu" :collision-padding="8">
        <template v-if="isWave">
          <ContextMenuItem v-for="hz in [100, 180]" :key="hz" @select="chooseCutoff(hz)">
            <Check
              :style="{
                visibility:
                  settings.mode !== 'full' && settings.cutoff === hz ? 'visible' : 'hidden',
              }"
            />LP ≤ {{ hz }} Hz
          </ContextMenuItem>
        </template>
        <template v-else>
          <ContextMenuItem
            v-for="preset in presets.slice(0, 2)"
            :key="preset.low"
            @select="chooseBand(preset.low, preset.high)"
          >
            <Check
              :style="{
                visibility:
                  settings.low === preset.low && settings.high === preset.high
                    ? 'visible'
                    : 'hidden',
              }"
            />{{ preset.name }}
          </ContextMenuItem>
        </template>
        <ContextMenuSeparator />
        <ContextMenuItem @select="configure">
          <span class="indent" />
          {{
            isWave
              ? tr("设置低通截止频率", "Low-pass cutoff") + " (" + settings.cutoff + " Hz)…"
              : tr("频谱频率范围与配色设置…", "Spectrum range and palette…")
          }}
        </ContextMenuItem>
        <template v-if="!isWave">
          <ContextMenuSeparator />
          <ContextMenuItem @select="hideSpectrum">
            <span class="indent" />
            {{ tr("关闭频谱显示", "Hide spectrum") }}
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
  <DialogRoot v-model:open="form">
    <DialogPortal>
      <DialogOverlay class="audio-overlay" />
      <DialogContent class="audio-options">
        <div class="row">
          <DialogTitle>{{
            isWave
              ? tr("设置低通截止频率", "Low-pass cutoff")
              : tr("频谱频率范围与配色设置", "Spectrum range and palette")
          }}</DialogTitle>
          <i /><DialogClose :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <DialogDescription>{{
          isWave
            ? tr(
                "设置鼓点波形的截止频率，范围 26–7900 Hz。",
                "Set a cutoff between 26 and 7900 Hz.",
              )
            : tr(
                "从低到高显示频率，颜色深浅表示频率分量的强度。",
                "Frequency increases vertically. Color indicates intensity.",
              )
        }}</DialogDescription>
        <form @submit.prevent="apply">
          <label v-if="isWave"
            >{{ tr("截止频率", "Cutoff")
            }}<input type="number" v-model.number="draft.cutoff" min="26" max="7900" required />
            Hz</label
          >
          <template v-else>
            <div class="row">
              <label
                >{{ tr("下限", "Min")
                }}<input
                  type="number"
                  v-model.number="draft.low"
                  min="0"
                  :max="draft.high - 1"
                  required
                />
                Hz</label
              >
              <label
                >{{ tr("上限", "Max")
                }}<input
                  type="number"
                  v-model.number="draft.high"
                  :min="draft.low + 1"
                  max="22050"
                  required
                />
                Hz</label
              >
            </div>
            <label
              >{{ tr("频率刻度", "Frequency scale")
              }}<select v-model="draft.fscale">
                <option value="log">{{ tr("对数", "Logarithmic") }}</option>
                <option value="lin">{{ tr("线性", "Linear") }}</option>
              </select></label
            >
            <div class="palettes">
              <label v-for="(stops, id) in palettes" :key="id">
                <input type="radio" v-model="draft.palette" :value="id" />
                {{ colors[id] }}
                <i :style="{ background: 'linear-gradient(to right,' + stops.join(',') + ')' }" />
              </label>
            </div>
          </template>
          <div class="row">
            <i /><DialogClose type="button">{{ tr("取消", "Cancel") }}</DialogClose
            ><button type="submit" class="active">{{ tr("应用", "Apply") }}</button>
          </div>
        </form>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
<style scoped>
canvas {
  position: absolute;
  height: 100%;
  top: 0;
  pointer-events: none;
}
.track-label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  width: 100%;
  gap: 1px 4px;
  font-size: 12px;
}
.mode-badge {
  grid-column: 1 / -1;
  justify-self: start;
  max-width: 100%;
  padding: 0 4px;
  border-radius: 3px;
  background: #293448;
  color: #b9d8ff;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 14px;
  white-space: nowrap;
}
.icon-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
.icon-btn {
  width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
  border-radius: 4px;
  background: transparent;
  border-color: transparent;
  color: #8b98ae;
}
.icon-btn:hover {
  background: #252c3b;
  border-color: #364054;
  color: #e6edf8;
}
.icon-btn svg {
  width: 14px;
  height: 14px;
}
.icon-btn.wave-toggle.lowpass,
.mode-badge.lowpass {
  color: #ffa961;
}
.icon-btn.wave-toggle.overlay {
  color: #60a5fa;
}
.icon-btn.wave-toggle.full,
.mode-badge.full {
  color: #42ddc7;
}
.icon-btn.band-toggle {
  color: #93c5fd;
}
.audio-menu [role="menuitem"] {
  justify-content: flex-start;
  gap: 8px;
  font-size: 13px;
  min-height: 32px;
}
.audio-menu svg {
  color: #56a9fc;
}
.indent {
  width: 14px;
}
.audio-overlay {
  position: fixed;
  inset: 0;
  background: #0007;
  z-index: 40;
}
.audio-options {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 41;
  width: 390px;
  padding: 16px 18px;
  border: 1px solid #3b4354;
  border-radius: 8px;
  background: var(--panel);
  box-shadow: 0 15px 45px #0008;
}
.audio-options h2 {
  margin: 0;
  font-size: 16px;
}
.audio-options p {
  color: #a4aebf;
}
.audio-options form {
  display: grid;
  gap: 16px;
}
.audio-options input[type="number"] {
  width: 95px;
}
.palettes label {
  cursor: pointer;
  gap: 12px;
}
.palettes i {
  height: 12px;
  border-radius: 2px;
}
</style>
