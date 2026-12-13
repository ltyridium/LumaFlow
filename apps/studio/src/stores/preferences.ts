import { reactive, ref, watch, watchEffect } from "vue";

export const defaultKeys = {
  create: "Ctrl+N",
  open: "Ctrl+O",
  save: "Ctrl+S",
  saveAs: "Ctrl+Shift+S",
  importMedia: "Ctrl+I",
  settings: "Ctrl+,",
  undo: "Ctrl+Z",
  redo: "Ctrl+Y",
  cutClips: "Ctrl+X",
  copy: "Ctrl+C",
  paste: "Ctrl+V",
  duplicate: "Ctrl+D",
  selectAll: "Ctrl+A",
  markIn: "I",
  markOut: "O",
  clearArea: "Ctrl+Shift+X",
  previousFrame: "ArrowLeft",
  nextFrame: "ArrowRight",
  previousCut: "ArrowUp",
  nextCut: "ArrowDown",
  fit: "F",
  select: "V",
  cut: "C",
  remove: "Delete",
  play: "Space",
  hardware: "Ctrl+H",
};
export type Action = keyof typeof defaultKeys;
export const actions = Object.keys(defaultKeys) as Action[];
export const defaults = {
  language: "zh-CN",
  start: "demo",
  monitor: "并排",
  snap: 0.5,
  grid: true,
  zoom: 7,
  timelineWheel: "standard" as "standard" | "premiere" | "vertical",
  keys: defaultKeys,
};
export type Preferences = typeof defaults;
const settingsKey = "lumaflow.studio.preferences.v1";
const historyKey = "lumaflow.studio.recent.v1";
const lanesKey = "lumaflow.studio.timelineLanes.v1";
function read<T>(key: string, initial: T): T {
  const raw = localStorage.getItem(key);
  if (!raw) return initial;
  try {
    return JSON.parse(raw);
  } catch {
    return initial;
  }
}
const stored = read<Partial<Preferences>>(settingsKey, {});
export const prefs = reactive<Preferences>({
  ...defaults,
  ...stored,
  keys: { ...defaultKeys, ...stored.keys },
});
export const recent = ref(read<string[]>(historyKey, []));
export const timelineLanes = reactive({
  wave: true,
  spectrum: true,
  sections: true,
  ...read(lanesKey, {}),
});
watch(timelineLanes, (lanes) => localStorage.setItem(lanesKey, JSON.stringify(lanes)));
export const dialog = ref<"general" | "hardware" | "keys" | null>(null);
export const tr = (zh: string, en: string) => (prefs.language === "en" ? en : zh);
watchEffect(() => {
  document.documentElement.lang = prefs.language;
});
export const snapOptions = [0, 0.25, 0.5, 1, 2, 4];
export function snapLabel(value: number) {
  if (value === 0) return tr("不吸附", "Off");
  const count = value === 0.25 ? "1/4" : value === 0.5 ? "1/2" : String(value);
  return count + " " + tr("拍", value > 1 ? "beats" : "beat");
}
export function applyPreferences(next: Preferences) {
  localStorage.setItem(settingsKey, JSON.stringify(next));
  Object.assign(prefs, next);
}
function setRecent(paths: string[]) {
  localStorage.setItem(historyKey, JSON.stringify(paths));
  recent.value = paths;
}
export function remember(path: string) {
  setRecent([path, ...recent.value.filter((p) => p !== path)].slice(0, 10));
}
export function forget(path?: string) {
  setRecent(path ? recent.value.filter((p) => p !== path) : []);
}
export function displayPath(path: string) {
  return path.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}
export function shortcut(event: KeyboardEvent) {
  if (
    event.isComposing ||
    [
      "Control",
      "Alt",
      "Shift",
      "Meta",
      "AltGraph",
      "Process",
      "Dead",
      "Unidentified",
      "Escape",
      "Tab",
    ].includes(event.key)
  )
    return "";
  const key =
    event.key === " " ? "Space" : event.key.length === 1 ? event.key.toUpperCase() : event.key;
  return [
    event.ctrlKey || event.metaKey ? "Ctrl" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
    key,
  ]
    .filter(Boolean)
    .join("+");
}
export function conflicting(keys: Preferences["keys"], action: Action) {
  return actions.find((id) => id !== action && keys[action] && keys[id] === keys[action]);
}
