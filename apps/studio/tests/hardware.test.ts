// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import SettingsPage from "../src/components/SettingsPage.vue";
import { dialog } from "../src/stores/preferences";
import { invoke } from "../src/api/studio";
import { hardware } from "../src/stores/hardware";
import { state, snap, openProject, poll } from "../src/stores/studio";

const { key, saved } = vi.hoisted(() => {
  vi.stubGlobal("localStorage", jsdom.window.localStorage);
  const key = "lumaflow.studio.hardware.v1";
  const saved = {
    target: "ble-state",
    udp: false,
    address: "192.168.1.10:9000",
    port: "COM5",
    baud: 115200,
    offset_ms: 35,
  };
  localStorage.setItem(key, JSON.stringify(saved));
  return { key, saved };
});
vi.mock("../src/api/studio", async (original) => ({
  ...(await original<typeof import("../src/api/studio")>()),
  invoke: vi.fn(),
}));

const restored = { ...hardware };
const initialTarget = state.output.target;
let app: App;
let ports: string[];
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".hardware-settings button")).find(
    (el) => el.textContent?.trim() === text,
  )!;
beforeEach(async () => {
  vi.clearAllMocks();
  snap.value = { ...snap.value, connected: false };
  dialog.value = null;
  Object.assign(hardware, saved);
  ports = ["COM3", "COM5"];
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    switch (cmd) {
      case "new_project":
        return {
          name: "demo",
          version: 2,
          fixtures: [],
          groups: [],
          tracks: [],
          songs: [],
          presets: [],
        };
      case "snapshot":
        return snap.value;
      case "ports":
        return ports;
      case "project_update":
        return [];
      case "timeline":
        return { bands: [], ticks: [], duration: 0 };
    }
  });
  state.output = { target: initialTarget, source: "old-fixture" };
  await openProject("new");
  dialog.value = "hardware";
  app = createApp(SettingsPage);
  app.mount(document.body.appendChild(document.createElement("div")));
  await nextTick();
});
afterEach(() => {
  app.unmount();
  dialog.value = null;
  document.body.replaceChildren();
});

it("restores local output settings without connecting or reusing a BLE source", () => {
  expect(restored).toEqual(saved);
  expect(state.output).toEqual({ target: "ble-state", source: null });
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "offset", ms: 35 } });
  expect(button("开启输出").disabled).toBe(true);
  expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === "connect")).toBe(false);
});

it("keeps the selected port on refresh and blocks a missing or unselected port", async () => {
  state.output.target = "dmx128";
  const port = document.querySelector<HTMLSelectElement>('select[aria-label="串口"]')!;
  await vi.waitFor(() => expect(button("开启输出").disabled).toBe(false));
  expect(port.value).toBe("COM5");
  ports = ["COM3"];
  document.querySelector<HTMLButtonElement>('button[title="刷新串口"]')!.click();
  await vi.waitFor(() => expect(button("开启输出").disabled).toBe(true));
  expect(port.value).toBe("COM5");
  expect(port.textContent).toContain("未检测到");
  hardware.port = "";
  await nextTick();
  expect(port.value).toBe("");
  expect(button("开启输出").disabled).toBe(true);
  port.value = "COM3";
  port.dispatchEvent(new Event("change"));
  await nextTick();
  button("开启输出").click();
  expect(invoke).toHaveBeenCalledWith("connect", { address: "COM3", baud: saved.baud });
  expect(JSON.parse(localStorage.getItem(key)!).port).toBe("COM3");
});

it("saves UDP and protocol choices locally and transmits signed offsets and reset", async () => {
  const target = document.querySelector<HTMLSelectElement>("#output-target")!;
  target.value = "dmx240";
  target.dispatchEvent(new Event("change"));
  button("UDP").click();
  await nextTick();
  const address = document.querySelector<HTMLInputElement>("#udp-address")!;
  address.value = "192.168.0.88:8000";
  address.dispatchEvent(new Event("input"));
  const slider = document.querySelector<HTMLInputElement>(
    '.hardware-settings input[type="range"]',
  )!;
  slider.value = "-120";
  slider.dispatchEvent(new Event("input"));
  await nextTick();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
    ...saved,
    target: "dmx240",
    udp: true,
    address: address.value,
    offset_ms: -120,
  });
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "offset", ms: -120 } });
  const precise = document.querySelector<HTMLInputElement>(".offset-value")!;
  precise.value = "17";
  precise.dispatchEvent(new Event("input"));
  precise.dispatchEvent(new Event("blur"));
  await nextTick();
  expect(slider.value).toBe("17");
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "offset", ms: 17 } });
  precise.value = "1001";
  precise.dispatchEvent(new Event("input"));
  precise.dispatchEvent(new Event("blur"));
  await nextTick();
  expect(precise.getAttribute("aria-invalid")).toBe("true");
  expect(hardware.offset_ms).toBe(17);
  button("归零").click();
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op: "offset", ms: 0 } });
  expect(JSON.parse(localStorage.getItem(key)!).offset_ms).toBe(0);
  expect(state.dirty).toBe(false);
});

it("preserves typed offsets during snapshots and requests wire data only on the hardware tab", async () => {
  const precise = document.querySelector<HTMLInputElement>(".offset-value")!;
  precise.focus();
  precise.value = "-";
  precise.dispatchEvent(new Event("input"));
  await poll();
  await nextTick();
  expect(invoke).toHaveBeenCalledWith("snapshot", expect.objectContaining({ wire: true }));
  expect(precise.value).toBe("-");
  precise.value = "-282";
  precise.dispatchEvent(new Event("input"));
  precise.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await vi.waitFor(() => expect(hardware.offset_ms).toBe(-282));
  dialog.value = "general";
  await nextTick();
  await poll();
  expect(invoke).toHaveBeenLastCalledWith("snapshot", expect.objectContaining({ wire: false }));
  expect(document.querySelector(".hardware-settings")).toBeNull();
});

it.each([
  ["停止发送 · 保留灯态", "disconnect"],
  ["熄灯并断开", "off"],
])("locks the endpoint while connected and preserves %s", async (label, op) => {
  snap.value = { ...snap.value, connected: true, fps: 20 };
  await nextTick();
  expect(document.querySelector<HTMLSelectElement>("#output-target")!.disabled).toBe(true);
  expect(button("UDP").disabled).toBe(true);
  expect(document.querySelector<HTMLInputElement>(".offset-value")!.disabled).toBe(false);
  button(label).click();
  expect(invoke).toHaveBeenCalledWith("control", { cmd: { op } });
});
