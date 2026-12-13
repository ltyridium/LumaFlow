// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import EnvelopeEditor from "../src/components/EnvelopeEditor.vue";
import { point } from "../src/api/studio";
import { edit, playheadMs, state } from "../src/stores/studio";
import type { Clip, Project } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({ point: vi.fn() }));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/studio", async () => ({
  playheadMs: (await import("vue")).ref(0),
  state: (await import("vue")).reactive({ p: null }),
  edit: vi.fn(),
  fail: vi.fn(),
}));

let app: App;
let clip: Clip;
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const add = () => button("在播放头添加关键帧")!.click();
const inputs = () => document.querySelectorAll("input");
function change(input: HTMLInputElement | HTMLSelectElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("change"));
}

beforeEach(() => {
  vi.resetAllMocks();
  state.p = {
    songs: [{ id: "song", anchor_ms: 0, tempo_nodes: [{ qbeat: 0, bpm: 120 }] }],
  } as Project;
  playheadMs.value = 7543.25;
  clip = reactive({
    id: "clip",
    range: { base: "music", song_id: "song", start_qbeat: 8, duration_qbeats: 4 },
    source_offset: 2,
  } as Clip);
  app = createApp(EnvelopeEditor, { clip });
  app.mount(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("creates an omitted envelope using unsnapped Rust beats and retains the trim offset", async () => {
  vi.mocked(point).mockResolvedValue(9.25);
  add();
  await vi.waitFor(() => expect(inputs()).toHaveLength(2));
  expect(point).toHaveBeenCalledWith(7543.25, "song", 0);
  expect(document.body.textContent).toContain("2 – 6 拍");
  expect(clip.dimmer_envelope).toEqual([{ time: 3.25, value: 1, interpolation: "linear" }]);
  add();
  await vi.waitFor(() => expect(document.body.textContent).toContain("此位置已有关键帧"));
  expect(edit).toHaveBeenCalledOnce();
});

it("uses source milliseconds for media and rejects playhead positions outside the clip", async () => {
  clip.range = { base: "media", start_ms: 7000, duration_ms: 1000 };
  clip.source_offset = 100;
  add();
  await nextTick();
  expect(point).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("100 – 1100 ms");
  expect(clip.dimmer_envelope[0].time).toBe(643.25);
  playheadMs.value = 6500;
  add();
  await nextTick();
  expect(document.body.textContent).toContain("请将播放头移入选中片段");
  expect(edit).toHaveBeenCalledOnce();
});

it("commits each edit once, sorts keys, rejects collisions and invalid levels, then deletes", async () => {
  clip.dimmer_envelope = [
    { time: 2, value: 1, interpolation: "linear" },
    { time: 4, value: 0, interpolation: "hold" },
  ];
  await nextTick();
  change(inputs()[0], "4");
  expect(inputs()[0].value).toBe("2");
  change(inputs()[1], "101");
  expect(inputs()[1].value).toBe("100");
  inputs()[1].value = "45";
  inputs()[1].dispatchEvent(new Event("input"));
  expect(edit).not.toHaveBeenCalled();
  change(inputs()[1], "45.5");
  change(document.querySelector("select")!, "ease_in_out");
  change(inputs()[0], "5");
  await nextTick();
  expect(clip.dimmer_envelope.map((k) => k.time)).toEqual([4, 5]);
  expect(clip.dimmer_envelope[1]).toEqual({ time: 5, value: 0.455, interpolation: "ease_in_out" });
  document.querySelector<HTMLButtonElement>('button[title="删除关键帧"]')!.click();
  expect(clip.dimmer_envelope).toHaveLength(1);
  expect(clip.dimmer_envelope[0].time).toBe(5);
  expect(edit).toHaveBeenCalledTimes(4);
});

function setCurves() {
  clip.effect = {
    type: "solid",
    color: "#44bbff",
    dimmer: {
      source: "curve",
      points: [
        { t: 0, v: 0 },
        { t: 1, v: 1 },
      ],
    },
  };
  clip.dimmer_envelope = [
    { time: 2, value: 0.8, interpolation: "ease_in_out" },
    { time: 3, value: 0.2, interpolation: "hold" },
    { time: 6, value: 1, interpolation: "linear" },
  ];
}

it("edits the shared curve in elapsed milliseconds across tempo changes without a second envelope", async () => {
  setCurves();
  clip.dimmer_envelope = [];
  state.p!.songs[0].tempo_nodes.push({ qbeat: 10, bpm: 60 });
  // Beats 8..12 span 4000..7000 ms. Beat 10 is one third through the clip.
  playheadMs.value = 5000;
  await nextTick();
  add();
  await nextTick();
  expect(point).not.toHaveBeenCalled();
  expect(inputs()[2].valueAsNumber).toBeCloseTo(100 / 3);
  expect(inputs()[3].valueAsNumber).toBeCloseTo(100 / 3);
  expect(clip.effect).toMatchObject({
    dimmer: { points: [{ t: 0 }, { t: 1 / 3, v: 1 / 3 }, { t: 1 }] },
  });
  change(inputs()[2], "100");
  change(inputs()[2], "-1");
  expect(edit).toHaveBeenCalledOnce();
  change(inputs()[2], "25");
  await nextTick();
  change(inputs()[3], "72");
  await nextTick();
  change(document.querySelectorAll("select")[1], "ease_in_out");
  await nextTick();
  expect(clip.effect).toMatchObject({
    dimmer: { points: [{ t: 0 }, { t: 0.25, v: 0.72, interp: "ease_in_out" }, { t: 1 }] },
  });
  document.querySelectorAll<HTMLButtonElement>('button[title="删除关键帧"]')[1].click();
  expect(clip.effect).toMatchObject({ dimmer: { points: [{ t: 0 }, { t: 1 }] } });
  expect(clip.dimmer_envelope).toEqual([]);
  expect(edit).toHaveBeenCalledTimes(5);
});

it("starts a single-key curve at the constant level and keeps the edited level on deletion", async () => {
  clip.effect = { type: "solid", color: "#ff3300", dimmer: 0.6 };
  clip.range = { base: "media", start_ms: 7000, duration_ms: 1000 };
  playheadMs.value = 7500;
  await nextTick();
  add();
  await nextTick();
  expect(clip.effect.dimmer).toMatchObject({ source: "curve", points: [{ t: 0.5, v: 0.6 }] });
  change(inputs()[1], "30");
  await nextTick();
  document.querySelector<HTMLButtonElement>('button[title="删除关键帧"]')!.click();
  expect(clip.effect.dimmer).toBe(0.3);
  expect(clip.dimmer_envelope).toBeUndefined();
});

it("converts a trimmed envelope on request and includes the constant dimmer in every level", async () => {
  setCurves();
  clip.effect = { type: "solid", color: "#44bbff", dimmer: 0.5 };
  await nextTick();
  expect(edit).not.toHaveBeenCalled();
  button("转为共用亮度曲线")!.click();
  await nextTick();
  expect(clip.effect.dimmer).toEqual({
    source: "curve",
    points: [
      { t: 0, v: 0.4, interp: "ease_in_out" },
      { t: 0.25, v: 0.1, interp: "hold" },
      { t: 1, v: 0.5, interp: "linear" },
    ],
  });
  expect(clip.dimmer_envelope).toEqual([]);
  expect(edit).toHaveBeenCalledOnce();
});

it.each([
  ["仅保留卡片黄线", "确认移除参数曲线"],
  ["仅保留参数曲线", "确认移除独立包络"],
])(
  "leaves layered brightness untouched until %s is confirmed as one undoable edit",
  async (choice, confirm) => {
    setCurves();
    const before = JSON.stringify(clip);
    const original = clip.effect.type === "solid" && clip.effect.dimmer;
    await nextTick();
    expect(button("转为共用亮度曲线")).toBeUndefined();
    button(choice)!.click();
    await nextTick();
    expect(document.body.textContent).toContain("可撤销");
    button("取消")!.click();
    await nextTick();
    button(choice)!.click();
    await nextTick();
    expect(JSON.stringify(clip)).toBe(before);
    expect(edit).not.toHaveBeenCalled();
    button(confirm)!.click();
    await nextTick();
    expect(clip.dimmer_envelope).toEqual([]);
    expect(document.body.textContent).toContain("片段位置");
    if (choice === "仅保留参数曲线") {
      expect(clip.effect.type === "solid" && clip.effect.dimmer).toBe(original);
    } else {
      expect(clip.effect).toMatchObject({
        dimmer: {
          source: "curve",
          points: [
            { t: 0, v: 0.8, interp: "ease_in_out" },
            { t: 0.25, v: 0.2, interp: "hold" },
            { t: 1, v: 1 },
          ],
        },
      });
    }
    expect(edit).toHaveBeenCalledExactlyOnceWith(true, choice);
  },
);

it("cancels a pending choice if the clip changes and protects keys outside the trim", async () => {
  setCurves();
  await nextTick();
  button("仅保留参数曲线")!.click();
  await nextTick();
  clip.source_offset = 2.5;
  await nextTick();
  expect(button("确认移除独立包络")).toBeUndefined();
  expect(button("仅保留参数曲线")!.disabled).toBe(true);
  expect(button("仅保留卡片黄线")!.disabled).toBe(true);
  expect(document.body.textContent).toContain("裁剪区外");
  expect(clip.dimmer_envelope).toHaveLength(3);
  expect(edit).not.toHaveBeenCalled();
});

it("protects locked curves and never offers to replace a live brightness driver", async () => {
  setCurves();
  clip.locked = true;
  await nextTick();
  expect(button("仅保留卡片黄线")!.disabled).toBe(true);
  expect(button("仅保留参数曲线")!.disabled).toBe(true);
  clip.locked = false;
  clip.effect = {
    type: "solid",
    color: "#44bbff",
    dimmer: { source: "audio", mode: "direct", min: 0, max: 1 },
  };
  await nextTick();
  expect(button("仅保留卡片黄线")).toBeUndefined();
  expect(button("仅保留参数曲线")).toBeUndefined();
  expect(button("转为共用亮度曲线")).toBeUndefined();
  expect(edit).not.toHaveBeenCalled();
});

it("refuses a non-linear time conversion or a segment that would silently become a hold", async () => {
  setCurves();
  state.p!.songs[0].tempo_nodes.push({ qbeat: 10, bpm: 60 });
  await nextTick();
  expect(button("仅保留卡片黄线")!.disabled).toBe(true);
  expect(button("仅保留参数曲线")!.disabled).toBe(false);
  state.p!.songs[0].tempo_nodes.pop();
  clip.dimmer_envelope[1].time = 2 + 2e-9;
  await nextTick();
  expect(button("仅保留卡片黄线")!.disabled).toBe(true);
  clip.effect = { type: "solid", color: "#44bbff", dimmer: 0.5 };
  await nextTick();
  expect(button("转为共用亮度曲线")).toBeUndefined();
  expect(edit).not.toHaveBeenCalled();
});
