<script setup lang="ts">
import { computed } from "vue";
import type { Clip } from "../types/luma";
import { edit, fail, state as s } from "../stores/studio";
import { convertTimeBase } from "../stores/timeBase";
import { tr } from "../stores/preferences";

const props = defineProps<{ clip: Clip }>();
const songs = computed(() => {
  const range = props.clip.range;
  if (range.base === "music") return s.p?.songs.filter((song) => song.id === range.song_id) ?? [];
  return (
    s.p?.songs.filter(
      (song) => song.start_ms < range.start_ms + range.duration_ms && range.start_ms < song.end_ms,
    ) ?? []
  );
});
function change(event: Event) {
  const input = event.target as HTMLSelectElement;
  const clip = props.clip;
  const song = songs.value.find(
    (a) => a.id === (clip.range.base === "music" ? clip.range.song_id : input.value),
  );
  if (!song || !convertTimeBase(clip, song)) {
    input.value = clip.range.base === "music" ? clip.range.song_id : "";
    fail(tr("无法转换，请检查歌曲速度和片段时长", "Check the song tempo and clip duration"));
    return;
  }
  const label =
    clip.range.base === "music"
      ? tr("改为按拍", "Switch to beats")
      : tr("改为按毫秒", "Switch to milliseconds");
  s.status =
    label +
    tr(
      " · 保留起止时间，公式跟随歌曲拍线",
      " · Timing preserved, formulas follow the song grid",
    );
  void edit(true, label + " · " + clip.name)?.catch(fail);
}
</script>
<template>
  <label
    class="time-base"
    :title="
      tr(
        '转换时保留起止时间。按拍定位会随变速移动，按毫秒定位保持原时间。公式的 beat 和 bar 都跟随当前歌曲。',
        'Keeps current timing. Beat positions follow tempo edits, millisecond positions stay fixed. Formula beat and bar follow the current song.',
      )
    "
  >
    {{ tr("时间基准", "Timing") }}
    <select
      :value="clip.range.base === 'music' ? clip.range.song_id : ''"
      :disabled="clip.locked || !songs.length"
      @change="change"
    >
      <option value="">{{ tr("按毫秒", "Milliseconds") }}</option>
      <option v-for="song in songs" :key="song.id" :value="song.id">
        {{ tr("按拍", "Beats") }} · {{ song.name }}
      </option>
    </select>
  </label>
  <small v-if="!songs.length && clip.range.base === 'media'">{{
    tr("片段与歌曲区间重叠后可改为按拍", "Move into a song to enable beats")
  }}</small>
</template>
