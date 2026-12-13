<script setup lang="ts">
import { computed, ref } from "vue";
import { Plus, Trash2 } from "lucide-vue-next";
import { point, time, uid } from "../api/studio";
import { tr } from "../stores/preferences";
import { edit, fail, line, seek, playheadMs, state } from "../stores/studio";
import type { Marker, SongRegion } from "../types/luma";

const props = defineProps<{ song: SongRegion }>();
const name = ref("");
const suggestions = computed(() => [
  tr("前奏", "Intro"),
  tr("主歌", "Verse"),
  tr("预副歌", "Pre-chorus"),
  tr("副歌", "Chorus"),
  tr("间奏", "Interlude"),
  tr("桥段", "Bridge"),
  "Drop",
  tr("尾奏", "Outro"),
]);
const starts = computed(
  () =>
    new Map(
      (line.value.markers ?? [])
        .filter((m) => m.song_id === props.song.id)
        .map((m) => [m.id, m.start_ms]),
    ),
);

async function addMarker() {
  const { song } = props;
  const qbeat = await point(playheadMs.value, song.id, state.snap);
  if (props.song !== song) return;
  const markers = song.markers ?? [];
  if (markers.some((m) => Math.abs(m.qbeat - qbeat) < 1e-6)) {
    state.status = tr("此拍已有段落标记", "A marker already exists at this beat");
    return;
  }
  const label = name.value.trim() || tr("段落 ", "Section ") + (markers.length + 1);
  song.markers = [...markers, { id: uid(), name: label, qbeat }].sort((a, b) => a.qbeat - b.qbeat);
  name.value = "";
  await edit();
}

function rename(marker: Marker, input: HTMLInputElement) {
  marker.name = input.value.trim() || marker.name;
  input.value = marker.name;
  void edit();
}
</script>
<template>
  <h4>{{ tr("段落标记", "Sections") }}</h4>
  <datalist id="section-names">
    <option v-for="item in suggestions" :key="item" :value="item" />
  </datalist>
  <form class="row section-row" @submit.prevent="addMarker().catch(fail)">
    <input
      list="section-names"
      v-model="name"
      :placeholder="tr('选择或输入段落名', 'Choose or name a section')"
    />
    <button
      :disabled="playheadMs < song.start_ms || playheadMs >= song.end_ms"
      :title="tr('在播放头添加段落标记', 'Add section at playhead')"
    >
      <Plus />{{ tr("标记", "Mark") }}
    </button>
  </form>
  <div class="row section-row" v-for="(marker, index) in song.markers" :key="marker.id">
    <button
      :disabled="!starts.has(marker.id)"
      :title="tr('跳到段落', 'Jump to section')"
      @click="seek(starts.get(marker.id)!)"
    >
      {{ starts.has(marker.id) ? time(starts.get(marker.id)!) : "—" }}
    </button>
    <input
      list="section-names"
      :value="marker.name"
      @change="rename(marker, $event.target as HTMLInputElement)"
    />
    <button
      :title="tr('删除段落标记', 'Delete section marker')"
      @click="
        song.markers!.splice(index, 1);
        edit();
      "
    >
      <Trash2 />
    </button>
  </div>
</template>
<style scoped>
.section-row input {
  flex: 1;
}
</style>
