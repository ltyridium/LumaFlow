// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, reactive, type App } from "vue";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";
import AnalysisDialog from "../src/components/AnalysisDialog.vue";
import ModelSetupDialog, { type ModelStatus } from "../src/components/ModelSetupDialog.vue";
import WaveformLanes from "../src/components/WaveformLanes.vue";
import { invoke } from "../src/api/studio";
import {
  analyzeMedia,
  audio,
  edit,
  modelResult,
  snap,
  state,
  openProject,
  undo,
  cliCommand,
  startSession,
} from "../src/stores/studio";
import { timelineLanes } from "../src/stores/preferences";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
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
const song = {
  id: "live",
  name: "Verse",
  start_ms: 0,
  end_ms: 20000,
  anchor_ms: 650,
  meter: { numerator: 4, denominator: 4 },
  tempo_nodes: [{ qbeat: 0, bpm: 120 }],
};
const installed: ModelStatus = {
  ready: true,
  home: "D:\\LumaFlow\\allin1",
  installHome: "D:\\LumaFlow\\allin1",
  canInstall: true,
  portable: false,
  usingBundle: false,
  eightFolds: false,
  external: false,
  issue: null,
};
let app: App;
beforeEach(async () => {
  mockIPC(async () => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    switch (cmd) {
      case "local_models":
        return installed;
      case "candidate_sections":
        return [{ id: "m1", name: "副歌", start_ms: 4321, end_ms: 12345 }];
      case "new_project":
        return {
          version: 2,
          name: "Test",
          tracks: [],
          groups: [],
          fixtures: [],
          presets: [],
          songs: [],
        };
      case "merge_analysis":
        return args.songs;
      case "project_update":
        return [];
      case "snapshot":
        return snap.value;
      case "timeline":
        return { bands: [], ticks: [], duration: 0 };
    }
  });
  state.dirty = false;
  await openProject("new");
  audio.value = {
    report: { duration_ms: 20000, songs: [song], gaps: [], confidence: {} },
    waveform: {
      full: [0, 255],
    },
  };
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  Object.assign(timelineLanes, { wave: true, spectrum: true, sections: true });
  clearMocks();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => vi.unstubAllGlobals());

it("previews independently and commits the selection in a single undo step", async () => {
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelector(".analysis-window article")).toBeTruthy());
  document.querySelectorAll<HTMLButtonElement>("article button")[1].click();
  expect(document.querySelector("audio")!.currentTime).toBe(0.65);
  expect(snap.value.position).toBe(0);
  expect(state.p!.songs).toHaveLength(0);
  document.querySelector<HTMLButtonElement>(".analysis-window .active")!.click();
  await vi.waitFor(() => expect(state.past).toHaveLength(1));
  expect(state.p!.songs).toEqual([song]);
  expect(state.past[0].label).toBe("应用音乐分析");
  await undo();
  expect(state.p!.songs).toHaveLength(0);
});

it("expands a single song silently and proposes its media name without mutating analysis", async () => {
  state.p!.media = { path: "E:\\演出\\但我讨厌摇滚乐.live.mp4" };
  await edit(false);
  const draft = {
    ...song,
    id: "song_1",
    name: "歌曲 1",
    markers: [{ id: "m1", name: "副歌", qbeat: 8 }],
  };
  audio.value!.report.songs = [draft];
  audio.value!.report.confidence = { song_1: 0.54 };
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelector(".parts button")).toBeTruthy());
  expect(document.querySelector(".song-name")?.textContent).toBe("但我讨厌摇滚乐.live");
  expect(document.querySelector(".section-info small")?.textContent?.trim()).toBe("节奏相关度 54%");
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  const toggle = document.querySelector<HTMLButtonElement>(".parts-toggle")!;
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const part = document.querySelector<HTMLButtonElement>(".parts button")!;
  part.click();
  await nextTick();
  expect(part.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector("audio")!.currentTime).toBeCloseTo(4.321);
  part.click();
  await nextTick();
  expect(part.getAttribute("aria-pressed")).toBe("false");
  toggle.click();
  await nextTick();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector(".parts")).toBeNull();
  toggle.querySelector<HTMLElement>(".summary")!.click();
  await vi.waitFor(() => expect(document.querySelector(".parts button")).toBeTruthy());
  document.querySelector<HTMLButtonElement>(".analysis-window .active")!.click();
  await vi.waitFor(() => expect(state.p!.songs[0]?.name).toBe("但我讨厌摇滚乐.live"));
  expect(draft.name).toBe("歌曲 1");
});

it("keeps custom and imported names, and leaves multiple songs collapsed", async () => {
  state.p!.media = { path: "/set/album.mp4" };
  const draft = {
    ...song,
    id: "song_1",
    name: "歌曲 1",
    markers: [{ id: "m1", name: "副歌", qbeat: 8 }],
  };
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  const title = () => document.querySelector(".song-name")?.textContent;
  await vi.waitFor(() => expect(title()).toBe("Verse"));
  modelResult.value = { source: "JSON", report: { ...audio.value!.report, songs: [draft] } };
  await vi.waitFor(() => expect(title()).toBe("歌曲 1"));
  modelResult.value = {
    source: "All-In-One",
    report: { ...audio.value!.report, songs: [draft, song] },
  };
  await nextTick();
  expect(title()).toBe("歌曲 1");
  expect(document.querySelector(".parts-toggle")?.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector(".parts")).toBeNull();
});

function buttonNamed(name: string) {
  return Array.from(document.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === name,
  )!;
}

async function openMissingModels(external = false) {
  state.p!.media = { path: "concert.mp4" };
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, ready: false, external });
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(buttonNamed("配置 All-In-One…").disabled).toBe(false));
}

it("offers setup without downloading or running a model and keeps basic analysis available", async () => {
  await openMissingModels();
  expect(buttonNamed("运行 All-In-One")).toBeUndefined();
  expect(buttonNamed("运行 PATH 中的 allin1")).toBeUndefined();
  expect(buttonNamed("导入分析结果 JSON…").disabled).toBe(false);
  buttonNamed("配置 All-In-One…").click();
  await vi.waitFor(() => expect(document.querySelector(".model-setup")).toBeTruthy());
  expect(document.body.textContent).toContain("83 MB");
  expect(document.body.textContent).not.toContain("八模型");
  expect(document.body.textContent).toContain(installed.installHome);
  buttonNamed("暂不安装").click();
  await vi.waitFor(() => expect(document.querySelector(".model-setup")).toBeNull());
  expect(document.querySelector<HTMLButtonElement>(".analysis-window .active")!.disabled).toBe(
    false,
  );
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("install_models");
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("run_model");
});

it("shows deployment progress, prevents duplicate requests and allows retrying a failure", async () => {
  await openMissingModels();
  buttonNamed("配置 All-In-One…").click();
  await vi.waitFor(() => expect(buttonNamed("一键下载并部署")).toBeTruthy());
  let fail!: (e: Error) => void;
  vi.mocked(invoke).mockImplementationOnce(async (cmd, args: any) => {
    expect(cmd).toBe("install_models");
    args.progress.onmessage("weights 4/7");
    return new Promise((_, reject) => {
      fail = reject;
    });
  });
  buttonNamed("一键下载并部署").click();
  await nextTick();
  expect(document.querySelector('[role="status"]')?.textContent).toContain("4/7");
  expect(buttonNamed("一键下载并部署").disabled).toBe(true);
  expect(buttonNamed("导入已有环境…").disabled).toBe(true);
  expect(buttonNamed("暂不安装").disabled).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await nextTick();
  expect(document.querySelector(".model-setup")).toBeTruthy();
  fail(Error("Download interrupted"));
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Download interrupted"),
  );
  vi.mocked(invoke).mockResolvedValueOnce(installed);
  buttonNamed("一键下载并部署").click();
  await vi.waitFor(() => expect(buttonNamed("运行 All-In-One")).toBeTruthy());
  expect(document.querySelector(".model-setup")).toBeNull();
  expect(document.querySelector("article")?.textContent).toContain("120 BPM");
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("run_model");
});

it("uses a complete portable environment immediately without offering redundant downloads", async () => {
  state.p!.media = { path: "concert.mp4" };
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, portable: true, usingBundle: true });
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(buttonNamed("运行 All-In-One").disabled).toBe(false));
  expect(document.body.textContent).toContain("无需下载");
  buttonNamed("管理环境…").click();
  await vi.waitFor(() => expect(buttonNamed("导入已有环境…")).toBeTruthy());
  const text = document.querySelector(".model-setup")!.textContent;
  expect(text).toContain("完整解压");
  expect(text).toContain("Python 3.12、FFmpeg、FFprobe");
  expect(text).toContain("3 个 Harmonix、4 个 Spleeter");
  expect(document.body.textContent).not.toContain("八模型");
  expect(text).not.toContain("加入 PATH");
  expect(buttonNamed("恢复随包环境")).toBeUndefined();
  expect(buttonNamed("一键下载并部署")).toBeUndefined();
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("install_models");
});

it("resets eight folds to three when switching back to the bundled model set", async () => {
  state.p!.media = { path: "concert.mp4" };
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, portable: true, eightFolds: true });
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  const select = () => document.querySelector<HTMLSelectElement>("select[aria-label=Harmonix]")!;
  await vi.waitFor(() => expect(select().options).toHaveLength(3));
  select().value = "8";
  select().dispatchEvent(new Event("change"));
  buttonNamed("管理环境…").click();
  await vi.waitFor(() => expect(buttonNamed("恢复随包环境")).toBeTruthy());
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, portable: true, usingBundle: true });
  buttonNamed("恢复随包环境").click();
  await vi.waitFor(() => expect(select().options).toHaveLength(2));
  expect(invoke).toHaveBeenCalledWith("use_bundled_models");
  expect(select().value).toBe("3");
  expect(document.body.textContent).not.toContain("八模型");
  vi.mocked(invoke).mockResolvedValueOnce(audio.value!.report);
  buttonNamed("运行 All-In-One").click();
  expect(invoke).toHaveBeenCalledWith("run_model", expect.objectContaining({ folds: 3 }));
});

it("keeps the previous state on cancelled or invalid import and reuses a selected environment", async () => {
  await openMissingModels();
  buttonNamed("配置 All-In-One…").click();
  await vi.waitFor(() => expect(buttonNamed("导入已有环境…")).toBeTruthy());
  vi.mocked(invoke).mockResolvedValueOnce(null);
  buttonNamed("导入已有环境…").click();
  await nextTick();
  await vi.waitFor(() => expect(buttonNamed("导入已有环境…").disabled).toBe(false));
  expect(invoke).toHaveBeenCalledWith("import_models");
  expect(document.querySelector("[role=alert]")).toBeNull();
  vi.mocked(invoke).mockRejectedValueOnce(Error("Missing weights"));
  buttonNamed("导入已有环境…").click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Missing weights"),
  );
  expect(buttonNamed("运行 All-In-One")).toBeUndefined();
  const home = "D:\\已下载\\allin1";
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, home });
  buttonNamed("导入已有环境…").click();
  await vi.waitFor(() => expect(buttonNamed("管理环境…")).toBeTruthy());
  expect(document.querySelectorAll("select[aria-label=Harmonix] option")).toHaveLength(2);
  buttonNamed("管理环境…").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".model-setup")?.textContent).toContain(home),
  );
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("install_models");
});

it("only runs the external allin1 CLI by explicit request", async () => {
  await openMissingModels(true);
  expect(document.body.textContent).toContain("可能联网");
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain("run_model");
  vi.mocked(invoke).mockResolvedValueOnce(audio.value!.report);
  buttonNamed("运行 PATH 中的 allin1").click();
  await vi.waitFor(() => expect(modelResult.value?.source).toBe("All-In-One"));
  expect(invoke).toHaveBeenCalledWith("run_model", expect.objectContaining({ external: true }));
});

it("can set up models before opening media and hides automatic setup on unsupported platforms", async () => {
  const ready = vi.fn();
  const close = vi.fn();
  vi.mocked(invoke).mockResolvedValueOnce({ ...installed, ready: false, canInstall: false });
  app = createApp(ModelSetupDialog, { onReady: ready, onClose: close });
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(buttonNamed("导入已有环境…")).toBeTruthy());
  expect(buttonNamed("一键下载并部署")).toBeUndefined();
  vi.mocked(invoke).mockResolvedValueOnce(installed);
  buttonNamed("导入已有环境…").click();
  await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(installed));
  expect(close).toHaveBeenCalledOnce();
});

it("recovers from a failed environment check without losing analysis results", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(Error("Check failed"));
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.body.textContent).toContain("Check failed"));
  vi.mocked(invoke).mockResolvedValueOnce(installed);
  buttonNamed("配置 All-In-One…").click();
  await vi.waitFor(() =>
    expect(document.querySelector(".model-setup")?.textContent).toContain(installed.home),
  );
  buttonNamed("关闭").click();
  await vi.waitFor(() => expect(document.querySelector(".model-setup")).toBeNull());
  expect(buttonNamed("管理环境…")).toBeTruthy();
  expect(document.querySelector("article")?.textContent).toContain("120 BPM");
});

it("runs All-In-One only on request and preserves the original candidates on failure", async () => {
  state.p!.media = { path: "concert.mp4" };
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelector(".analysis-window article")).toBeTruthy());
  const button = document.querySelector<HTMLButtonElement>("button[aria-busy]")!;
  const options = {
    path: "concert.mp4",
    base: audio.value!.report,
    folds: 3,
    external: false,
    progress: expect.anything(),
  };
  expect(invoke).not.toHaveBeenCalledWith("run_model", options);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("allin1 missing"));
  button.click();
  await vi.waitFor(() =>
    expect(document.querySelector("[role=alert]")?.textContent).toContain("allin1 missing"),
  );
  expect(invoke).toHaveBeenCalledWith("run_model", options);
  expect(document.querySelector("article")?.textContent).toContain("120 BPM");
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  button.click();
  await nextTick();
  expect(button.disabled).toBe(true);
  expect(document.querySelector<HTMLButtonElement>(".analysis-window .active")!.disabled).toBe(
    true,
  );
  finish({ ...options.base, songs: [{ ...song, tempo_nodes: [{ qbeat: 0, bpm: 140 }] }] });
  await vi.waitFor(() =>
    expect(document.querySelector("article")?.textContent).toContain("140 BPM"),
  );
  vi.mocked(invoke).mockResolvedValueOnce({ dir: "session", cli: "/bin/lumaflow" });
  await startSession("ai");
  expect(await cliCommand({ op: "analysis" })).toMatchObject({
    songs: [{ tempo_nodes: [{ bpm: 140 }] }],
  });
  expect(state.p!.songs).toHaveLength(0);
});

it("uses the current song grid, previews the Rust boundary and only applies its markers", async () => {
  state.p!.media = { path: "concert.mp4" };
  state.p!.songs = [{ ...song, name: "Already arranged" }];
  state.song = song.id;
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() =>
    expect(document.querySelector("select[aria-label=Harmonix]")).toBeTruthy(),
  );
  const local = document.querySelector<HTMLInputElement>(".analysis-window > label input")!;
  local.click();
  await nextTick();
  const predicted = { ...state.p!.songs[0], markers: [{ id: "c", name: "副歌", qbeat: 7.342 }] };
  vi.mocked(invoke).mockResolvedValueOnce({ ...audio.value!.report, songs: [predicted] });
  document.querySelector<HTMLButtonElement>("button[aria-busy]")!.click();
  await vi.waitFor(() => expect(document.querySelector(".parts button")).toBeTruthy());
  expect(document.querySelector(".song-name")?.textContent).toBe("Already arranged");
  document.querySelector<HTMLButtonElement>(".parts button")!.click();
  expect(document.querySelector("audio")!.currentTime).toBeCloseTo(4.321);
  expect(state.p!.songs[0].markers).toBeUndefined();
  document.querySelector<HTMLButtonElement>(".analysis-window .active")!.click();
  await vi.waitFor(() => expect(state.p!.songs[0]).toEqual(predicted));
  expect(invoke).not.toHaveBeenCalledWith("merge_analysis", expect.anything());
});

it("cancels the model task without replacing the active report", async () => {
  state.p!.media = { path: "concert.mp4" };
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelector(".analysis-window article")).toBeTruthy());
  let finish!: (result: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(async (_, args: any) => {
    args.progress.onmessage(1);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const button = document.querySelector<HTMLButtonElement>("button[aria-busy]")!;
  button.click();
  await nextTick();
  expect(button.textContent).toContain("1/1");
  (button.nextElementSibling as HTMLButtonElement).click();
  expect(invoke).toHaveBeenCalledWith("cancel_audio", { lane: "model" });
  finish({ ...audio.value!.report, songs: [] });
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  expect(document.querySelector(".analysis-window article")).toBeTruthy();
});

it("blocks replacing a song referenced by a music clip", async () => {
  state.p!.songs = [song];
  state.p!.tracks = [
    {
      id: "track",
      name: "Track",
      muted: false,
      clips: [{ range: { base: "music", song_id: song.id } } as any],
    },
  ];
  app = createApp(AnalysisDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLInputElement>("article input")?.disabled).toBe(true),
  );
  expect(document.body.textContent).toContain("保留已编排歌曲");
  expect(document.querySelector<HTMLButtonElement>(".analysis-window .active")!.disabled).toBe(
    true,
  );
});

function mockCanvases() {
  localStorage.clear();
  vi.useFakeTimers();
  mockIPC(() => {});
  vi.mocked(invoke).mockClear();
  const bitmaps: { width: number; height: number; close: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => {
      const bitmap = { width: 12000, height: 384, close: vi.fn() };
      bitmaps.push(bitmap);
      return bitmap;
    }),
  );
  const ctx = {
    scale: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    closePath: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as any);
  vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(60);
  return { ctx, bitmaps };
}
function mountLanes(left: number, scale: number, width: number) {
  const view = reactive({ left, scale, width });
  app = createApp(() => h(WaveformLanes, { ...view }));
  app.mount(document.body.appendChild(document.createElement("div")));
  return view;
}
async function renderTiles() {
  await nextTick();
  await vi.advanceTimersByTimeAsync(100);
}
function spectrumCanvases() {
  return Array.from(document.querySelectorAll<HTMLCanvasElement>(".spectrum canvas"));
}
function visibleSpectrum(view: { left: number; width: number }) {
  return spectrumCanvases()
    .map((canvas) => {
      const x = parseFloat(canvas.style.left) - view.left;
      const start = Math.max(0, x);
      return [start, Math.min(x + parseFloat(canvas.style.width), view.width) - start];
    })
    .filter(([, width]) => width > 0)
    .sort(([a], [b]) => a - b);
}
it("crops a 66 second spectrum by media time and mirrors waveform paths to the same endpoint", async () => {
  const { ctx, bitmaps } = mockCanvases();
  state.p!.media = { path: "concert.mp4", duration_ms: 66000 };
  vi.mocked(invoke).mockImplementation(async (cmd) =>
    cmd === "lowpass" ? new Uint8Array([0, 255]).buffer : new ArrayBuffer(8),
  );
  const view = mountLanes(6500, 100, 400);
  await renderTiles();
  expect(document.querySelector("canvas")!.width).toBe(400);
  const [canvas] = spectrumCanvases();
  expect([canvas.width, canvas.height]).toEqual([12000, 384]);
  expect(ctx.drawImage).toHaveBeenCalledWith(bitmaps[0], 0, 0);
  expect(canvas.style.width).toBe("6600px");
  expect(visibleSpectrum(view)).toEqual([[0, 100]]);
  expect(invoke).toHaveBeenCalledWith("spectrum", {
    path: "concert.mp4",
    options: {
      low: 20,
      high: 250,
      media_duration_ms: 66000,
      fscale: "log",
      color: "magma",
      start_ms: 0,
      detail: "fine",
    },
  });
  expect(invoke).toHaveBeenCalledWith("lowpass", {
    path: "concert.mp4",
    cutoff: 100,
    mediaDurationMs: 66000,
    progress: undefined,
  });
  expect(ctx.lineTo).toHaveBeenCalledWith(100, 30);
  const toggle = document.querySelector<HTMLButtonElement>(".wave-toggle")!;
  const badges = () =>
    Array.from(document.querySelectorAll(".mode-badge"), (el) => el.textContent?.trim());
  expect(badges()).toEqual(["低通 ≤100 Hz", "20–250 Hz"]);
  // Cycles: lowpass -> overlay (2 fills) -> full (1 fill) -> lowpass (1 fill)
  for (const [mode, count, label] of [
    ["overlay", 2, "叠加 ≤100 Hz"],
    ["full", 1, "全频"],
    ["lowpass", 1, "低通 ≤100 Hz"],
  ] as const) {
    ctx.fill.mockClear();
    toggle.click();
    await nextTick();
    expect(toggle.dataset.mode).toBe(mode);
    expect(badges()[0]).toBe(label);
    expect(ctx.fill).toHaveBeenCalledTimes(count);
  }
  expect(document.querySelectorAll('[data-lane="wave"] .track-label button')).toHaveLength(1);
});

it("requests only visible slices of a two-hour video while its analysis is still running", async () => {
  const { ctx, bitmaps } = mockCanvases();
  const data = audio.value;
  audio.value = undefined;
  state.p!.media = { path: "live.mp4", duration_ms: 7200000 };
  timelineLanes.wave = false;
  let finishAnalysis!: (data: unknown) => void;
  const calls: [string, number][] = [];
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "analyze_audio")
      return new Promise((resolve) => {
        finishAnalysis = resolve;
      });
    if (cmd === "spectrum") {
      calls.push([args.options.detail, args.options.start_ms]);
      return new ArrayBuffer(8);
    }
  });
  const pending = analyzeMedia(false);
  const view = mountLanes(36000, 10, 900);
  await renderTiles();
  expect(state.analyzing).toBe(true);
  expect(audio.value).toBeUndefined();
  expect(invoke).toHaveBeenCalledWith("analyze_audio", { path: "live.mp4", refresh: false });
  expect(invoke).not.toHaveBeenCalledWith("lowpass", expect.anything());
  expect(calls).toEqual([
    ["standard", 3600000],
    ["standard", 3660000],
  ]);
  const [a, b] = spectrumCanvases();
  expect(visibleSpectrum(view)).toEqual([
    [0, 600],
    [600, 300],
  ]);
  expect(ctx.drawImage).toHaveBeenCalledTimes(2);

  view.left += 20;
  await renderTiles();
  expect(calls).toHaveLength(2);
  expect(visibleSpectrum(view)).toEqual([
    [0, 580],
    [580, 320],
  ]);
  expect(ctx.drawImage).toHaveBeenCalledTimes(2);
  view.left = 36600;
  await renderTiles();
  expect(calls.slice(2)).toEqual([["standard", 3720000]]);
  expect(ctx.drawImage).toHaveBeenCalledTimes(3);
  expect(spectrumCanvases().slice(0, 2)).toEqual([a, b]);
  expect(bitmaps.every((image) => image.close.mock.calls.length === 1)).toBe(true);

  Object.assign(view, { left: 360000, scale: 100 });
  await renderTiles();
  expect(calls.slice(3)).toEqual([["fine", 3600000]]);
  expect(a.isConnected || b.isConnected).toBe(false);
  expect(a.width + b.width).toBe(0);
  view.left = 120000;
  await nextTick();
  view.left = 240000;
  await nextTick();
  Object.assign(view, { left: 6960, scale: 1, width: 300 });
  await renderTiles();
  expect(calls.slice(4)).toEqual([["overview", 6960000]]);
  expect(visibleSpectrum(view)).toEqual([[0, 240]]);
  finishAnalysis(data);
  await pending;
  await renderTiles();
  expect(calls).toHaveLength(5);
});

it("reuses painted tiles during continuous pan, reverse pan and zoom in the same detail level", async () => {
  const { ctx, bitmaps } = mockCanvases();
  state.p!.media = { path: "concert.mp4", duration_ms: 11704216.7 };
  timelineLanes.wave = false;
  vi.mocked(invoke).mockResolvedValue(new ArrayBuffer(8));
  const view = mountLanes(36000, 10, 900);
  await renderTiles();
  const [first] = spectrumCanvases();
  for (let i = 0; i < 240; i++) {
    view.left++;
    await nextTick();
  }
  await renderTiles();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(ctx.drawImage).toHaveBeenCalledTimes(2);
  expect(spectrumCanvases()[0]).toBe(first);
  for (const left of [36600, 37200, 36600, 36000]) {
    view.left = left;
    await renderTiles();
    expect(document.querySelector(".spectrum small")).toBeNull();
  }
  expect(spectrumCanvases()[0]).toBe(first);
  expect(bitmaps).toHaveLength(4);
  Object.assign(view, { left: 45000, scale: 12.5, width: 1000 });
  await renderTiles();
  expect(visibleSpectrum(view)).toEqual([
    [0, 750],
    [750, 250],
  ]);
  expect(ctx.drawImage).toHaveBeenCalledTimes(4);
  expect(invoke).toHaveBeenCalledTimes(4);
  Object.assign(view, { left: 116400, scale: 10, width: 900 });
  await renderTiles();
  expect(first.width).toBe(0);
  expect(first.isConnected).toBe(false);
  expect(spectrumCanvases()).toHaveLength(2);
  expect(visibleSpectrum(view)[1][1]).toBeCloseTo(42.167);
});

it("continues an overlapping request, follows the latest viewport and cancels distant work", async () => {
  const { ctx } = mockCanvases();
  state.p!.media = { path: "live.mp4", duration_ms: 7200000 };
  timelineLanes.wave = false;
  const requests: number[] = [];
  const finish: ((data: ArrayBuffer) => void)[] = [];
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "spectrum") {
      requests.push(args.options.start_ms);
      return new Promise((resolve) => finish.push(resolve));
    }
  });
  const view = mountLanes(0, 10, 900);
  await renderTiles();
  finish[0](new ArrayBuffer(8));
  await renderTiles();
  expect(requests).toEqual([0, 60000]);
  view.width = 599;
  await renderTiles();
  expect(document.querySelector(".spectrum small")).toBeNull();
  view.width = 900;
  view.left = 600;
  await renderTiles();
  expect(invoke).not.toHaveBeenCalledWith("cancel_audio", { lane: "spectrum" });
  expect(requests).toEqual([0, 60000]);
  expect(document.querySelector(".spectrum small")!.textContent).toContain("0 / 2");
  finish[1](new ArrayBuffer(8));
  await renderTiles();
  expect(requests).toEqual([0, 60000, 120000]);
  view.left = 36000;
  await renderTiles();
  expect(invoke).toHaveBeenCalledWith("cancel_audio", { lane: "spectrum" });
  finish[2](new ArrayBuffer(8));
  await renderTiles();
  expect(ctx.drawImage).toHaveBeenCalledTimes(2);
  expect(spectrumCanvases()).toHaveLength(0);
  finish[3](new ArrayBuffer(8));
  await renderTiles();
  finish[4](new ArrayBuffer(8));
  await renderTiles();
  expect(visibleSpectrum(view)).toEqual([
    [0, 600],
    [600, 300],
  ]);
  expect(requests).toEqual([0, 60000, 120000, 3600000, 3660000]);
});

it("discards late PNG decoding after a band change and never mixes media in one canvas", async () => {
  const { ctx } = mockCanvases();
  state.p!.media = { path: "live.mp4", duration_ms: 7200000 };
  timelineLanes.wave = false;
  vi.mocked(invoke).mockResolvedValue(new ArrayBuffer(8));
  let finish!: (image: ImageBitmap) => void;
  vi.mocked(createImageBitmap).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  mountLanes(0, 10, 500);
  await renderTiles();
  document.querySelector<HTMLButtonElement>(".spectrum .band-toggle")!.click();
  await renderTiles();
  expect(document.querySelector(".spectrum .mode-badge")?.textContent?.trim()).toBe("250–4000 Hz");
  const [tile] = spectrumCanvases();
  const old = { close: vi.fn() } as unknown as ImageBitmap;
  finish(old);
  await renderTiles();
  expect(old.close).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalledWith("cancel_audio", { lane: "spectrum" });
  expect(ctx.drawImage).toHaveBeenCalledTimes(1);
  expect(spectrumCanvases()[0]).toBe(tile);
  state.p!.media = { path: "second.mp4", duration_ms: 7200000 };
  await renderTiles();
  expect(tile.isConnected).toBe(false);
  expect(ctx.drawImage).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("spectrum", {
    path: "second.mp4",
    options: expect.objectContaining({ low: 250, high: 4000, start_ms: 0 }),
  });
});

it("batches visible lowpass chunks and cancels a pending paint on completion", async () => {
  const { ctx } = mockCanvases();
  audio.value = undefined;
  state.p!.media = { path: "live.mp4", duration_ms: 7200000 };
  timelineLanes.spectrum = false;
  let progress!: Channel<ArrayBuffer>;
  let finish!: (data: ArrayBuffer) => void;
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "lowpass") {
      progress = args.progress;
      return new Promise((resolve) => { finish = resolve; });
    }
  });
  mountLanes(0, 1, 900);
  const chunk = new Uint8Array(12000).fill(180).buffer;
  progress.onmessage(chunk);
  await nextTick();
  expect(ctx.fill).toHaveBeenCalledOnce();
  for (let i = 0; i < 5; i++) {
    progress.onmessage(chunk);
    await nextTick();
  }
  expect(ctx.fill).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(20);
  expect(ctx.fill).toHaveBeenCalledTimes(2);
  progress.onmessage(chunk);
  finish(chunk);
  await vi.advanceTimersByTimeAsync(20);
  expect(ctx.fill).toHaveBeenCalledTimes(3);
});

it("cancels hidden lanes, releases bitmaps, ignores stale replies and restarts only visible work", async () => {
  const { ctx, bitmaps } = mockCanvases();
  audio.value = undefined;
  state.p!.media = { path: "live.mp4", duration_ms: 7200000 };
  let progress!: Channel<ArrayBuffer>;
  let finishWave!: (data: ArrayBuffer) => void;
  let finishTile!: (data: ArrayBuffer) => void;
  let waves = 0,
    tiles = 0;
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "lowpass") {
      if (++waves > 1) return new Uint8Array([0, 255]).buffer;
      progress = args.progress;
      return new Promise((resolve) => {
        finishWave = resolve;
      });
    }
    if (cmd === "spectrum") {
      if (++tiles === 2)
        return new Promise((resolve) => {
          finishTile = resolve;
        });
      return new ArrayBuffer(8);
    }
  });
  mountLanes(0, 10, 900);
  await renderTiles();
  expect(tiles).toBe(2);
  expect(bitmaps).toHaveLength(1);
  progress.onmessage(new Uint8Array(12000).fill(255).buffer);
  await nextTick();
  expect(document.querySelector('[data-lane="wave"] canvas')).toBeTruthy();
  expect(ctx.fill).toHaveBeenCalled();

  timelineLanes.spectrum = false;
  await nextTick();
  expect(bitmaps[0].close).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledWith("cancel_audio", { lane: "spectrum" });
  expect(invoke).not.toHaveBeenCalledWith("cancel_audio", { lane: "wave" });
  timelineLanes.wave = false;
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("cancel_audio", { lane: "wave" });
  expect(document.querySelector(".audio-lanes canvas")).toBeNull();
  finishTile(new ArrayBuffer(8));
  progress.onmessage(new Uint8Array(12000).buffer);
  finishWave(new ArrayBuffer(8));
  await renderTiles();
  expect(bitmaps).toHaveLength(1);
  expect(tiles).toBe(2);
  timelineLanes.spectrum = true;
  await renderTiles();
  expect(tiles).toBe(4);
  expect(waves).toBe(1);
  timelineLanes.wave = true;
  await renderTiles();
  expect(waves).toBe(2);
  expect(tiles).toBe(4);
  expect(spectrumCanvases()).toHaveLength(2);
  expect(document.querySelectorAll('[data-lane="wave"] canvas')).toHaveLength(1);
});
