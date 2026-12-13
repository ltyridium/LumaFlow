<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ArrowUpRight } from "lucide-vue-next";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "reka-ui";
import { invoke } from "../api/studio";
import { tr } from "../stores/preferences";

defineEmits<{ close: [] }>();
interface AboutInfo {
  version: string;
  tauri: string;
  webview: string | null;
  os: string;
  arch: string;
  project: number;
}
const info = ref<AboutInfo>();
const linkError = ref(false);
onMounted(async () => {
  info.value = await invoke<AboutInfo>("about_info");
});
async function openLink(target: "github" | "author" | "luotianyi") {
  linkError.value = false;
  try {
    await invoke("open_about_link", { target });
  } catch {
    linkError.value = true;
  }
}
</script>

<template>
  <DialogRoot :open="true" @update:open="!$event && $emit('close')">
    <DialogPortal>
      <DialogOverlay class="shade" />
      <DialogContent class="about">
        <div class="brand">
          <img src="/icon.png" width="76" height="76" alt="" />
          <div>
            <DialogTitle>LumaFlow Studio</DialogTitle>
            <DialogDescription>
              {{ tr("LED 灯光序列编排工具", "LED lighting sequence editor") }}
            </DialogDescription>
            <strong v-if="info">{{ tr("版本", "Version") }} {{ info.version }}</strong>
          </div>
        </div>
        <dl>
          <dt>{{ tr("开发者", "Developer") }}</dt>
          <dd>Ltyridium</dd>
          <dt>{{ tr("项目与社区", "Community") }}</dt>
          <dd class="row">
            <button @click="openLink('github')">
              GitHub {{ tr("代码仓库", "repository") }}<ArrowUpRight />
            </button>
            <button @click="openLink('author')">
              Bilibili {{ tr("关注作者", "profile") }}<ArrowUpRight />
            </button>
          </dd>
          <template v-if="info">
            <dt>{{ tr("运行环境", "Environment") }}</dt>
            <dd>
              {{ info.os === "windows" ? "Windows" : info.os }} · {{ info.arch }} · Tauri
              {{ info.tauri }}
              <div v-if="info.webview">
                {{ info.os === "windows" ? "WebView2" : "WebView" }}
                {{ info.webview }}
              </div>
            </dd>
            <dt>{{ tr("文件格式", "File formats") }}</dt>
            <dd>.luma v{{ info.project }} · .lumashow v1</dd>
          </template>
          <dt>{{ tr("许可", "License") }}</dt>
          <dd>
            MIT
            <div>
              {{
                tr(
                  "第三方组件与沿用资源声明见 THIRD_PARTY_NOTICES.md",
                  "See THIRD_PARTY_NOTICES.md for third-party and legacy notices",
                )
              }}
            </div>
          </dd>
        </dl>
        <p v-if="linkError" role="alert" class="danger">
          {{ tr("无法打开默认浏览器。", "Could not open the default browser.") }}
        </p>
        <div class="row">
          <button class="follow" @click="openLink('luotianyi')">
            {{ tr("关注洛天依谢谢喵", "Follow 洛天依, thank you meow") }} qwq)
            <ArrowUpRight />
          </button>
          <i />
          <DialogClose class="active">{{ tr("确定", "OK") }}</DialogClose>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.shade {
  position: fixed;
  inset: 0;
  background: #06090ecc;
  z-index: 50;
}
.about {
  position: fixed;
  z-index: 51;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(490px, 94vw);
  max-height: 92vh;
  overflow: auto;
  padding: 22px;
  border-radius: 12px;
  border: 1px solid #394050;
  background: radial-gradient(ellipse at top left, #66ccff20, transparent 58%), var(--panel);
  box-shadow: 0 16px 65px #000b;
  user-select: text;
}
.brand {
  display: flex;
  align-items: center;
  gap: 18px;
}
h2 {
  margin: 0;
  font-size: 22px;
}
p {
  margin: 2px 0;
}
strong {
  color: #66ccff;
  font-size: 12px;
}
dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 12px 24px;
  margin: 18px 0;
  padding: 18px 0;
  border-block: 1px solid var(--edge);
}
dt,
dd div {
  color: #aab3c3;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
dd div {
  font-size: 12px;
}
dd.row {
  flex-wrap: wrap;
  gap: 6px 18px;
}
button:not(.active) {
  color: #8dd9ff;
  padding: 0;
  min-height: 0;
  border: none;
  background: none;
  gap: 1px;
}
button:not(.active):hover {
  text-decoration: underline;
}
button.follow {
  color: #ffacd1;
}
.active {
  min-width: 78px;
}
</style>
