// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, watch, type App } from "vue";
import { invoke, confirm, destination, point } from "../src/api/studio";
import type { Clip } from "../src/types/luma";
import {
  state as s,
  snap,
  openProject,
  openStartupProject,
  save,
  cliCommand,
  startSession,
  undo,
  edit,
  editTiming,
  effect,
  remove,
  selection,
  line,
  video,
  importCsv,
} from "../src/stores/studio";
import { selectClip, copyClips, cutClips, pasteClips, clipboard, navigate } from "../src/stores/clips";
import {
  prefs,
  defaults,
  recent,
  remember,
  forget,
  dialog,
  displayPath,
} from "../src/stores/preferences";
import { disabled, onKey } from "../src/actions";
import TopBar from "../src/components/TopBar.vue";
import SettingsPage from "../src/components/SettingsPage.vue";
import TimelineView from "../src/components/TimelineView.vue";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  convertFileSrc: (path: string) => "asset:" + path,
}));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
  point: vi.fn(),
  confirm: vi.fn(),
  destination: vi.fn(),
}));
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
HTMLElement.prototype.scrollIntoView = vi.fn();
const project = () => ({
  name: "演出",
  version: 2,
  fixtures: [],
  groups: [],
  songs: [],
  tracks: [],
  presets: [],
});
const key = (key: string, ctrlKey = false) =>
  new KeyboardEvent("keydown", {
    key,
    ctrlKey,
    cancelable: true,
    bubbles: true,
  });
let app: App | undefined;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  recent.value = [];
  dialog.value = null;
  clipboard.value = [];
  Object.assign(prefs, structuredClone(defaults));
  Object.assign(s, {
    p: project(),
    session: null,
    path: null,
    dirty: false,
    conflict: false,
    layout: false,
    tool: "选择",
    snap: 0.5,
  });
  snap.value = { ...snap.value, playing: false, connected: false, position: 0 };
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    switch (cmd) {
      case "cli_session":
        return args.on ? { dir: "session", cli: "/usr/bin/lumaflow" } : null;
      case "read_project":
        return [args.path, project()];
      case "new_project":
        return project();
      case "snapshot":
        return snap.value;
      case "ports":
      case "project_update":
        return [];
      case "timeline":
        return { bands: [], ticks: [], duration: 0 };
      case "save_project":
        return args.path;
    }
  });
});
afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});
async function mount() {
  app = createApp(() => [h(TopBar), dialog.value ? h(SettingsPage) : null]);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
}
async function openMenu(name: string) {
  const trigger = Array.from(document.querySelectorAll<HTMLElement>("header [role=menuitem]")).find(
    (el) => el.textContent === name,
  )!;
  trigger.focus();
  trigger.dispatchEvent(key("Enter"));
  await vi.waitFor(() => expect(document.querySelector(".menu")).toBeTruthy());
  return document.querySelector(".menu")!;
}
function clickItem(menu: Element, name: string) {
  const item = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]")).find((el) =>
    el.textContent?.startsWith(name),
  )!;
  item.click();
}
it("starts a separate CH0 project and can alternate colors without unused fixtures", async () => {
  await mount();
  const menu = await openMenu("文件");
  clickItem(menu, "新建单棒工程");
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("new_project", { ch0: true }));
  await vi.waitFor(() => expect(s.p?.name).toBe("单棒演出 CH0"));
  expect(effect("alternate")).toMatchObject({ group_a: "all", group_b: "" });
});
it("keeps the header compact and opens settings from File", async () => {
  await mount();
  expect(document.querySelector("header")!.textContent).not.toMatch(/编排|布局|RGB888|未连/);
  const menu = await openMenu("文件");
  for (const title of ["新建工程", "打开工程", "打开最近工程", "保存", "另存为", "设置"])
    expect(menu.textContent).toContain(title);
  clickItem(menu, "设置");
  await vi.waitFor(() => expect(document.querySelector(".prefs select")).toBeTruthy());
  const lang = document.querySelector<HTMLSelectElement>(".prefs select")!;
  lang.value = "en";
  lang.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  expect(prefs.language).toBe("zh-CN");
  document.querySelector<HTMLButtonElement>(".apply")!.click();
  await nextTick();
  expect(dialog.value).toBeNull();
  expect(document.querySelector("header")!.textContent).toContain("File");
  expect(JSON.parse(localStorage.getItem("lumaflow.studio.preferences.v1")!).language).toBe("en");
});
it.each([2, 4])("saves a %i-beat snap grid and applies it to the current timeline", async (beats) => {
  dialog.value = "general";
  await mount();
  const select = Array.from(document.querySelectorAll<HTMLSelectElement>(".prefs select"))
    .find((el) => el.closest("label")?.textContent?.includes("时间轴吸附"))!;
  select.value = String(beats);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  expect(s.snap).toBe(0.5);
  document.querySelector<HTMLButtonElement>(".apply")!.click();
  expect(s.snap).toBe(beats);
  expect(JSON.parse(localStorage.getItem("lumaflow.studio.preferences.v1")!).snap).toBe(beats);
  expect(s.dirty).toBe(false);
});
it("previews and remembers the timeline wheel preset independently of the project", async () => {
  dialog.value = "general";
  await mount();
  const wheel = () => document.querySelector<HTMLSelectElement>('[aria-describedby="wheel-hint"]')!;
  expect(wheel().value).toBe("standard");
  for (const [preset, hint] of [
    ["vertical", "Shift + 滚轮前后平移"],
    ["premiere", "Ctrl + 滚轮上下滚动"],
  ]) {
    wheel().value = preset;
    wheel().dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(document.querySelector("#wheel-hint")!.textContent).toContain(hint);
    expect(prefs.timelineWheel).toBe("standard");
  }
  document.querySelector<HTMLButtonElement>(".apply")!.click();
  await nextTick();
  expect(prefs.timelineWheel).toBe("premiere");
  const stored = JSON.parse(localStorage.getItem("lumaflow.studio.preferences.v1")!);
  expect(stored.timelineWheel).toBe("premiere");
  dialog.value = "general";
  await nextTick();
  expect(wheel().value).toBe("premiere");
  expect(s.dirty).toBe(false);
});
it("opens a recent project by its full path from the submenu", async () => {
  const path = String.raw`E:\live\concert.luma`;
  remember(path);
  await mount();
  const menu = await openMenu("文件");
  const trigger = menu.querySelector<HTMLElement>("[aria-haspopup=menu]")!;
  trigger.focus();
  trigger.dispatchEvent(key("ArrowRight"));
  await vi.waitFor(() =>
    expect(document.querySelector(".recent-menu")?.textContent).toContain(path),
  );
  clickItem(document.querySelector(".recent-menu")!, "concert.luma");
  await vi.waitFor(() => expect(s.path).toBe(path));
});
it("discards draft settings on cancel", async () => {
  dialog.value = "general";
  await mount();
  const lang = document.querySelector<HTMLSelectElement>(".prefs select")!;
  lang.value = "en";
  lang.dispatchEvent(new Event("change", { bubbles: true }));
  await nextTick();
  document.querySelector<HTMLButtonElement>(".settings-actions button")!.click();
  await vi.waitFor(() => expect(dialog.value).toBeNull());
  expect(prefs.language).toBe("zh-CN");
  expect(localStorage.getItem("lumaflow.studio.preferences.v1")).toBeNull();
});
it("switches modes from View", async () => {
  await mount();
  const menu = await openMenu("视图");
  expect(menu.textContent).toContain("RGB888");
  clickItem(menu, "布局模式");
  await vi.waitFor(() => expect(s.layout).toBe(true));
});
it("fits the full show to the measured timeline viewport with F", async () => {
  line.value = { duration: 249000, bands: [], ticks: [] };
  s.zoom = 10;
  app = createApp(TimelineView);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
  const scroll = document.querySelector<HTMLElement>(".timeline .scroll")!;
  Object.defineProperty(scroll, "clientWidth", { value: 1124 });
  scroll.scrollLeft = 610;
  scroll.dispatchEvent(new Event("scroll"));
  const event = key("f");
  window.addEventListener("keydown", onKey);
  scroll.dispatchEvent(event);
  window.removeEventListener("keydown", onKey);
  await nextTick();
  expect(event.defaultPrevented).toBe(true);
  expect(scroll.scrollLeft).toBe(0);
  expect(s.zoom).toBeCloseTo(4);
  expect(scroll.querySelector<HTMLElement>(".lanes")!.style.width).toBe("1122px");
  s.zoom = defaults.zoom;
});
it("places status and output settings under Hardware", async () => {
  await mount();
  const menu = await openMenu("硬件");
  expect(menu.textContent).toContain("未连接");
  clickItem(menu, "输出设置");
  await vi.waitFor(() => expect(dialog.value).toBe("hardware"));
  expect(document.querySelector(".settings-page .hardware-settings")).toBeTruthy();
});
it("rejects duplicate shortcuts and applies the new binding", async () => {
  dialog.value = "keys";
  await mount();
  const record = document.querySelector<HTMLButtonElement>(".key-item button")!;
  const apply = document.querySelector<HTMLButtonElement>(".apply")!;
  record.click();
  record.dispatchEvent(key("o", true));
  await nextTick();
  expect(apply.disabled).toBe(true);
  expect(document.body.textContent).toContain("按键冲突");
  record.click();
  record.dispatchEvent(key("j", true));
  await nextTick();
  apply.click();
  await nextTick();
  expect(prefs.keys.create).toBe("Ctrl+J");
  onKey(key("n", true));
  expect(invoke).not.toHaveBeenCalled();
  onKey(key("j", true));
  await vi.waitFor(() => expect(s.p?.name).toBe("新建演出"));
});
it("does not invoke editor shortcuts in inputs or dialogs", () => {
  window.addEventListener("keydown", onKey);
  const input = document.body.appendChild(document.createElement("input"));
  input.dispatchEvent(key(",", true));
  window.removeEventListener("keydown", onKey);
  expect(dialog.value).toBeNull();
  onKey(key(",", true));
  expect(dialog.value).toBe("general");
  onKey(key("h", true));
  expect(dialog.value).toBe("general");
  dialog.value = null;
  onKey(key("h", true));
  expect(dialog.value).toBe("hardware");
});
it("maintains ten distinct paths in recency order, and clears only history", () => {
  for (let n = 1; n <= 12; n++) remember(n + ".luma");
  remember("6.luma");
  expect(recent.value).toHaveLength(10);
  expect(recent.value.slice(0, 2)).toEqual(["6.luma", "12.luma"]);
  expect(JSON.parse(localStorage.getItem("lumaflow.studio.recent.v1")!)).toEqual(recent.value);
  expect(displayPath(String.raw`\\?\E:\demo.luma`)).toBe(String.raw`E:\demo.luma`);
  forget();
  expect(recent.value).toEqual([]);
  expect(invoke).not.toHaveBeenCalled();
});
it("tracks successful open and save-as but leaves history unchanged on cancel", async () => {
  await openProject("open", "a.luma");
  vi.mocked(destination).mockResolvedValueOnce("b.luma").mockResolvedValueOnce(null);
  await save(true);
  await save(true);
  expect(s.path).toBe("b.luma");
  expect(recent.value).toEqual(["b.luma", "a.luma"]);
  await save();
  expect(destination).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("save_project", { path: "b.luma" });
});
it("opens the requested project before the configured recent file on launch", async () => {
  s.p = null;
  prefs.start = "recent";
  remember("previous.luma");
  vi.mocked(invoke).mockResolvedValueOnce("灯光 01.LUMA");
  await openStartupProject();
  expect(invoke).toHaveBeenCalledWith("startup_project");
  expect(s.path).toBe("灯光 01.LUMA");
  expect(recent.value).toEqual(["灯光 01.LUMA", "previous.luma"]);
  expect(s.demo).toBe(false);
});
it("shows a usable blank project and reports a bad launch path without dropping recents", async () => {
  s.p = null;
  remember("previous.luma");
  vi.mocked(invoke).mockResolvedValueOnce("bad.luma").mockRejectedValueOnce("Invalid project");
  await openStartupProject();
  expect(s.path).toBeNull();
  expect(s.p).toBeTruthy();
  expect(s.error).toBe("Invalid project");
  expect(recent.value).toEqual(["previous.luma"]);
  expect(confirm).not.toHaveBeenCalled();
});
it("protects unsaved work and does not switch projects during playback", async () => {
  s.dirty = true;
  vi.mocked(confirm).mockResolvedValueOnce(false);
  await openProject("open", "b.luma");
  expect(s.path).toBeNull();
  expect(s.dirty).toBe(true);
  expect(recent.value).toEqual([]);
  snap.value = { ...snap.value, playing: true };
  await openProject("new");
  expect(invoke).toHaveBeenCalledTimes(1);
});
it("allows abandoning a blank project without an extra prompt", async () => {
  await openProject("new");
  await openProject("open", "example.luma");
  expect(confirm).not.toHaveBeenCalled();
  expect(s.path).toBe("example.luma");
});
it("holds the current project during paused output and leaves reload available", async () => {
  await openProject("open", "demo.luma");
  snap.value = { ...snap.value, connected: true };
  vi.mocked(invoke).mockResolvedValueOnce(["demo.luma", { ...project(), name: "Changed" }]);
  await openProject("reload");
  expect(s.conflict).toBe(true);
  expect(s.p!.name).toBe("演出");
  await openProject("new");
  expect(s.path).toBe("demo.luma");
});
it("blocks an external rewrite of a locked clip", async () => {
  await openProject("open", "locked.luma");
  vi.mocked(invoke).mockResolvedValueOnce([
    "locked.luma",
    { ...project(), name: "rewrite" },
    false,
    "locked",
  ]);
  await openProject("reload");
  expect(s.conflict).toBe(true);
  expect(s.p!.name).toBe("演出");
  expect(s.log[0]).toMatchObject({ text: "locked", level: "warning" });
});
it("keeps media, playhead and surviving selections on an external edit only", async () => {
  const media = { path: "show.mp4", duration_ms: 286023 };
  const clips = ["first", "second", "third"].map((id) => ({ id }));
  const draft = {
    ...project(),
    media,
    songs: [{ id: "verse" }],
    tracks: [{ id: "main", clips }],
  };
  vi.mocked(invoke).mockResolvedValueOnce(["demo.luma", draft]);
  await openProject("open", "demo.luma");
  const player = document.createElement("video");
  video.value = player;
  try {
    selectClip("second", false);
    selectClip("third", true);
    s.song = "verse";
    snap.value = { ...snap.value, position: 246718 };
    vi.mocked(invoke).mockClear().mockResolvedValueOnce(["demo.luma", { ...draft, name: "New" }]);
    await openProject("reload");
    expect(s.p?.name).toBe("New");
    expect(s.clip).toBe("third");
    expect(s.selectedClips).toEqual(["second", "third"]);
    expect(s.song).toBe("verse");
    expect(player.currentTime).toBeCloseTo(246.718);
    expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "seek", ms: 246718 } });
    expect(invoke).not.toHaveBeenCalledWith("allow_media", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("analyze_audio", expect.anything());
    expect(s.dirty).toBe(false);
    expect(s.past).toHaveLength(0);
    vi.mocked(invoke).mockResolvedValueOnce([
      "demo.luma",
      {
        ...draft,
        media: { ...media, duration_ms: 10000 },
        songs: [],
        tracks: [{ id: "main", clips: clips.slice(0, 2) }],
      },
    ]);
    await openProject("reload");
    expect(player.currentTime).toBe(10);
    expect(s.clip).toBe("second");
    expect(s.selectedClips).toEqual(["second"]);
    expect(s.song).toBe("");
    expect(s.status).toContain("移除");
    vi.mocked(invoke).mockClear().mockResolvedValueOnce([
      "demo.luma",
      { ...draft, media: { ...media, path: "other.mp4" } },
    ]);
    await openProject("reload");
    expect(s.clip).toBe("first");
    expect(s.selectedClips).toEqual([]);
    expect(invoke).toHaveBeenCalledWith("allow_media", { path: "other.mp4" });
    expect(invoke).not.toHaveBeenCalledWith("control", {
      cmd: expect.objectContaining({ op: "seek" }),
    });
  } finally {
    video.value = undefined;
  }
});
it("handles Studio session commands on the unsaved project without implicit writes", async () => {
  await openProject("new");
  s.session = null;
  await expect(cliCommand({ op: "read" })).rejects.toThrow();
  await startSession("script");
  s.p!.name = "Local";
  await edit();
  expect(await cliCommand({ op: "read" })).toMatchObject({ name: "Local" });
  expect(await cliCommand({ op: "export_source" })).toMatchObject({ name: "Local" });
  vi.mocked(invoke).mockResolvedValueOnce({ ...project(), name: "Draft" });
  await cliCommand({ op: "apply", changes: [], dry_run: true });
  expect(s.p!.name).toBe("Local");
  vi.mocked(invoke).mockResolvedValueOnce({ ...project(), name: "Draft" });
  await cliCommand({ op: "apply", changes: [] });
  expect(s.p!.name).toBe("Draft");
  expect(s.dirty).toBe(true);
  await cliCommand({ op: "undo" });
  expect(s.p!.name).toBe("Local");
  await cliCommand({ op: "seek", ms: 250 });
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "seek", ms: 250 },
  });
  await expect(cliCommand({ op: "save" })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalledWith("save_project", expect.anything());
});
it("lets an AI run a dry-run and edit directly without granting save or playback access", async () => {
  await openProject("demo");
  await startSession("ai");
  expect(await cliCommand({ op: "status" })).toMatchObject({ mode: "ai", connected: false });
  await expect(cliCommand({ op: "read" }, "expired")).rejects.toThrow();
  expect(await cliCommand({ op: "read" })).toMatchObject({ name: "演出" });
  vi.mocked(invoke).mockClear();
  for (const op of ["play", "stop", "seek", "master", "blackout", "undo", "save", "save_as",
    "lock_clip", "import_csv", "export_source", "energy_source", "unknown"])
    await expect(cliCommand({ op })).rejects.toThrow("仅支持");
  await expect(cliCommand({ op: "apply", dry_run: "false" as unknown as boolean })).rejects.toThrow();
  const request = { op: "apply", changes: [{ op: "set", name: "Edited" }] };
  snap.value = { ...snap.value, connected: true };
  await expect(cliCommand(request)).rejects.toThrow("断开硬件输出");
  snap.value = { ...snap.value, connected: false, playing: true };
  await expect(cliCommand(request)).rejects.toThrow("暂停");
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce({ ...project(), name: "Edited" });
  await cliCommand({ ...request, dry_run: true });
  expect(s.p!.name).toBe("演出");
  snap.value = { ...snap.value, playing: false };
  vi.mocked(invoke).mockRejectedValueOnce("locked");
  await expect(cliCommand(request)).rejects.toBe("locked");
  expect(s.dirty).toBe(false);
  expect(s.past).toHaveLength(0);
  vi.mocked(invoke).mockResolvedValueOnce({ ...project(), name: "Edited" });
  await cliCommand(request);
  expect(s.p!.name).toBe("Edited");
  expect(s.dirty).toBe(true);
  expect(s.past).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("save_project", expect.anything());
  await undo();
  expect(s.p!.name).toBe("演出");
});
it("closes only AI sessions on a successful project switch", async () => {
  await openProject("demo");
  await startSession("ai");
  s.p!.name = "Mine";
  await edit();
  vi.mocked(confirm).mockResolvedValueOnce(false);
  await openProject("new");
  expect(s.session?.mode).toBe("ai");
  vi.mocked(confirm).mockResolvedValueOnce(true);
  await openProject("new");
  expect(invoke).toHaveBeenCalledWith("cli_session", { on: false });
  expect(s.session).toBeNull();
  await startSession("script");
  await openProject("demo");
  expect(s.session?.mode).toBe("script");
});
it("sets and clears a local CLI loop without changing the project or starting playback", async () => {
  await openProject("new");
  await startSession("script");
  vi.mocked(invoke).mockClear();
  await cliCommand({ op: "loop", start: 1200, end: 3200 });
  await cliCommand({ op: "clear_loop" });
  expect(vi.mocked(invoke).mock.calls.filter(([op]) => op === "control")).toEqual([
    [
      "control",
      {
        cmd: {
          op: "work_area",
          area: { in_ms: 1200, out_ms: 3200, enabled: true },
        },
      },
    ],
    ["control", { cmd: { op: "seek", ms: 1200 } }],
    [
      "control",
      {
        cmd: {
          op: "work_area",
          area: { in_ms: null, out_ms: null, enabled: false },
        },
      },
    ],
  ]);
  expect(s.dirty).toBe(false);
  expect(s.past).toHaveLength(0);
});
it("blocks local CLI CSV imports during output and imports into the unsaved draft once disconnected", async () => {
  await openProject("new");
  await startSession("script");
  snap.value = { ...snap.value, connected: true };
  const request = { op: "import_csv", path: "v1.csv" };
  await expect(cliCommand(request)).rejects.toThrow("断开输出");
  expect(invoke).not.toHaveBeenCalledWith("import_csv", expect.anything());
  snap.value = { ...snap.value, connected: false };
  const legacy = [{ time_ms: 0, channels: Array.from({ length: 10 }, () => [0, 1, 2, 3]) }];
  vi.mocked(invoke).mockResolvedValueOnce({
    ...project(),
    tracks: [{ id: "legacy", name: "V1", legacy, clips: [], muted: false }],
  });
  await cliCommand(request);
  expect(invoke).toHaveBeenCalledWith("import_csv", { path: "v1.csv" });
  expect(s.p!.tracks[0].legacy).toEqual(legacy);
  expect(s.dirty).toBe(true);
  expect(s.past).toHaveLength(1);
  expect(invoke).not.toHaveBeenCalledWith("save_project", expect.anything());
});
it("keeps audio samples out of history and reuses them after a CLI draft and ADSR undo", async () => {
  await openProject("new");
  const levels = [0, 125, 230, 255, 94, 22, 1];
  const adsr = {
    threshold: 0.38,
    attack_ms: 10,
    decay_ms: 90,
    sustain: 0.35,
    release_ms: 140,
  };
  s.p!.media = {
    path: "live.mp4",
    energy: { cutoff_hz: 150, adsr: { ...adsr }, levels },
  };
  await edit();
  const lastUpdate = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([op]) => op === "project_update")
      .at(-1)![1] as any;
  expect(lastUpdate().project.media.energy.levels).toEqual(levels);
  const draft = JSON.parse(JSON.stringify(s.p));
  draft.name = "CLI edit";
  vi.mocked(invoke).mockResolvedValueOnce(draft);
  await importCsv("test.csv");
  expect(lastUpdate().project.media.energy).toBeUndefined();
  expect(lastUpdate().reuseEnergy).toEqual(adsr);
  s.p!.media!.energy!.adsr.attack_ms = 80;
  await edit();
  expect(s.past.at(-1)?.before).not.toContain("125,230");
  expect(lastUpdate().reuseEnergy.attack_ms).toBe(80);
  await undo();
  expect(lastUpdate().reuseEnergy).toEqual(adsr);
  expect(s.p!.media!.energy!.levels).toEqual(levels);
  await undo(true);
  expect(lastUpdate().reuseEnergy.attack_ms).toBe(80);
});

it("declines stale CLI energy when the open project changed during decoding", async () => {
  await openProject("new");
  await startSession("script");
  s.p!.media = { path: "first.mp4" };
  await edit();
  const source = await cliCommand({ op: "energy_source" }) as {revision:number};
  s.p!.media = {path: "second.mp4"};
  await edit();
  await expect(cliCommand({op:"apply",revision:source.revision,changes:[]})).rejects.toThrow("工程已变化");
  expect(s.p!.media!.path).toBe("second.mp4");
  expect(invoke).not.toHaveBeenCalledWith("cli_apply",expect.anything());
  s.session = null;
});
it("keeps legacy frame data out of the undo stack and ordinary update IPC", async () => {
  await openProject("new");
  const legacy = [{ time_ms: 0, channels: Array.from({ length: 10 }, () => [11, 5, 6, 7]) }];
  vi.mocked(invoke).mockResolvedValueOnce({
    ...project(),
    tracks: [{ id: "legacy", name: "V1", legacy, clips: [], muted: false }],
  });
  await importCsv("test.csv");
  s.p!.name = "Test";
  await edit();
  expect(s.past.at(-1)?.before).not.toContain("channels");
  const update = vi
    .mocked(invoke)
    .mock.calls.filter(([op]) => op === "project_update")
    .at(-1)![1] as any;
  expect(update.reuse).toEqual(["legacy"]);
  expect(update.project.tracks[0].legacy).toBeUndefined();
  await undo();
  expect(s.p!.tracks[0].legacy).toEqual(legacy);
  await undo();
  await undo(true);
  expect(s.p!.tracks[0].legacy).toEqual(legacy);
});
it("tracks the latest overlap through queued moves, undo and a refused undo", async () => {
  const shape = [{ t: 0, v: 0 }, { t: 0.7, v: 0.3 }, { t: 1, v: 1 }];
  const clips = ["a", "b"].map((id, i) => ({
    id,
    name: id,
    target: "all",
    range: { base: "media", start_ms: 800 * i, duration_ms: 1000 },
    source_offset: 0,
    fade_in_ms: 200 * i,
    fade_in_curve: i ? shape : undefined,
    fade_out_ms: 0,
    dimmer_envelope: [],
    effect: { type: "solid", color: "#ffffff", dimmer: 1 },
  }));
  vi.mocked(invoke).mockResolvedValueOnce({
    ...project(),
    tracks: [{ id: "main", name: "Main", muted: false, clips }],
  });
  await openProject("new");
  const right = () => s.p!.tracks[0].clips[1];
  function trim(duration: number) {
    const range = s.p!.tracks[0].clips[0].range;
    if (range.base !== "media") throw Error("Expected a media clip");
    range.duration_ms = duration;
    return editTiming(["a"], "Trim");
  }
  const changed = vi.fn();
  const stop = watch(() => right().fade_in_ms, changed);
  await Promise.all([trim(1100), trim(1200)]);
  stop();
  expect(changed).toHaveBeenCalled();
  expect(right().fade_in_ms).toBe(400);
  await undo();
  expect(right().fade_in_ms).toBe(300);
  await trim(1300);
  expect(right().fade_in_ms).toBe(500);
  expect(right().fade_in_curve).toEqual(shape);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("refused"));
  await expect(undo()).rejects.toThrow("refused");
  expect(right().fade_in_ms).toBe(500);
  await trim(800);
  expect(right().fade_in_ms).toBe(0);
  expect(right().fade_in_curve).toBeUndefined();
});
it("duplicates a mixed selection with new IDs and does not delete locked material", async () => {
  await openProject("new");
  const clips = ["a", "b"].map((id, i) => ({
    id,
    name: id,
    locked: !i,
    target: "all",
    range: { base: "media" as const, start_ms: 100 * i, duration_ms: 100 },
    source_offset: 0,
    fade_in_ms: 0,
    fade_out_ms: 0,
    dimmer_envelope: [],
    effect: { type: "solid" as const, color: "#ffffff", dimmer: 1 },
  }));
  s.p!.tracks = [{ id: "main", name: "Main", muted: false, clips }];
  await edit();
  line.value = {
    duration: 200,
    ticks: [],
    bands: clips.map((c) => ({
      id: c.id,
      start: c.range.start_ms,
      end: c.range.start_ms + 100,
      rows: [],
    })),
  };
  selectClip("a", false);
  selectClip("b", true);
  expect(selection.value).toHaveLength(2);
  await remove();
  expect(clips).toHaveLength(2);
  await navigate(true, true);
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "seek", ms: 100 },
  });
  copyClips();
  snap.value = { ...snap.value, position: 400 };
  await pasteClips();
  expect(selection.value.map((c) => c.range)).toMatchObject([{ start_ms: 400 }, { start_ms: 500 }]);
  expect(selection.value.every((c) => !c.locked)).toBe(true);
  expect(new Set(clips.map((c) => c.id)).size).toBe(4);
  await remove();
  expect(s.p!.tracks[0].clips.map((c) => c.id)).toEqual(["a", "b"]);
});
async function setupClipTracks(beat = false) {
  await openProject("new");
  function clip(id: string, start: number): Clip {
    return {
      id,
      name: id,
      target: "all",
      effect: effect("solid"),
      range: { base: "media", start_ms: start, duration_ms: 100 },
      source_offset: 0,
      fade_in_ms: 0,
      fade_out_ms: 0,
      dimmer_envelope: [],
    };
  }
  const a = clip("a", 100);
  if (beat) {
    s.p!.songs = ["song1", "song2"].map((id, i) => ({
      id,
      name: id,
      start_ms: i * 1000,
      end_ms: (i + 1) * 1000,
      anchor_ms: i * 1000,
      meter: { numerator: 4, denominator: 4 },
      tempo_nodes: [{ qbeat: 0, bpm: 120 }],
    }));
    a.range = { base: "music", song_id: "song1", start_qbeat: 0.2, duration_qbeats: 0.2 };
    a.source_offset = 0.05;
  }
  s.p!.tracks = [
    { id: "top", name: "Top", muted: false, clips: [a] },
    { id: "middle", name: "Middle", muted: false, clips: [clip("b", 225)] },
    {
      id: "legacy",
      name: "Legacy",
      muted: false,
      clips: [],
      legacy: [{ time_ms: 0, channels: [] }],
    },
    { id: "bottom", name: "Bottom", muted: false, clips: [] },
  ];
  await edit();
  line.value = {
    duration: 2000,
    ticks: [],
    bands: [
      { id: "a", start: 100, end: 200, rows: [] },
      { id: "b", start: 225, end: 325, rows: [] },
    ],
  };
  selectClip("a", false);
  return s.p!.tracks;
}
it("cuts explicitly selected clips with Ctrl+X and pastes to the active track, leaving C for split", async () => {
  const [top, , , bottom] = await setupClipTracks();
  s.live.clip_overrides.a = effect("solid");
  onKey(key("c"));
  expect(s.tool).toBe("切分");
  onKey(key("x", true));
  expect(top.clips).toHaveLength(0);
  expect(s.past.at(-1)?.label).toBe("剪切片段");
  expect(s.live.clip_overrides.a).toBeUndefined();
  expect(clipboard.value[0].clip.id).toBe("a");
  s.activeTrack = "bottom";
  snap.value = { ...snap.value, position: 500 };
  onKey(key("v", true));
  await vi.waitFor(() => expect(bottom.clips).toHaveLength(1));
  expect(bottom.clips[0]).toMatchObject({ name: "a", range: { start_ms: 500 } });
  expect(bottom.clips[0].id).not.toBe("a");
  expect(s.clip).toBe(bottom.clips[0].id);
  await undo();
  expect(s.p!.tracks[3].clips).toHaveLength(0);
  await undo();
  expect(s.p!.tracks[0].clips[0].id).toBe("a");
});
it("exposes clip cutting in Edit and leaves native Ctrl+X alone in a text input", async () => {
  const [top] = await setupClipTracks();
  await mount();
  const input = document.body.appendChild(document.createElement("input"));
  const event = key("x", true);
  window.addEventListener("keydown", onKey);
  input.dispatchEvent(event);
  window.removeEventListener("keydown", onKey);
  expect(event.defaultPrevented).toBe(false);
  expect(top.clips).toHaveLength(1);
  const menu = await openMenu("编辑");
  expect(menu.textContent).toContain("剪切片段Ctrl+X");
  clickItem(menu, "剪切片段");
  await vi.waitFor(() => expect(top.clips).toHaveLength(0));
  expect(clipboard.value[0].clip.id).toBe("a");
});
it("keeps the clipboard and selection intact for implicit or locked cuts", async () => {
  const [top, middle] = await setupClipTracks();
  copyClips();
  const saved = clipboard.value;
  s.selectedClips = [];
  expect(disabled("cutClips")).toBe(true);
  await cutClips();
  expect(top.clips).toHaveLength(1);
  selectClip("a", false);
  selectClip("b", true);
  middle.clips[0].locked = true;
  expect(disabled("cutClips")).toBe(true);
  await cutClips();
  expect(clipboard.value).toBe(saved);
  expect(selection.value.map((c) => c.id)).toEqual(["a", "b"]);
  expect(disabled("copy")).toBe(false);
});
it("pastes relative to the primary track, skips Legacy and rejects invalid group targets atomically", async () => {
  const [top, middle, legacy, bottom] = await setupClipTracks();
  selectClip("b", true);
  copyClips();
  const before = s.past.length;
  for (const target of ["legacy", "missing", "top"]) {
    await expect(pasteClips(false, 500, target)).rejects.toThrow("轨道");
  }
  expect(s.past).toHaveLength(before);
  expect(s.p!.tracks.map((t) => t.clips.length)).toEqual([1, 1, 0, 0]);
  await pasteClips(false, 500, "bottom");
  expect(top.clips).toHaveLength(1);
  expect(middle.clips[1]).toMatchObject({ name: "a", range: { start_ms: 500 } });
  expect(legacy.clips).toHaveLength(0);
  expect(bottom.clips[0]).toMatchObject({ name: "b", range: { start_ms: 625 } });
  expect(s.clip).toBe(bottom.clips[0].id);
  expect(s.activeTrack).toBe("bottom");
  expect(s.past).toHaveLength(before + 1);
});
it("keeps duplicate on its source tracks even with a different paste target", async () => {
  const [top, middle, , bottom] = await setupClipTracks();
  selectClip("b", true);
  s.activeTrack = "bottom";
  await pasteClips(true);
  expect(top.clips[1].range).toMatchObject({ start_ms: 325 });
  expect(middle.clips[1].range).toMatchObject({ start_ms: 450 });
  expect(bottom.clips).toHaveLength(0);
});
it("snaps a mixed group once and rebases its music clip to the destination song", async () => {
  const [, middle, , bottom] = await setupClipTracks(true);
  selectClip("b", true);
  copyClips();
  await expect(pasteClips(false, 2200, "bottom")).rejects.toThrow("歌曲内");
  expect(bottom.clips).toHaveLength(0);
  vi.mocked(point).mockResolvedValueOnce(1250).mockResolvedValueOnce(0.5);
  await pasteClips(false, 1210, "bottom");
  expect(point).toHaveBeenCalledWith(1210, "song2", 0.5, true);
  expect(point).toHaveBeenCalledWith(1250, "song2", 0);
  expect(middle.clips[1]).toMatchObject({
    source_offset: 0.05,
    range: { base: "music", song_id: "song2", start_qbeat: 0.5, duration_qbeats: 0.2 },
  });
  expect(bottom.clips[0].range).toMatchObject({ start_ms: 1375 });
});
it("cancels the entire paste if the target track disappears while calculating beats", async () => {
  const tracks = await setupClipTracks(true);
  copyClips();
  vi.mocked(point).mockResolvedValueOnce(0.5);
  const pending = pasteClips(false, 1250, "bottom");
  const removed = tracks.pop()!;
  await expect(pending).rejects.toThrow("轨道已变化");
  expect(removed.clips).toHaveLength(0);
});
it("serializes rapid clip edits and falls back to a complete write after a rejected splice", async () => {
  const [top] = await setupClipTracks();
  const source = top.clips[0];
  top.clips = Array.from({ length: 300 }, (_, i) => ({ ...source, id: "hold_" + i }));
  await edit();
  const old = vi.mocked(invoke).getMockImplementation()!;
  const writes: any[] = [];
  let reject = false;
  vi.mocked(invoke).mockImplementation(async (op, args: any) => {
    if (op === "project_edit" || op === "project_update") {
      writes.push(args);
      if (reject) throw Error("locked");
      return [];
    }
    return old(op, args);
  });
  top.clips[10].name = "first";
  const first = edit();
  top.clips[250].name = "second";
  const second = edit();
  await Promise.all([first, second]);
  expect(writes.map((w) => w.project.tracks[0].clips.map((c: Clip) => c.name))).toEqual([
    ["first"],
    ["second"],
  ]);
  reject = true;
  await expect(undo()).rejects.toThrow("locked");
  reject = false;
  await undo();
  expect(writes[3].splices).toBeUndefined();
  expect(writes[3].project.tracks[0].clips).toHaveLength(300);
  expect(writes[3].project.tracks[0].clips[10].name).toBe("first");
  expect(writes[3].project.tracks[0].clips[250].name).toBe(source.name);
});
it("keeps CLI blackout, master and released overrides outside project history", async () => {
  await openProject("new");
  await startSession("script");
  snap.value = { ...snap.value, playing: true };
  await cliCommand({ op: "blackout", on: true });
  await cliCommand({ op: "master", level: 0.7 });
  await cliCommand({ op: "release_overrides" });
  expect(s.live).toMatchObject({
    blackout: true,
    master_dimmer: 0.7,
    clip_overrides: {},
    group_overrides: [],
  });
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "blackout", on: true },
  });
  expect(invoke).toHaveBeenCalledWith("control", {
    cmd: { op: "release_overrides" },
  });
  await expect(cliCommand({ op: "master", level: 1.2 })).rejects.toThrow("总亮度");
  expect(s.past).toHaveLength(0);
  expect(s.dirty).toBe(false);
});
it("preserves the draft and history when a locked clip prevents an undo", async () => {
  await openProject("new");
  await startSession("script");
  s.p!.name = "Edited";
  await edit();
  vi.mocked(invoke).mockRejectedValueOnce(new Error("locked"));
  await expect(cliCommand({ op: "undo" })).rejects.toThrow("locked");
  expect(s.past).toHaveLength(1);
  expect(s.future).toHaveLength(0);
  expect(s.dirty).toBe(true);
  expect(await cliCommand({ op: "read" })).toMatchObject({ name: "Edited" });
  await cliCommand({ op: "save_as", path: "draft.luma" });
  expect(invoke).toHaveBeenCalledWith("save_project", {
    path: "draft.luma",
    create: true,
  });
  expect(s.path).toBe("draft.luma");
  expect(s.dirty).toBe(false);
});
it("allows a separate undoable lock operation on an open clip via CLI", async () => {
  await openProject("new");
  await startSession("script");
  const item = {
    id: "a",
    name: "A",
    locked: false,
    target: "all",
    range: { base: "media" as const, start_ms: 0, duration_ms: 100 },
    source_offset: 0,
    fade_in_ms: 0,
    fade_out_ms: 0,
    dimmer_envelope: [],
    effect: { type: "solid" as const, color: "#ffffff", dimmer: 1 },
  };
  s.p!.tracks = [{ id: "main", name: "Main", muted: false, clips: [item] }];
  await edit();
  await cliCommand({ op: "lock_clip", clip: "a", locked: true });
  expect(s.p!.tracks[0].clips[0].locked).toBe(true);
  await cliCommand({ op: "lock_clip", clip: "a", locked: false });
  expect(s.p!.tracks[0].clips[0].locked).toBe(false);
  await cliCommand({ op: "undo" });
  expect(s.p!.tracks[0].clips[0].locked).toBe(true);
});
it("preserves local edits when a disk reload is declined", async () => {
  await openProject("open", "example.luma");
  s.dirty = true;
  vi.mocked(invoke).mockResolvedValueOnce(["example.luma", { ...project(), name: "External" }]);
  vi.mocked(confirm).mockResolvedValueOnce(false);
  await openProject("reload");
  expect(s.conflict).toBe(true);
  expect(s.p?.name).toBe("演出");
  expect(s.dirty).toBe(true);
});
it("removes an inaccessible recent project only after confirmation", async () => {
  remember("missing.luma");
  vi.mocked(invoke).mockRejectedValue(new Error("missing"));
  vi.mocked(confirm).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await openProject("open", "missing.luma");
  expect(recent.value).toEqual(["missing.luma"]);
  await openProject("open", "missing.luma");
  expect(recent.value).toEqual([]);
  expect(s.p?.name).toBe("演出");
});
