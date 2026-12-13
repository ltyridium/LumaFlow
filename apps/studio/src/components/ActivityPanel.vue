<script setup lang="ts">
import { ref } from "vue";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogClose,
} from "reka-ui";
import { History, ListFilter, MessagesSquare, X } from "lucide-vue-next";
import { tr } from "../stores/preferences";
import { state as s } from "../stores/studio";
import EventLog from "./EventLog.vue";
import EditHistory from "./EditHistory.vue";
import ScriptControl from "./ScriptControl.vue";

const pending = ref(false);
const panels = {
  history: { icon: History, title: tr("操作历史", "History") },
  log: { icon: ListFilter, title: tr("运行日志", "Event Log") },
  scripts: { icon: MessagesSquare, title: tr("AI 协作与脚本", "AI & Scripts") },
};
// Each menu command mounts a fresh dialog. Closing it never changes the script session.
const panel = panels[s.activity || "log"];
function onOpenChange(open: boolean) {
  if (!open && !pending.value) s.activity = false;
}
</script>
<template>
  <DialogRoot :open="true" @update:open="onOpenChange">
    <DialogPortal>
      <DialogOverlay class="veil" />
      <DialogContent class="activity" :class="s.activity">
        <div class="row">
          <DialogTitle class="row">
            <component :is="panel.icon" aria-hidden="true" />{{ panel.title }}
          </DialogTitle>
          <i />
          <DialogClose :disabled="pending" :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <EditHistory v-if="s.activity === 'history'" v-model:pending="pending" />
        <ScriptControl v-else-if="s.activity === 'scripts'" v-model:pending="pending" />
        <EventLog v-else />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
<style scoped>
.veil {
  position: fixed;
  inset: 0;
  background: #0008;
  z-index: 35;
}
.activity {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 36;
  border: 1px solid #394050;
  background: var(--panel);
  border-radius: 8px;
  box-shadow: 0 15px 65px #000a;
  width: min(480px, 92vw);
  max-height: 85vh;
  overflow: auto;
  display: flex;
  flex-direction: column;
  padding: 16px 18px;
  gap: 12px;
}
.log {
  width: min(720px, 92vw);
  height: 510px;
}
.history {
  height: 450px;
}
.scripts {
  width: min(530px, 92vw);
}
h2 {
  font-size: 16px;
  margin: 0;
  gap: 9px;
}
h2 svg {
  width: 18px;
  height: 18px;
  color: #93bcff;
}
.activity > .row button {
  background: transparent;
  border-color: transparent;
  padding: 5px;
}
.activity > .row button:hover {
  background: var(--edge);
}
.activity :deep(p) {
  margin: 0;
  color: #b2bfd4;
}
</style>
