<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Channel } from "@tauri-apps/api/core";
import type { MarkerSpan } from "../types/luma";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { ChevronDown, X, Play, Pause } from "lucide-vue-next";
import { invoke, pick, time } from "../api/studio";
import ModelSetupDialog, { type ModelStatus } from "./ModelSetupDialog.vue";
import { tr } from "../stores/preferences";
import {
  analyzeMedia,
  applyAnalysis,
  audio,
  activeReport,
  edit,
  modelResult,
  state,
  snap,
  type AnalysisReport,
} from "../stores/studio";

const emit = defineEmits<{ close: [] }>();
const models = ref<ModelStatus>();
const setupOpen = ref(false);
const checkError = ref("");
void invoke<ModelStatus>("local_models")
  .then((status) => (models.value = status))
  .catch((e) => (checkError.value = String(e)));
const folds = ref(3);
watch(models, (status) => {
  if (folds.value === 8 && !status?.eightFolds) folds.value = 3;
});
const done = ref(0);
const onlySong = ref(false);
const songResult = ref<AnalysisReport>();
const report = computed(() => songResult.value ?? activeReport.value);
const currentSong = computed(() => state.p?.songs.find((s) => s.id === state.song));
const source = computed(() =>
  songResult.value ? "All-In-One" : (modelResult.value?.source ?? "FFmpeg"),
);
const expandedSong = ref("");
const parts = ref<MarkerSpan[]>();
const previewPart = ref<MarkerSpan>();
let original = "";
let cancelled = false;
watch(onlySong, () => {
  songResult.value = undefined;
});
const modeling = ref(false);
const replaceUnused = ref(false);
const selected = ref<string[]>([]);
const error = ref("");
const busy = ref(false);
const stopAt = ref(0);
const player = ref<HTMLAudioElement>();
const referenced = computed(
  () =>
    new Set(
      state.p!.tracks.flatMap((t) =>
        t.clips.flatMap((c) => (c.range.base === "music" ? [c.range.song_id] : [])),
      ),
    ),
);
const candidates = computed(() =>
  (report.value?.songs ?? []).map((candidate, _, songs) => {
    if (songResult.value) return { song: candidate, overlaps: [], linked: false, blocked: false };
    // Only replace the automatic single-song placeholder in this dialog's draft.
    const generated =
      songs.length === 1 &&
      source.value !== "JSON" &&
      candidate.id === "song_1" &&
      candidate.name === "歌曲 1";
    const stem =
      generated &&
      state.p?.media?.path
        .split(/[\\/]/)
        .pop()
        ?.replace(/\.[^.]+$/, "");
    const song = stem ? { ...candidate, name: stem } : candidate;
    const overlaps = state.p!.songs.filter(
      (s) => s.start_ms < song.end_ms && song.start_ms < s.end_ms,
    );
    const linked = overlaps.some((s) => referenced.value.has(s.id));
    const blocked = linked || (!replaceUnused.value && overlaps.length > 0);
    return { song, overlaps, blocked, linked };
  }),
);
const chosen = computed(() =>
  candidates.value
    .filter((c) => !c.blocked && selected.value.includes(c.song.id))
    .map((c) => c.song),
);
watch(
  report,
  (next) => {
    pausePreview();
    const song = next?.songs.length === 1 ? next.songs[0] : undefined;
    expandedSong.value = song?.markers?.length ? song.id : "";
    error.value = "";
    replaceUnused.value = false;
    selected.value = candidates.value.filter((c) => !c.blocked).map((c) => c.song.id);
  },
  { immediate: true },
);
watch(
  [report, expandedSong],
  async ([current, id], _, cleanup) => {
    parts.value = undefined;
    const song = current?.songs.find((s) => s.id === id);
    if (!song) return;
    let active = true;
    cleanup(() => {
      active = false;
    });
    try {
      const result = await invoke<MarkerSpan[]>("candidate_sections", { song });
      if (active) parts.value = result;
    } catch (e) {
      if (!active) return;
      error.value = String(e);
      expandedSong.value = "";
    }
  },
  { immediate: true },
);
watch(
  () => state.p,
  () => emit("close"),
);
function pausePreview() {
  stopAt.value = 0;
  previewPart.value = undefined;
  player.value?.pause();
}
async function audition(position: number, end: number, part?: MarkerSpan) {
  if (part && previewPart.value === part) return pausePreview();
  try {
    const el = player.value!;
    el.currentTime = position / 1000;
    previewPart.value = part;
    stopAt.value = Math.min(end, position + 6000);
    await el.play();
  } catch (e) {
    pausePreview();
    error.value = String(e);
  }
}
function toggleParts(id: string) {
  if (previewPart.value) pausePreview();
  error.value = "";
  expandedSong.value = expandedSong.value === id ? "" : id;
}
function cancelModel() {
  cancelled = true;
  void invoke("cancel_audio", { lane: "model" });
}
onBeforeUnmount(() => {
  pausePreview();
  if (modeling.value) cancelModel();
});
async function runModel() {
  const path = state.p?.media?.path;
  const base = audio.value?.report;
  if (!path || !base || modeling.value || setupOpen.value) return;
  const external = !models.value?.ready && !!models.value?.external;
  if (!models.value?.ready && !external) return;
  const song = onlySong.value ? currentSong.value : undefined;
  if (onlySong.value && !song) return;
  original = JSON.stringify(song);
  const input = song ? { ...base, songs: [song], confidence: {}, gaps: [] } : base;
  const progress = new Channel<number>();
  progress.onmessage = (value) => {
    done.value = value;
  };
  done.value = 0;
  cancelled = false;
  pausePreview();
  error.value = "";
  modeling.value = true;
  try {
    const result = await invoke<AnalysisReport>("run_model", {
      path,
      base: input,
      folds: folds.value,
      external,
      progress,
    });
    if (cancelled || base !== audio.value?.report) return;
    if (song) songResult.value = result;
    else
      modelResult.value = {
        report: result,
        source: external ? "All-In-One" : "Harmonix × " + folds.value,
      };
  } catch (e) {
    if (!cancelled) error.value = String(e);
  } finally {
    modeling.value = false;
  }
}
async function readModel() {
  const path = await pick(["json"]);
  if (!path) return;
  const durationMs = audio.value?.report.duration_ms ?? state.p?.media?.duration_ms;
  if (!durationMs) return;
  try {
    const base = audio.value?.report ?? {
      duration_ms: durationMs,
      songs: [],
      gaps: [],
      confidence: {},
    };
    const media = state.p?.media;
    const result = await invoke<AnalysisReport>("read_analysis", { path, base });
    if (media === state.p?.media) modelResult.value = { report: result, source: "JSON" };
  } catch (e) {
    error.value = String(e);
  }
}
async function apply() {
  busy.value = true;
  try {
    pausePreview();
    if (songResult.value) {
      const song = currentSong.value;
      if (!song || JSON.stringify(song) !== original)
        throw Error(tr("歌曲已变化，请重新分析", "Song changed. Analyze again."));
      song.markers = chosen.value[0].markers;
      await edit(true, tr("更新当前歌曲段落", "Update song sections"));
    } else await applyAnalysis(chosen.value, replaceUnused.value);
    emit("close");
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
const stamp = (ms: number) => time(ms) + "." + String(Math.floor(ms % 1000)).padStart(3, "0");
</script>
<template>
  <DialogRoot
    :open="true"
    @update:open="
      (v) => {
        if (!v && !setupOpen) emit('close');
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="audio-shade" />
      <DialogContent class="analysis-window">
        <audio
          ref="player"
          :src="state.media"
          preload="none"
          @ended="pausePreview"
          @timeupdate="stopAt && player!.currentTime * 1000 >= stopAt && pausePreview()"
        />
        <div class="row">
          <DialogTitle>{{ tr("分析音乐结构", "Analyze music") }}</DialogTitle><i />
          <DialogClose :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <DialogDescription>{{
          tr(
            "FFmpeg 基础分析估算速度、首拍和段落。All-In-One 用模型进一步识别主歌、副歌等曲式。",
            "Basic FFmpeg analysis estimates tempo, downbeats and sections. All-In-One uses a model to identify verses, choruses and other sections.",
          )
        }}</DialogDescription>
        <div class="row">
          <button
            :disabled="state.analyzing || modeling"
            @click="
              onlySong = false;
              analyzeMedia();
            "
          >
            {{ state.analyzing ? tr("分析中…", "Analyzing…") : tr("重新分析", "Analyze again") }}
          </button>
          <select v-if="models?.ready" v-model="folds" :disabled="modeling" aria-label="Harmonix">
            <option :value="1">{{ tr("单模型 · 快速", "1 fold · Quick") }}</option>
            <option :value="3">{{ tr("三模型 · 均衡", "3 folds · Balanced") }}</option>
            <option v-if="models.eightFolds" :value="8">
              {{ tr("八模型 · 完整", "8 folds · Full") }}
            </option>
          </select>
          <button
            v-if="models?.ready || models?.external"
            :disabled="modeling || state.analyzing || !audio || !state.p?.media?.path"
            :aria-busy="modeling"
            @click="runModel"
          >
            {{
              modeling
                ? `All-In-One ${done}/${onlySong ? 1 : audio?.report.songs.length}`
                : models?.ready
                  ? tr("运行 All-In-One", "Run All-In-One")
                  : tr("运行 PATH 中的 allin1", "Run allin1 from PATH")
            }}
          </button>
          <button v-if="modeling" @click="cancelModel">
            {{ tr("停止分析", "Stop analysis") }}
          </button>
          <button
            :disabled="modeling || (!models && !checkError)"
            @click="
              pausePreview();
              setupOpen = true;
            "
          >
            {{
              models?.ready
                ? tr("管理环境…", "Manage environment…")
                : tr("配置 All-In-One…", "Set up All-In-One…")
            }}
          </button>
          <button
            :disabled="
              state.analyzing || modeling || onlySong || !(audio || state.p?.media?.duration_ms)
            "
            @click="readModel"
          >
            {{ tr("导入分析结果 JSON…", "Import analysis JSON…") }}
          </button>
          <small v-if="report">{{ source }} · {{ time(report.duration_ms) }}</small>
          <i />
          <button v-if="stopAt" @click="pausePreview">
            <Pause />{{ tr("暂停试听", "Pause preview") }}
          </button>
        </div>
        <ModelSetupDialog
          v-if="setupOpen"
          v-model="models"
          @ready="error = ''"
          @close="setupOpen = false"
        />
        <label v-if="models?.ready && currentSong" class="current-song">
          <input type="checkbox" v-model="onlySong" :disabled="modeling" />
          {{ tr("只分析当前歌曲", "Analyze current song only") }}
          <span class="song-name" :title="currentSong.name">{{ currentSong.name }}</span>
          <small>{{
            tr("应用时只替换段落标记，保留速度、首拍和灯效。", "Only section markers will change.")
          }}</small>
        </label>
        <small v-if="models?.ready">{{
          models.usingBundle
            ? tr(
                "完整离线版的 All-In-One 已就绪，无需下载。模型越多耗时越长，停止后可复用已完成的计算。",
                "All-In-One is ready for offline analysis. No download is needed. More models take longer. Completed work is cached if you stop.",
              )
            : tr(
                "All-In-One 已就绪。逐曲离线分析，模型越多耗时越长。停止后可复用已完成的计算。",
                "All-In-One is ready. Local analysis runs offline, one song at a time. More models take longer. Completed work is cached if you stop.",
              )
        }}</small>
        <small v-else-if="!models" :class="{ danger: checkError }">{{
          checkError || tr("正在检查 All-In-One 环境…", "Checking All-In-One…")
        }}</small>
        <small v-else
          >{{
            models.portable
              ? tr(
                  "离线环境未就绪。请重新安装、完整解压便携包，或导入已有环境。",
                  "The offline environment is unavailable. Reinstall, extract the entire portable package or import an existing environment.",
                )
              : tr(
                  "All-In-One 为可选功能，普通版不含权重。可按需下载或导入已有环境。",
                  "All-In-One is optional. Standard builds exclude model weights. Download them on demand or import an existing environment.",
                )
          }}
          <span v-if="models.external" class="amber">{{
            tr(
              "运行 PATH 中的 allin1 可能联网下载权重。",
              "Running allin1 from PATH may download weights.",
            )
          }}</span></small
        >
        <div v-if="state.analysisError && source === 'FFmpeg'" class="danger">
          {{ state.analysisError }}
        </div>
        <div v-if="error" role="alert" class="danger">{{ error }}</div>
        <div v-if="report" class="results">
          <p v-if="!candidates.length">
            {{
              tr(
                "未检测到稳定节奏。可导入模型结果或手动标记歌曲。",
                "No stable pulse found. Import a model report or mark songs manually.",
              )
            }}
          </p>
          <article v-for="{ song, overlaps, blocked, linked } in candidates" :key="song.id">
            <div class="row">
              <input
                type="checkbox"
                v-model="selected"
                :disabled="blocked"
                :value="song.id"
                :aria-label="song.name"
              />
              <strong class="song-name" :title="song.name">{{ song.name }}</strong>
              <span>{{ stamp(song.start_ms) }} – {{ stamp(song.end_ms) }}</span>
              <i /><strong>{{ song.tempo_nodes[0].bpm }} BPM</strong>
              <button @click="audition(song.start_ms, song.end_ms)">
                <Play />{{ tr("开头", "Start") }}
              </button>
              <button @click="audition(song.anchor_ms, song.end_ms)">
                <Play />{{ tr("首拍", "Downbeat") }} {{ stamp(song.anchor_ms) }}
              </button>
            </div>
            <div class="row section-info">
              <small
                v-if="report.confidence[song.id] != null"
                :title="
                  tr(
                    '表示声音起音的重复强度，数值越高节奏越规律。',
                    'Higher scores indicate a more regular pattern of note onsets.',
                  )
                "
                >{{ tr("节奏相关度", "Pulse correlation") }}
                {{ Math.round(report.confidence[song.id] * 100) }}%
              </small>
              <button
                v-if="song.markers?.length"
                class="parts-toggle"
                @click="toggleParts(song.id)"
                :aria-expanded="expandedSong === song.id"
              >
                <ChevronDown />{{ tr("试听段落", "Preview sections") }} ({{ song.markers.length }})
                <span v-if="expandedSong !== song.id" class="summary">{{
                  song.markers.map((m) => m.name).join(" → ")
                }}</span>
              </button>
              <small v-else>{{ tr("未标记曲式", "No sections") }}</small>
              <small v-if="expandedSong === song.id">
                {{
                  parts
                    ? tr("点击段落可试听，最长 6 秒", "Click a section to hear up to 6 seconds")
                    : tr("正在加载段落…", "Loading sections…")
                }}
              </small>
            </div>
            <div v-if="expandedSong === song.id && parts?.length" class="row parts">
              <button
                v-for="part in parts"
                :key="part.id"
                :class="{ chorus: part.name === '副歌' }"
                :aria-pressed="previewPart === part"
                @click="audition(part.start_ms, part.end_ms, part)"
              >
                <Pause v-if="previewPart === part" /><Play v-else />{{ part.name }}
                {{ stamp(part.start_ms) }}
              </button>
            </div>
            <div v-if="overlaps.length" :class="{ amber: !linked }">
              {{
                linked
                  ? tr("保留已编排歌曲", "Referenced songs protected")
                  : replaceUnused
                    ? tr("选中后将替换", "Selection will replace")
                    : tr("与旧歌重叠", "Overlaps existing")
              }}
              · {{ overlaps.map((s) => s.name).join(" / ") }}
            </div>
          </article>
          <div class="row gaps" v-if="report.gaps.length">
            <button
              v-for="gap in report.gaps"
              :key="gap.start_ms"
              @click="audition(gap.start_ms, gap.end_ms)"
            >
              <Play />{{
                gap.kind === "silence" ? tr("静音", "Silence") : tr("主持 / 间隙", "MC / gap")
              }}
              {{ stamp(gap.start_ms) }} – {{ stamp(gap.end_ms) }}
            </button>
          </div>
        </div>
        <div class="row">
          <label v-if="candidates.some((c) => c.overlaps.length && !c.linked)">
            <input type="checkbox" v-model="replaceUnused" />
            {{
              tr(
                "允许替换重叠且未被片段引用的歌曲",
                "Allow replacing unreferenced overlapping songs",
              )
            }}
          </label>
          <small v-else>{{
            tr("应用后仍可编辑或撤销。", "You can edit or undo after applying.")
          }}</small>
          <i />
          <DialogClose>{{ tr("取消", "Cancel") }}</DialogClose>
          <button
            class="active"
            :disabled="
              !chosen.length ||
              (onlySong && !songResult) ||
              busy ||
              modeling ||
              state.analyzing ||
              snap.connected
            "
            @click="apply"
          >
            {{
              songResult
                ? tr("替换当前歌段落", "Replace sections")
                : tr("应用所选", "Apply selected")
            }}
            ({{ chosen.length }})
          </button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
<style scoped>
.audio-shade {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: #0008;
}
.analysis-window {
  position: fixed;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  width: min(880px, 94vw);
  max-height: 85vh;
  display: flex;
  flex-direction: column;
  gap: 12px;
  z-index: 51;
  background: var(--panel);
  padding: 18px;
  border: 1px solid var(--edge);
  border-radius: 8px;
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: 16px;
}
.results {
  overflow: auto;
  min-height: 0;
  font-variant-numeric: tabular-nums;
}
.row,
.current-song {
  flex-wrap: wrap;
}
article {
  border-top: 1px solid var(--edge);
  padding: 12px 0;
}
article small {
  line-height: 2;
}
.song-name,
.summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.song-name {
  max-width: min(250px, 65vw);
}
.section-info {
  margin-top: 6px;
}
.section-info small:first-child {
  white-space: nowrap;
}
.summary {
  color: #aab8cc;
}
.gaps {
  padding-top: 8px;
}
.parts {
  margin-top: 6px;
  gap: 4px;
}
.parts-toggle,
.parts button {
  font-size: 12px;
  padding: 3px 6px;
}
.parts-toggle {
  max-width: 100%;
}
.parts-toggle svg {
  flex-shrink: 0;
}
.parts-toggle[aria-expanded="false"] svg {
  transform: rotate(-90deg);
}
.parts-toggle[aria-expanded="true"],
.parts button[aria-pressed="true"] {
  border-color: #60a5fa;
  background: #3b82f632;
  color: #c3e1ff;
}
.parts button.chorus {
  color: #ffd67a;
}
.danger {
  overflow: auto;
  white-space: pre-wrap;
  max-height: 90px;
}
</style>
