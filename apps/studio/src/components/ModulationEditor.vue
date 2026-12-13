<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { invoke, time } from "../api/studio";
import { tr } from "../stores/preferences";
import { supportsFm } from "../stores/params";
import {
  edit,
  bandIndex,
  energyPreview,
  extractEnergy,
  line,
  playheadMs,
  seek,
  selection,
  state,
} from "../stores/studio";
import type { Adsr, Clip } from "../types/luma";

const props = defineProps<{ clip: Clip }>();
const source = computed(() => state.p?.media?.energy);
const mod = computed(() => props.clip.modulation);
const open = ref(!!mod.value);
const busy = ref(false);
const error = ref("");
const a = ref<Adsr>({
  threshold: 0.28,
  attack_ms: 10,
  decay_ms: 90,
  sustain: 0.35,
  release_ms: 140,
});
const cutoff = ref(150);
const mode = computed(() => (!mod.value ? "off" : mod.value.use_adsr ? "adsr" : "direct"));
const band = computed(() => bandIndex.get(props.clip.id));
const samples = ref<[number, number][]>([]);
const previewMs = 2400;
const start = computed(() => {
  const b = band.value;
  if (!b) return 0;
  const t = playheadMs.value;
  if (t < b.start || t >= b.end) return b.start;
  return b.start + Math.floor((t - b.start) / previewMs) * previewMs;
});
const cursor = computed(() => (playheadMs.value - start.value) / previewMs);
function points(index: 0 | 1) {
  return samples.value.map((s, i) => i + "," + (55 - 52 * s[index]).toFixed(1)).join(" ");
}
function jump(event: MouseEvent) {
  const box = (event.currentTarget as SVGElement).getBoundingClientRect();
  void seek(
    Math.min(
      line.value.duration,
      start.value + ((event.clientX - box.left) * previewMs) / box.width,
    ),
  );
}
watch(
  source,
  (v) => {
    if (v) {
      a.value = { ...v.adsr };
      cutoff.value = v.cutoff_hz;
    }
  },
  { immediate: true },
);
let previewId = 0;
async function refresh() {
  const n = ++previewId;
  if (!open.value || !source.value) return;
  try {
    const next = await energyPreview(start.value);
    if (n === previewId) samples.value = next;
  } catch (e) {
    if (n === previewId) error.value = String(e);
  }
}
watch([open, start, source], refresh, { immediate: true });
let job = 0;
function cancel() {
  ++job;
  if (busy.value) void invoke("cancel_audio", { lane: "energy" });
  busy.value = false;
}
onBeforeUnmount(cancel);
async function settings(enable = false) {
  const media = state.p?.media;
  if (!media || busy.value || props.clip.locked) return;
  error.value = "";
  const n = ++job;
  const hz = cutoff.value;
  if (!Number.isInteger(hz) || hz < 26 || hz > 7900) {
    error.value = tr("截止频率应为 26–7900 Hz 的整数", "Use a whole frequency from 26 to 7900 Hz");
    return;
  }
  const adsr = { ...a.value };
  busy.value = true;
  try {
    const levels =
      media.energy?.cutoff_hz === hz ? media.energy.levels : await extractEnergy(media.path, hz);
    if (n !== job || media !== state.p?.media || props.clip.locked) return;
    media.energy = { cutoff_hz: hz, adsr, levels };
    if (enable) props.clip.modulation = { am: 0.65, fm: 0, use_adsr: true };
    await edit(true, tr("更新低频调制源", "Update low-frequency source"));
  } catch (e) {
    if (n === job) error.value = String(e);
  } finally {
    if (n === job) busy.value = false;
  }
}
let lastDepth = { am: 0.65, fm: 0 };
async function setMode(next: string) {
  if (props.clip.locked || busy.value) return;
  if (next === "off") {
    if (mod.value) lastDepth = { am: mod.value.am, fm: mod.value.fm };
    delete props.clip.modulation;
  } else {
    props.clip.modulation = {
      am: mod.value?.am ?? lastDepth.am,
      fm: supportsFm(props.clip.effect.type) ? (mod.value?.fm ?? lastDepth.fm) : 0,
      use_adsr: next === "adsr",
    };
  }
  await edit(true, tr("音频调制", "Audio modulation"));
}
function applySelected() {
  for (const c of selection.value) {
    if (c.locked) continue;
    if (!mod.value) delete c.modulation;
    else
      c.modulation = {
        ...mod.value,
        fm: supportsFm(c.effect.type) ? mod.value.fm : 0,
      };
  }
  void edit(true, tr("批量调整调制", "Apply modulation to selection"));
}
const stages = computed(
  () =>
    [
      {
        key: "threshold",
        title: tr("门限", "Gate"),
        min: 0.01,
        max: 1,
        step: 0.01,
      },
      {
        key: "attack_ms",
        title: tr("A 起音", "A Attack"),
        min: 0,
        max: 500,
        step: 10,
      },
      {
        key: "decay_ms",
        title: tr("D 衰减", "D Decay"),
        min: 0,
        max: 1200,
        step: 10,
      },
      {
        key: "sustain",
        title: tr("S 保持", "S Sustain"),
        min: 0,
        max: 1,
        step: 0.01,
      },
      {
        key: "release_ms",
        title: tr("R 释放", "R Release"),
        min: 0,
        max: 2000,
        step: 10,
      },
    ] as const,
);
</script>

<template>
  <details
    class="modulation"
    :open="open"
    @toggle="open = ($event.target as HTMLDetailsElement).open"
  >
    <summary>
      {{ tr("低频调制", "Bass modulation") }} · {{ supportsFm(clip.effect.type) ? "AM / FM" : "AM" }}
      <small v-if="mod">{{ mode === "adsr" ? "ADSR" : tr("直连", "Direct") }}</small>
    </summary>
    <div class="controls" v-if="open">
      <small v-if="!state.p?.media">{{ tr("请先关联音视频", "Link a media file first") }}</small>
      <template v-else>
        <div v-if="source" class="modes">
          <button
            type="button"
            v-for="(title, k) in {
              off: tr('关', 'Off'),
              direct: tr('直连', 'Direct'),
              adsr: 'ADSR',
            }"
            :key="k"
            :data-mode="k"
            :aria-pressed="mode === k"
            :class="{ active: mode === k }"
            @click="setMode(k)"
          >
            {{ title }}
          </button>
        </div>
        <template v-if="mod">
          <label
            ><span>{{ tr("AM 亮度", "AM Level") }}</span>
            <input
              aria-label="AM"
              type="range"
              step=".01"
              min="0"
              max="1"
              v-model.number="mod.am"
              @change="edit(true, 'AM')"
            />
            <output>{{ Math.round(100 * mod.am) }}%</output>
          </label>
          <label v-if="supportsFm(clip.effect.type)"
            ><span>{{ tr("FM 速度", "FM Rate") }}</span>
            <input
              aria-label="FM"
              type="range"
              step=".01"
              min="-1"
              max="2"
              v-model.number="mod.fm"
              @change="edit(true, 'FM')"
            />
            <output>{{ mod.fm > 0 ? "+" : "" }}{{ Math.round(100 * mod.fm) }}%</output>
          </label>
          <small v-else-if="clip.effect.type === 'legacy_blink'">{{
            tr("硬件闪烁仅调亮度，闪速由档位决定。", "AM adjusts brightness. The blink mode sets the rate.")
          }}</small>
          <small v-else>{{
            tr(
              "常亮只调亮度。选呼吸、追逐、交替或频闪可调频。",
              "FM is available for cyclic effects.",
            )
          }}</small>
        </template>
        <button v-if="source && selection.length > 1" type="button" @click="applySelected">
          {{ tr("应用到所选未锁定片段", "Apply to unlocked selection") }}
        </button>
        <template v-if="source">
          <div class="legend">
            <span>25–{{ source.cutoff_hz }} Hz</span><span>ADSR</span
            ><small>{{ time(start) }} + 2.4 s</small>
          </div>
          <svg
            class="energy-plot"
            viewBox="0 0 240 58"
            preserveAspectRatio="none"
            @click="jump"
            :aria-label="tr('低频能量与 ADSR', 'Bass energy and ADSR')"
          >
            <line
              x1="0"
              x2="240"
              :y1="55 - 52 * source.adsr.threshold"
              :y2="55 - 52 * source.adsr.threshold"
              stroke="#596279"
              stroke-dasharray="2 3"
            />
            <polygon
              :points="'0,55 ' + points(0) + ' 240,55'"
              fill="#38bdf838"
              stroke="#5ec9ed"
              stroke-width=".8"
            />
            <polyline :points="points(1)" fill="none" stroke="#ffbd6d" stroke-width="1.3" />
            <line
              v-if="cursor >= 0 && cursor <= 1"
              :x1="240 * cursor"
              :x2="240 * cursor"
              y1="0"
              y2="58"
              stroke="white"
            />
          </svg>
        </template>
        <details :open="!source" class="source">
          <summary>
            {{ tr("低频源与 ADSR · 工程共用", "Shared source and ADSR") }}
          </summary>
          <div class="controls">
            <label
              >{{ tr("截止 Hz", "Cutoff Hz")
              }}<input
                aria-label="Cutoff Hz"
                v-model.number="cutoff"
                type="number"
                min="26"
                max="7900"
                step="1"
                :disabled="busy"
            /></label>
            <label v-for="f in stages" :key="f.key">
              <span>{{ f.title }}</span>
              <input
                :aria-label="f.key"
                type="range"
                v-model.number="a[f.key]"
                :min="f.min"
                :max="f.max"
                :step="f.step"
                :disabled="busy"
              />
              <output>{{
                f.step === 0.01 ? Math.round(a[f.key] * 100) + "%" : a[f.key] + " ms"
              }}</output>
            </label>
            <button v-if="busy" type="button" @click="cancel">
              {{ tr("提取中 · 取消", "Extracting · Cancel") }}
            </button>
            <button v-else class="commit" type="button" @click="settings(!source)">
              {{
                !source
                  ? tr("提取低频并启用 ADSR", "Extract and enable ADSR")
                  : tr("应用到工程", "Apply to project")
              }}
            </button>
          </div>
        </details>
        <small v-if="error" role="alert">{{ error }}</small>
      </template>
    </div>
  </details>
</template>

<style scoped>
.modulation {
  background: #131923;
  border: 1px solid var(--edge);
  border-radius: 6px;
  padding: 8px;
  min-width: 0;
}
summary {
  font-size: 12px;
  cursor: pointer;
  color: #d8e0ef;
  font-weight: 600;
}
summary small {
  float: right;
  color: #89ccfa;
}
.controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 7px;
  margin-top: 9px;
}
.modes {
  display: flex;
  gap: 4px;
}
.modes button {
  flex: 1;
}
button {
  min-height: 25px;
  padding: 3px 5px;
  font-size: 12px;
}
label {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
}
label span {
  min-width: 55px;
}
input {
  min-width: 0;
  flex: 1;
}
input[type="number"] {
  max-width: 102px;
}
output {
  min-width: 52px;
  text-align: right;
  font:
    11px Consolas,
    monospace;
  color: #cad9f3;
}
.energy-plot {
  height: 54px;
  width: 100%;
  background: #090f17;
  cursor: crosshair;
  border-radius: 3px;
}
.legend {
  display: flex;
  gap: 9px;
  align-items: center;
  font-size: 11px;
  color: #61ccf2;
}
.legend span + span {
  color: #ffbd6d;
}
.legend small {
  margin-left: auto;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.source summary {
  color: #a8b8cf;
  font-weight: 400;
}
small[role="alert"] {
  color: #f3ab89;
  overflow-wrap: anywhere;
}
</style>
