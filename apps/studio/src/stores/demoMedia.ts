import { computed, ref } from "vue";
import { state, snap, pickMedia } from "./studio";
import { tr } from "./preferences";

export const demoImportOpen = ref(false);
export const demoChoices = computed(() => [
  {
    create: true,
    label: tr("新建空白工程并导入媒体", "Import into a new project"),
    blocked: snap.value.connected
      ? tr("请先断开输出", "Disconnect output first")
      : snap.value.playing
        ? tr("请先暂停播放", "Pause playback first")
        : "",
  },
  {
    create: false,
    label: tr("仅为示例关联媒体", "Link media to this demo"),
    blocked: "",
  },
]);

export function requestImport() {
  if (!state.demo) return pickMedia();
  demoImportOpen.value = true;
}
