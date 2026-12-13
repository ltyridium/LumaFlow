<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Plus, Trash2 } from "lucide-vue-next";
import { point } from "../api/studio";
import { tr } from "../stores/preferences";
import { edit, fail, playheadMs, state } from "../stores/studio";
import { cardCurve, envelopeAsCurve, levelAt, setCardCurve } from "../stores/brightnessCurve";
import { clipTimes } from "../stores/timeBase";
import type { Clip, Keyframe } from "../types/luma";

const props = defineProps<{ clip: Clip }>();
const curve = computed(() => cardCurve(props.clip));
const shared = computed(() => curve.value !== undefined);
const keys = computed<Keyframe[]>(() => {
  if (!curve.value) return props.clip.dimmer_envelope ?? [];
  return curve.value.map(({ t, v, interp }) => ({
    time: t,
    value: v,
    interpolation: interp ?? "linear",
  }));
});
const unit = computed(() =>
  shared.value ? "%" : props.clip.range.base === "music" ? tr("拍", "beats") : "ms",
);
const position = computed(() =>
  shared.value ? tr("片段位置", "Clip position") : tr("源位置", "Source time"),
);
const layered = computed(() => {
  const fx = props.clip.effect;
  return (
    !!props.clip.dimmer_envelope?.length &&
    fx?.type === "solid" &&
    typeof fx.dimmer !== "number" &&
    fx.dimmer?.source === "curve"
  );
});
const convertible = computed(() => {
  if (shared.value || props.clip.effect?.type !== "solid") return;
  return envelopeAsCurve(props.clip, state.p?.songs ?? [], layered.value ? "cardOnly" : "preserve");
});
const expanded = ref(false);
const end = computed(() => {
  const { range, source_offset } = props.clip;
  return source_offset + (range.base === "music" ? range.duration_qbeats : range.duration_ms);
});
const hidden = computed(() =>
  keys.value.some(({ time }) => !(time >= props.clip.source_offset && time <= end.value)),
);
const keep = ref<"card" | "param">();
// A confirmation applies only to the two curves the user has just reviewed.
watch(
  () => keep.value && props.clip,
  (_, previous) => {
    if (previous) keep.value = undefined;
  },
  { deep: true },
);
const hint = ref("");

function available(time: number, current?: Keyframe) {
  const gap = shared.value ? 1e-9 : 1e-6;
  const duplicate = keys.value.some((k) => k !== current && Math.abs(k.time - time) < gap);
  hint.value = duplicate ? tr("此位置已有关键帧", "A keyframe already exists here") : "";
  return !duplicate;
}
function commit(action: string, field?: string) {
  hint.value = "";
  const sorted = keys.value.sort((a, b) => a.time - b.time);
  if (shared.value) {
    setCardCurve(
      props.clip,
      sorted.map(({ time, value, interpolation }) => ({
        t: time,
        v: value,
        interp: interpolation,
      })),
    );
  }
  return edit(
    true,
    action + " · " + props.clip.name,
    field ? props.clip.id + ":envelope:" + field : undefined,
  );
}
function convert() {
  const choice = keep.value;
  if (props.clip.locked || layered.value !== !!choice || hidden.value) return;
  if (choice === "param") {
    props.clip.dimmer_envelope = [];
  } else {
    const points = convertible.value;
    if (!points) return;
    props.clip.dimmer_envelope = [];
    setCardCurve(props.clip, points);
  }
  keep.value = undefined;
  if (choice === "param") return edit(true, tr("仅保留参数曲线", "Keep parameter curve only"));
  if (choice === "card") return edit(true, tr("仅保留卡片黄线", "Keep yellow line only"));
  return edit(true, tr("包络转为亮度曲线", "Convert envelope to dimmer curve"));
}
async function add() {
  const { clip } = props;
  if (clip.locked) return;
  const { range } = clip;
  const ms = playheadMs.value;
  if (curve.value) {
    const span = clipTimes(state.p?.songs ?? [])(clip);
    if (!span || !(span.end > span.start) || ms < span.start || ms > span.end) {
      hint.value = tr("请将播放头移入选中片段", "Move the playhead inside the clip");
      return;
    }
    const time = (ms - span.start) / (span.end - span.start);
    if (!available(time)) return;
    const fx = clip.effect;
    const value =
      fx.type === "solid" && typeof fx.dimmer === "number" ? fx.dimmer : levelAt(curve.value, time);
    const prev = [...keys.value].reverse().find((key) => key.time < time);
    keys.value.push({ time, value, interpolation: prev?.interpolation ?? "linear" });
    return commit(tr("添加亮度关键帧", "Add dimmer keyframe"));
  }
  const local =
    range.base === "music"
      ? (await point(ms, range.song_id, 0)) - range.start_qbeat
      : ms - range.start_ms;
  if (clip !== props.clip || clip.locked || shared.value) return;
  const time = clip.source_offset + local;
  if (time < clip.source_offset - 1e-6 || time > end.value + 1e-6) {
    hint.value = tr("请将播放头移入选中片段", "Move the playhead inside the clip");
    return;
  }
  if (!available(time)) return;
  clip.dimmer_envelope ??= [];
  const prev = [...clip.dimmer_envelope].reverse().find((key) => key.time < time);
  clip.dimmer_envelope.push({ time, value: 1, interpolation: prev?.interpolation ?? "linear" });
  await commit(tr("添加亮度关键帧", "Add dimmer keyframe"));
}
function change(key: Keyframe, field: "time" | "value", event: Event) {
  const input = event.target as HTMLInputElement;
  const n = field === "time" && shared.value ? input.valueAsNumber / 100 : input.valueAsNumber;
  if (!input.reportValidity() || (field === "time" && !available(n, key))) {
    input.value = String(field === "time" ? key.time * (shared.value ? 100 : 1) : key.value * 100);
    return;
  }
  key[field] = field === "time" ? n : n / 100;
  return field === "time"
    ? commit(tr("调整关键帧位置", "Move keyframe"))
    : commit(tr("调整关键帧亮度", "Change keyframe level"), "value:" + key.time);
}
</script>
<template>
  <h4>
    {{ shared ? tr("亮度曲线", "Dimmer curve") : tr("亮度包络", "Dimmer envelope") }} ·
    {{ keys.length }}
  </h4>
  <small v-if="shared">
    {{
      tr(
        "与卡片黄线和手绘亮度共用关键帧。按住 Alt 双击色带加点，拖动黄点调整。",
        "Shared with the yellow line and hand-drawn dimmer. Alt + double-click the strip to add a point, or drag a handle.",
      )
    }}
  </small>
  <small v-else>
    {{ tr("片段对应源区间", "Visible source range") }}
    {{ Number(clip.source_offset.toFixed(6)) }} – {{ Number(end.toFixed(6)) }} {{ unit }}
  </small>
  <small v-if="!shared && keys.length && clip.effect?.type === 'solid'">
    {{
      tr(
        "黄线是独立包络，输出亮度为效果亮度乘以包络值。",
        "The yellow line is a separate envelope. Output is the effect dimmer multiplied by this envelope.",
      )
    }}
  </small>
  <template v-if="layered">
    <template v-if="keep">
      <small role="alert">
        {{
          keep === "card"
            ? tr(
                "将移除参数曲线，卡片黄线改用片段百分比。输出亮度可能变化，可撤销。",
                "This removes the parameter curve and scales the yellow line with the clip. Brightness may change. You can undo this.",
              )
            : tr(
                "将移除独立包络，卡片改为显示参数曲线。输出亮度可能变化，可撤销。",
                "This removes the separate envelope and shows the parameter curve on the card. Brightness may change. You can undo this.",
              )
        }}
      </small>
      <button type="button" @click="keep = undefined">{{ tr("取消", "Cancel") }}</button>
      <button
        type="button"
        class="danger"
        :disabled="clip.locked || hidden || (keep === 'card' && !convertible)"
        @click="convert"
      >
        {{
          keep === "card"
            ? tr("确认移除参数曲线", "Remove parameter curve")
            : tr("确认移除独立包络", "Remove envelope")
        }}
      </button>
    </template>
    <template v-else>
      <small v-if="hidden">
        {{
          tr(
            "裁剪区外有包络关键帧。请先恢复片段范围，再选择保留哪条曲线。",
            "Envelope keys are outside the trim. Restore the clip range before choosing a curve.",
          )
        }}
      </small>
      <small v-else-if="!convertible">
        {{
          tr(
            "按片段百分比定位会改变黄线的明暗节奏，已禁用此转换。",
            "The yellow line cannot be preserved exactly in clip percentages.",
          )
        }}
      </small>
      <button type="button" :disabled="clip.locked || !convertible" @click="keep = 'card'">
        {{ tr("仅保留卡片黄线", "Keep yellow line only") }}
      </button>
      <button type="button" :disabled="clip.locked || hidden" @click="keep = 'param'">
        {{ tr("仅保留参数曲线", "Keep parameter curve only") }}
      </button>
    </template>
  </template>
  <button
    v-else-if="convertible"
    type="button"
    :disabled="clip.locked"
    @click="convert"
    :title="
      tr(
        '保留当前明暗，改用片段百分比定位。之后曲线将随片段时长缩放。',
        'Preserve brightness and switch to positions that scale with the clip.',
      )
    "
  >
    {{ tr("转为共用亮度曲线", "Convert to shared dimmer curve") }}
  </button>
  <button @click="add().catch(fail)">
    <Plus />{{ tr("在播放头添加关键帧", "Add keyframe at playhead") }}
  </button>
  <small v-if="hint" role="status">{{ hint }}</small>
  <button
    v-if="keys.length > 12"
    type="button"
    :aria-expanded="expanded"
    @click="expanded = !expanded"
  >
    {{ expanded ? tr("收起关键帧", "Hide keyframes") : tr("展开关键帧", "Show keyframes") }}
  </button>
  <div v-if="keys.length && (keys.length <= 12 || expanded)" class="envelope">
    <small>{{ position }} · {{ unit }}</small>
    <small>{{ tr("亮度", "Level") }} %</small>
    <small>{{ tr("插值", "Curve") }}</small>
    <span />
    <template v-for="(key, i) in keys" :key="key.time">
      <input
        type="number"
        required
        step="any"
        :aria-label="position + ' ' + unit"
        :min="shared ? 0 : undefined"
        :max="shared ? 100 : undefined"
        :value="Number((key.time * (shared ? 100 : 1)).toFixed(6))"
        @change="change(key, 'time', $event)"
      />
      <input
        type="number"
        required
        min="0"
        max="100"
        step="any"
        :aria-label="tr('亮度百分比', 'Level percent')"
        :value="Number((key.value * 100).toFixed(4))"
        @change="change(key, 'value', $event)"
      />
      <select
        v-model="key.interpolation"
        :aria-label="tr('插值', 'Curve')"
        @change="commit(tr('调整关键帧插值', 'Change keyframe curve'), 'curve:' + key.time)"
      >
        <option value="linear">{{ tr("线性", "Linear") }}</option>
        <option value="hold">{{ tr("保持", "Hold") }}</option>
        <option value="ease_in_out">{{ tr("缓入缓出", "Ease in/out") }}</option>
      </select>
      <button
        :title="tr('删除关键帧', 'Delete keyframe')"
        @click="
          keys.splice(i, 1);
          commit(tr('删除亮度关键帧', 'Delete dimmer keyframe'));
        "
      >
        <Trash2 />
      </button>
    </template>
  </div>
</template>
<style scoped>
.envelope {
  display: grid;
  grid-template-columns: 1.25fr 1fr 1.35fr auto;
  gap: 4px;
}
.envelope > * {
  min-width: 0;
  padding-inline: 3px;
  font-variant-numeric: tabular-nums;
}
</style>
