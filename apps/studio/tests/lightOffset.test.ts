// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp, h, nextTick, ref, type App } from "vue";
import LightOffset from "../src/components/LightOffset.vue";
import { hardware } from "../src/stores/hardware";
import { prefs } from "../src/stores/preferences";
import { send } from "../src/stores/studio";

vi.hoisted(() => vi.stubGlobal("localStorage", jsdom.window.localStorage));
vi.mock("../src/stores/studio", () => ({ send: vi.fn() }));

const tick = ref(0);
const outsideKey = vi.fn();
let app: App;
let field: HTMLInputElement;
let slider: HTMLInputElement;
const type = (text: string) => {
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
function key(key: string, isComposing = false) {
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  hardware.offset_ms = 35;
  prefs.language = "zh-CN";
  app = createApp(() =>
    h("div", { onKeydown: outsideKey }, h(LightOffset, { "data-tick": tick.value })),
  );
  app.mount(document.body.appendChild(document.createElement("div")));
  field = document.querySelector('input[type="text"]')!;
  slider = document.querySelector('input[type="range"]')!;
  field.focus();
});
afterEach(() => {
  app.unmount();
  document.body.replaceChildren();
  localStorage.clear();
});

it("preserves an empty draft and a minus sign through repeated renders, then commits once", async () => {
  for (const text of ["", "-", "-12", "-120"]) {
    type(text);
    tick.value++;
    await nextTick();
    expect(field.value).toBe(text);
    expect(slider.value).toBe("35");
    expect(hardware.offset_ms).toBe(35);
  }
  key("Enter", true);
  expect(send).not.toHaveBeenCalled();
  key("Enter");
  field.blur();
  await nextTick();
  expect(slider.value).toBe("-120");
  expect(send).toHaveBeenCalledExactlyOnceWith("offset", { ms: -120 });
  expect(outsideKey).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem("lumaflow.studio.hardware.v1")!).offset_ms).toBe(-120);
});

it.each([" +1000 ", "−1000", "17", "0"])("accepts pasted %s on blur", async (value) => {
  type(value);
  field.blur();
  await nextTick();
  const ms = Number(value.replace("−", "-"));
  expect(field.value).toBe(String(ms));
  expect(slider.value).toBe(String(ms));
  expect(send).toHaveBeenCalledExactlyOnceWith("offset", { ms });
});

it.each(["", "-", "+", "1001", "-1001", "1.5", "1e2", "24ms"])(
  "reports invalid input %j without writing and keeps Escape inside the editor",
  async (value) => {
    type(value);
    key("Enter");
    await nextTick();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector("small")!.textContent).toContain("1000");
    expect(hardware.offset_ms).toBe(35);
    key("Escape");
    field.blur();
    await nextTick();
    expect(field.value).toBe("35");
    expect(field.getAttribute("aria-invalid")).toBe("false");
    expect(send).not.toHaveBeenCalled();
    expect(outsideKey).not.toHaveBeenCalled();
  },
);

it("lets slider and reset take over a draft without sending an intermediate value", async () => {
  type("200");
  slider.dispatchEvent(new MouseEvent("pointerdown"));
  field.blur();
  for (const value of ["-80", "30"]) {
    slider.value = value;
    slider.dispatchEvent(new Event("input"));
    await nextTick();
    expect(field.value).toBe(value);
  }
  field.focus();
  type("14");
  const reset = document.querySelector("button")!;
  reset.dispatchEvent(new MouseEvent("pointerdown"));
  field.blur();
  reset.click();
  await nextTick();
  expect(field.value).toBe("0");
  expect(slider.value).toBe("0");
  expect(vi.mocked(send).mock.calls).toEqual([
    ["offset", { ms: -80 }],
    ["offset", { ms: 30 }],
    ["offset", { ms: 0 }],
  ]);
});
