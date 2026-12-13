<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { Splitpanes, Pane } from "splitpanes";
import "splitpanes/dist/splitpanes.css";
import TopBar from "./components/TopBar.vue";
import ActivityPanel from "./components/ActivityPanel.vue";
import ErrorToast from "./components/ErrorToast.vue";
import StagePreview from "./components/StagePreview.vue";
import InspectorPane from "./components/InspectorPane.vue";
import TimelineView from "./components/TimelineView.vue";
import LibraryPane from "./components/LibraryPane.vue";
import { state as s, init, snap, openProject } from "./stores/studio";
import { onKey, onPlaybackKeyCapture } from "./actions";
import { selectClip } from "./stores/clips";
import { projectIssues, outputIssues } from "./stores/validation";
import { dialog, tr } from "./stores/preferences";
import { hardware, outputFormats } from "./stores/hardware";
import { Network } from "lucide-vue-next";
import { paramEditor } from "./stores/params";
import SettingsPage from "./components/SettingsPage.vue";
import ParamEditorDialog from "./components/ParamEditorDialog.vue";

function blockNativeContextMenu(e: MouseEvent) {
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
  e.preventDefault();
}
const timeline = ref<InstanceType<typeof TimelineView>>();
const problem = computed(() => projectIssues.value[0]);
const outputLink = computed(() => (hardware.udp ? "UDP" : hardware.port || tr("串口", "Serial")));
const outputTitle = computed(() =>
  [
    tr("设置 → 硬件输出", "Settings → Hardware output"),
    outputFormats.value[s.output.target],
    hardware.udp ? "UDP " + hardware.address : outputLink.value,
    tr("声光补偿", "Light offset") + " " + hardware.offset_ms + " ms",
  ].join("\n"),
);
async function locate() {
  const issue = problem.value;
  if (!issue) return;
  s.layout = false;
  if (issue.clip) {
    selectClip(issue.clip.id, false);
    await nextTick();
    timeline.value?.revealClip(issue.clip.id);
  } else if (issue.song) {
    s.clip = "";
    s.selectedClips = [];
    s.song = issue.song.id;
  }
}
onMounted(init);
window.addEventListener("keydown", onPlaybackKeyCapture, true);
window.addEventListener("keydown", onKey);
window.addEventListener("contextmenu", blockNativeContextMenu);
onUnmounted(() => {
  window.removeEventListener("keydown", onPlaybackKeyCapture, true);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("contextmenu", blockNativeContextMenu);
});
const statuses: Record<string, string> = {
  就绪: "Ready",
  已监听外部修改: "Watching for changes",
  新工程: "New project",
  "已保存 · 正在监听": "Saved · Watching for changes",
  "正在打包…": "Exporting…",
};
</script>
<template>
  <template v-if="s.p">
    <TopBar />
    <ActivityPanel v-if="s.activity" />
    <SettingsPage v-if="dialog" />
    <ParamEditorDialog v-if="paramEditor.open" />
    <Splitpanes horizontal class="workspace">
      <Pane :size="s.layout ? 100 : 52" :min-size="36">
        <Splitpanes>
          <Pane v-if="!s.layout" :size="18" :min-size="14"><LibraryPane /></Pane>
          <Pane :size="s.layout ? 77 : 60" :min-size="36"><StagePreview /></Pane>
          <Pane :size="s.layout ? 23 : 22" :min-size="19"><InspectorPane /></Pane>
        </Splitpanes>
      </Pane>
      <Pane v-if="!s.layout" :size="48" :min-size="24"><TimelineView ref="timeline" /></Pane>
    </Splitpanes>
    <footer>
      <b>{{ s.p.name }}{{ s.dirty ? " *" : "" }}</b>
      <button
        v-if="problem"
        class="danger footer-pill issue-link"
        :title="projectIssues.map((item) => item.label).join('\n')"
        :disabled="!problem.clip && !problem.song"
        @click="locate"
      >
        <strong v-if="problem.clip || problem.song">{{ tr("定位", "Locate") }} ↗</strong>
        <span>{{ problem.label }}</span>
        <b v-if="projectIssues.length > 1">+{{ projectIssues.length - 1 }}</b>
      </button>
      <span v-else>{{ tr("校验通过", "Validated") }}</span>
      <span :title="tr(s.status, statuses[s.status] ?? s.status)">{{
        tr(s.status, statuses[s.status] ?? s.status)
      }}</span>
      <button
        v-if="s.conflict"
        :disabled="snap.playing || snap.connected"
        @click="openProject('revert')"
      >
        {{ tr("重新读取", "Reload") }}
      </button>
      <i />
      <button
        v-if="s.session"
        class="footer-pill active"
        aria-haspopup="dialog"
        @click="s.activity = 'scripts'"
      >
        {{
          s.session.mode === "script"
            ? tr("脚本控制已启用", "Script control enabled")
            : tr("AI 协作已开启", "AI collaboration on")
        }}
      </button>
      <span v-if="outputIssues.length" class="danger" :title="outputIssues.join(' / ')">{{
        outputIssues[0]
      }}</span>
      <button
        class="footer-pill hardware-link"
        :class="{ active: snap.connected }"
        :title="outputTitle"
        aria-haspopup="dialog"
        @click="dialog = 'hardware'"
      >
        <Network />{{ tr("硬件", "Hardware") }}
        <span
          class="status-dot"
          :class="{ online: snap.connected, warning: outputIssues.length }"
        />
        {{
          snap.connected
            ? outputLink + " · " + snap.fps.toFixed(1) + " Hz"
            : tr("仅预览", "Preview only")
        }}
      </button>
    </footer>
  </template>
  <ErrorToast />
</template>
<style scoped>
.hardware-link {
  flex: none;
  font-variant-numeric: tabular-nums;
}
.hardware-link svg {
  width: 14px;
  height: 14px;
}
.hardware-link .warning {
  background: #ffb44d;
  box-shadow: none;
}
.issue-link {
  max-width: 42%;
  min-width: 0;
  color: #ff9393;
}
.issue-link span {
  max-width: none;
}
.issue-link:disabled {
  opacity: 1;
}
</style>
