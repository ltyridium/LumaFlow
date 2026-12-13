import { computed } from "vue";
import { state, snap } from "./studio";
import { tr } from "./preferences";

function members(id: string) {
  const p = state.p;
  if (!p) return [];
  if (id === "all") return p.fixtures.map((f) => f.id);
  return (
    p.groups.find((g) => g.id === id)?.fixture_ids ??
    (p.fixtures.some((f) => f.id === id) ? [id] : [])
  );
}

export function canPair(a: string, b: string) {
  if (!b) return true;
  const first = new Set(members(a));
  const second = members(b);
  return first.size > 0 && second.length > 0 && !second.some((id) => first.has(id));
}

export function alternateTargets(target: string) {
  // A pair must be disjoint across the whole project and visible within the clip target.
  const scope = new Set(members(target));
  const groups =
    state.p?.groups.filter((g) => g.id !== "all" && g.fixture_ids.some((id) => scope.has(id))) ??
    [];
  for (let i = 0; i < groups.length; i++) {
    const a = groups[i];
    const b = groups.slice(i + 1).find((other) => canPair(a.id, other.id));
    if (b) return { group_a: a.id, group_b: b.id };
  }
  // The renderer still limits the effect to clip.target.
  return { group_a: "all", group_b: "" };
}

const messages: Record<string, string> = {
  "alternate group_a and group_b must be disjoint":
    "交替效果的 A、B 组有重复灯具，请换组或将 B 设为空",
  "duration_qbeats must be > 0": "片段持续拍数须大于 0",
  "duration_ms must be > 0": "片段时长须大于 0 毫秒",
  "period_beats must be > 0": "效果周期须大于 0 拍",
  "switch_every_beats must be > 0": "交替间隔须大于 0 拍",
  "rate_hz must be > 0": "频闪频率须大于 0 Hz",
  "fade_in_ms + fade_out_ms exceeds clip duration or is negative":
    "淡入淡出时长不能为负，合计不能超过片段时长",
  "end_ms must be greater than start_ms": "歌曲结束时间须晚于开始时间",
  "time signature numerator and denominator must be > 0": "拍号的分子、分母须大于 0",
  "song must define at least one tempo node": "歌曲至少需要一个速度节点",
  "tempo positions must be strictly increasing": "速度节点的拍位须递增",
};
export function explain(message: string) {
  const text =
    messages[message] ??
    message
      .replace(/^invalid bpm /, "无效的 BPM ")
      .replace(/^unknown target /, "找不到作用区 ")
      .replace(/^unknown song_id /, "找不到歌曲 ")
      .replace(/^unknown fixture id /, "找不到灯具 ")
      .replace(/^invalid hex color /, "无效颜色 ")
      .replace(
        /^dmx_channel (\d+) must be even for RGB565_2CH$/,
        "RGB565_2CH 要求 DMX 通道号为偶数，当前为 $1",
      )
      .replace(/^legacy_channel (\d+) must be in 0\.\.9$/, "旧版通道须在 0 至 9 之间，当前为 $1");
  return tr(text, message);
}
export const projectIssues = computed(() =>
  state.issues.map(({ path, message }) => {
    const m = /^\$\.tracks\[(\d+)\]\.clips\[(\d+)\]/.exec(path);
    const clip = m ? state.p?.tracks[Number(m[1])]?.clips[Number(m[2])] : undefined;
    const index = /^\$\.songs\[(\d+)\]/.exec(path)?.[1];
    const song = index == null ? undefined : state.p?.songs[Number(index)];
    return {
      clip,
      song,
      path,
      message,
      label: [clip?.name ?? song?.name, explain(message)].filter(Boolean).join(" · "),
    };
  }),
);
export const invalidClips = computed(
  () => new Set(projectIssues.value.flatMap((item) => (item.clip ? [item.clip.id] : []))),
);
export const outputIssues = computed(() => {
  const seen = new Set(state.issues.map((issue) => issue.message));
  return [...new Set(snap.value.issues)].filter((text) => !seen.has(text)).map(explain);
});
