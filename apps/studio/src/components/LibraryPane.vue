<script setup lang="ts">
import { tr } from "../stores/preferences";
import { computed, ref, watch } from "vue";
import { GripVertical, Plus, Sparkles, Trash2 } from "lucide-vue-next";
import {
  state as s,
  snap,
  effects,
  selection,
  seek,
  edit,
  addSong,
  openAnalysis,
} from "../stores/studio";
import { chooseTarget, insertAtPlayhead, insertionTarget } from "../stores/insertion";
import { beginTransfer } from "./timelineTransfer";
import InsertionTarget from "./InsertionTarget.vue";
import { uid, time } from "../api/studio";
import type { Preset } from "../types/luma";

const tab = ref("效果");
const analysisReason = computed(() => {
  if (!s.media) return tr("请先导入媒体", "Import media first");
  if (snap.value.playing || snap.value.connected)
    return tr("请先暂停并断开输出", "Pause and disconnect first");
  if (s.analyzing) return tr("正在分析 BPM…", "Analyzing BPM…");
  return "";
});

// An inspector may show the first clip on open without an explicit timeline selection.
const picked = computed(() => (s.selectedClips.includes(s.clip) ? selection.value : []));
const blocked = computed(() => {
  if (picked.value.some((c) => c.locked))
    return tr("选区含锁定片段，无法换色", "Unlock selected clips to recolor");
  if (picked.value.some((c) => s.live.clip_overrides[c.id]))
    return tr("现场改参中，请在检查器换色", "Edit live colors in the inspector");
  return "";
});
const secondary = ref(false);
const slots = computed(() => {
  const clips = picked.value;
  if (!clips.length || clips.some((c) => !["alternate", "chase"].includes(c.effect.type)))
    return null;
  if (clips.every((c) => c.effect.type === "alternate"))
    return [tr("颜色 A", "A"), tr("颜色 B", "B")];
  if (clips.every((c) => c.effect.type === "chase")) return [tr("前景", "FG"), tr("背景", "BG")];
  return [tr("主色", "Primary"), tr("副色", "Secondary")];
});
watch([() => s.selectedClips, () => s.p, slots], () => (secondary.value = false));
const presetHint = computed(() => {
  const count = picked.value.length;
  if (!count) return tr("双击插入常亮", "Double-click to add solid");
  if (blocked.value) return blocked.value;
  const primaryOnly =
    !slots.value && picked.value.some((c) => ["alternate", "chase"].includes(c.effect.type));
  const action = primaryOnly
    ? tr("双击换主色", "Double-click to recolor primary")
    : tr("双击换色", "Double-click to recolor");
  return count === 1 ? action : action + tr(` · ${count} 段`, ` · ${count} clips`);
});

function usePreset(preset: Preset) {
  const value = "preset:" + preset.id;
  if (!picked.value.length) return insertAtPlayhead(value);
  if (blocked.value) return;
  const second = slots.value && secondary.value;
  for (const { effect } of picked.value) {
    if (effect.type === "alternate") effect[second ? "color_b" : "color_a"] = value;
    else if (effect.type === "chase" && second) effect.bg_color = value;
    else effect.color = value;
  }
  s.status = tr("已换色", "Recolored") + " ×" + picked.value.length + " · " + preset.name;
  return edit(true, tr("片段换色", "Recolor clips") + " · " + preset.name);
}

function removePreset(id: string) {
  const p = s.p;
  if (!p) return;
  const target = p.presets.find((item) => item.id === id);
  if (!target) return;
  const refKey = "preset:" + id;
  for (const track of p.tracks) {
    for (const c of track.clips) {
      const fx = c.effect as unknown as Record<string, unknown>;
      for (const k of Object.keys(fx)) {
        if (fx[k] === refKey) fx[k] = target.color;
      }
    }
  }
  p.presets = p.presets.filter((item) => item.id !== id);
  void edit(true, tr("删除配色预设", "Delete color preset"));
}

function fixtureColor(id: string) {
  const c = snap.value.frame.fixtures[id];
  return c ? `rgb(${c.r},${c.g},${c.b})` : "#222733";
}
</script>
<template>
  <section class="stack library">
    <h3>{{ tr("资源库", "Library") }}</h3>
    <div class="tabs resources">
      <button
        v-for="(en, t) in {
          效果: 'FX',
          配色: 'Colors',
          歌曲: 'Songs',
          灯具: 'Lights',
          分组: 'Groups',
        }"
        :key="t"
        :class="{ active: t === tab }"
        @click="tab = t"
      >
        {{ tr(t, en) }}
      </button>
    </div>
    <template v-if="tab === '效果' || tab === '配色'">
      <h4 v-if="tab === '效果'">
        {{ tr("效果库 · 拖入或双击添加", "Drag or double-click to add") }}
      </h4>
      <h4 v-else>{{ tr("配色库 · 拖入轨道插入常亮", "Drag onto a track to insert a solid") }}</h4>
      <InsertionTarget />
    </template>
    <template v-if="tab === '效果'">
      <div
        class="tile"
        v-for="(name, key) in effects"
        :title="
          tr('拖入轨道，或双击添加到播放头', 'Drag to track or double-click to add at playhead')
        "
        @pointerdown="beginTransfer($event, key)"
        @dblclick="insertAtPlayhead(key)"
        :key="key"
      >
        <GripVertical />{{ name }}<i />
        <small v-if="key === 'legacy_blink'">FN 1–3</small>
        <small v-else-if="name.toLowerCase() !== key">{{ key }}</small>
      </div>
    </template>
    <template v-if="['配色', '效果'].includes(tab)">
      <h4 v-if="tab === '配色'">
        {{ tr("修改预设会同步所有引用片段", "Editing a preset updates all linked clips") }}
      </h4>
      <h4 v-else class="preset-heading">
        <span :class="{ warning: blocked }">{{ tr("配色", "Presets") }} · {{ presetHint }}</span>
        <select
          v-if="slots && !blocked"
          v-model="secondary"
          :aria-label="tr('换色位置', 'Color slot')"
        >
          <option :value="false">{{ slots[0] }}</option>
          <option :value="true">{{ slots[1] }}</option>
        </select>
      </h4>
      <div
        v-for="p in s.p!.presets"
        :key="p.id"
        class="row preset-row"
        :class="{ compact: tab === '效果' }"
        :tabindex="tab === '效果' ? 0 : undefined"
        :title="
          tab === '效果'
            ? p.name +
              ' ' +
              p.color.toUpperCase() +
              ' · ' +
              presetHint +
              tr('。拖入轨道插入常亮', '. Drag to insert a solid clip')
            : p.name
        "
        @pointerdown="beginTransfer($event, 'preset:' + p.id)"
        @dblclick="tab === '效果' && usePreset(p)"
        @keydown.enter.self.prevent="tab === '效果' && usePreset(p)"
      >
        <span class="swatch" :style="{ background: p.color }" />
        <template v-if="tab === '配色'">
          <input
            type="color"
            v-model="p.color"
            @change="
              edit(
                true,
                tr('修改预设颜色', 'Change preset color') + ' · ' + p.name,
                p.id + ':color',
              )
            "
          />
          <input
            v-model="p.name"
            @change="
              edit(true, tr('修改预设名称', 'Rename preset') + ' · ' + p.name, p.id + ':name')
            "
          />
          <button
            class="icon-del"
            :title="tr('删除预设', 'Delete preset')"
            @click="removePreset(p.id)"
          >
            <Trash2 />
          </button>
        </template>
        <template v-else>
          <span class="preset-name">{{ p.name }}</span>
          <small class="hex">{{ p.color.toUpperCase() }}</small>
          <button
            class="add-solid"
            :title="tr('在播放头插入常亮', 'Insert a solid clip at playhead') + ' · ' + p.name"
            :aria-label="tr('插入常亮', 'Insert solid') + ' · ' + p.name"
            @click.stop="$event.detail < 2 && insertAtPlayhead('preset:' + p.id)"
            @dblclick.stop
          >
            <Plus />{{ tr("常亮", "Solid") }}
          </button>
        </template>
      </div>
      <button
        v-if="tab === '配色'"
        @click="
          s.p!.presets.push({ id: uid(), name: tr('新配色', 'New color'), color: '#ffffff' });
          edit(true, tr('添加配色预设', 'Add color preset'));
        "
      >
        <Plus />{{ tr("添加预设", "Add preset") }}
      </button>
    </template>
    <template v-if="tab === '歌曲'">
      <div v-if="!s.p!.songs.length" class="empty-hint">
        {{
          tr(
            "暂无歌曲区段，可自动分析或从播放头标记。",
            "No songs yet. Analyze audio or mark at playhead.",
          )
        }}
      </div>
      <button
        v-for="a in s.p!.songs"
        :key="a.id"
        class="list-btn"
        :class="{ active: s.song === a.id || snap.song_id === a.id }"
        :title="`${a.name} (${time(a.start_ms)} – ${time(a.end_ms)})`"
        @click="
          s.song = a.id;
          s.clip = '';
          s.selectedClips = [];
          seek(a.start_ms);
        "
      >
        <code class="stamp">{{ time(a.start_ms) }}</code>
        <span class="ellipsis">{{ a.name }}</span>
        <small v-if="a.tempo_nodes[0]" class="meta">{{ Math.round(a.tempo_nodes[0].bpm) }}</small>
      </button>
      <button @click="addSong"><Plus />{{ tr("从播放头标记歌曲", "New song at playhead") }}</button>
      <button
        :class="{ active: !analysisReason }"
        :disabled="!!analysisReason"
        :title="analysisReason || undefined"
        @click="openAnalysis"
      >
        <Sparkles />{{
          s.analyzing
            ? tr("正在分析 BPM…", "Analyzing BPM…")
            : tr("分析歌曲结构 / BPM", "Analyze Songs & BPM")
        }}
      </button>
    </template>
    <template v-if="tab === '灯具'">
      <button
        v-for="f in s.p!.fixtures"
        :key="f.id"
        class="list-btn"
        :class="{ active: s.fixtures.includes(f.id) }"
        @click="
          s.clip = '';
          s.selectedClips = [];
          s.fixtures = [f.id];
          s.monitor = '舞台';
        "
      >
        <span class="lamp-dot" :style="{ background: fixtureColor(f.id) }" />
        <span class="ellipsis">{{ f.name }}</span>
        <small class="meta">DMX {{ f.dmx_channel ?? "—" }}</small>
      </button>
    </template>
    <template v-if="tab === '分组'">
      <button
        v-for="g in s.p!.groups"
        :key="g.id"
        class="list-btn"
        :class="{ active: insertionTarget?.id === g.id }"
        :disabled="!g.fixture_ids.length"
        :title="
          !g.fixture_ids.length ? tr('此分组还没有灯具', 'This group has no lights') : undefined
        "
        @click="chooseTarget(g.id)"
      >
        <span class="ellipsis">{{ g.name }}</span>
        <small class="meta">{{ g.fixture_ids.length }} {{ tr("灯", "fx") }}</small>
      </button>
    </template>
    <button v-if="tab === '灯具' || tab === '分组'" @click="s.layout = true">
      {{ tr("编辑舞台布局", "Edit stage layout") }}
    </button>
  </section>
</template>
<style scoped>
.preset-heading {
  display: flex;
  align-items: center;
  gap: 4px;
  justify-content: space-between;
}
.preset-heading select,
.add-solid {
  padding: 1px 4px;
  min-height: 21px;
  font-size: 11px;
  flex-shrink: 0;
  gap: 2px;
}
.add-solid svg {
  width: 12px;
  height: 12px;
}
.preset-heading .warning {
  color: #f5b65b;
}
.preset-row {
  padding: 2px 5px;
  border-radius: 4px;
  gap: 6px;
}
.preset-row.compact {
  container-type: inline-size;
}
@container (max-width: 160px) {
  .hex {
    display: none;
  }
}
.preset-row.compact:hover {
  background: #232836;
}
.preset-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hex {
  font-family: Consolas, monospace;
  font-size: 10px;
  opacity: 0.72;
}
.icon-del {
  min-height: 24px;
  width: 24px;
  padding: 0;
  flex-shrink: 0;
}
.icon-del svg {
  width: 13px;
  height: 13px;
}
.list-btn {
  justify-content: flex-start;
  text-align: left;
  padding: 4px 8px;
  min-height: 28px;
  gap: 7px;
}
.list-btn .ellipsis {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stamp {
  padding: 1px 4px;
  font:
    11px Consolas,
    monospace;
  border-radius: 3px;
  color: #9dc6f7;
  background: #101521;
  flex-shrink: 0;
}
.meta {
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}
.lamp-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 1px solid #556075;
  flex-shrink: 0;
}
.empty-hint {
  font-size: 12px;
  color: #8892a6;
  padding: 8px 4px;
}
</style>
