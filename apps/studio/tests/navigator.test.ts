// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import TimelineNavigator from "../src/components/TimelineNavigator.vue";
import { prefs } from "../src/stores/preferences";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/components/timelinePointer", () => ({ drag: vi.fn(), maxZoom: 1000 }));

let app: App;
let resize: () => void;
const observe = vi.fn();
const disconnect = vi.fn();
const view = vi.fn();
const button = () => document.querySelector("button");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
});
afterEach(() => {
  app.unmount();
  document.body.innerHTML = "";
  prefs.language = "zh-CN";
});
function mount() {
  const scroll = document.createElement("div");
  scroll.innerHTML = '<div class="lanes"><div class="pinned"></div><div class="wave"></div></div>';
  const lanes = scroll.firstElementChild!;
  Object.defineProperty(lanes.firstElementChild!, "offsetHeight", { value: 60 });
  for (let i = 0; i < 5; i++) {
    const row = document.createElement("div");
    row.className = "lane track";
    Object.defineProperties(row, {
      offsetTop: { value: 130 + 50 * i },
      offsetHeight: { value: 50 },
    });
    lanes.append(row);
  }
  Object.defineProperties(scroll, {
    clientHeight: { value: 200, writable: true },
    scrollHeight: { value: 380 },
  });
  scroll.scrollLeft = 100;
  app = createApp(TimelineNavigator, {
    scroll,
    left: 100,
    viewport: 200,
    duration: 10000,
    scale: 50,
    playhead: 0,
    onView: view,
  });
  app.mount(document.body.appendChild(document.createElement("div")));
  return scroll;
}

it("counts partial light tracks, pages below sticky lanes and returns without changing zoom or pan", async () => {
  const scroll = mount();
  expect(button()?.textContent).toBe("↓ 下方 4 轨");
  button()!.click();
  expect(scroll.scrollTop).toBe(140);
  scroll.dispatchEvent(new Event("scroll"));
  prefs.language = "en";
  await nextTick();
  expect(button()?.textContent).toBe("↓ 1 track below");
  button()!.click();
  expect(scroll.scrollTop).toBe(180);
  scroll.dispatchEvent(new Event("scroll"));
  await nextTick();
  expect(button()?.textContent).toBe("↑ Back to top");
  button()!.click();
  expect(scroll.scrollTop).toBe(0);
  expect(scroll.scrollLeft).toBe(100);
  expect(view).not.toHaveBeenCalled();
});

it("updates as the viewport and lanes resize and excludes waveform rows", async () => {
  const scroll = mount();
  expect(observe).toHaveBeenCalledWith(scroll);
  expect(observe).toHaveBeenCalledWith(scroll.firstElementChild);
  Object.defineProperty(scroll, "clientHeight", { value: 380 });
  resize();
  await nextTick();
  expect(button()).toBeNull();
  Object.defineProperty(scroll, "clientHeight", { value: 90 });
  resize();
  await nextTick();
  expect(button()?.textContent).toBe("↓ 下方 5 轨");
  scroll.querySelectorAll(".track").forEach((row) => row.remove());
  resize();
  await nextTick();
  expect(button()).toBeNull();
});

it("skips horizontal scrolling and removes listeners and observers on unmount", () => {
  const scroll = mount();
  const query = vi.spyOn(scroll.firstElementChild!, "querySelectorAll");
  scroll.scrollLeft = 120;
  scroll.dispatchEvent(new Event("scroll"));
  expect(query).not.toHaveBeenCalled();
  scroll.scrollTop = 20;
  scroll.dispatchEvent(new Event("scroll"));
  expect(query).toHaveBeenCalledTimes(1);
  app.unmount();
  expect(disconnect).toHaveBeenCalledTimes(1);
  scroll.scrollTop = 40;
  scroll.dispatchEvent(new Event("scroll"));
  expect(query).toHaveBeenCalledTimes(1);
});
