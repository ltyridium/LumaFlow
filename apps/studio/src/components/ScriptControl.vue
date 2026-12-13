<script setup lang="ts">
import { computed, ref } from "vue";
import { DialogDescription } from "reka-ui";
import { Copy, MessagesSquare, ShieldAlert, Terminal } from "lucide-vue-next";
import { tr } from "../stores/preferences";
import { state as s, record, snap, startSession, endSession } from "../stores/studio";
import { sessionInstructions, type Session } from "../stores/collaboration";
import CopyTextButton from "./CopyTextButton.vue";

const pending = defineModel<boolean>("pending", { required: true });
const mode = ref<Session["mode"]>(s.session?.mode ?? "ai");
const error = ref("");
const copied = ref(false);
const expanded = ref(false);
const info = computed(() => s.session && sessionInstructions(s.session));
const ai = computed(() => mode.value === "ai");

async function toggle() {
  if (pending.value) return;
  pending.value = true;
  error.value = "";
  copied.value = expanded.value = false;
  try {
    if (s.session) return await endSession();
    await startSession(mode.value);
    if (!ai.value || !info.value) return;
    try {
      await navigator.clipboard.writeText(info.value.prompt);
      copied.value = true;
    } catch {
      expanded.value = true;
      error.value = tr(
        "协作已开启。无法写入剪贴板，请手动复制下方指令。",
        "Session started. Clipboard unavailable. Select and copy the instructions below.",
      );
    }
  } catch (e) {
    error.value = String(e);
    record(error.value, "error");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="collaboration">
    <div v-if="!s.session" class="tabs">
      <button
        v-for="item in ['ai', 'script'] as const"
        :key="item"
        :class="{ active: mode === item }"
        :aria-pressed="mode === item"
        :disabled="pending"
        @click="
          mode = item;
          error = '';
        "
      >
        <MessagesSquare v-if="item === 'ai'" /><Terminal v-else />
        {{ item === "ai" ? tr("AI 协作", "AI collaboration") : tr("脚本控制", "Script control") }}
      </button>
    </div>
    <div v-else class="row">
      <span class="status-dot online" />
      <b>{{
        ai
          ? tr("AI 协作已开启", "AI collaboration on")
          : tr("脚本控制已启用", "Script control enabled")
      }}</b>
      <span class="project" :title="s.p?.name">{{ s.p?.name }}</span>
      <button :disabled="pending" @click="toggle">
        {{ ai ? tr("结束协作", "End session") : tr("停用脚本控制", "Disable script control") }}
      </button>
    </div>

    <template v-if="ai">
      <DialogDescription v-if="!info">
        {{
          tr(
            "把指令粘贴到本机 DSH、Codex 等助手，接着在对话里说出想改的灯效。只需能执行本机命令，无需安装 Skill。",
            "Paste the instructions into DSH, Codex or another assistant with local command access. Describe your edits in chat. No Skill installation needed.",
          )
        }}
      </DialogDescription>
      <DialogDescription v-else class="row">
        <b role="status">{{
          s.session?.checked
            ? tr(
                "已收到状态查询，可继续在对话里编排。",
                "Status checked. Continue editing in chat.",
              )
            : copied
              ? tr("指令已复制，粘贴到 DSH 对话框并发送。", "Copied. Paste into DSH and send.")
              : tr(
                  "将指令粘贴到本机助手的对话框。",
                  "Paste the instructions into your local assistant.",
                )
        }}</b>
        <i />
        <CopyTextButton :text="info.prompt" :label="tr('复制给 AI', 'Copy for AI')" />
      </DialogDescription>
      <div class="access">
        <b>{{ tr("可直接读写当前工程", "Read and edit this project") }}</b>
        <p>
          {{
            tr(
              "助手能读取未保存内容和本机路径。修改会直接显示在时间轴上，可撤销，不自动保存。此会话不能控制播放或硬件。",
              "The assistant can read unsaved edits and local paths. Changes appear on the timeline, can be undone and are not saved automatically. This session cannot control playback or hardware.",
            )
          }}
        </p>
        <p v-if="snap.playing || snap.connected" class="warning">
          {{
            tr(
              "编辑前请暂停播放并断开硬件输出。",
              "Pause playback and disconnect hardware output before editing.",
            )
          }}
        </p>
      </div>
      <p v-if="info" class="example">
        {{
          tr(
            "试着说「把第一个片段改成浅蓝色呼吸灯，保留原时长。」",
            "Try “Make the first clip breathe in light blue and keep its duration.”",
          )
        }}
      </p>
      <p class="hint">
        {{
          info
            ? tr(
                "关闭面板后仍可协作。切换工程、结束协作或关闭窗口后失效。",
                "Access continues with this panel closed. Switching projects, ending the session or closing the window ends access.",
              )
            : tr(
                "仅与可信助手协作。工程信息可能发送给助手使用的模型。",
                "Use a trusted assistant. Its model may receive project information.",
              )
        }}
      </p>
    </template>

    <template v-else>
      <DialogDescription>{{
        tr(
          "供本机自动化脚本使用。选择此模式前，请确认脚本来源可信。",
          "For local automation. Only enable this mode for trusted scripts.",
        )
      }}</DialogDescription>
      <div class="access">
        <b class="row"
          ><ShieldAlert />{{
            tr("脚本可直接修改并保存工程", "Scripts can edit and save directly")
          }}</b
        >
        <p>
          {{
            tr(
              "可读取未保存内容、控制播放、亮度和黑场。关闭面板或切换工程后仍然有效，停用或关闭窗口后结束。",
              "Scripts can read unsaved work and control playback, brightness and blackout. Access survives closing this panel or switching projects. Disable it or close the window to end access.",
            )
          }}
        </p>
      </div>
    </template>

    <div v-if="error" role="alert">{{ error }}</div>
    <div v-if="!info" class="row">
      <span class="project" :title="s.p?.name">{{ s.p?.name }}</span>
      <button :class="{ primary: ai }" :disabled="pending" @click="toggle">
        <Copy v-if="ai" />{{
          ai
            ? tr("开启并复制给 AI", "Start and copy for AI")
            : tr("启用脚本控制", "Enable script control")
        }}
      </button>
    </div>
    <details v-else-if="ai" :open="expanded">
      <summary>{{ tr("查看指令与手动检查命令", "View instructions and manual check") }}</summary>
      <code>{{ info.prompt }}</code>
      <div class="row">
        <span>{{ info.shell }} · {{ tr("检查当前会话", "Check this session") }}</span
        ><i />
        <CopyTextButton :text="info.command" :label="tr('复制命令', 'Copy command')" />
      </div>
    </details>
    <template v-else>
      <p v-if="!s.session?.cli" class="warning">
        {{
          tr(
            "未找到随附的 CLI。请确保 lumaflow 在 PATH 中，或手动替换为绝对路径。",
            "Bundled CLI missing. Make sure lumaflow is on PATH or supply its absolute path.",
          )
        }}
      </p>
      <div class="row">
        <b
          >{{ info.shell }} ·
          {{
            s.session?.checked
              ? tr("已收到状态查询", "Status checked")
              : tr("检查连接", "Check connection")
          }}</b
        ><i />
        <CopyTextButton :text="info.command" :label="tr('复制命令', 'Copy command')" />
        <CopyTextButton :text="info.dir" :label="tr('复制会话目录', 'Copy folder')" />
      </div>
      <code>{{ info.command }}</code>
      <p>
        {{
          tr(
            "返回工程名即表示命令已送达。connected 表示硬件输出状态。",
            "A project name confirms the request reached Studio. connected refers to hardware output.",
          )
        }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.collaboration {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  line-height: 1.55;
}
.project {
  color: #aab8cd;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.access {
  background: #101217;
  padding: 12px 14px;
  border-radius: 6px;
}
.access p {
  margin-top: 4px;
}
.access svg,
p.warning {
  color: #ffca79;
}
button.primary {
  color: white;
  background: #2563c9;
  border-color: #4086ed;
}
button.primary:hover {
  background: #2c73e2;
}
.hint {
  font-size: 12px;
}
.example,
code,
[role="alert"] {
  user-select: text;
}
[role="status"] {
  color: #dbeaff;
}
summary {
  color: #96bffa;
  cursor: pointer;
}
code {
  display: block;
  white-space: pre-wrap;
  max-height: 170px;
  overflow: auto;
  border-radius: 4px;
  font:
    12px/1.55 Consolas,
    monospace;
}
details code {
  margin: 8px 0;
}
[role="alert"] {
  color: #ff9393;
  overflow-wrap: anywhere;
}
</style>
