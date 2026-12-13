// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import TopBar from "../src/components/TopBar.vue";
import { state } from "../src/stores/studio";
import { prefs, timelineLanes } from "../src/stores/preferences";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
let app: App;
const invoke = vi.fn();
beforeEach(() => {
  vi.stubGlobal("isTauri", true);
  mockWindows("main");
  mockIPC(invoke);
  state.p = {
    name: "演出 A",
    version: 2,
    songs: [],
    groups: [],
    presets: [],
    tracks: [],
    fixtures: [],
  };
  state.dirty = false;
  app = createApp(TopBar);
  app.mount(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  clearMocks();
  invoke.mockReset();
  prefs.language = "zh-CN";
});

it("opens project properties from File even with a song or clip selected", async () => {
  state.song = "song";
  state.clip = "intro";
  state.selectedClips = ["intro"];
  state.layout = true;
  const item = (name: string) =>
    Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]")).find(
      (el) => el.textContent?.trim() === name,
    );
  item("文件")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(item("工程属性")).toBeTruthy());
  item("工程属性")!.click();
  expect(state).toMatchObject({ layout: false, song: "", clip: "", selectedClips: [], dirty: false });
});

it("shows the current build and original credits in Help → About without changing the show", async () => {
  invoke.mockImplementation((command) =>
    command === "about_info"
      ? {
          version: "2.3.4-test",
          tauri: "2.13",
          webview: "130.1",
          os: "windows",
          arch: "x86_64",
          project: 2,
        }
      : undefined,
  );
  const menu = (text: string) =>
    Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]")).find(
      (item) => item.textContent?.trim() === text,
    );
  menu("帮助")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(menu("关于 LumaFlow Studio")).toBeTruthy());
  menu("关于 LumaFlow Studio")!.click();
  const about = () => document.querySelector<HTMLElement>("[role=dialog]");
  await vi.waitFor(() => expect(about()?.textContent).toContain("版本 2.3.4-test"));
  expect(about()?.querySelector("img")?.getAttribute("src")).toBe("/icon.png");
  for (const label of [
    "Ltyridium",
    "WebView2 130.1",
    ".luma v2",
    "MIT",
    "THIRD_PARTY_NOTICES.md",
  ]) {
    expect(about()?.textContent).toContain(label);
  }
  const click = (name: string) =>
    Array.from(about()!.querySelectorAll("button"))
      .find((el) => el.textContent?.includes(name))!
      .click();
  for (const [name, target] of [
    ["GitHub", "github"],
    ["Bilibili", "author"],
    ["关注洛天依谢谢喵", "luotianyi"],
  ]) {
    click(name);
    expect(invoke).toHaveBeenLastCalledWith("open_about_link", { target });
  }
  prefs.language = "en";
  await nextTick();
  expect(about()?.textContent).toContain("Version 2.3.4-test");
  click("OK");
  await vi.waitFor(() => expect(about()).toBeNull());
  expect(state.dirty).toBe(false);
});

it("keeps only the five menus in the header and updates the native title on edits and project changes", async () => {
  expect(document.querySelector("header")!.textContent).toBe("文件编辑视图硬件帮助");
  const check = (title: string) => {
    expect(document.title).toBe(title);
    expect(invoke).toHaveBeenLastCalledWith("plugin:window|set_title", {
      label: "main",
      value: title,
    });
  };
  check("LumaFlow Studio — 演出 A");
  state.dirty = true;
  await nextTick();
  check("LumaFlow Studio — 演出 A *");
  state.dirty = false;
  await nextTick();
  check("LumaFlow Studio — 演出 A");
  state.p = { ...state.p!, name: "演出 B" };
  await nextTick();
  check("LumaFlow Studio — 演出 B");
});

it("switches each timeline row independently without closing the View submenu or dirtying the project", async () => {
  const item = (name: string) =>
    Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]")).find(
      (el) => el.textContent?.trim() === name,
    );
  item("视图")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(item("时间轴轨道")).toBeTruthy());
  item("时间轴轨道")!.click();
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[role=menuitemcheckbox]"));
  await vi.waitFor(() => expect(rows()).toHaveLength(3));
  expect(rows().map((row) => row.textContent?.trim())).toEqual([
    "音频波形",
    "音频频谱",
    "段落标记",
  ]);
  const expected = { ...timelineLanes };
  expect(expected).toEqual({ wave: true, spectrum: true, sections: true });
  for (const [index, key] of (["wave", "spectrum", "sections"] as const).entries()) {
    rows()[index].click();
    expected[key] = !expected[key];
    await vi.waitFor(() =>
      expect(rows()[index].getAttribute("aria-checked")).toBe(String(expected[key])),
    );
    expect(timelineLanes).toEqual(expected);
    expect(JSON.parse(localStorage.getItem("lumaflow.studio.timelineLanes.v1")!)).toEqual(expected);
  }
  expect(state.dirty).toBe(false);
});
