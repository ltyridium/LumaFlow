<script setup lang="ts">
import { computed, ref } from "vue";
import { Channel } from "@tauri-apps/api/core";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { Download, FolderOpen, X } from "lucide-vue-next";
import { invoke } from "../api/studio";
import { displayPath, tr } from "../stores/preferences";

export interface ModelStatus {
  ready: boolean;
  home: string;
  installHome: string;
  canInstall: boolean;
  portable: boolean;
  usingBundle: boolean;
  eightFolds: boolean;
  external: boolean;
  issue: string | null;
}
const status = defineModel<ModelStatus>();
const emit = defineEmits<{ ready: [status: ModelStatus]; close: [] }>();
const busy = ref(false);
const stage = ref("");
const error = ref("");
const progressText = computed(() => {
  const [step, count = ""] = stage.value.split(" ");
  switch (step) {
    case "check":
      return tr("正在检查环境…", "Checking environment…");
    case "import":
      return tr("选择并验证已有环境…", "Selecting and verifying the environment…");
    case "restore":
      return tr("正在验证随包环境…", "Checking the bundled environment…");
    case "python":
      return tr("正在准备 Python 3.12…", "Preparing Python 3.12…");
    case "dependencies":
      return tr("正在安装依赖…", "Installing dependencies…");
    case "weights":
      return tr("下载并校验权重", "Downloading and checking weights") + " " + count;
    case "verify":
      return tr("正在验证环境…", "Verifying environment…");
    default:
      return tr("正在部署…", "Setting up…");
  }
});
async function configure(action: "check" | "install" | "import" | "restore") {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  stage.value = action;
  try {
    if (action === "check") {
      status.value = await invoke<ModelStatus>("local_models");
      return;
    }
    let result: ModelStatus | null;
    if (action === "install") {
      const progress = new Channel<string>();
      progress.onmessage = (value) => (stage.value = value);
      result = await invoke<ModelStatus>("install_models", { progress });
    } else if (action === "restore") {
      result = await invoke<ModelStatus>("use_bundled_models");
    } else {
      result = await invoke<ModelStatus | null>("import_models");
    }
    if (!result) return;
    if (!result.ready) throw Error(result.issue || tr("环境未就绪", "Environment is not ready"));
    status.value = result;
    emit("ready", result);
    emit("close");
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
  }
}
if (!status.value) void configure("check");
</script>

<template>
  <DialogRoot :open="true" @update:open="!$event && !busy && emit('close')">
    <DialogPortal>
      <DialogOverlay class="setup-shade" />
      <DialogContent class="model-setup">
        <div class="row">
          <DialogTitle>{{ tr("配置 All-In-One", "Set up All-In-One") }}</DialogTitle>
          <i />
          <DialogClose :disabled="busy" :aria-label="tr('关闭', 'Close')"><X /></DialogClose>
        </div>
        <DialogDescription>{{
          tr(
            "All-In-One 可离线识别主歌、副歌等段落。基础分析无需此模型。普通版和演出包不含权重，Studio 不会自动下载。",
            "All-In-One identifies verses, choruses and other sections offline. Basic analysis works without it. Standard builds and show packages exclude weights. Studio only downloads them on request.",
          )
        }}</DialogDescription>
        <small>{{
          status?.eightFolds
            ? tr(
                "单模型最快，三模型均衡（默认），八模型最耗时。",
                "One fold is fastest, three balance speed and detail (default), and eight take the longest.",
              )
            : tr(
                "单模型识别更快，默认使用三模型兼顾速度和效果。",
                "One fold is faster. The default uses three to balance speed and detail.",
              )
        }}</small>
        <template v-if="status">
          <div v-if="status.ready" class="current">
            {{ tr("当前环境", "Current environment") }} · {{ displayPath(status.home) }}
          </div>
          <div v-else-if="status.issue" class="amber">{{ status.issue }}</div>
          <section v-if="status.portable">
            <h3>{{ tr("完整离线版", "Full offline edition") }}</h3>
            <p>
              {{
                tr(
                  "随包提供 Python 3.12、FFmpeg、FFprobe、推理依赖和约 83 MB 权重（3 个 Harmonix、4 个 Spleeter）。安装或完整解压后即可离线识别，无需另行下载。",
                  "Includes Python 3.12, FFmpeg, FFprobe, inference dependencies and about 83 MB of weights (3 Harmonix and 4 Spleeter). Install or extract the entire package to analyze offline without further downloads.",
                )
              }}
            </p>
            <button v-if="!status.usingBundle" :disabled="busy" @click="configure('restore')">
              {{ tr("恢复随包环境", "Restore bundled environment") }}
            </button>
          </section>
          <section v-else>
            <small>{{
              tr(
                "请先将 FFmpeg 和 FFprobe 加入 PATH。Windows 还需 Visual C++ x64 运行库。",
                "Make sure FFmpeg and FFprobe are on PATH. Windows also requires the Visual C++ x64 Redistributable.",
              )
            }}</small>
            <template v-if="status.canInstall">
              <button class="active" :disabled="busy" @click="configure('install')">
                <Download />{{ tr("一键下载并部署", "Download and set up") }}
              </button>
              <p>
                {{
                  tr(
                    "Windows x64 自动准备 Python 3.12 并下载约 83 MB 权重（3 个 Harmonix、4 个 Spleeter）。请另为依赖和缓存预留数 GB 空间。",
                    "On Windows x64, setup prepares Python 3.12 and downloads about 83 MB of weights (3 Harmonix and 4 Spleeter). Allow several extra GB for dependencies and cache.",
                  )
                }}
              </p>
              <small
                >{{ tr("部署目录", "Install folder") }} ·
                {{ displayPath(status.installHome) }}</small
              >
            </template>
            <small v-else>{{
              tr(
                "一键部署仅支持 Windows x64。",
                "Automatic setup is available on Windows x64 only.",
              )
            }}</small>
          </section>
          <section>
            <button :disabled="busy" @click="configure('import')">
              <FolderOpen />{{ tr("导入已有环境…", "Import existing environment…") }}
            </button>
            <p>
              {{
                tr(
                  "请选择可信的 allin1 根目录，内含 env 和 weights。Studio 记录路径并运行其中的 Python，推理缓存写入用户目录。分析结果 JSON 请在分析窗口导入。",
                  "Choose a trusted allin1 folder containing env and weights. Studio saves the path, runs Python from that folder and caches results in your user profile. Import analysis JSON in the analysis window.",
                )
              }}
            </p>
          </section>
        </template>
        <div v-if="error" class="danger" role="alert">{{ error }}</div>
        <div class="row">
          <span v-if="busy" role="status">
            {{ progressText }} · {{ tr("请稍候", "Please wait") }}
          </span>
          <button v-else-if="!status" @click="configure('check')">
            {{ tr("重新检查", "Check again") }}
          </button>
          <i />
          <DialogClose :disabled="busy">{{
            status?.ready ? tr("关闭", "Close") : tr("暂不安装", "Not now")
          }}</DialogClose>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.setup-shade {
  position: fixed;
  inset: 0;
  z-index: 52;
  background: #06090ecc;
}
.model-setup {
  position: fixed;
  z-index: 53;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  width: min(540px, 94vw);
  max-height: 92vh;
  overflow: auto;
  overflow-wrap: anywhere;
  padding: 18px;
  border-radius: 8px;
  border: 1px solid #394050;
  background: var(--panel);
  box-shadow: 0 16px 65px #000b;
  user-select: text;
}
.model-setup,
section {
  display: grid;
  gap: 10px;
}
h2,
p {
  margin: 0;
}
h2 {
  font-size: 16px;
}
section {
  border-top: 1px solid var(--edge);
  padding-top: 12px;
  gap: 7px;
  justify-items: start;
}
.current,
[role="status"] {
  color: #93c5fd;
}
.danger {
  max-height: 100px;
  white-space: pre-wrap;
  overflow: auto;
}
</style>
