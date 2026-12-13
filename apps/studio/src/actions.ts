import { computed } from "vue";
import {
  state as s,
  snap,
  playheadMs,
  selection,
  openProject,
  save,
  play,
  undo,
  remove,
  send,
} from "./stores/studio";
import {
  canCutClips,
  cutClips,
  copyClips,
  pasteClips,
  clipboard,
  navigate,
  selectClips,
} from "./stores/clips";
import { requestImport } from "./stores/demoMedia";
import { type Action, actions, dialog, prefs, shortcut, tr } from "./stores/preferences";
import { paramEditor } from "./stores/params";
export const labels = computed<Record<Action, string>>(() => ({
  create: tr("新建工程", "New Project"),
  open: tr("打开工程…", "Open Project…"),
  save: tr("保存", "Save"),
  saveAs: tr("另存为…", "Save As…"),
  importMedia: tr("导入音视频…", "Import Media…"),
  settings: tr("设置…", "Settings…"),
  undo: tr("撤销", "Undo"),
  redo: tr("重做", "Redo"),
  cutClips: tr("剪切片段", "Cut clips"),
  copy: tr("复制片段", "Copy clips"),
  paste: tr("粘贴到播放头", "Paste at playhead"),
  duplicate: tr("克隆到末尾", "Duplicate after selection"),
  selectAll: tr("全选片段", "Select all clips"),
  markIn: tr("标记入点", "Mark In"),
  markOut: tr("标记出点", "Mark Out"),
  clearArea: tr("清除入点和出点", "Clear In and Out"),
  previousFrame: tr("上一帧", "Previous frame"),
  nextFrame: tr("下一帧", "Next frame"),
  previousCut: tr("上一个剪辑点", "Previous cut"),
  nextCut: tr("下一个剪辑点", "Next cut"),
  fit: tr("适配全节目", "Fit show"),
  select: tr("选择", "Select"),
  cut: tr("切分", "Split"),
  remove: tr("删除片段", "Delete Clip"),
  play: tr("播放 / 暂停", "Play / Pause"),
  hardware: tr("输出设置…", "Output Settings…"),
}));
const empty = { in_ms: null, out_ms: null, enabled: false };
function mark(edge: "in_ms" | "out_ms") {
  return send("work_area", {
    area: { ...(snap.value.work_area ?? empty), [edge]: playheadMs.value },
  });
}
const handlers: Record<Action, () => unknown> = {
  create: () => openProject("new"),
  open: () => openProject("open"),
  save: () => save(),
  saveAs: () => save(true),
  importMedia: requestImport,
  settings: () => (dialog.value = "general"),
  undo: () => undo(),
  redo: () => undo(true),
  cutClips,
  copy: copyClips,
  paste: () => pasteClips(),
  duplicate: () => pasteClips(true),
  selectAll: () => selectClips(s.p!.tracks.flatMap((t) => t.clips.map((c) => c.id))),
  markIn: () => mark("in_ms"),
  markOut: () => mark("out_ms"),
  clearArea: () => send("work_area", { area: empty }),
  previousFrame: () => navigate(false, false),
  nextFrame: () => navigate(true, false),
  previousCut: () => navigate(false, true),
  nextCut: () => navigate(true, true),
  fit: () => s.fit++,
  select: () => (s.tool = "选择"),
  cut: () => (s.tool = "切分"),
  remove,
  play,
  hardware: () => (dialog.value = "hardware"),
};
export function disabled(id: Action) {
  switch (id) {
    case "open":
    case "create":
      return snap.value.playing || snap.value.connected;
    case "undo":
      return !s.past.length;
    case "redo":
      return !s.future.length;
    case "cutClips":
      return !canCutClips.value;
    case "remove":
      return !selection.value.length || selection.value.some((c) => c.locked) || s.layout;
    case "copy":
    case "duplicate":
      return !selection.value.length || s.layout;
    case "paste":
      return !clipboard.value.length || s.layout;
    case "markIn":
      return (
        s.layout ||
        playheadMs.value >= (snap.value.work_area?.out_ms ?? s.p?.media?.duration_ms ?? Infinity)
      );
    case "markOut":
      return s.layout || playheadMs.value <= (snap.value.work_area?.in_ms ?? 0);
    case "clearArea":
      return (
        s.layout || (snap.value.work_area?.in_ms == null && snap.value.work_area?.out_ms == null)
      );
    case "selectAll":
    case "fit":
    case "select":
    case "cut":
      return s.layout;
    default:
      return false;
  }
}
export function run(id: Action) {
  if (!disabled(id)) return handlers[id]();
}
// Reka restores focus to the menu trigger after closing a dialog. Handle the
// configured playback spacebar before that trigger can reopen the menu.
export function onPlaybackKeyCapture(e: KeyboardEvent) {
  if (e.key === " " && shortcut(e) === prefs.keys.play && onKey(e)) e.stopPropagation();
}
export function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || dialog.value || paramEditor.open || !s.p || e.isComposing) return;
  if (
    (e.target as HTMLElement)?.closest?.(
      "input:not([type=range]),select,textarea,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=menu],[role=dialog],[role=alertdialog],[role=alert] button",
    )
  )
    return;
  if (e.key === "Escape") {
    selectClips([]);
    return;
  }
  const key = shortcut(e);
  const action = key && actions.find((id) => prefs.keys[id] === key);
  if (!action) return;
  if (
    action === "play" &&
    (s.activity ||
      s.analysisOpen ||
      document.querySelector(
        ":is([role=menu],[role=dialog],[role=alertdialog],dialog[open]):not([hidden]):not([data-state=closed]):not([aria-hidden=true])",
      ))
  )
    return;
  e.preventDefault();
  if (!e.repeat || action === "previousFrame" || action === "nextFrame") run(action);
  return true;
}
