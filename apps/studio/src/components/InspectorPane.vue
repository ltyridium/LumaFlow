<script setup lang="ts">
import { tr } from "../stores/preferences";
import { explain } from "../stores/validation";
import SongInspector from "./SongInspector.vue";
import MarkerInspector from "./MarkerInspector.vue";
import EnvelopeEditor from "./EnvelopeEditor.vue";
import ModulationEditor from "./ModulationEditor.vue";
import SelectionTools from "./SelectionTools.vue";
import ClipTimeBase from "./ClipTimeBase.vue";
import MillisecondsField from "./MillisecondsField.vue";
import TargetSelect from "./TargetSelect.vue";
import { barBeat, timecode } from "./inspectorTime";
import { halfCycleMs } from "./legacyBlink";
import { tempoMap } from "../stores/timeBase";
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { Lock, Unlock, Trash2, Plus, RefreshCw, Sparkles } from "lucide-vue-next";
import {
  colorSourceKind,
  formatParamValue,
  gradientCss,
  isGradientColor,
  isHsvColor,
  isModParam,
  liveParams,
  openParamEditor,
  paramRangeSpec,
  paramSourceKind,
  resolveColorHex,
  sourceLabel,
  supportsFm,
} from "../stores/params";
import {
  state as s,
  snap,
  clip,
  selection,
  song,
  edit,
  editTiming,
  setLocked,
  live,
  remove,
  effect,
  effects,
} from "../stores/studio";
import { uid, copy, time } from "../api/studio";
import type { Clip, Effect, Fixture } from "../types/luma";

const inspector = ref<HTMLElement>();
watch(
  () =>
    s.layout
      ? "layout:" + s.fixtures.join(",")
      : clip.value
        ? "clip:" + clip.value.id
        : "song:" + s.song,
  () => {
    if (inspector.value) inspector.value.scrollTop = 0;
  },
  { flush: "post" },
);
const clipTiming = computed(() => {
  const range = clip.value?.range;
  if (range?.base !== "music") return;
  const section = s.p?.songs.find((item) => item.id === range.song_id);
  if (!section) return;
  const map = tempoMap(section);
  if (
    !map ||
    !Number.isFinite(range.start_qbeat) ||
    !Number.isFinite(range.duration_qbeats)
  )
    return;
  const start = map.ms(range.start_qbeat);
  return {
    position: barBeat(range.start_qbeat, section.meter),
    start: timecode(start),
    length: timecode(map.ms(range.start_qbeat + range.duration_qbeats) - start),
  };
});
const manual = computed(() => !!s.live.clip_overrides[s.clip]);
const fx = computed(() => s.live.clip_overrides[s.clip] ?? clip.value?.effect);
const blinkTiming = computed(() => {
  if (fx.value?.type !== "legacy_blink") return "";
  const ms = halfCycleMs[fx.value.mode];
  if (!ms) return "";
  const hz = Number((500 / ms).toFixed(3));
  return `${hz} Hz · ` + tr(`亮 ${ms} ms · 灭 ${ms} ms`, `${ms} ms on · ${ms} ms off`);
});
const syncedChase = computed(() => {
  if (fx.value?.type !== "chase" || fx.value.direction === "bounce")
    return false;
  const target = clip.value?.target;
  const lamps =
    target === "all"
      ? s.p?.fixtures
      : s.p?.groups.find((g) => g.id === target)?.fixture_ids;
  return lamps?.length === 2;
});
const selected = computed(() =>
  s.p!.fixtures.filter((f) => s.fixtures.includes(f.id)),
);
const songReferenced = computed(() => {
  const id = song.value?.id;
  if (!id || !s.p) return false;
  return s.p.tracks.some((t) =>
    t.clips.some((c) => c.range.base === "music" && c.range.song_id === id),
  );
});
const names = computed<Record<string, string>>(() => ({
  dimmer: tr("亮度", "Dimmer"),
  min_dimmer: tr("最低亮度", "Minimum"),
  max_dimmer: tr("最高亮度", "Maximum"),
  period_beats: tr("周期 / 拍", "Period (beats)"),
  switch_every_beats: tr("切换 / 拍", "Interval (beats)"),
  rate_hz: tr("频率 Hz", "Rate (Hz)"),
  mode: tr("闪烁档位", "Blink mode"),
  duty: tr("占空比", "Duty"),
  width: tr("宽度", "Width"),
  phase: tr("相位", "Phase"),
  color: tr("颜色", "Color"),
  color_a: tr("颜色 A", "Color A"),
  color_b: tr("颜色 B", "Color B"),
  bg_color: tr("背景色", "Background"),
  group_a: tr("分组 A", "Group A"),
  group_b: tr("分组 B", "Group B"),
  direction: tr("方向", "Direction"),
  type: tr("效果", "Effect"),
}));

function changeDescription() {
  if (s.p!.description === "") delete s.p!.description;
  return edit(true, tr("修改工程备注", "Edit project description"), "project:description");
}
function recordField(
  owner: { id: string; name: string },
  key: string,
  label: string,
) {
  const action = tr("修改", "Edit ") + label + " · " + owner.name;
  const mergeKey = owner.id + ":" + key;
  if (
    owner === clip.value &&
    ["start_ms", "duration_ms", "start_qbeat", "duration_qbeats"].includes(key)
  )
    return editTiming([owner.id], action, mergeKey);
  return edit(true, action, mergeKey);
}
function change(key: string) {
  return manual.value
    ? live()
    : recordField(clip.value!, key, names.value[key]);
}
function changeFadeIn(owner: Clip, linear = false) {
  if (owner.locked) return;
  if (linear || owner.fade_in_ms === 0) delete owner.fade_in_curve;
  if (linear) return recordField(owner, "fade_in_curve", tr("淡入曲线", "fade-in curve"));
  return recordField(owner, "fade_in_ms", tr("淡入", "fade in"));
}
function set(key: string, value: string | number) {
  Object.assign(fx.value!, { [key]: value });
  void change(key);
}

// Only defer a pointer drag while offline and paused. Keyboard adjustments,
// playback, connected output and live overrides retain their immediate updates.
const slider = shallowRef<{
  input: HTMLInputElement;
  owner: Clip;
  effect: Effect;
  key: string;
  value?: number;
}>();
function beginSlider(event: PointerEvent, key: string) {
  if (event.button !== 0) return;
  finishSlider();
  const owner = clip.value;
  if (!owner || owner.locked || manual.value || snap.value.playing || snap.value.connected) return;
  slider.value = { input: event.currentTarget as HTMLInputElement, owner, effect: owner.effect, key };
  window.addEventListener("pointerup", finishSlider, true);
  window.addEventListener("pointercancel", finishSlider, true);
  window.addEventListener("keydown", finishSlider, true);
  window.addEventListener("blur", finishSlider);
}
function inputSlider(event: Event, key: string) {
  const input = event.currentTarget as HTMLInputElement;
  if (!inspector.value?.contains(input) || !clip.value || (clip.value.locked && !manual.value)) return;
  const value = Number(input.value);
  const drag = slider.value;
  if (drag?.input === input) slider.value = { ...drag, value };
  else set(key, value);
}
function sliderValue(key: string, value: number) {
  return slider.value?.key === key ? slider.value.value ?? value : value;
}
function finishInputSlider(event: Event) {
  if (slider.value?.input === event.currentTarget) finishSlider();
}
function finishSlider() {
  const drag = slider.value;
  if (!drag) return;
  slider.value = undefined;
  window.removeEventListener("pointerup", finishSlider, true);
  window.removeEventListener("pointercancel", finishSlider, true);
  window.removeEventListener("keydown", finishSlider, true);
  window.removeEventListener("blur", finishSlider);
  const { owner, effect, key, value } = drag;
  // Selection can change before change/blur. Never replay a draft into a
  // replacement effect, a removed clip or a newly opened project.
  if (value === undefined || owner.locked || owner.effect !== effect) return;
  if (owner !== clip.value && !s.p?.tracks.some((t) => t.clips.includes(owner))) return;
  Object.assign(effect, { [key]: value });
  void recordField(owner, key, names.value[key]);
}
watch(
  [clip, fx, () => s.layout, () => clip.value?.locked, () => snap.value.playing, () => snap.value.connected],
  finishSlider,
);
onBeforeUnmount(finishSlider);

function setBlinkMode(event: Event) {
  const mode = Number((event.target as HTMLSelectElement).value);
  if (fx.value?.type !== "legacy_blink" || (mode !== 1 && mode !== 2 && mode !== 3)) return;
  fx.value.mode = mode;
  void change("mode");
}
function writeEffect(next: Effect) {
  const c = clip.value!;
  c.effect = next;
  if (!supportsFm(next.type) && c.modulation) c.modulation.fm = 0;
}
function switchType(type: Effect["type"]) {
  const prev = fx.value!;
  const keepColor = type === "legacy_blink" || prev.type === "legacy_blink";
  const color = prev.type === "alternate" ? prev.color_a : prev.color;
  const next = effect(type, keepColor ? color : undefined, clip.value!.target);
  if (manual.value) s.live.clip_overrides[s.clip] = next;
  else writeEffect(next);
  void change("type");
}
function toggle() {
  if (manual.value) delete s.live.clip_overrides[s.clip];
  else s.live.clip_overrides[s.clip] = copy(clip.value!.effect);
  void live();
}
function arrange(mode: "arc" | "matrix" | "line") {
  const n = selected.value.length;
  if (!n) return;
  const cols = Math.ceil(Math.sqrt(n));
  const fixtures = [...selected.value];
  if (mode !== "matrix") fixtures.sort((a, b) => a.x - b.x);
  fixtures.forEach((f, i) => {
    if (mode === "line") {
      f.x = n === 1 ? 0.5 : 0.1 + (0.8 * i) / (n - 1);
      f.y = 0.5;
    } else if (mode === "arc") {
      const a = (i / Math.max(n - 1, 1) - 0.5) * Math.PI;
      f.x = 0.5 + 0.41 * Math.sin(a);
      f.y = 0.7 - 0.45 * Math.cos(a);
    } else {
      f.x = ((i % cols) + 1) / (cols + 1);
      f.y = (Math.floor(i / cols) + 1) / (Math.ceil(n / cols) + 1);
    }
  });
  void edit(true, tr("排列灯具", "Arrange fixtures"));
}
function newFixturePosition(fixtures: Fixture[]) {
  // Try a roomy grid around the center before reducing the spacing on crowded stages.
  for (let radius = 2; ; radius *= 2) {
    const step = 0.4 / radius;
    const candidates = [];
    for (let x = -radius; x <= radius; x++) {
      for (let y = -radius; y <= radius; y++) {
        candidates.push({
          x: 0.5 + x * step,
          y: 0.5 + y * step,
          distance: x * x + y * y,
        });
      }
    }
    const point = candidates
      .sort((a, b) => a.distance - b.distance)
      .find(
        ({ x, y }) =>
          !fixtures.some(
            (f) =>
              Math.abs(f.x - x) < step * 0.8 && Math.abs(f.y - y) < step * 0.8,
          ),
      );
    if (point) return { x: point.x, y: point.y };
  }
}
function add() {
  const p = s.p!,
    n = p.fixtures.length,
    id = uid();
  p.fixtures.push({
    id,
    name: tr("灯具 ", "Fixture ") + (n + 1),
    ...newFixturePosition(p.fixtures),
    dmx_channel: n * 2,
    legacy_channel: n < 10 ? n : null,
  });
  p.groups.find((g) => g.id === "all")?.fixture_ids.push(id);
  s.fixtures = [id];
  void edit(true, tr("添加灯具", "Add fixture"));
}
function removeFixtures() {
  const p = s.p;
  if (!p || !s.fixtures.length) return;
  const doomed = new Set(s.fixtures);
  p.fixtures = p.fixtures.filter((f) => !doomed.has(f.id));
  for (const g of p.groups) {
    g.fixture_ids = g.fixture_ids.filter((id) => !doomed.has(id));
  }
  s.fixtures = [];
  void edit(true, tr("删除灯具", "Delete fixtures"));
}
function group() {
  const g = {
    id: uid(),
    name: tr("分组 ", "Group ") + s.p!.groups.length,
    fixture_ids: [...s.fixtures],
  };
  s.p!.groups.push(g);
  void edit(true, tr("新建分组", "Create group"));
}
function updateGroupMembers(id: string) {
  const g = s.p?.groups.find((item) => item.id === id);
  if (!g || g.id === "all") return;
  g.fixture_ids = [...s.fixtures];
  void edit(true, tr("更新分组成员", "Update group members"));
}
function removeGroup(id: string) {
  const p = s.p;
  if (!p || id === "all") return;
  p.groups = p.groups.filter((g) => g.id !== id);
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.target === id) c.target = "all";
    }
  }
  void edit(true, tr("删除分组", "Delete group"));
}
function removeSong() {
  const p = s.p;
  const cur = song.value;
  if (!p || !cur || songReferenced.value) return;
  p.songs = p.songs.filter((item) => item.id !== cur.id);
  s.song = "";
  void edit(true, tr("删除歌曲区段", "Delete song region"));
}
function channel(key: "dmx_channel" | "legacy_channel", e: Event) {
  const v = (e.target as HTMLInputElement).value;
  selected.value[0][key] = v === "" ? null : Number(v);
  void recordField(
    selected.value[0],
    key,
    key === "dmx_channel"
      ? tr("DMX 起始地址", "DMX start")
      : tr("433 通道", "433 channel"),
  );
}
function formatNum(k: string, v: number) {
  if (/beats|hz/.test(k)) return v.toFixed(2).replace(/\.00$/, "");
  return Math.round(v * 100) + "%";
}
function resolvedHex(v: unknown) {
  if (isGradientColor(v) || isHsvColor(v)) return resolveColorHex(s.p, v);
  const str = String(v ?? "#ffffff");
  return s.p!.presets.find((p) => "preset:" + p.id === str)?.color ?? str;
}
function liveNumRatio(key: string) {
  const val = liveParams.value?.numbers[key];
  if (val === undefined) return 0;
  const spec = paramRangeSpec(key);
  return Math.max(0, Math.min(1, (val - spec.min) / Math.max(1e-6, spec.max - spec.min)));
}
</script>
<template>
  <section ref="inspector" class="stack inspector">
    <template v-if="s.layout">
      <div class="row">
        <h3>{{ tr("舞台布局", "Layout") }}</h3>
        <i />
        <small>{{ selected.length }} {{ tr("已选", "selected") }}</small>
      </div>
      <div class="row">
        <button class="flex1" @click="add">
          <Plus />{{ tr("添加灯具", "Fixture") }}
        </button>
        <button
          class="danger"
          :disabled="!selected.length"
          :title="
            selected.length
              ? tr('删除所选灯具', 'Delete selected fixtures')
              : tr('请先选择灯具', 'Select fixtures first')
          "
          @click="removeFixtures"
        >
          <Trash2 />
        </button>
      </div>
      <div
        class="row arrange-row"
        :title="
          selected.length < 2
            ? tr(
                '排列至少需要两盏灯',
                'Select at least two fixtures to arrange',
              )
            : undefined
        "
      >
        <button :disabled="selected.length < 2" @click="arrange('line')">
          {{ tr("横排", "Line") }}
        </button>
        <button :disabled="selected.length < 2" @click="arrange('arc')">
          {{ tr("弧形", "Arc") }}
        </button>
        <button :disabled="selected.length < 2" @click="arrange('matrix')">
          {{ tr("矩阵", "Matrix") }}
        </button>
        <button
          :disabled="!selected.length"
          :title="
            selected.length
              ? tr('新建分组', 'Create group')
              : tr('请先选择灯具', 'Select fixtures first')
          "
          @click="group"
        >
          {{ tr("建组", "Group") }}
        </button>
      </div>
      <template v-if="selected.length === 1">
        <label
          >{{ tr("名称", "Name")
          }}<input
            v-model="selected[0].name"
            @change="
              recordField(selected[0], 'name', tr('灯具名称', 'fixture name'))
            "
        /></label>
        <div class="row coords">
          <label>
            X %
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              :value="Math.round(selected[0].x * 100)"
              @change="
                selected[0].x = Math.min(
                  1,
                  Math.max(
                    0,
                    Number(($event.target as HTMLInputElement).value) / 100,
                  ),
                );
                recordField(
                  selected[0],
                  'x',
                  tr('水平位置', 'horizontal position'),
                );
              "
            />
          </label>
          <label>
            Y %
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              :value="Math.round(selected[0].y * 100)"
              @change="
                selected[0].y = Math.min(
                  1,
                  Math.max(
                    0,
                    Number(($event.target as HTMLInputElement).value) / 100,
                  ),
                );
                recordField(
                  selected[0],
                  'y',
                  tr('垂直位置', 'vertical position'),
                );
              "
            />
          </label>
        </div>
        <label
          >{{ tr("DMX 起始地址", "DMX start")
          }}<input
            type="number"
            min="0"
            max="238"
            step="2"
            :value="selected[0].dmx_channel"
            @change="channel('dmx_channel', $event)"
        /></label>
        <label
          >{{ tr("433 通道", "433 channel")
          }}<input
            type="number"
            min="0"
            max="9"
            :value="selected[0].legacy_channel"
            @change="channel('legacy_channel', $event)"
        /></label>
      </template>
      <div v-for="msg in snap.issues" class="danger" :key="msg">
        {{ explain(msg) }}
      </div>
      <h4>{{ tr("分组", "Groups") }}</h4>
      <div class="row group-row" v-for="g in s.p!.groups" :key="g.id">
        <input
          v-model="g.name"
          :disabled="g.id === 'all'"
          :title="
            g.id === 'all'
              ? tr('全场分组不可改名', 'The All group cannot be renamed')
              : undefined
          "
          @change="recordField(g, 'name', tr('分组名称', 'group name'))"
        />
        <button
          class="compact-action"
          :title="tr('选中该分组灯具', 'Select group fixtures')"
          @click="s.fixtures = [...g.fixture_ids]"
        >
          {{ g.fixture_ids.length }}
        </button>
        <button
          v-if="g.id !== 'all'"
          class="compact-action"
          :disabled="!selected.length"
          :title="
            !selected.length
              ? tr('请先选择灯具', 'Select fixtures first')
              : tr(
                  '将当前所选灯具更新为此分组',
                  'Replace members with current selection',
                )
          "
          @click="updateGroupMembers(g.id)"
        >
          <RefreshCw />
        </button>
        <button
          v-if="g.id !== 'all'"
          class="compact-action danger"
          :title="tr('删除分组', 'Delete group')"
          @click="removeGroup(g.id)"
        >
          <Trash2 />
        </button>
      </div>
    </template>
    <template v-else-if="clip">
      <div class="row inspector-head">
        <h3>{{ tr("片段属性", "Clip") }}</h3>
        <span v-if="selection.length > 1" class="count-pill">{{
          selection.length
        }}</span>
        <i />
        <button
          class="icon-pill"
          :class="{ active: clip.locked }"
          :title="
            clip.locked
              ? tr('已锁定 · 点击解锁片段', 'Locked · Click to unlock')
              : tr('锁定片段防止误改', 'Lock clip')
          "
          @click="setLocked(clip.id, !clip.locked)"
        >
          <Lock v-if="clip.locked" /><Unlock v-else />
        </button>
        <button
          class="compact-action"
          :class="{ amber: manual }"
          @click="toggle"
        >
          {{ manual ? tr("取消覆盖", "Cancel") : tr("现场改参", "Override") }}
        </button>
      </div>
      <div v-if="manual" class="override-banner row">
        <small class="amber">{{
          tr("现场覆盖激活中", "Live override active")
        }}</small>
        <i />
        <button
          v-if="!clip.locked"
          class="compact-action"
          @click="
            writeEffect(copy(fx!));
            toggle();
            edit(
              true,
              tr('写回现场改参', 'Apply live override') + ' · ' + clip.name,
            );
          "
        >
          {{ tr("写回工程", "Apply") }}
        </button>
      </div>
      <fieldset class="clip-fields" :disabled="clip.locked">
        <label
          >{{ tr("名称", "Name")
          }}<input
            v-model="clip.name"
            @change="recordField(clip, 'name', tr('片段名称', 'clip name'))"
        /></label>
        <label
          >{{ tr("作用区", "Target")
          }}<TargetSelect
            v-model="clip.target"
            @update:model-value="
              recordField(clip, 'target', tr('作用区', 'target'))
            "
        /></label>
        <ClipTimeBase :clip="clip" />
        <template v-if="clip.range.base === 'music'">
          <label class="beat-position">
            <span
              >{{ tr("起始拍 · 从 0 计", "Start beat · from 0") }}
              <small v-if="clipTiming">{{ clipTiming.position }}</small>
              <small v-if="clipTiming">{{ clipTiming.start }}</small>
            </span>
            <input
              type="number"
              step=".25"
              v-model.number="clip.range.start_qbeat"
              @change="
                recordField(clip, 'start_qbeat', tr('起始拍', 'start beat'))
              "
          /></label>
          <label class="beat-position">
            <span
              >{{ tr("持续拍数", "Length (beats)") }}
              <small v-if="clipTiming">{{ clipTiming.length }}</small>
            </span>
            <input
              type="number"
              min=".01"
              step=".25"
              v-model.number="clip.range.duration_qbeats"
              @change="
                recordField(
                  clip,
                  'duration_qbeats',
                  tr('持续拍数', 'length in beats'),
                )
              "
          /></label>
        </template>
        <template v-else>
          <MillisecondsField
            :label="tr('开始 ms', 'Start (ms)')"
            v-model="clip.range.start_ms"
            @change="
              recordField(clip, 'start_ms', tr('开始时间', 'start time'))
            "
          />
          <MillisecondsField
            :label="tr('时长 ms', 'Length (ms)')"
            :min="1"
            v-model="clip.range.duration_ms"
            @change="recordField(clip, 'duration_ms', tr('时长', 'duration'))"
          />
          <small>{{
            tr(
              "按毫秒定位，节拍跟随当前歌曲。歌曲范围外按 120 BPM 计拍。",
              "Positioned in milliseconds. Beats follow the current song, with 120 BPM outside songs.",
            )
          }}</small>
        </template>
        <label class="slider-row">
          <span>{{ tr("淡入", "Fade in") }}</span>
          <input
            type="range"
            max="5000"
            step="10"
            v-model.number="clip.fade_in_ms"
            @change="changeFadeIn(clip)"
          />
          <small class="val">{{ clip.fade_in_ms }} ms</small>
        </label>
        <div v-if="clip.fade_in_curve?.length" class="row fade-progress">
          <small>{{ tr("淡入进度曲线", "Fade-in curve") }} · {{ clip.fade_in_curve.length }} {{ tr("点", "points") }}</small>
          <button type="button" class="compact-action" @click="changeFadeIn(clip, true)">
            {{ tr("改为线性", "Make linear") }}
          </button>
        </div>
        <label class="slider-row">
          <span>{{ tr("淡出", "Fade out") }}</span>
          <input
            type="range"
            max="5000"
            step="10"
            v-model.number="clip.fade_out_ms"
            @change="recordField(clip, 'fade_out_ms', tr('淡出', 'fade out'))"
          />
          <small class="val">{{ clip.fade_out_ms }} ms</small>
        </label>
      </fieldset>
      <SelectionTools :key="clip.id" />
      <fieldset class="clip-fields" :disabled="clip.locked && !manual">
        <div class="row fx-head">
          <h4>{{ tr("效果与颜色", "Effect & Color") }}</h4>
          <i />
          <button
            type="button"
            class="compact-action param-open-btn"
            :title="tr('双击时间轴片段也可打开可视化参数调制器', 'Open visual parameter editor (or double-click clip)')"
            @click="openParamEditor(clip.id)"
          >
            <Sparkles />{{ tr("可视化调制…", "Modulate…") }}
          </button>
        </div>
        <div class="chase-hint" v-if="syncedChase">
          <small>{{
            tr(
              "双灯正向或反向追逐会同步亮灭",
              "Forward and reverse sync both lights",
            )
          }}</small>
          <button @click="set('direction', 'bounce')">
            {{ tr("切换往返", "Use bounce") }}
          </button>
        </div>
        <label
          >{{ tr("效果", "Effect")
          }}<select
            :value="fx?.type"
            @change="
              switchType(
                ($event.target as HTMLSelectElement).value as Effect['type'],
              )
            "
          >
            <option v-for="(v, k) in effects" :key="k" :value="k">
              {{ v }}
            </option>
          </select></label
        >
        <template v-for="(v, k) in fx" :key="k">
          <template v-if="String(k).includes('color')">
            <div class="param-row-head">
              <span>{{ names[k] }}</span>
              <span class="color-ctrl" v-if="typeof v === 'string'">
                <small class="hex-tag">{{ resolvedHex(v).toUpperCase() }}</small>
                <input
                  type="color"
                  :value="resolvedHex(v)"
                  @input="set(k, ($event.target as HTMLInputElement).value)"
                />
              </span>
              <span class="color-ctrl" v-else-if="isGradientColor(v) || isHsvColor(v)">
                <span
                  class="live-swatch-dot"
                  :style="{ background: liveParams?.colors[String(k)] ?? resolvedHex(v) }"
                />
                <small class="hex-tag">{{
                  (liveParams?.colors[String(k)] ?? resolvedHex(v)).toUpperCase()
                }}</small>
              </span>
              <button
                type="button"
                class="src-pill"
                :class="'src-' + colorSourceKind(v as any)"
                :title="tr('点击打开参数可视化编辑器', 'Open visual parameter editor')"
                @click="openParamEditor(clip.id, String(k))"
              >
                {{ isHsvColor(v) ? "HSV" : sourceLabel(colorSourceKind(v as any)) }}
              </button>
            </div>
            <div v-if="isHsvColor(v)" class="hsv-mini-row">
              <button
                v-for="ch in (['h', 's', 'v'] as const)"
                :key="ch"
                type="button"
                class="hsv-mini-pill"
                :class="'src-' + paramSourceKind(v[ch])"
                :title="tr('点击调制该 HSV 通道', 'Modulate this HSV channel')"
                @click="openParamEditor(clip.id, String(k) + '.' + ch)"
              >
                <b>{{ ch.toUpperCase() }}</b>
                <span>{{
                  liveParams?.numbers[String(k) + '.' + ch] !== undefined
                    ? formatParamValue(ch, liveParams.numbers[String(k) + '.' + ch])
                    : typeof v[ch] === "number"
                      ? formatParamValue(ch, v[ch] as number)
                      : sourceLabel(paramSourceKind(v[ch]))
                }}</span>
              </button>
            </div>
            <div
              v-else-if="isGradientColor(v)"
              class="grad-mini-bar"
              :style="{ background: gradientCss(s.p, v) }"
              :title="tr('点击编辑颜色渐变与调制曲线', 'Click to edit color gradient modulation')"
              @click="openParamEditor(clip.id, String(k))"
            >
              <span
                v-if="liveParams?.numbers[String(k) + '.position'] !== undefined"
                class="grad-mini-needle"
                :style="{ left: (liveParams.numbers[String(k) + '.position'] ?? 0) * 100 + '%' }"
              />
            </div>
            <div v-else class="row swatches">
              <button
                v-for="p in s.p!.presets"
                :key="p.id"
                class="swatch"
                :class="{ chosen: v === 'preset:' + p.id }"
                :title="p.name"
                :style="{ background: p.color }"
                @click="set(k, 'preset:' + p.id)"
              />
            </div>
          </template>
          <label
            v-else-if="
              fx?.type === 'alternate' && String(k).startsWith('group')
            "
            v-show="
              s.p!.fixtures.length > 1 ||
              (fx?.type === 'alternate' && !!fx.group_b)
            "
            >{{ names[k]
            }}<TargetSelect
              :model-value="String(v)"
              :alternate="fx"
              :second="String(k) === 'group_b'"
              @update:model-value="set(k, $event)"
          /></label>
          <label v-else-if="String(k) === 'direction'"
            >{{ tr("方向", "Direction")
            }}<select
              :value="v"
              @change="set(k, ($event.target as HTMLSelectElement).value)"
            >
              <option value="forward">{{ tr("正向", "Forward") }}</option>
              <option value="reverse">{{ tr("反向", "Reverse") }}</option>
              <option value="bounce">{{ tr("往返", "Bounce") }}</option>
            </select></label
          >
          <template v-else-if="String(k) === 'mode' && fx?.type === 'legacy_blink'">
            <label>
              {{ names.mode }}
              <select :aria-label="names.mode" :value="fx.mode" @change="setBlinkMode">
                <option value="1">FN 1 · {{ tr("慢闪", "Slow") }}</option>
                <option value="2">FN 2 · {{ tr("中闪", "Medium") }}</option>
                <option value="3">FN 3 · {{ tr("快闪", "Fast") }}</option>
              </select>
            </label>
            <small class="blink-timing">{{ blinkTiming }}</small>
          </template>
          <div v-else-if="typeof v === 'number'" class="slider-row param-num-row">
            <span>{{ names[k] }}</span>
            <input
              :key="clip.id"
              type="range"
              :value="sliderValue(k, v)"
              :min="/beats|hz/.test(String(k)) ? 0.1 : 0"
              :max="/beats|hz/.test(String(k)) ? 24 : 1"
              step=".01"
              @pointerdown="beginSlider($event, k)"
              @input="inputSlider($event, k)"
              @change="finishInputSlider"
              @blur="finishInputSlider"
            />
            <small class="val">{{ formatNum(k, sliderValue(k, v)) }}</small>
            <button
              type="button"
              class="src-pill src-const"
              :title="tr('点击为该参数启用音频 / 手绘曲线 / 函数调制', 'Modulate this parameter')"
              @click="openParamEditor(clip.id, String(k))"
            >
              {{ sourceLabel("const") }}
            </button>
          </div>
          <div v-else-if="isModParam(v)" class="slider-row param-num-row mod-active">
            <span>{{ names[k] }}</span>
            <div
              class="live-meter"
              :title="tr('点击打开可视化参数编辑器', 'Click to edit modulation')"
              @click="openParamEditor(clip.id, String(k))"
            >
              <div class="live-meter-fill" :style="{ width: liveNumRatio(String(k)) * 100 + '%' }" />
            </div>
            <small class="val live-val">{{
              liveParams?.numbers[String(k)] !== undefined
                ? formatParamValue(String(k), liveParams.numbers[String(k)])
                : "—"
            }}</small>
            <button
              type="button"
              class="src-pill"
              :class="'src-' + paramSourceKind(v)"
              :title="tr('点击编辑调制曲线或公式', 'Edit modulation')"
              @click="openParamEditor(clip.id, String(k))"
            >
              {{ sourceLabel(paramSourceKind(v)) }}
            </button>
          </div>
        </template>
        <ModulationEditor v-if="!manual" :clip="clip" :key="'mod-' + clip.id" />
        <EnvelopeEditor v-if="!manual" :clip="clip" :key="clip.id" />
      </fieldset>
      <button
        :disabled="clip.locked"
        :title="
          clip.locked ? tr('请先解锁片段', 'Unlock the clip first') : undefined
        "
        class="danger delete-btn"
        @click="remove()"
      >
        <Trash2 />{{ tr("删除片段", "Delete clip") }}
      </button>
    </template>
    <template v-else-if="song">
      <div class="row inspector-head">
        <h3>{{ tr("歌曲区段", "Song region") }}</h3>
        <i />
        <small class="song-span"
          >{{ time(song.start_ms) }} – {{ time(song.end_ms) }}</small
        >
      </div>
      <label
        >{{ tr("名称", "Name")
        }}<input
          v-model="song.name"
          @change="recordField(song, 'name', tr('歌曲名称', 'song name'))"
      /></label>
      <MillisecondsField
        :label="tr('开始 ms', 'Start (ms)')"
        v-model="song.start_ms"
        @change="
          recordField(song, 'start_ms', tr('歌曲开始时间', 'song start'))
        "
      />
      <MillisecondsField
        :label="tr('结束 ms', 'End (ms)')"
        v-model="song.end_ms"
        @change="recordField(song, 'end_ms', tr('歌曲结束时间', 'song end'))"
      />
      <SongInspector :song="song" />
      <MarkerInspector :song="song" :key="song.id" />
      <small v-if="songReferenced" class="delete-hint">{{
        tr(
          "请先将引用此歌曲的片段转为按毫秒，或删除这些片段。",
          "Convert linked clips to milliseconds or remove them before deleting this song.",
        )
      }}</small>
      <button
        class="danger delete-btn"
        :disabled="songReferenced"
        :title="
          songReferenced
            ? tr(
                '已有按拍片段引用此歌曲，无法删除',
                'Cannot delete while referenced by beat clips',
              )
            : tr('删除此歌曲区段', 'Delete song region')
        "
        @click="removeSong"
      >
        <Trash2 />{{ tr("删除歌曲区段", "Delete song") }}
      </button>
    </template>
    <template v-else>
      <h3>{{ tr("工程属性", "Project") }}</h3>
      <label
        >{{ tr("名称", "Name")
        }}<input
          v-model="s.p!.name"
          @change="
            edit(true, tr('修改工程名称', 'Rename project'), 'project:name')
          "
      /></label>
      <label class="project-description">
        {{ tr("备注", "Description") }}
        <textarea
          v-model="s.p!.description"
          rows="3"
          :placeholder="tr('工程说明、参考视频链接等', 'Project notes or reference video links')"
          @change="changeDescription"
        ></textarea>
      </label>
      <div class="summary-grid">
        <div>
          <small>{{ tr("歌曲", "Songs") }}</small>
          <strong>{{ s.p!.songs.length }}</strong>
        </div>
        <div>
          <small>{{ tr("轨道", "Tracks") }}</small>
          <strong>{{ s.p!.tracks.length }}</strong>
        </div>
        <div>
          <small>{{ tr("灯具", "Lights") }}</small>
          <strong>{{ s.p!.fixtures.length }}</strong>
        </div>
      </div>
      <small>{{
        tr(
          "先点舞台选灯，点空白恢复全场。把效果拖入轨道，或双击添加到播放头。选中片段后，双击效果页的配色即可换色。",
          "Pick lights on stage or click empty space for all. Drag an effect onto a track or double-click to insert at the playhead. Select a clip and double-click an FX swatch to recolor it.",
        )
      }}</small>
    </template>
  </section>
</template>
<style scoped>
.chase-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.chase-hint small {
  color: #f4bf87;
}
.inspector {
  padding: 11px;
  gap: 9px;
}
.inspector .clip-fields {
  gap: 8px;
}
.inspector-head {
  gap: 6px;
}
.beat-position small {
  display: block;
  white-space: normal;
  font-variant-numeric: tabular-nums;
}
.blink-timing {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.delete-hint {
  color: #f4bf87;
}
.count-pill {
  padding: 1px 6px;
  border-radius: 10px;
  font-size: 11px;
  background: #3b82f632;
  color: #93c5fd;
  font-variant-numeric: tabular-nums;
}
.icon-pill {
  min-height: 26px;
  width: 28px;
  padding: 0;
}
.icon-pill svg,
.compact-action svg,
.delete-btn svg {
  width: 14px;
  height: 14px;
}
.compact-action {
  min-height: 26px;
  padding: 2px 7px;
  font-size: 12px;
}
.override-banner {
  padding: 5px 8px;
  border-radius: 5px;
  background: #f59e0b16;
  border: 1px solid #f59e0b55;
}
.slider-row {
  gap: 8px;
}
.fade-progress {
  justify-content: space-between;
  flex-wrap: wrap;
}
.slider-row span {
  min-width: 56px;
  font-size: 12px;
  color: #c2cad8;
}
.slider-row input[type="range"] {
  flex: 1;
  width: auto;
  max-width: none !important;
}
.slider-row .val {
  min-width: 48px;
  text-align: right;
  font-family: Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.color-ctrl {
  display: flex;
  align-items: center;
  gap: 6px;
}
.hex-tag {
  font-family: Consolas, monospace;
  font-size: 11px;
}
.swatches {
  flex-wrap: wrap;
  gap: 6px;
}
.swatches .swatch {
  width: 22px;
  height: 22px;
  min-height: 22px;
  padding: 0;
}
.song-span {
  font-family: Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.arrange-row button,
.flex1 {
  flex: 1;
  min-height: 26px;
  padding: 2px 6px;
  font-size: 12px;
}
.coords label {
  flex: 1;
  gap: 5px;
}
.coords input {
  width: 58px;
}
.group-row {
  gap: 4px;
}
.group-row input {
  flex: 1;
}
.delete-btn {
  margin-top: 4px;
}
.project-description {
  flex-direction: column;
  align-items: stretch;
}
.project-description textarea {
  resize: vertical;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.summary-grid > div {
  background: #12151c;
  border: 1px solid var(--edge);
  border-radius: 6px;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.summary-grid strong {
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.fx-head {
  align-items: center;
  gap: 6px;
}
.param-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: #1b2a44;
  border-color: #36568a;
  color: #cfe4ff;
}
.param-open-btn svg {
  width: 12px;
  height: 12px;
}
.param-row-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #c2cad8;
}
.param-row-head > span:first-child {
  margin-right: auto;
}
.param-num-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.src-pill {
  flex: none;
  min-height: 20px;
  padding: 1px 5px;
  font-size: 10px;
  border-radius: 4px;
  background: #1c2230;
  border: 1px solid #2d374c;
  color: #93a3bd;
  cursor: pointer;
}
.src-pill:hover {
  border-color: #5b7ab2;
  color: #e2ecff;
}
.src-pill.src-direct,
.src-pill.src-adsr {
  background: #3a290a;
  border-color: #7c5814;
  color: #fbbf24;
}
.src-pill.src-curve {
  background: #133128;
  border-color: #1f6951;
  color: #34d399;
}
.src-pill.src-expr {
  background: #291c42;
  border-color: #6b46a8;
  color: #c084fc;
}
.grad-mini-bar {
  position: relative;
  height: 14px;
  border-radius: 4px;
  border: 1px solid #32405a;
  cursor: pointer;
}
.grad-mini-needle {
  position: absolute;
  top: -2px;
  bottom: -2px;
  width: 2px;
  background: #fff;
  box-shadow: 0 0 4px #000;
  pointer-events: none;
}
.live-swatch-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.35);
}
.live-meter {
  flex: 1;
  height: 10px;
  background: #0d121c;
  border: 1px solid #28354d;
  border-radius: 99px;
  overflow: hidden;
  cursor: pointer;
}
.live-meter-fill {
  height: 100%;
  background: linear-gradient(90deg, #3b82f6, #60a5fa);
  transition: width 40ms linear;
}
.live-val {
  color: #93c5fd;
}
.hsv-mini-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.hsv-mini-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
  min-height: 22px;
  padding: 2px 6px;
  font-size: 10px;
  font-family: Consolas, monospace;
  background: #141a26;
  border: 1px solid #273247;
  color: #c7d4ea;
  border-radius: 4px;
  cursor: pointer;
}
.hsv-mini-pill.src-direct,
.hsv-mini-pill.src-adsr {
  border-color: #7c5814;
  color: #fbbf24;
}
.hsv-mini-pill.src-curve {
  border-color: #1f6951;
  color: #34d399;
}
.hsv-mini-pill.src-expr {
  border-color: #6b46a8;
  color: #c084fc;
}
</style>
