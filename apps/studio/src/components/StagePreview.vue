<script setup lang="ts">
import { tr } from "../stores/preferences";
import { computed, ref } from "vue";
import { Check, Film } from "lucide-vue-next";
import {
  state as s,
  snap,
  video,
  syncMedia,
  edit,
  pickMedia,
  clip,
  mediaLoop,
  fail,
} from "../stores/studio";
import { time } from "../api/studio";
import {
  activeMonitor,
  audioOnly,
  channels,
  channelStrip,
  hasChannels,
  showLabels,
  soloFixture as solo,
  videoMuted,
} from "../stores/monitor";
import { demoChoices } from "../stores/demoMedia";
import { blinkAt, glowMode, halfCycleMs } from "./legacyBlink";

import type { Fixture } from "../types/luma";

const stage = ref<HTMLElement>();
const { active, slots, bind, cue } = mediaLoop;
const box = ref<number[]>([]);
const selectedChannel = ref<number>();
const nativeBlink = computed(() =>
  s.p?.tracks.some(
    (track) =>
      !track.muted &&
      track.clips.some((c) => (s.live.clip_overrides[c.id] ?? c.effect).type === "legacy_blink"),
  ),
);
const blinkPreference = ref<boolean>();
const simulateBlink = computed({
  get: () => blinkPreference.value ?? !!nativeBlink.value,
  set: (enabled: boolean) => {
    blinkPreference.value = enabled;
  },
});
const canSimulate = computed(
  () =>
    !s.layout &&
    (nativeBlink.value ||
      (hasChannels.value && s.p?.tracks.some((track) => !track.muted && track.legacy?.length))),
);
const darkModes = computed(() => {
  if (!simulateBlink.value || !canSimulate.value) return [];
  const sample = snap.value;
  return blinkAt(s.p!.tracks, sample.sample_ms ?? sample.frame.time_ms);
});

function modeLabel(id: string) {
  const raw = snap.value.frame.legacy_functions?.[id] ?? 0;
  const mode = glowMode(raw);
  const half = halfCycleMs[mode];
  if (!half) return "FN " + raw;
  const name = ["", tr("慢闪", "Slow blink"), tr("中闪", "Medium blink"), tr("快闪", "Fast blink")][
    mode
  ];
  return `FN ${raw}${raw === mode ? "" : " → " + mode} · ${name} ${half}/${half} ms`;
}

const highlight = computed(() => {
  const id = clip.value?.target;
  if (!id || id === "all" || s.layout) return s.fixtures;
  return s.p!.groups.find((g) => g.id === id)?.fixture_ids ?? [id];
});
let drag: Fixture | undefined;
function xy(e: PointerEvent) {
  const rect = stage.value!.getBoundingClientRect();
  return [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height].map((n) =>
    Math.min(1, Math.max(0, n)),
  );
}
function start(e: PointerEvent, f?: Fixture) {
  if (!s.layout) {
    if (e.button !== 0) return;
    s.clip = "";
    s.selectedClips = [];
    if (!f) s.fixtures = [];
  }
  stage.value!.setPointerCapture(e.pointerId);
  if (f) {
    s.fixtures = e.shiftKey ? [...new Set([...s.fixtures, f.id])] : [f.id];
    if (s.layout) drag = f;
  } else box.value = [...xy(e), ...xy(e)];
}
function move(e: PointerEvent) {
  const [x, y] = xy(e);
  if (drag && s.layout) {
    drag.x = s.grid ? Math.round(x * 20) / 20 : x;
    drag.y = s.grid ? Math.round(y * 20) / 20 : y;
  } else if (box.value.length) {
    const [a, b] = box.value;
    box.value = [a, b, x, y];
    s.fixtures = s
      .p!.fixtures.filter((f) => (f.x - a) * (f.x - x) <= 0 && (f.y - b) * (f.y - y) <= 0)
      .map((f) => f.id);
  }
}
function end() {
  if (drag) void edit();
  drag = undefined;
  box.value = [];
}
function rgb(f: Fixture) {
  const frame = snap.value.frame;
  if (simulateBlink.value && !s.layout) {
    const native = frame.legacy_blink_dark?.[f.id];
    if (native === true) return "rgb(0,0,0)";
    if (native == null && f.legacy_channel != null) {
      const dark = darkModes.value[f.legacy_channel];
      if (dark && dark === glowMode(frame.legacy_functions?.[f.id] ?? 0)) return "rgb(0,0,0)";
    }
  }
  const c = frame.fixtures[f.id];
  return c ? "rgb(" + [c.r, c.g, c.b].join(",") + ")" : "rgb(0,0,0)";
}
function hex(id: string) {
  const c = snap.value.frame.fixtures[id];
  return c
    ? "#" +
        [c.r, c.g, c.b]
          .map((n) => n.toString(16).padStart(2, "0"))
          .join("")
          .toUpperCase()
    : "—";
}
function lampTitle(f: Fixture) {
  const ch = [
    f.dmx_channel != null ? `DMX ${f.dmx_channel}` : "",
    f.legacy_channel != null ? `433 CH${f.legacy_channel} · ${modeLabel(f.id)}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `${f.name} · ${hex(f.id)}${ch ? " · " + ch : ""}`;
}
function channelValue(f: Fixture) {
  const color = snap.value.frame.fixtures[f.id];
  const label = f.name === "CH" + f.legacy_channel ? "" : f.name + " · ";
  if (!color) return label + tr("暂无预览", "No preview");
  return `${label}${hex(f.id)} · RGB ${color.r}, ${color.g}, ${color.b} · ${modeLabel(f.id)}`;
}
const audioLabel = computed(() => {
  if (!audioOnly.value) return undefined;
  const media = s.p?.media;
  return [
    tr("仅音频", "Audio only"),
    media?.duration_ms ? time(media.duration_ms) : "",
    media?.path.split(/[\\/]/).pop(),
  ]
    .filter(Boolean)
    .join(" · ");
});
function metadata(event: Event) {
  const el = event.currentTarget as HTMLVideoElement;
  if (el !== video.value) {
    if (event.type === "loadedmetadata") cue();
    return;
  }
  if (!s.media || el.getAttribute("src") !== s.media) return;
  if (el.currentSrc && el.currentSrc !== el.src) return;
  if (event.type === "resize" && el.readyState < el.HAVE_METADATA) return;
  audioOnly.value = el.videoWidth === 0 && el.videoHeight === 0;
  if (event.type === "resize") return;
  el.muted = videoMuted.value;
  const duration = el.duration * 1000;
  const m = s.p!.media;
  if (m && !/\.aac$/i.test(m.path) && Number.isFinite(duration) && !m.duration_ms) {
    m.duration_ms = duration;
    void edit(false);
  }
}
</script>
<template>
  <section class="monitor">
    <div class="row monitor-bar">
      <div v-if="!s.layout" class="tabs" :title="audioLabel">
        <button
          v-for="(en, m) in {
            舞台: 'Stage',
            并排: 'Side by side',
            视频: 'Video',
          }"
          :key="m"
          :class="{ active: activeMonitor === m }"
          :aria-pressed="activeMonitor === m"
          :disabled="audioOnly && m !== '舞台'"
          @click="!audioOnly && (s.monitor = m)"
        >
          {{ tr(m, en) }}
        </button>
      </div>
      <label v-else class="grid-toggle"
        ><input type="checkbox" v-model="s.grid" />{{
          tr("网格吸附 · 拖动或框选灯具", "Snap to grid · Drag or select lights")
        }}</label
      >
      <i />
      <button
        v-if="canSimulate"
        class="compact-btn simulate-blink"
        :class="{ active: simulateBlink }"
        :aria-pressed="simulateBlink"
        :title="
          tr(
            '仅模拟旧版灯棒的亮灭，最高 6.25 Hz。色值、工程和输出保持原样。',
            'Preview legacy glow sticks at up to 6.25 Hz. RGB values, project and output stay unchanged.',
          )
        "
        @click="simulateBlink = !simulateBlink"
      >
        {{ tr("模拟闪烁", "Simulate blink") }}
      </button>
      <button v-if="s.layout" class="active compact-btn exit-layout" @click="s.layout = false">
        <Check />{{ tr("完成布局", "Done") }}
      </button>
    </div>
    <div class="screens">
      <div
        v-show="s.layout || activeMonitor !== '视频'"
        class="stage"
        :class="{ grid: s.layout }"
        ref="stage"
        @pointerdown="start($event)"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
      >
        <div
          v-for="f in s.p!.fixtures"
          :key="f.id"
          class="lamp"
          :class="{
            chosen: highlight.includes(f.id),
            stick: solo && !s.layout,
          }"
          :style="{
            left: f.x * 100 + '%',
            top: f.y * 100 + '%',
            color: rgb(f),
          }"
          :title="lampTitle(f)"
          @pointerdown.stop="start($event, f)"
        >
          <em v-if="showLabels">{{ f.name }}</em>
        </div>
        <div
          v-if="box.length"
          class="box"
          :style="{
            left: Math.min(box[0], box[2]) * 100 + '%',
            top: Math.min(box[1], box[3]) * 100 + '%',
            width: Math.abs(box[0] - box[2]) * 100 + '%',
            height: Math.abs(box[1] - box[3]) * 100 + '%',
          }"
        />
      </div>
      <div v-show="!s.layout && activeMonitor !== '舞台'" class="stage">
        <video
          v-for="slot in slots"
          :key="slot"
          v-show="s.media && slot === active"
          :ref="bind[slot]"
          crossorigin="anonymous"
          :preload="slots.length === 2 ? 'auto' : undefined"
          :src="s.media || undefined"
          :muted="slot !== active || videoMuted"
          @loadedmetadata="metadata"
          @resize="metadata"
          @playing="syncMedia"
          @timeupdate="syncMedia"
          @waiting="syncMedia"
          @seeking="syncMedia"
          @seeked="syncMedia"
          @ended="syncMedia"
          @error="
            s.media && slot === active && fail(tr('媒体无法播放，请检查路径和编码', 'Check media path and codec'))
          "
        />
        <div v-if="s.demo && !s.media" class="demo-choices">
          <strong>{{ tr("当前为示例工程", "You're editing a demo") }}</strong>
          <button
            v-for="choice in demoChoices"
            :key="choice.label"
            :class="{ active: choice.create }"
            :disabled="!!choice.blocked"
            :title="choice.blocked || undefined"
            @click="pickMedia(choice.create)"
          >
            <Film v-if="choice.create" />{{ choice.label }}
          </button>
        </div>
        <template v-else>
          <span class="corner">{{ tr("参考视频", "Reference video") }}</span>
          <button v-if="!s.media" @click="pickMedia()">
            <Film /> {{ tr("导入音视频", "Import media") }}
          </button>
        </template>
      </div>
    </div>
    <div v-if="hasChannels && channelStrip && solo" class="solo-strip">
      <span :style="{ backgroundColor: rgb(solo) }"></span>
      <b>CH{{ solo.legacy_channel }}</b> {{ hex(solo.id) }} ·
      {{ modeLabel(solo.id) }}
    </div>
    <div
      v-else-if="hasChannels && channelStrip"
      class="channel-strip"
      role="group"
      :aria-label="tr('10CH 预览', '10CH preview')"
    >
      <button
        v-for="(fixtures, ch) in channels"
        :key="ch"
        :aria-pressed="selectedChannel === ch"
        :disabled="!fixtures.length"
        :title="
          'CH' +
          ch +
          ' · ' +
          (fixtures.length ? fixtures.map(channelValue).join('\n') : tr('未映射', 'Unmapped'))
        "
        @click="selectedChannel = selectedChannel === ch ? undefined : ch"
      >
        CH{{ ch }}
        <span
          v-for="f in fixtures"
          :key="f.id"
          :style="{
            backgroundColor: snap.frame.fixtures[f.id] ? rgb(f) : undefined,
          }"
        ></span>
        <span v-if="!fixtures.length">—</span>
      </button>
      <div
        class="channel-readout"
        v-if="selectedChannel != null && channels[selectedChannel].length"
      >
        <div v-for="f in channels[selectedChannel]" :key="f.id">
          CH{{ selectedChannel }} · {{ channelValue(f) }}
        </div>
      </div>
    </div>
    <strong class="danger" v-if="s.live.blackout"
      >BLACKOUT ·
      {{
        snap.connected
          ? tr("已请求黑场，请确认灯态", "Verify blackout on fixtures")
          : tr("输出未连接，黑场未送达", "Disconnected, blackout not delivered")
      }}</strong
    >
  </section>
</template>
<style scoped>
.demo-choices {
  display: grid;
  gap: 6px;
  max-width: 100%;
  max-height: 100%;
  overflow: auto;
  padding: 6px;
  text-align: center;
}
.demo-choices strong {
  color: #b8c7dc;
  font-size: 12px;
}
.demo-choices button {
  white-space: normal;
}
.corner {
  max-width: calc(100% - 24px);
}
.solo-strip {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 24px;
  font:
    12px Consolas,
    monospace;
  color: #b8c7dc;
}
.solo-strip span {
  flex: 1;
  height: 10px;
  border-radius: 3px;
  border: 1px solid #343e4a;
}
.lamp.stick {
  width: clamp(14px, 6%, 28px);
  height: 44%;
  max-height: 176px;
  border-radius: 20px 20px 7px 7px;
  background: linear-gradient(90deg, #0004, transparent 38%, #0002), currentColor;
}
.stick::after {
  content: "";
  position: absolute;
  inset: 100% 9% auto;
  height: 24%;
  border-radius: 3px 3px 7px 7px;
  background: linear-gradient(90deg, #2a3446, #4d5b6c, #293546);
}
.lamp.stick em {
  top: calc(124% + 6px);
}
.monitor-bar {
  gap: 6px;
  flex-wrap: wrap;
}
.channel-strip {
  position: relative;
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  gap: 3px;
}
.channel-strip button {
  min-height: 24px;
  padding: 2px 3px;
  font:
    10px Consolas,
    monospace;
  gap: 2px;
  color: #b8c7dc;
}
.channel-strip button[aria-pressed="true"] {
  border-color: #60a5fa;
}
.channel-strip button span {
  flex: 1;
  height: 14px;
  border-radius: 2px;
}
.channel-readout {
  position: absolute;
  bottom: calc(100% + 8px);
  right: 0;
  max-width: 100%;
  max-height: 100px;
  overflow: auto;
  background: #0d121df2;
  color: #e5efff;
  padding: 4px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.compact-btn {
  min-height: 26px;
  padding: 2px 7px;
  font-size: 12px;
}
.compact-btn svg {
  width: 14px;
  height: 14px;
}
.grid-toggle {
  font-size: 12px;
  color: #c5cedd;
}
</style>
