<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { X, Download } from "lucide-vue-next";
import { destination, invoke } from "../api/studio";
import { line, state as s } from "../stores/studio";
import { tr } from "../stores/preferences";

type Mapping = { sources: (string | null)[]; uncovered: string[] };
const emit = defineEmits<{ close: [] }>();
const sources = ref<Mapping["sources"]>([]);
const missing = ref<string[]>([]);
const error = ref("");
// Untitled shows must not share an export preference just because their names match.
const rateKey = s.path ? "lumaflow.studio.csvRate.v1." + s.path : null;
const defaultHz = 20;
function lastExportRate() {
  if (!rateKey) return;
  try {
    const rate = Number(localStorage.getItem(rateKey));
    if (Number.isFinite(rate) && rate > 0) return rate;
  } catch {
    // Export still works if local preferences are unavailable.
  }
}
const previousHz = lastExportRate();
const hz = ref(previousHz ?? defaultHz);
const validRate = computed(() => Number.isFinite(hz.value) && hz.value > 0);
const expectedRows = computed(() => {
  const duration = line.value.duration;
  if (!validRate.value || !duration) return;
  // Include the final frame at the exact project end, as in legacy::export_csv.
  const count = Math.ceil((duration * hz.value) / 1000) + 1;
  if (Number.isSafeInteger(count)) return count.toLocaleString();
});
const busy = ref(false);
const checking = ref(true);
const canExport = computed(
  () =>
    sources.value.some(Boolean) &&
    validRate.value &&
    !checking.value &&
    !busy.value,
);

let revision = 0;
async function refresh(selected: Mapping["sources"] | null) {
  const n = ++revision;
  checking.value = true;
  error.value = "";
  try {
    const result = await invoke<Mapping>("csv_mapping", { sources: selected });
    if (n !== revision) return;
    sources.value = result.sources;
    missing.value = s
      .p!.fixtures.filter((f) => result.uncovered.includes(f.id))
      .map((f) => f.name);
    checking.value = false;
  } catch (e) {
    if (n === revision) error.value = String(e);
  }
}
onMounted(() => refresh(null));

async function save() {
  if (!canExport.value) return;
  busy.value = true;
  error.value = "";
  try {
    const path = await destination(s.p!.name + ".csv", "csv");
    if (!path) return;
    const rows = await invoke<number>("export_csv", {
      path,
      hz: hz.value,
      sources: sources.value,
    });
    if (rateKey) {
      try {
        localStorage.setItem(rateKey, String(hz.value));
      } catch {
        // Failure to remember the rate must not hide a successful file export.
      }
    }
    s.status =
      tr("已导出 ", "Exported ") +
      hz.value +
      " Hz · " +
      rows +
      tr(" 帧 · ", " frames · ") +
      path;
    emit("close");
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogRoot
    :open="true"
    @update:open="
      (on) => {
        if (!on && !busy) emit('close');
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="legacy-overlay" />
      <DialogContent class="legacy-dialog">
        <div class="row">
          <DialogTitle>{{
            tr("导出 10CH CSV", "Export 10CH CSV")
          }}</DialogTitle>
          <i />
          <DialogClose :disabled="busy" :aria-label="tr('关闭', 'Close')"
            ><X
          /></DialogClose>
        </div>
        <DialogDescription>
          {{
            tr(
              "按原始时间轴采样 RGB444，忽略现场覆盖和硬件设置。空通道输出黑色，分组取最常见色，同票按组内顺序。",
              "Sample the original timeline as RGB444, ignoring live overrides and hardware settings. Empty slots stay black. Groups use the most common color, with ties settled in group order.",
            )
          }}
        </DialogDescription>
        <div class="row">
          <label>
            {{ tr("采样频率", "Sample rate") }}
            <input
              v-model.number="hz"
              type="number"
              min="0"
              step="any"
              required
              :aria-invalid="!validRate"
              :disabled="busy"
            />
            Hz
          </label>
          <button
            v-if="hz !== defaultHz"
            :disabled="busy"
            @click="hz = defaultHz"
          >
            {{ tr("恢复 20 Hz", "Reset to 20 Hz") }}
          </button>
          <i />
          <button :disabled="busy" @click="refresh(null)">
            {{ tr("按通道重新填入", "Reset from channels") }}
          </button>
        </div>
        <div class="rate-note" aria-live="polite">
          <span v-if="!validRate" class="danger">{{
            tr("采样频率须大于零", "Enter a positive sample rate")
          }}</span>
          <template v-else>
            <span v-if="previousHz"
              >{{ tr("本工程上次导出", "Last export for this project") }}
              {{ previousHz }} Hz</span
            >
            <span v-if="expectedRows">{{
              tr("预计 ", "Estimated ") + expectedRows + tr(" 帧", " frames")
            }}</span>
          </template>
        </div>
        <div class="slots">
          <label v-for="(_, i) in sources" :key="i">
            CH{{ i }}
            <select
              v-model="sources[i]"
              :disabled="busy"
              @change="refresh(sources)"
            >
              <option :value="null">
                {{ tr("空 · 黑色", "Empty · black") }}
              </option>
              <optgroup :label="tr('灯具', 'Fixtures')">
                <option v-for="f in s.p!.fixtures" :key="f.id" :value="f.id">
                  {{ f.name }}
                </option>
              </optgroup>
              <optgroup :label="tr('分组主色', 'Group color')">
                <option
                  v-for="g in s.p!.groups"
                  :key="g.id"
                  :value="'group:' + g.id"
                  :disabled="!g.fixture_ids.length"
                >
                  {{ g.name }} · {{ tr("分组", "Group") }}
                </option>
              </optgroup>
            </select>
          </label>
        </div>
        <div aria-live="polite" class="coverage">
          <span v-if="error" class="danger">{{ error }}</span>
          <template v-else-if="!checking">
            <span v-if="missing.length"
              >{{ tr("未覆盖灯具", "Unmapped fixtures") }} ({{
                missing.length
              }}) · {{ missing.join(" / ") }}</span
            >
            <span v-else>{{
              tr("已覆盖全部灯具", "All fixtures mapped")
            }}</span>
          </template>
        </div>
        <div class="row">
          <i />
          <DialogClose :disabled="busy">{{ tr("取消", "Cancel") }}</DialogClose>
          <button class="active" :disabled="!canExport" @click="save">
            <Download />{{
              busy ? tr("导出中…", "Exporting…") : tr("导出…", "Export…")
            }}
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.legacy-overlay {
  position: fixed;
  inset: 0;
  background: #06090ecc;
  z-index: 50;
}
.legacy-dialog {
  position: fixed;
  z-index: 51;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(590px, 94vw);
  max-height: 92vh;
  overflow: auto;
  padding: 18px 20px;
  background: var(--panel);
  border: 1px solid #394050;
  border-radius: 10px;
  box-shadow: 0 16px 65px #000b;
}
h2 {
  margin: 0;
  font-size: 16px;
}
p,
.rate-note,
.coverage {
  color: #b3bdd0;
  line-height: 1.6;
}
.rate-note {
  display: flex;
  gap: 14px;
  margin-top: 5px;
  font-size: 12px;
}
.slots {
  margin: 16px 0 10px;
  display: grid;
  grid-template-rows: repeat(5, auto);
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-flow: column;
  gap: 8px 22px;
}
.slots label {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  font-variant-numeric: tabular-nums;
}
select {
  width: 100%;
}
.legacy-dialog input[type="number"] {
  width: 78px;
}
.coverage {
  padding: 8px 0 14px;
  max-height: 110px;
  overflow: auto;
  overflow-wrap: anywhere;
}
</style>
