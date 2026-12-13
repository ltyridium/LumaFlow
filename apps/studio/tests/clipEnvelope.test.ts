// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive, type App } from "vue";
import ClipEnvelope from "../src/components/ClipEnvelope.vue";
import { invoke } from "../src/api/studio";
import { edit, state } from "../src/stores/studio";
import { levelAt } from "../src/stores/brightnessCurve";
import type { Clip, CurvePoint, Param } from "../src/types/luma";

vi.mock("../src/api/studio", () => ({ invoke: vi.fn() }));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/clips", () => ({ selectClip: vi.fn() }));
vi.mock("../src/stores/studio", () => ({
  state: { tool: "选择" },
  edit: vi.fn(),
  fail: vi.fn(),
}));

let app: App;
let clip: Clip;
let strip: HTMLElement;
function pointer(el: HTMLElement, type: string, clientX: number, clientY: number, altKey = false) {
  el.dispatchEvent(new MouseEvent(type, { clientX, clientY, altKey, bubbles: true }));
}

beforeEach(() => {
  vi.resetAllMocks();
  state.tool = "选择";
  state.clip = "clip";
  clip = reactive({
    id: "clip",
    dimmer_envelope: [{ time: 500, value: 0.5, interpolation: "linear" }],
  } as Clip);
  const envelope = { handles: [[0, 0.5]], points: [[0.5, 0.5]] };
  const band = { id: clip.id, start: 1000, end: 2000, rows: [], envelope };
  vi.mocked(invoke).mockResolvedValue({ keys: clip.dimmer_envelope, shape: envelope });
  app = createApp(ClipEnvelope, { clip, band, width: 100 });
  app.mount(document.body.appendChild(document.createElement("div")));
  strip = document.querySelector(".clip-envelope")!;
  strip.getBoundingClientRect = () => new DOMRect(10, 50, 100, 30);
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("maps Alt+dblclick just above the curve to full brightness and respects locking and split mode", async () => {
  clip.locked = true;
  pointer(strip, "dblclick", 40, 44, true);
  clip.locked = false;
  state.tool = "切分";
  pointer(strip, "dblclick", 40, 44, true);
  expect(invoke).not.toHaveBeenCalled();
  state.tool = "选择";
  // Plain double-click bubbles to open the visual parameter editor instead of adding an envelope handle
  pointer(strip, "dblclick", 40, 44, false);
  expect(invoke).not.toHaveBeenCalled();
  pointer(strip, "dblclick", 40, 44, true);
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("preview_envelope", {
    id: "clip",
    index: null,
    atMs: 1300,
    level: 1,
  });
  expect(edit).toHaveBeenCalledOnce();
});

it("preserves brightness and the pointer offset during a horizontal drag near a handle edge", async () => {
  const handle = strip.querySelector<HTMLElement>(".diamond")!;
  handle.setPointerCapture = vi.fn();
  pointer(handle, "pointerdown", 64, 72);
  pointer(handle, "pointerup", 74, 72);
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("preview_envelope", {
    id: "clip",
    index: 0,
    atMs: 1600,
    level: 0.5,
  });
  expect(edit).toHaveBeenCalledOnce();
});

async function shared(dimmer: Param) {
  clip.dimmer_envelope = [];
  clip.effect = { type: "solid", color: "#4488ff", dimmer };
  await nextTick();
}

it("adds the first shared key to a constant solid at the actual strip position", async () => {
  await shared(0.8);
  expect(strip.querySelector("polyline")).toBeNull();
  pointer(strip, "dblclick", 20, 68, true);
  await nextTick();
  expect(clip.effect).toMatchObject({
    dimmer: { source: "curve", points: [{ t: 0.1, v: 0.4, interp: "linear" }] },
  });
  expect(strip.querySelector("polyline")!.getAttribute("points")).toBe("0,60 100,60 1000,60");
  pointer(strip, "dblclick", 20, 55, true);
  expect(state.status).toContain("此位置已有关键帧");
  expect(clip.dimmer_envelope).toEqual([]);
  expect(edit).toHaveBeenCalledOnce();
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["hold", "ease_in_out"] as const)(
  "inherits %s on an Alt-double-click between keys",
  async (interp) => {
    const left = { t: 0, v: 1, interp };
    const right = { t: 1, v: 0, interp: "linear" } as const;
    await shared({ source: "curve", points: [left, right] });
    pointer(strip, "dblclick", 35, 65, true);
    await nextTick();
    expect(clip.effect).toMatchObject({
      dimmer: { source: "curve", points: [left, { t: 0.25, v: 0.5, interp }, right] },
    });
    if (interp === "hold") {
      expect(strip.querySelector("polyline")!.getAttribute("points")).toBe(
        "0,0 250,0 250,50 1000,50 1000,100",
      );
    }
    expect(edit).toHaveBeenCalledOnce();
    expect(invoke).not.toHaveBeenCalled();
  },
);

it("retains the full line on dense clips and uses the true endpoint when dragging an inset grip", async () => {
  const points = Array.from({ length: 51 }, (_, i) => ({ t: i / 50, v: 0.5 }));
  await shared({ source: "curve", points });
  const handles = strip.querySelectorAll<HTMLElement>(".diamond");
  expect(handles.length).toBeLessThan(points.length);
  expect(handles[0].style.left).toBe("0%");
  expect(handles[handles.length - 1].style.left).toBe("100%");
  expect(strip.querySelector("polyline")!.getAttribute("points")!.split(" ")).toHaveLength(51);
  const handle = handles[0];
  handle.setPointerCapture = vi.fn();
  pointer(handle, "pointerdown", 16, 65);
  pointer(handle, "pointerup", 16, 50);
  expect(clip.effect).toMatchObject({
    dimmer: { points: [{ t: 0, v: 1 }, ...points.slice(1)] },
  });
  expect(edit).toHaveBeenCalledOnce();
});

it("keeps a moving handle captured when it meets another, then discards its draft on lost capture", async () => {
  let frame!: FrameRequestCallback;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frame = fn;
    return 1;
  });
  const points = [
    { t: 0, v: 0.5 },
    { t: 0.5, v: 0.5 },
    { t: 1, v: 1 },
  ];
  await shared({ source: "curve", points });
  const handle = strip.querySelectorAll<HTMLElement>(".diamond")[1];
  handle.setPointerCapture = vi.fn();
  pointer(handle, "pointerdown", 60, 65);
  pointer(handle, "pointermove", 12, 65);
  frame(1);
  await nextTick();
  expect(handle.isConnected).toBe(true);
  expect(handle.style.left).not.toBe("50%");
  pointer(handle, "lostpointercapture", 12, 65);
  pointer(handle, "pointerup", 12, 65);
  await nextTick();
  expect(handle.style.left).toBe("50%");
  expect(clip.effect).toMatchObject({ dimmer: { points } });
  expect(edit).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("holds spans of up to 1e-9 in normalized time until the next exact knot", () => {
  const points: CurvePoint[] = [
    { t: 0, v: 0.2 },
    { t: 1e-9, v: 0.9 },
    { t: 1, v: 1 },
  ];
  expect(levelAt(points, 5e-10)).toBe(0.2);
  expect(levelAt(points, 1e-9)).toBe(0.9);
});
