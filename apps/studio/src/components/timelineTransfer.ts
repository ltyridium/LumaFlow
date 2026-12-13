import { shallowRef } from "vue";
import { state as s } from "../stores/studio";

type Source = "item" | "layer";
export const transfer = shallowRef<{
  kind: Source;
  value: string;
  at: PointerEvent;
  hit: Element | null;
  drop: boolean;
}>();

// Stay inside the editor. WebView2 may intercept a native HTML drag before the
// destination sees it. This gesture never accepts external files or clipboard data.
let cancel: (() => void) | undefined;
export function beginTransfer(e: PointerEvent, value: string, kind: Source = "item") {
  if (
    e.button !== 0 ||
    e.isPrimary === false ||
    (e.target as Element).closest("button, input, select")
  )
    return;
  cancel?.();
  const source = e.currentTarget as HTMLElement;
  const project = s.p;
  const controller = new AbortController();
  const { signal } = controller;
  function clear() {
    controller.abort();
    transfer.value = undefined;
    cancel = undefined;
  }
  cancel = clear;
  function update(at: PointerEvent, drop: boolean) {
    if (at.pointerId !== e.pointerId) return;
    if (s.p !== project || !source.isConnected || s.layout) return clear();
    if (transfer.value || Math.hypot(at.clientX - e.clientX, at.clientY - e.clientY) >= 5) {
      const hit = document.elementFromPoint
        ? document.elementFromPoint(at.clientX, at.clientY)
        : (at.target as Element);
      transfer.value = { kind, value, at, hit, drop };
    }
    if (drop) clear();
  }
  window.addEventListener("pointermove", (event) => update(event, false), { signal });
  window.addEventListener("pointerup", (event) => update(event, true), { signal });
  window.addEventListener("pointercancel", clear, { signal });
  window.addEventListener("blur", clear, { signal });
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      clear();
    },
    { signal, capture: true },
  );
}
