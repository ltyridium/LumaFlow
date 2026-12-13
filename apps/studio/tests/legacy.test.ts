// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, nextTick, type App } from "vue";
import { destination, invoke } from "../src/api/studio";
import { state } from "../src/stores/studio";
import LegacyDialog from "../src/components/LegacyDialog.vue";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/api/studio", () => ({ invoke: vi.fn(), destination: vi.fn() }));
vi.mock("../src/stores/preferences", () => ({ tr: (zh: string) => zh }));
vi.mock("../src/stores/studio", () => ({
  line: { value: { duration: 286023.175 } },
  state: {
    status: "",
    path: "demo.luma",
    p: {
      name: "Demo",
      fixtures: [
        { id: "left", name: "左" },
        { id: "right", name: "右" },
      ],
      groups: [{ id: "all", name: "全场", fixture_ids: ["left", "right"] }],
    },
  },
}));

let app: App;
const close = vi.fn();
const sources = ["left", ...Array(9).fill(null)];
const channels = () =>
  document.querySelectorAll<HTMLSelectElement>(".slots select");
const submit = () =>
  document.querySelector<HTMLButtonElement>(".legacy-dialog button.active")!;
const coverage = () => document.querySelector(".coverage")?.textContent;
const rate = () =>
  document.querySelector<HTMLInputElement>(".legacy-dialog input")!;
async function mountDialog() {
  app = createApp(LegacyDialog, { onClose: close });
  app.mount(document.body.appendChild(document.createElement("div")));
  await vi.waitFor(() => expect(channels()).toHaveLength(10));
}
beforeEach(async () => {
  vi.resetAllMocks();
  localStorage.clear();
  state.path = "demo.luma";
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "csv_mapping") {
      const selection = args.sources ?? sources.slice();
      return {
        sources: selection,
        uncovered: selection.includes("group:all") ? [] : ["right"],
      };
    }
    if (cmd === "export_csv") return 101;
  });
  await mountDialog();
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
});

it("starts with the Rust mapping, updates coverage and exports the selected sources", async () => {
  expect(channels()[0].value).toBe("left");
  expect(coverage()).toContain("右");
  channels()[9].value = "group:all";
  channels()[9].dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(coverage()).toContain("已覆盖全部灯具"));
  const rate = document.querySelector<HTMLInputElement>(
    ".legacy-dialog input",
  )!;
  rate.value = "0";
  rate.dispatchEvent(new Event("input"));
  await nextTick();
  expect(submit().disabled).toBe(true);
  rate.value = "25";
  rate.dispatchEvent(new Event("input"));
  await nextTick();
  vi.mocked(destination).mockResolvedValue("demo.csv");
  submit().click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("export_csv", {
    path: "demo.csv",
    hz: 25,
    sources: ["left", ...Array(8).fill(null), "group:all"],
  });
  expect(state.status).toContain("101");
  expect(state.status).toContain("25 Hz");
  expect(state.status).toContain("demo.csv");
});

it("remembers only successful rates per project and estimates the final partial frame", async () => {
  expect(rate().value).toBe("20");
  rate().value = "50";
  rate().dispatchEvent(new Event("input"));
  await nextTick();
  expect(document.querySelector(".rate-note")!.textContent).toContain(
    (14303).toLocaleString(),
  );
  vi.mocked(destination).mockResolvedValue("test.csv");
  submit().click();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  app.unmount();
  await mountDialog();
  expect(rate().value).toBe("50");
  expect(document.querySelector(".rate-note")!.textContent).toContain(
    "本工程上次导出 50 Hz",
  );
  const reset = Array.from(document.querySelectorAll("button")).find((el) =>
    el.textContent?.includes("恢复 20 Hz"),
  )!;
  reset.click();
  await nextTick();
  expect(rate().value).toBe("20");
  vi.mocked(invoke).mockRejectedValueOnce(new Error("write failed"));
  submit().click();
  await vi.waitFor(() => expect(coverage()).toContain("write failed"));
  app.unmount();
  await mountDialog();
  expect(rate().value).toBe("50");
  app.unmount();
  state.path = "elsewhere/demo.luma";
  await mountDialog();
  expect(rate().value).toBe("20");
});

it("leaves the mapping open if saving is cancelled", async () => {
  vi.mocked(destination).mockResolvedValue(null);
  submit().click();
  await vi.waitFor(() =>
    expect(destination).toHaveBeenCalledWith("Demo.csv", "csv"),
  );
  expect(close).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(1);
});
