// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { destination, invoke, pick } from "../src/api/studio";
import { hardware, readCalibration } from "../src/stores/hardware";
import { send } from "../src/stores/studio";
import CalibrationDialog from "../src/components/CalibrationDialog.vue";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", () => ({ invoke: vi.fn(), destination: vi.fn(), pick: vi.fn() }));
vi.mock("../src/stores/studio", () => ({ state: {}, send: vi.fn() }));

const levels = [0, 32, 64, 96, 128, 160, 192, 224, 255];
const defaults = () => ({
  gamma: 1,
  gain: [1, 1, 1],
  curves: levels.slice(0, 3).map(() => [...levels]),
});
const imported = { ...defaults(), gamma: 2.2 };
let app: App;
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".actions button")).find(
    (el) => el.textContent?.trim() === text,
  )!;
beforeEach(async () => {
  vi.resetAllMocks();
  localStorage.clear();
  Object.assign(hardware, {
    target: "dmx128",
    address: "192.168.1.10:9000",
    port: "COM5",
    udp: true,
  });
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "calibration_import") return imported;
    if (cmd === "calibration_preview") {
      const profile = args.profile ?? defaults();
      const after = [...args.colors];
      if (profile.gamma === 2.2) after[0] = "#112233";
      return { profile, levels, after, channels: profile.curves };
    }
  });
  app = createApp(CalibrationDialog);
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(document.querySelectorAll(".curves input")).toHaveLength(27));
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("previews raw and corrected swatches from Rust and only applies the selected link", async () => {
  const values = document.querySelectorAll<HTMLInputElement>(".curves input");
  expect(Array.from(values).filter((el) => el.disabled)).toHaveLength(3);
  values[10].value = "20";
  values[10].dispatchEvent(new Event("change"));
  const sliders = document.querySelectorAll<HTMLInputElement>(".sliders input");
  sliders[0].value = "2.2";
  sliders[0].dispatchEvent(new Event("input"));
  sliders[2].value = "0.75";
  sliders[2].dispatchEvent(new Event("input"));
  await vi.waitFor(() =>
    expect(document.querySelector("code")?.textContent).toContain("#66CCFF → #112233"),
  );
  expect(readCalibration()).toBeNull();
  expect(send).not.toHaveBeenCalled();
  button("应用到当前链路").click();
  await nextTick();
  const profile = readCalibration()!;
  expect(profile.gain).toEqual([1, 0.75, 1]);
  expect(profile.curves[1][1]).toBe(20);
  expect(send).toHaveBeenCalledWith("calibration", { profile });
  hardware.udp = false;
  expect(readCalibration()).toBeNull();
  hardware.udp = true;
  hardware.target = "rf433";
  expect(readCalibration()).toBeNull();
  hardware.target = "dmx128";
  hardware.address = "192.168.1.11:9000";
  expect(readCalibration()).toBeNull();
});

it("imports, exports and discards a profile without changing live output", async () => {
  vi.mocked(pick).mockResolvedValue("input.json");
  vi.mocked(destination).mockResolvedValue("output.json");
  button("导入…").click();
  await vi.waitFor(() => expect(document.querySelector("code")?.textContent).toContain("#112233"));
  expect(invoke).toHaveBeenCalledWith("calibration_import", { path: "input.json" });
  button("导出…").click();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("calibration_export", {
      path: "output.json",
      profile: imported,
    }),
  );
  button("恢复默认").click();
  await vi.waitFor(() =>
    expect(document.querySelector("code")?.textContent).toContain("#66CCFF → #66CCFF"),
  );
  button("取消").click();
  expect(send).not.toHaveBeenCalled();
  expect(readCalibration()).toBeNull();
});
