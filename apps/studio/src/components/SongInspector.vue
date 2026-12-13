<script setup lang="ts">
import { computed } from "vue";
import { Plus, Trash2 } from "lucide-vue-next";
import { point } from "../api/studio";
import { tr } from "../stores/preferences";
import { edit, editTiming, fail, playheadMs, state } from "../stores/studio";
import type { SongRegion, TempoNode } from "../types/luma";
import MillisecondsField from "./MillisecondsField.vue";
import { barBeat } from "./inspectorTime";

const props = defineProps<{ song: SongRegion }>();
const inside = computed(
  () => props.song.start_ms <= playheadMs.value && playheadMs.value < props.song.end_ms,
);

// Beat-based overlaps change length in milliseconds when the tempo map moves.
function recordTiming(label: string, mergeKey?: string) {
  const ids: string[] = [];
  for (const track of state.p?.tracks ?? []) {
    for (const { id, range } of track.clips) {
      if (range.base === "music" && range.song_id === props.song.id) ids.push(id);
    }
  }
  return ids.length ? editTiming(ids, label, mergeKey) : edit(true, label, mergeKey);
}

async function addTempo() {
  const { song } = props;
  const qbeat = await point(playheadMs.value, song.id, state.snap);
  if (song !== props.song) return;
  const nodes = song.tempo_nodes;
  if (nodes.some((node) => Math.abs(node.qbeat - qbeat) < 1e-6)) {
    state.status = tr("此拍已有变速节点", "This beat already has a tempo change");
    return;
  }
  const next = nodes.findIndex((node) => node.qbeat > qbeat);
  const index = next === -1 ? nodes.length : next;
  if (index === 0) return;
  nodes.splice(index, 0, { qbeat, bpm: nodes[index - 1].bpm });
  await recordTiming(tr("添加变速节点", "Add tempo change") + " · " + song.name);
}

function changeBpm(input: HTMLInputElement, node: TempoNode) {
  if (!input.reportValidity()) {
    input.value = String(node.bpm);
    return;
  }
  node.bpm = input.valueAsNumber;
  const { song } = props;
  void recordTiming(
    tr("调整 BPM", "Change BPM") + " · " + song.name + " · " + barBeat(node.qbeat, song.meter),
    song.id + ":bpm:" + node.qbeat,
  );
}
function changeAnchor() {
  void recordTiming(
    tr("调整首拍", "Set first beat") + " · " + props.song.name,
    props.song.id + ":anchor_ms",
  );
}
</script>
<template>
  <MillisecondsField
    :label="tr('首拍 ms', 'First beat (ms)')"
    v-model="song.anchor_ms"
    @change="changeAnchor"
  />
  <button
    :disabled="!inside"
    :title="!inside ? tr('请将播放头移入当前歌曲', 'Move the playhead into this song') : undefined"
    @click="
      song.anchor_ms = playheadMs;
      changeAnchor();
    "
  >
    {{ tr("将播放头设为首拍", "Set first beat at playhead") }}
  </button>
  <h4>{{ tr("变速节点 · 拍位 / BPM", "Tempo changes · Beat / BPM") }}</h4>
  <div class="row" v-for="(node, index) in song.tempo_nodes" :key="node.qbeat">
    <label class="tempo">
      <span>
        {{ Number(node.qbeat.toFixed(4)) }} {{ tr("拍", "beats") }}
        <small>{{ barBeat(node.qbeat, song.meter) }}</small>
      </span>
      <input
        type="number"
        required
        min="0.01"
        step="any"
        :value="node.bpm"
        @change="changeBpm($event.target as HTMLInputElement, node)"
      />
    </label>
    <button
      :disabled="index === 0"
      :title="
        index === 0
          ? tr('须保留首个速度节点', 'Keep the initial tempo')
          : tr('删除变速节点', 'Delete tempo change')
      "
      @click="
        song.tempo_nodes.splice(index, 1);
        recordTiming(tr('删除变速节点', 'Delete tempo change') + ' · ' + song.name);
      "
    >
      <Trash2 />
    </button>
  </div>
  <button
    :disabled="!inside || playheadMs <= song.anchor_ms"
    :title="
      !inside || playheadMs <= song.anchor_ms
        ? tr('请将播放头移到当前歌曲首拍之后', 'Move the playhead past the first beat in this song')
        : undefined
    "
    @click="addTempo().catch(fail)"
  >
    <Plus />{{ tr("在播放头添加变速节点", "Add tempo at playhead") }}
  </button>
</template>
<style scoped>
.tempo {
  flex: 1;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.tempo small {
  display: block;
  white-space: normal;
}
</style>
