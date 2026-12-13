<script setup lang="ts">
import { computed } from "vue";
import { uid } from "../api/studio";
import {
  chooseTarget,
  durationHint,
  insertionTarget,
  songAt,
} from "../stores/insertion";
import TargetSelect from "./TargetSelect.vue";
import {
  state as s,
  edit,
  fail,
  playheadMs,
  seek,
  snap,
} from "../stores/studio";
import { tr } from "../stores/preferences";

const current = computed(() => songAt(playheadMs.value));
const nextSong = computed(
  () =>
    s.p?.songs
      .filter((song) => song.start_ms > playheadMs.value)
      .sort((a, b) => a.start_ms - b.start_ms)[0],
);
function groupSelection() {
  const p = s.p;
  if (!p || !s.fixtures.length || insertionTarget.value) return;
  const group = {
    id: uid(),
    name: tr("分组 ", "Group ") + p.groups.length,
    fixture_ids: [...s.fixtures],
  };
  p.groups.push(group);
  chooseTarget(group.id);
  void edit(true, tr("新建分组", "Create group"));
}
function jump() {
  const song = nextSong.value;
  if (!song || snap.value.playing || snap.value.connected) return;
  const ms =
    song.anchor_ms >= song.start_ms && song.anchor_ms < song.end_ms
      ? song.anchor_ms
      : song.start_ms;
  void seek(ms).catch(fail);
}
</script>
<template>
  <div class="insertion">
    <label
      >{{ tr("新增作用区", "Add to") }}
      <TargetSelect
        :model-value="insertionTarget?.id ?? ''"
        :placeholder="
          !insertionTarget
            ? s.fixtures.length + tr(' 灯', ' lights')
            : undefined
        "
        @update:model-value="chooseTarget"
      />
      <button v-if="!insertionTarget" @click.prevent="groupSelection">
        {{ tr("建组", "Group") }}
      </button>
    </label>
    <div class="timing">
      <small :title="current?.name"
        >{{ current ? tr("歌曲内", "Song") : tr("歌曲外", "Time") }} ·
        {{ durationHint(playheadMs) }}</small
      >
      <button
        v-if="!current && nextSong"
        :disabled="snap.playing || snap.connected"
        :title="
          snap.playing || snap.connected
            ? tr('请在暂停且离线时跳转', 'Pause and disconnect to seek')
            : nextSong.name
        "
        @click="jump"
      >
        {{ tr("到首拍", "Beat 1") }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.insertion {
  display: grid;
  gap: 4px;
}
.insertion label,
.timing {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.insertion select {
  flex: 1;
  min-width: 62px;
  width: 0;
}
.insertion button {
  padding: 2px 6px;
  min-height: 22px;
}
.timing small {
  white-space: normal;
}
</style>
