// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, type App } from "vue";
import TopBar from "../src/components/TopBar.vue";
import StagePreview from "../src/components/StagePreview.vue";
import ActivityPanel from "../src/components/ActivityPanel.vue";
import ErrorToast from "../src/components/ErrorToast.vue";
import { confirm, invoke, pick } from "../src/api/studio";
import { onKey, onPlaybackKeyCapture } from "../src/actions";
import { cliCommand, edit, fail, openProject, record, snap, state as s, video } from "../src/stores/studio";
import { sessionInstructions } from "../src/stores/collaboration";
import { prefs } from "../src/stores/preferences";
import { demoImportOpen } from "../src/stores/demoMedia";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  convertFileSrc: (path: string) => "asset://localhost/" + encodeURIComponent(path),
}));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
  pick: vi.fn(),
  confirm: vi.fn(),
}));

const path = "E:\\demo\\观影会彩排.mp4";
const project = () => ({
  version: 2,
  name: "Demo",
  tracks: [],
  fixtures: [],
  groups: [],
  songs: [],
  presets: [],
});
const key = (key: string, flags: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...flags,
  });
const menuItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((el) =>
    el.textContent?.trim().startsWith(text),
  )!;
async function openMenu(name: string) {
  const trigger = menuItem(name);
  trigger.focus();
  trigger.dispatchEvent(key("Enter"));
  await vi.waitFor(() => expect(document.querySelector(".menu")).toBeTruthy());
  return trigger;
}
let app: App;
beforeEach(async () => {
  vi.resetAllMocks();
  Object.assign(s, {
    layout: false,
    dirty: false,
    activity: false,
    monitor: "并排",
    session: null,
    log: [],
  });
  snap.value = { ...snap.value, playing: false, connected: false };
  vi.mocked(pick).mockResolvedValue(path);
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "read_project") return [null, project()];
    if (cmd === "new_project") return project();
    if (cmd === "project_update") return [];
    if (cmd === "snapshot") return snap.value;
    if (cmd === "timeline") return { bands: [], ticks: [], duration: 0 };
  });
  await openProject("demo");
  app = createApp(() => [
    h(TopBar),
    h(StagePreview),
    h(ErrorToast),
    s.activity ? h(ActivityPanel) : null,
  ]);
  app.mount(document.body.appendChild(document.createElement("div")));
  window.addEventListener("keydown", onPlaybackKeyCapture, true);
  window.addEventListener("keydown", onKey);
  vi.mocked(invoke).mockClear();
});
afterEach(() => {
  window.removeEventListener("keydown", onPlaybackKeyCapture, true);
  window.removeEventListener("keydown", onKey);
  app.unmount();
  document.body.replaceChildren();
  prefs.keys.play = "Space";
  demoImportOpen.value = false;
});

it("keeps the history, log and CLI entry out of the Edit menu", async () => {
  await openMenu("编辑");
  expect(menuItem("撤销")).toBeTruthy();
  expect(menuItem("操作历史")).toBeUndefined();
});

it("plays once after closing Help → Event Log even when the menu trigger regains focus", async () => {
  const trigger = await openMenu("帮助");
  expect(menuItem("操作历史")).toBeUndefined();
  expect(menuItem("AI 协作与脚本")).toBeUndefined();
  menuItem("运行日志").click();
  await vi.waitFor(() => expect(document.querySelector(".activity")).toBeTruthy());
  const panel = document.querySelector<HTMLElement>(".activity")!;
  expect(panel.textContent).toContain("运行日志");
  expect(panel.textContent).not.toContain("本机 CLI");
  expect(panel.textContent).not.toContain("启用脚本控制");
  panel.dispatchEvent(key(" "));
  expect(invoke).not.toHaveBeenCalled();
  panel.dispatchEvent(key("Escape"));
  await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
  trigger.focus();
  const event = key(" ");
  trigger.dispatchEvent(event);
  trigger.dispatchEvent(key(" ", { repeat: true }));
  await nextTick();
  expect(event.defaultPrevented).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "control")).toEqual([
    ["control", { cmd: { op: "play" } }],
  ]);
});

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".activity button")].find((el) =>
    el.textContent?.trim().startsWith(name),
  )!;

it("opens a searchable log from a toast and copies only matching records", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    record("COM6 ignored", "warning");
    record("COM8 offline", "error");
    fail("COM6 disconnected");
    await nextTick();
    document.querySelector<HTMLButtonElement>(".alert .view-log")!.click();
    await vi.waitFor(() => expect(button("全部")).toBeTruthy());
    expect(document.querySelector(".alert")).toBeNull();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(4);
    button("警告").click();
    await nextTick();
    expect(document.querySelector("tbody")!.textContent).toContain("COM6 ignored");
    button("错误").click();
    const search = document.querySelector<HTMLInputElement>(".activity input[type=search]")!;
    search.value = "com6";
    search.dispatchEvent(new Event("input"));
    await nextTick();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(1);
    button("复制 1").click();
    await nextTick();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/^\d\d:\d\d:\d\d\t错误\tCOM6 disconnected$/),
    );
    search.value = "absent";
    search.dispatchEvent(new Event("input"));
    await nextTick();
    expect(button("复制 0").disabled).toBe(true);
    button("重置筛选").click();
    await nextTick();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(4);
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("opens View → History and restores multiple steps in both directions", async () => {
  s.p!.name = "First";
  await edit(true, "First change");
  s.p!.name = "Second";
  await edit(true, "Second change");
  await openMenu("视图");
  menuItem("操作历史").click();
  const steps = () => document.querySelectorAll<HTMLButtonElement>(".activity .steps button");
  await vi.waitFor(() => expect(steps()).toHaveLength(2));
  expect(steps()[0].textContent).toContain("First change");
  steps()[0].click();
  await vi.waitFor(() => expect(s.p!.name).toBe("Demo"));
  expect(document.querySelectorAll(".steps .future")).toHaveLength(2);
  steps()[1].click();
  await vi.waitFor(() => expect(s.p!.name).toBe("Second"));
  expect(s.future).toHaveLength(0);
  expect(steps()[1].getAttribute("aria-current")).toBe("step");
});

const paths = {
  dir: "C:\\demo user's folder\\studio-42",
  cli: "\\\\?\\C:\\灯光 user's folder\\lumaflow.exe",
};
const check = "& 'C:\\灯光 user''s folder\\lumaflow.exe' studio --session 'C:\\demo user''s folder\\studio-42' status";

it("starts a session and copies a self-contained CLI invocation in one click", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    await openMenu("文件");
    menuItem("AI 协作与脚本").click();
    await vi.waitFor(() => expect(button("开启并复制给 AI")).toBeTruthy());
    expect(invoke).not.toHaveBeenCalled();
    expect(button("启用脚本控制")).toBeUndefined();
    expect(document.querySelector(".activity")!.textContent).toContain("无需安装 Skill");
    vi.mocked(invoke).mockResolvedValueOnce(paths);
    button("开启并复制给 AI").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const prompt = writeText.mock.calls[0][0];
    expect(prompt).toContain(check);
    expect(prompt).toContain("& 'C:\\灯光 user''s folder\\lumaflow.exe' guide");
    expect(prompt).toContain("apply patch.json --dry-run");
    expect(prompt).not.toContain("Demo");
    expect(prompt).not.toContain("SKILL.md");
    await cliCommand({ op: "status" });
    await nextTick();
    expect(document.querySelector(".activity")!.textContent).toContain("已收到状态查询");
    button("复制给 AI").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1][0]).toBe(prompt);
    button("结束协作").click();
    await vi.waitFor(() => expect(s.session).toBeNull());
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("exposes the same instructions for manual copying when clipboard access fails", async () => {
  s.activity = "scripts";
  await vi.waitFor(() => expect(button("开启并复制给 AI")).toBeTruthy());
  vi.mocked(invoke).mockResolvedValueOnce(paths);
  button("开启并复制给 AI").click();
  await vi.waitFor(() => expect(document.querySelector(".activity details[open] code")?.textContent).toContain(check));
  expect(s.session?.mode).toBe("ai");
  expect(button("结束协作")).toBeTruthy();
});

it("reports missing CLI without leaving an open AI session", async () => {
  s.activity = "scripts";
  await vi.waitFor(() => expect(button("开启并复制给 AI")).toBeTruthy());
  vi.mocked(invoke).mockResolvedValueOnce({ ...paths, cli: null });
  button("开启并复制给 AI").click();
  await vi.waitFor(() => expect(document.querySelector(".activity [role=alert]")?.textContent).toContain("未找到 lumaflow.exe"));
  expect(invoke).toHaveBeenLastCalledWith("cli_session", { on:false });
  expect(s.session).toBeNull();
  const info = sessionInstructions({ cli: "/usr/bin/luma'flow", dir: "/tmp/a b" });
  expect(info.command).toBe("'/usr/bin/luma'\\''flow' studio --session '/tmp/a b' status");
});

it("requires explicit script access, keeps it across panel closes and allows disabling it", async () => {
  await openMenu("文件");
  menuItem("AI 协作与脚本").click();
  await vi.waitFor(() => expect(button("脚本控制")).toBeTruthy());
  button("脚本控制").click();
  await vi.waitFor(() => expect(button("启用脚本控制")).toBeTruthy());
  expect(invoke).not.toHaveBeenCalled();
  expect(document.querySelector(".activity")!.textContent).toContain("读取未保存");
  vi.mocked(invoke).mockRejectedValueOnce("Access denied");
  button("启用脚本控制").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".activity [role=alert]")?.textContent).toContain(
      "Access denied",
    ),
  );
  expect(s.session).toBeNull();
  expect(s.log[0].level).toBe("error");
  vi.mocked(invoke).mockResolvedValueOnce(paths);
  button("启用脚本控制").click();
  await vi.waitFor(() => expect(button("停用脚本控制")).toBeTruthy());
  expect(invoke).toHaveBeenLastCalledWith("cli_session", { on: true });
  expect(document.querySelector(".activity code")!.textContent).toBe(check);
  expect(button("复制会话目录")).toBeTruthy();
  document.querySelector(".activity")!.dispatchEvent(key("Escape"));
  await vi.waitFor(() => expect(s.activity).toBe(false));
  expect(s.session?.dir).toBe(paths.dir);
  s.activity = "scripts";
  await vi.waitFor(() => expect(button("停用脚本控制")).toBeTruthy());
  vi.mocked(invoke).mockResolvedValueOnce(null);
  button("停用脚本控制").click();
  await vi.waitFor(() => expect(s.session).toBeNull());
  expect(invoke).toHaveBeenLastCalledWith("cli_session", { on: false });
});

it("respects text entry, IME, open menus and custom playback bindings", async () => {
  for (const tag of ["input", "select", "textarea", "div"]) {
    const node = document.body.appendChild(document.createElement(tag));
    if (tag === "div") node.setAttribute("contenteditable", "");
    const event = key(" ");
    node.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  document.body.dispatchEvent(key(" ", { isComposing: true }));
  prefs.keys.play = "K";
  document.body.dispatchEvent(key(" "));
  prefs.keys.play = "Space";
  await openMenu("文件");
  document.body.dispatchEvent(key(" "));
  expect(invoke).not.toHaveBeenCalled();
});

it("offers a clean project first and keeps the demo on file or discard cancellation", async () => {
  const demo = s.p;
  const create = document.querySelector<HTMLButtonElement>(".demo-choices button")!;
  expect(create.textContent).toContain("新建空白工程并导入");
  vi.mocked(pick).mockResolvedValueOnce(null);
  create.click();
  await nextTick();
  expect(invoke).not.toHaveBeenCalled();
  expect(s.p).toBe(demo);
  s.dirty = true;
  vi.mocked(confirm).mockResolvedValueOnce(false);
  create.click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(s.p).toBe(demo);
  expect(s.media).toBe("");
  vi.mocked(confirm).mockResolvedValueOnce(true);
  create.click();
  await vi.waitFor(() => expect(s.media).toBeTruthy());
  expect(s.demo).toBe(false);
  expect(s.p).not.toBe(demo);
  expect(s.p?.media?.path).toBe(path);
  video.value!.dispatchEvent(new Event("loadedmetadata"));
  await nextTick();
  expect(document.querySelector<HTMLElement>(".monitor-bar .tabs")?.title).toContain(
    "观影会彩排.mp4",
  );
  expect(document.querySelector(".stage:first-child .corner")).toBeNull();
});

it("explains disabled analysis and confirms demo linking from both File and Ctrl+I", async () => {
  const demo = s.p;
  await openMenu("文件");
  const analysis = menuItem("分析音乐结构");
  expect(analysis.hasAttribute("data-disabled")).toBe(true);
  expect(analysis.textContent).toContain("请先导入媒体");
  menuItem("导入音视频").click();
  await vi.waitFor(() => expect(document.querySelector(".demo-import")).toBeTruthy());
  document.querySelector<HTMLButtonElement>(".demo-import button:last-child")!.click();
  await vi.waitFor(() => expect(document.querySelector(".demo-import")).toBeNull());
  expect(pick).not.toHaveBeenCalled();
  document.body.dispatchEvent(key("i", { ctrlKey: true }));
  await vi.waitFor(() => expect(document.querySelector(".demo-import")).toBeTruthy());
  document.querySelectorAll<HTMLButtonElement>(".demo-import button")[1].click();
  await vi.waitFor(() => expect(s.media).toBeTruthy());
  expect(s.p).toBe(demo);
  expect(s.demo).toBe(true);
  expect(s.p?.media?.path).toBe(path);
});

it("keeps normal imports in the current project and clears layout selection on every exit", async () => {
  await openProject("new");
  const original = s.p;
  document.querySelector<HTMLButtonElement>(".screens button")!.click();
  await vi.waitFor(() => expect(s.media).toBeTruthy());
  expect(s.p).toBe(original);
  s.layout = true;
  s.fixtures = ["left", "right"];
  await nextTick();
  document.querySelector<HTMLButtonElement>(".exit-layout")!.click();
  expect(s.fixtures).toEqual([]);
  s.layout = true;
  s.fixtures = ["left"];
  await openMenu("视图");
  menuItem("编排模式").click();
  await vi.waitFor(() => expect(s.fixtures).toEqual([]));
});
