<script setup lang="ts">
import { ref, computed } from "vue";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
  TabsRoot,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "reka-ui";
import { Settings2, Keyboard, Network, RotateCcw, X } from "lucide-vue-next";
import HardwareSettings from "./HardwareSettings.vue";
import {
  actions,
  applyPreferences,
  conflicting,
  defaults,
  dialog,
  prefs,
  shortcut,
  snapLabel,
  snapOptions,
  tr,
  type Action,
} from "../stores/preferences";
import { labels } from "../actions";
import { state as s } from "../stores/studio";
import { copy } from "../api/studio";
const draft = ref(copy(prefs));
const changed = computed(() => JSON.stringify(draft.value) !== JSON.stringify(prefs));
function switchTab(tab: unknown) {
  if (tab === "general" || tab === "keys" || tab === "hardware") dialog.value = tab;
  recording.value = null;
}
const wheelHint = computed(() => {
  if (draft.value.timelineWheel === "premiere")
    return tr(
      "滚轮前后平移，Alt + 滚轮缩放，Ctrl + 滚轮上下滚动。",
      "Scroll to pan, Alt + wheel to zoom, Ctrl + wheel to scroll vertically.",
    );
  if (draft.value.timelineWheel === "vertical")
    return tr(
      "滚轮上下滚动，Shift + 滚轮前后平移，Ctrl 或 Alt + 滚轮缩放。",
      "Scroll vertically, Shift + wheel to pan, Ctrl or Alt + wheel to zoom.",
    );
  return tr(
    "滚轮前后平移，Ctrl 或 Alt + 滚轮缩放，Shift + 滚轮上下滚动。",
    "Scroll to pan, Ctrl or Alt + wheel to zoom, Shift + wheel to scroll vertically.",
  );
});
const recording = ref<Action | null>(null);
const conflict = computed(() => actions.find((id) => conflicting(draft.value.keys, id)));
function capture(e: KeyboardEvent, id: Action) {
  if (recording.value !== id) return;
  if (e.key === "Tab") {
    recording.value = null;
    return;
  }
  e.preventDefault();
  if (e.key === "Escape") {
    recording.value = null;
    return;
  }
  const value = shortcut(e);
  if (!value || e.repeat) return;
  draft.value.keys[id] = value;
  recording.value = null;
}
function saveSettings() {
  if (conflict.value) return;
  const next = draft.value;
  if (next.monitor !== prefs.monitor) s.monitor = next.monitor;
  if (next.snap !== prefs.snap) s.snap = next.snap;
  if (next.grid !== prefs.grid) s.grid = next.grid;
  if (next.zoom !== prefs.zoom) s.zoom = next.zoom;
  applyPreferences(next);
  dialog.value = null;
}
</script>
<template>
  <DialogRoot
    :open="true"
    @update:open="
      (open) => {
        if (!open) dialog = null;
      }
    "
  >
    <DialogPortal>
      <DialogOverlay class="settings-shade" />
      <DialogContent
        class="settings-page"
        @escape-key-down="
          (event) => {
            if (recording || (event.target as Element)?.matches?.('.offset-value'))
              event.preventDefault();
          }
        "
      >
        <div class="row settings-title">
          <DialogTitle>{{ tr("设置", "Settings") }}</DialogTitle><i />
          <DialogClose :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <DialogDescription class="sr-only">{{
          tr(
            "设置 Studio 的编辑偏好、硬件输出和快捷键",
            "Configure editing preferences, hardware output and shortcuts",
          )
        }}</DialogDescription>
        <TabsRoot
          class="settings-body"
          orientation="vertical"
          :model-value="dialog!"
          @update:model-value="switchTab"
        >
          <TabsList class="settings-nav" :aria-label="tr('设置分类', 'Settings categories')">
            <TabsTrigger value="general"><Settings2 />{{ tr("常规", "General") }}</TabsTrigger>
            <TabsTrigger value="hardware"
              ><Network />{{ tr("硬件输出", "Hardware output") }}</TabsTrigger
            >
            <TabsTrigger value="keys"><Keyboard />{{ tr("快捷键", "Shortcuts") }}</TabsTrigger>
          </TabsList>
          <TabsContent value="general" class="prefs">
            <h3>{{ tr("界面与启动", "Interface and startup") }}</h3>
            <label
              >{{ tr("界面语言", "Language")
              }}<select v-model="draft.language">
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </select></label
            >
            <label
              >{{ tr("启动时", "On startup")
              }}<select v-model="draft.start">
                <option value="demo">{{ tr("打开示例工程", "Open demo") }}</option>
                <option value="new">{{ tr("新建空白工程", "Create blank project") }}</option>
                <option value="recent">{{ tr("打开上次的工程", "Open last project") }}</option>
              </select></label
            >
            <h3>{{ tr("编辑偏好", "Editing preferences") }}</h3>
            <label
              >{{ tr("默认监视器", "Monitor")
              }}<select v-model="draft.monitor">
                <option value="舞台">{{ tr("舞台", "Stage") }}</option>
                <option value="并排">{{ tr("并排", "Side by side") }}</option>
                <option value="视频">{{ tr("视频", "Video") }}</option>
              </select></label
            >
            <label
              >{{ tr("时间轴吸附", "Timeline snapping")
              }}<select v-model.number="draft.snap">
                <option v-for="n in snapOptions" :key="n" :value="n">{{ snapLabel(n) }}</option>
              </select></label
            >
            <label
              >{{ tr("时间轴缩放", "Timeline zoom")
              }}<span class="row"
                ><input type="range" v-model.number="draft.zoom" min="2" max="100" />{{
                  draft.zoom
                }}
                px/s</span
              ></label
            >
            <label
              >{{ tr("时间轴滚轮", "Timeline wheel")
              }}<select v-model="draft.timelineWheel" aria-describedby="wheel-hint">
                <option value="standard">{{ tr("标准", "Standard") }}</option>
                <option value="premiere">Premiere Pro</option>
                <option value="vertical">{{ tr("旧版 · 纵向滚动", "Legacy · Vertical") }}</option>
              </select></label
            >
            <small id="wheel-hint" aria-live="polite">{{ wheelHint }}</small>
            <label
              >{{ tr("布局时吸附网格", "Snap fixtures to grid")
              }}<input type="checkbox" v-model="draft.grid"
            /></label>
          </TabsContent>
          <TabsContent value="hardware" class="hardware-pane">
            <HardwareSettings v-if="dialog === 'hardware'" />
          </TabsContent>
          <TabsContent value="keys" class="prefs">
            <div class="row">
              <h3>{{ tr("键盘快捷键", "Keyboard shortcuts") }}</h3>
              <i /><button @click="draft.keys = copy(defaults.keys)">
                <RotateCcw />{{ tr("恢复默认", "Reset shortcuts") }}
              </button>
            </div>
            <small>{{
              tr(
                "点击按键后按下新的组合键，按 Esc 取消录制。",
                "Click a shortcut and press a new key combination. Esc cancels recording.",
              )
            }}</small>
            <div class="key-item" v-for="id in actions" :key="id">
              <span>{{ labels[id] }}</span>
              <button
                :class="{ active: recording === id, danger: conflicting(draft.keys, id) }"
                :aria-label="labels[id]"
                @click="recording = id"
                @blur="recording = null"
                @keydown.stop="capture($event, id)"
              >
                {{
                  recording === id
                    ? tr("请按键…", "Press keys…")
                    : draft.keys[id] || tr("未设置", "Unassigned")
                }}
              </button>
              <button :title="tr('清除绑定', 'Unbind')" @click="draft.keys[id] = ''"><X /></button>
            </div>
          </TabsContent>
        </TabsRoot>
        <div class="row settings-actions">
          <small class="danger" v-if="conflict"
            >{{ tr("按键冲突，请检查", "Shortcut conflict") }} · {{ labels[conflict] }} /
            {{ labels[conflicting(draft.keys, conflict)!] }}</small
          >
          <small v-else-if="dialog === 'hardware'">{{
            tr(
              "硬件设置即时生效，自动保存在本机。",
              "Hardware changes apply immediately and are saved locally.",
            )
          }}</small>
          <i />
          <DialogClose v-if="dialog === 'hardware' && !changed">{{
            tr("完成", "Done")
          }}</DialogClose>
          <template v-else>
            <DialogClose>{{ tr("取消", "Cancel") }}</DialogClose>
            <button class="apply" :disabled="!!conflict || !!recording" @click="saveSettings">
              {{ tr("保存设置", "Save settings") }}
            </button>
          </template>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
<style scoped>
.settings-shade {
  position: fixed;
  inset: 0;
  background: #06090ecc;
  z-index: 50;
}
.settings-page {
  position: fixed;
  z-index: 51;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(790px, 94vw);
  height: min(610px, 92vh);
  background: var(--panel);
  border: 1px solid #394050;
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: 0 16px 65px #000b;
}
.settings-title,
.settings-actions {
  padding: 12px 18px;
}
.settings-title {
  border-bottom: 1px solid var(--edge);
}
.settings-title h2 {
  font-size: 16px;
  margin: 0;
}
.settings-title button,
.settings-nav button,
.key-item button:last-child {
  border: none;
  background: transparent;
}
.settings-body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.settings-nav {
  background: #12151b;
  padding: 14px 10px;
  width: 165px;
  flex: none;
  border-right: 1px solid var(--edge);
}
.settings-nav button {
  justify-content: start;
  width: 100%;
  height: 38px;
  gap: 10px;
}
.settings-nav button[data-state="active"] {
  background: #3b82f629;
  color: #c9ddff;
}
.prefs {
  flex: 1;
  overflow-y: auto;
  padding: 18px 24px;
}
.hardware-pane {
  flex: 1;
  min-width: 0;
  overflow: auto;
}
.prefs h3 {
  padding: 2px 0 10px;
}
.prefs label + h3 {
  border-top: 1px solid var(--edge);
  padding-top: 18px;
  margin-top: 14px;
}
.prefs label {
  min-height: 40px;
}
.prefs select {
  width: 192px;
}
.key-item {
  display: grid;
  align-items: center;
  grid-template-columns: 1fr 142px 28px;
  gap: 5px;
  padding: 6px 0;
  border-bottom: 1px solid var(--edge);
}
.key-item button:nth-child(2) {
  font-family: Consolas, monospace;
}
.settings-actions {
  border-top: 1px solid var(--edge);
}
.settings-actions button {
  padding: 6px 18px;
}
.apply {
  background: var(--blue);
  color: white;
}
.sr-only {
  position: absolute;
  height: 1px;
  width: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
