<script setup lang="ts">
import { ref, watch } from "vue";
import { Check, ChevronRight } from "lucide-vue-next";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
  MenubarRoot,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarPortal,
  MenubarItem,
  MenubarCheckboxItem,
  MenubarSeparator,
  MenubarSub,
  MenubarSubTrigger,
  MenubarSubContent,
} from "reka-ui";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { state as s, snap, openProject, pickMedia, pack, send, importCsv } from "../stores/studio";
import { selectClips } from "../stores/clips";
import { endpoint, outputFormats as formats, readCalibration } from "../stores/hardware";
import {
  activeMonitor,
  audioOnly,
  channelStrip,
  hasChannels,
  showLabels,
  videoMuted,
} from "../stores/monitor";
import { demoChoices, demoImportOpen } from "../stores/demoMedia";
import { pick } from "../api/studio";
import LegacyDialog from "./LegacyDialog.vue";
import { tr, recent, forget, dialog, displayPath, timelineLanes } from "../stores/preferences";
import ActionItem from "./ActionItem.vue";
import AboutDialog from "./AboutDialog.vue";
import AnalysisDialog from "./AnalysisDialog.vue";
import ModelSetupDialog from "./ModelSetupDialog.vue";
import CalibrationDialog from "./CalibrationDialog.vue";
import type { WireFormat } from "../types/luma";
const about = ref(false);
const modelSetup = ref(false);
const calibrating = ref(false);
const mappingCsv = ref(false);
const laneLabels = [
  ["wave", "音频波形", "Audio waveform"],
  ["spectrum", "音频频谱", "Audio spectrum"],
  ["sections", "段落标记", "Section markers"],
] as const;
watch(
  () => `LumaFlow Studio — ${s.p!.name}${s.dirty ? " *" : ""}`,
  (title) => {
    document.title = title;
    if (isTauri()) return getCurrentWindow().setTitle(title);
  },
  { immediate: true },
);
function showProjectProperties() {
  s.layout = false;
  s.song = "";
  selectClips([]);
}
async function addLegacyTrack() {
  const path = await pick(["csv"]);
  if (path) await importCsv(path);
}
watch(endpoint, (link, previous) => {
  const profile = readCalibration(link);
  if (profile || readCalibration(previous)) return send("calibration", { profile });
});
function preview(format: WireFormat | "") {
  s.preview = format;
  if (format === "ble-state" && !s.output.source) dialog.value = "hardware";
}
</script>
<template>
  <header>
    <MenubarRoot class="menubar">
      <MenubarMenu>
        <MenubarTrigger>{{ tr("文件", "File") }}</MenubarTrigger>
        <MenubarPortal
          ><MenubarContent :side-offset="4" class="menu">
            <ActionItem id="create" />
            <MenubarItem :disabled="snap.playing || snap.connected" @select="openProject('ch0')">
              {{ tr("新建单棒工程 · CH0", "New Single Stick Project · CH0") }}
            </MenubarItem>
            <ActionItem id="open" />
            <MenubarSub>
              <MenubarSubTrigger :disabled="snap.playing || snap.connected"
                >{{ tr("打开最近工程", "Open Recent") }}<ChevronRight
              /></MenubarSubTrigger>
              <MenubarPortal
                ><MenubarSubContent class="menu recent-menu" :side-offset="3">
                  <MenubarItem v-if="!recent.length" disabled>{{
                    tr("暂无最近工程", "No recent projects")
                  }}</MenubarItem>
                  <MenubarItem
                    v-for="path in recent"
                    :key="path"
                    :title="displayPath(path)"
                    @select="openProject('open', path)"
                  >
                    <span
                      >{{ displayPath(path).split(/[\\/]/).pop()
                      }}<small>{{ displayPath(path) }}</small></span
                    ><Check v-if="s.path === path" />
                  </MenubarItem>
                  <MenubarSeparator v-if="recent.length" />
                  <MenubarItem v-if="recent.length" @select="forget()">{{
                    tr("清空最近记录", "Clear Recent Projects")
                  }}</MenubarItem>
                </MenubarSubContent></MenubarPortal
              >
            </MenubarSub>
            <MenubarSeparator />
            <MenubarItem @select="showProjectProperties">
              {{ tr("工程属性", "Project Properties") }}
            </MenubarItem>
            <ActionItem id="save" /><ActionItem id="saveAs" />
            <MenubarItem
              :disabled="!s.path || snap.playing || snap.connected"
              @select="openProject('revert')"
              >{{ tr("从磁盘重新载入", "Revert to Saved") }}</MenubarItem
            >
            <MenubarSeparator />
            <ActionItem id="importMedia" />
            <MenubarItem
              :disabled="!s.media || snap.connected || snap.playing"
              :title="!s.media ? tr('请先导入媒体', 'Import media first') : undefined"
              @select="s.analysisOpen = true"
            >
              {{ tr("分析音乐结构…", "Analyze Music…") }}
              <small v-if="!s.media">{{ tr("请先导入媒体", "Import media first") }}</small>
            </MenubarItem>
            <MenubarItem :disabled="snap.playing || snap.connected" @select="modelSetup = true">
              {{ tr("配置 All-In-One…", "Set up All-In-One…") }}
            </MenubarItem>
            <MenubarItem :disabled="snap.playing || snap.connected" @select="addLegacyTrack">
              {{ tr("导入 Legacy 10CH 轨道…", "Import Legacy 10CH track…") }}
            </MenubarItem>
            <MenubarItem @select="mappingCsv = true">
              {{ tr("导出 10CH CSV…", "Export 10CH CSV…") }}
            </MenubarItem>
            <MenubarSub>
              <MenubarSubTrigger
                >{{ tr("导出演出包", "Export Show") }}<ChevronRight
              /></MenubarSubTrigger>
              <MenubarPortal
                ><MenubarSubContent class="menu" :side-offset="3">
                  <MenubarItem @select="pack('full')"
                    >{{ tr("完整演出包…", "Full Show…")
                    }}<small>{{ tr("含媒体", "Include media") }}</small></MenubarItem
                  >
                  <MenubarItem @select="pack('lite')"
                    >{{ tr("轻量演出包…", "Lite Show…")
                    }}<small>{{ tr("本地关联", "Relink media") }}</small></MenubarItem
                  >
                </MenubarSubContent></MenubarPortal
              >
            </MenubarSub>
            <MenubarSeparator />
            <MenubarItem @select="s.activity = 'scripts'">
              {{ tr("AI 协作与脚本…", "AI & Scripts…") }}
              <small v-if="s.session">{{ tr("已开启", "On") }}</small>
            </MenubarItem>
            <ActionItem id="settings" /> </MenubarContent
        ></MenubarPortal>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>{{ tr("编辑", "Edit") }}</MenubarTrigger>
        <MenubarPortal
          ><MenubarContent class="menu" :side-offset="4">
            <ActionItem id="undo" /><ActionItem id="redo" /><MenubarSeparator />
            <ActionItem id="cutClips" /><ActionItem id="copy" /><ActionItem id="paste" />
            <ActionItem id="duplicate" />
            <ActionItem id="selectAll" />
            <ActionItem id="select" /><ActionItem id="cut" /><ActionItem
              id="remove"
            /><MenubarSeparator /> <ActionItem id="previousFrame" /><ActionItem id="nextFrame" />
            <ActionItem id="previousCut" /><ActionItem id="nextCut" />
            <ActionItem id="markIn" /><ActionItem id="markOut" /><ActionItem id="clearArea" />
            <ActionItem id="play" /> </MenubarContent
        ></MenubarPortal>
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>{{ tr("视图", "View") }}</MenubarTrigger>
        <MenubarPortal
          ><MenubarContent class="menu" :side-offset="4">
            <ActionItem id="fit" />
            <MenubarItem @select="s.layout = false"
              >{{ tr("编排模式", "Arrange") }}<Check v-if="!s.layout"
            /></MenubarItem>
            <MenubarItem @select="s.layout = true"
              >{{ tr("布局模式", "Layout") }}<Check v-if="s.layout"
            /></MenubarItem>
            <MenubarSeparator />
            <MenubarSub>
              <MenubarSubTrigger
                >{{ tr("时间轴轨道", "Timeline tracks") }}<ChevronRight
              /></MenubarSubTrigger>
              <MenubarPortal>
                <MenubarSubContent class="menu" :side-offset="3">
                  <MenubarCheckboxItem
                    v-for="[id, zh, en] in laneLabels"
                    :key="id"
                    v-model="timelineLanes[id]"
                    @select.prevent
                  >
                    {{ tr(zh, en) }}<Check v-if="timelineLanes[id]" />
                  </MenubarCheckboxItem>
                </MenubarSubContent>
              </MenubarPortal>
            </MenubarSub>
            <MenubarSub>
              <MenubarSubTrigger>{{ tr("监视器", "Monitor") }}<ChevronRight /></MenubarSubTrigger>
              <MenubarPortal
                ><MenubarSubContent class="menu" :side-offset="3">
                  <MenubarItem
                    v-for="(en, name) in { 舞台: 'Stage', 并排: 'Side by side', 视频: 'Video' }"
                    :key="name"
                    :disabled="audioOnly && name !== '舞台'"
                    @select="
                      s.layout = false;
                      if (!audioOnly) s.monitor = name;
                    "
                    >{{ tr(name, en) }}<Check v-if="activeMonitor === name"
                  /></MenubarItem>
                  <MenubarSeparator />
                  <MenubarCheckboxItem
                    v-model="channelStrip"
                    :disabled="!hasChannels"
                    @select.prevent
                  >
                    {{ tr("通道预览", "Channel preview")
                    }}<Check v-if="channelStrip && hasChannels" />
                  </MenubarCheckboxItem>
                  <MenubarCheckboxItem
                    v-model="showLabels"
                    :disabled="!s.layout && activeMonitor === '视频'"
                    @select.prevent
                  >
                    {{ tr("灯具名称", "Fixture labels") }}<Check v-if="showLabels" />
                  </MenubarCheckboxItem>
                  <MenubarCheckboxItem v-model="videoMuted" :disabled="!s.media" @select.prevent>
                    {{ tr("静音参考音频", "Mute reference audio") }}<Check v-if="videoMuted" />
                  </MenubarCheckboxItem> </MenubarSubContent
              ></MenubarPortal>
            </MenubarSub>
            <MenubarSub>
              <MenubarSubTrigger
                >{{ tr("预览格式", "Preview format")
                }}<small>{{ s.preview ? formats[s.preview] : "RGB888" }}</small
                ><ChevronRight
              /></MenubarSubTrigger>
              <MenubarPortal
                ><MenubarSubContent class="menu" :side-offset="3">
                  <MenubarItem @select="preview('')">RGB888<Check v-if="!s.preview" /></MenubarItem>
                  <MenubarItem v-for="(v, k) in formats" :key="k" @select="preview(k)"
                    >{{ v }}<Check v-if="s.preview === k"
                  /></MenubarItem> </MenubarSubContent
              ></MenubarPortal>
            </MenubarSub>
            <MenubarSeparator />
            <MenubarItem @select="s.activity = 'history'">
              {{ tr("操作历史…", "History…") }}
            </MenubarItem>
          </MenubarContent></MenubarPortal
        >
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>{{ tr("硬件", "Hardware") }}</MenubarTrigger>
        <MenubarPortal
          ><MenubarContent class="menu" :side-offset="4">
            <MenubarItem disabled
              >{{ formats[s.output.target]
              }}<small>{{
                snap.connected ? snap.fps.toFixed(1) + " Hz" : tr("未连接", "Disconnected")
              }}</small></MenubarItem
            >
            <ActionItem id="hardware" />
            <MenubarItem @select="calibrating = true">{{
              tr("LED 色彩校准…", "LED calibration…")
            }}</MenubarItem>
            <MenubarSeparator />
            <MenubarItem :disabled="!snap.connected" @select="send('disconnect')">{{
              tr("停止发送并保留灯态", "Disconnect and hold lights")
            }}</MenubarItem>
            <MenubarItem :disabled="!snap.connected" @select="send('off')">{{
              tr("熄灯并断开", "Lights off and disconnect")
            }}</MenubarItem>
          </MenubarContent></MenubarPortal
        >
      </MenubarMenu>
      <MenubarMenu>
        <MenubarTrigger>{{ tr("帮助", "Help") }}</MenubarTrigger>
        <MenubarPortal
          ><MenubarContent class="menu" :side-offset="4">
            <MenubarItem @select="dialog = 'keys'">{{ tr("快捷键…", "Shortcuts…") }}</MenubarItem>
            <MenubarItem @select="s.activity = 'log'">
              {{ tr("运行日志…", "Event Log…") }}
            </MenubarItem>
            <MenubarSeparator />
            <MenubarItem @select="about = true"
              >{{ tr("关于", "About") }} LumaFlow Studio</MenubarItem
            >
          </MenubarContent></MenubarPortal
        >
      </MenubarMenu>
    </MenubarRoot>
  </header>
  <DialogRoot v-if="s.demo" v-model:open="demoImportOpen">
    <DialogPortal>
      <DialogOverlay class="import-overlay" />
      <DialogContent class="demo-import">
        <DialogTitle>{{ tr("当前为示例工程", "You're editing a demo") }}</DialogTitle>
        <DialogDescription>
          {{
            tr(
              "新建工程可从空白时间轴开始。关联到示例将保留示例歌曲和灯光片段。",
              "Start with an empty timeline, or keep the demo songs and lighting clips.",
            )
          }}
        </DialogDescription>
        <DialogClose
          v-for="choice in demoChoices"
          :key="choice.label"
          :disabled="!!choice.blocked"
          :title="choice.blocked || undefined"
          :class="{ active: choice.create }"
          @click="pickMedia(choice.create)"
          >{{ choice.label }}</DialogClose
        >
        <DialogClose>{{ tr("取消", "Cancel") }}</DialogClose>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
  <AnalysisDialog v-if="s.analysisOpen" @close="s.analysisOpen = false" />
  <ModelSetupDialog
    v-if="modelSetup"
    @ready="s.status = tr('All-In-One 环境已就绪', 'All-In-One is ready')"
    @close="modelSetup = false"
  />
  <AboutDialog v-if="about" @close="about = false" />
  <CalibrationDialog v-if="calibrating" @close="calibrating = false" />
  <LegacyDialog v-if="mappingCsv" @close="mappingCsv = false" />
</template>
<style scoped>
.import-overlay {
  position: fixed;
  inset: 0;
  background: #06090ecc;
  z-index: 50;
}
.demo-import {
  position: fixed;
  z-index: 51;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(355px, 94vw);
  display: grid;
  gap: 8px;
  padding: 18px;
  border: 1px solid #394050;
  border-radius: 8px;
  background: var(--panel);
}
.demo-import h2 {
  font-size: 16px;
  margin: 0;
}
.demo-import p {
  margin: 0 0 6px;
  color: #b3bdd0;
}
</style>
