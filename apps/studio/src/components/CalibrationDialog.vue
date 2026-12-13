<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { X, RotateCcw } from "lucide-vue-next";
import { destination, invoke, pick } from "../api/studio";
import {
  endpoint,
  hardware,
  readCalibration,
  saveCalibration,
  type Calibration,
} from "../stores/hardware";
import { dialog, tr } from "../stores/preferences";
import { send } from "../stores/studio";

interface Preview {
  profile: Calibration;
  levels: number[];
  after: string[];
  channels: number[][];
}
const emit = defineEmits<{ close: [] }>();
const draft = ref<Calibration | null>(readCalibration());
const preview = shallowRef<Preview>();
const error = ref("");
const sample = ref("#66CCFF");
const colors = computed(() => [
  sample.value,
  "#202020",
  "#808080",
  "#FFFFFF",
  "#FF0000",
  "#00FF00",
  "#0000FF",
  "#FFD080",
  "#FF66AA",
]);
const configured = computed(() => !!(hardware.udp ? hardware.address.trim() : hardware.port));
const channels = ["R", "G", "B"];
const strokes = ["#ff7777", "#66df9a", "#6eaaff"];
const traces = computed(() =>
  preview.value?.channels.map((lut) => lut.map((v, x) => x + "," + (255 - v)).join(" ")),
);
function report(e: unknown) {
  error.value = String(e);
}
watch(
  [draft, colors],
  async ([profile, colors], _, onCleanup) => {
    let active = true;
    onCleanup(() => (active = false));
    try {
      const result = await invoke<Preview>("calibration_preview", { profile, colors });
      if (!active) return;
      preview.value = result;
      if (!profile) draft.value = result.profile;
      error.value = "";
    } catch (e) {
      if (active) report(e);
    }
  },
  { immediate: true, deep: true },
);

function editCurve(channel: number, index: number, input: HTMLInputElement) {
  const curve = draft.value!.curves[channel];
  if (!input.reportValidity()) input.value = String(curve[index]);
  else curve[index] = input.valueAsNumber;
}
async function load() {
  const path = await pick(["json"]);
  if (path) draft.value = await invoke<Calibration>("calibration_import", { path });
}
async function exportProfile() {
  const path = await destination("lumaflow-calibration.json", "json");
  if (path) await invoke("calibration_export", { path, profile: draft.value });
}
async function apply() {
  const profile = draft.value!;
  await send("calibration", { profile });
  saveCalibration(profile);
  emit("close");
}
</script>
<template>
  <DialogRoot
    :open="true"
    @update:open="
      (open) => {
        if (!open) emit('close');
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="shade" />
      <DialogContent class="calibration">
        <div class="row">
          <DialogTitle>{{ tr("LED 色彩校准", "LED calibration") }}</DialogTitle>
          <i />
          <DialogClose :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <DialogDescription>
          {{ hardware.target }} · {{ endpoint }}
          <span v-if="!configured">{{ tr("未选择地址", "No address selected") }}</span>
          ·
          {{
            tr(
              "仅保存在本机，应用后更新当前链路输出。",
              "Saved locally. Apply to update this output.",
            )
          }}
        </DialogDescription>
        <template v-if="draft && preview">
          <div class="controls">
            <div class="sliders">
              <label
                >Gamma
                <input type="range" min="0.1" max="4" step="0.01" v-model.number="draft.gamma" />
                <span>{{ draft.gamma.toFixed(2) }}</span>
              </label>
              <label v-for="(c, i) in channels" :key="c">
                {{ c }} {{ tr("增益", "gain") }}
                <input type="range" min="0" max="2" step="0.01" v-model.number="draft.gain[i]" />
                <span>{{ draft.gain[i].toFixed(2) }}</span>
              </label>
            </div>
            <svg
              viewBox="0 0 255 255"
              preserveAspectRatio="none"
              role="img"
              :aria-label="tr('校准后的 RGB 曲线', 'Calibrated RGB curves')"
            >
              <path d="M0 255L255 0 M0 128H255 M128 0V255" stroke="#394050" fill="none" />
              <polyline
                v-for="(trace, i) in traces"
                :key="i"
                :points="trace"
                :stroke="strokes[i]"
                stroke-width="2"
                vector-effect="non-scaling-stroke"
                fill="none"
              />
            </svg>
          </div>
          <h3>{{ tr("通道曲线 · 输入值与输出值", "Channel curves · input and output levels") }}</h3>
          <div class="curves">
            <small>{{ tr("输入", "In") }}</small>
            <small v-for="x in preview.levels" :key="x">{{ x }}</small>
            <template v-for="(c, i) in channels" :key="c">
              <b :style="{ color: strokes[i] }">{{ c }}</b>
              <input
                v-for="(x, j) in preview.levels"
                :key="x"
                type="number"
                min="0"
                max="255"
                required
                :disabled="j === 0"
                :value="draft.curves[i][j]"
                :aria-label="c + ' · ' + x"
                @change="editCurve(i, j, $event.target as HTMLInputElement)"
              />
            </template>
          </div>
          <small>{{
            tr(
              "黑点固定为 0。曲线插值后应用 Gamma 和增益，再按协议量化。",
              "Black stays at zero. Curves, gamma and gains are applied before protocol quantization.",
            )
          }}</small>
          <div class="row">
            <label>
              {{ tr("对照色", "Test color") }}
              <input type="color" v-model="sample" />
            </label>
            <code>{{ sample.toUpperCase() }} → {{ preview.after[0] }}</code>
          </div>
          <div class="swatches">
            <template v-for="(row, n) in [colors, preview.after]" :key="n">
              <small>{{ n ? tr("校准后", "After") : tr("原色", "Before") }}</small>
              <span
                v-for="(color, i) in row"
                :key="i"
                :style="{ background: color }"
                :title="color"
              />
            </template>
          </div>
        </template>
        <small v-if="error" role="alert" class="danger">{{ error }}</small>
        <div class="row actions">
          <button @click="load().catch(report)">{{ tr("导入…", "Import…") }}</button>
          <button :disabled="!draft" @click="exportProfile().catch(report)">
            {{ tr("导出…", "Export…") }}
          </button>
          <button @click="draft = null"><RotateCcw />{{ tr("恢复默认", "Reset") }}</button>
          <i />
          <DialogClose>{{ tr("取消", "Cancel") }}</DialogClose>
          <button
            v-if="configured"
            class="active"
            :disabled="!draft"
            @click="apply().catch(report)"
          >
            {{ tr("应用到当前链路", "Apply to output") }}
          </button>
          <button
            v-else
            class="active"
            @click="
              dialog = 'hardware';
              emit('close');
            "
          >
            {{ tr("选择输出链路…", "Select output…") }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
<style scoped>
.shade {
  position: fixed;
  inset: 0;
  background: #06090ecc;
  z-index: 50;
}
.calibration {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(720px, 94vw);
  max-height: 92vh;
  overflow: auto;
  z-index: 51;
  padding: 20px;
  border-radius: 10px;
  border: 1px solid #394050;
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-variant-numeric: tabular-nums;
}
.calibration h2 {
  font-size: 16px;
  margin: 0;
}
.calibration p {
  margin: 0;
  color: #aebace;
}
.controls {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
}
.controls svg {
  width: 100%;
  height: 150px;
  background: #101217;
  border: 1px solid var(--edge);
}
.controls polyline {
  mix-blend-mode: screen;
}
.sliders {
  display: grid;
}
.sliders input {
  width: 54%;
}
.curves,
.swatches {
  display: grid;
  grid-template-columns: 40px repeat(9, minmax(48px, 1fr));
  gap: 4px;
  align-items: center;
  text-align: center;
}
.curves input {
  padding-inline: 4px;
  text-align: center;
}
.swatches span {
  height: 24px;
  border-radius: 3px;
}
.actions {
  padding-top: 12px;
  border-top: 1px solid var(--edge);
}
</style>
