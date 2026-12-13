import { computed, nextTick, onScopeDispose, ref, watch, type Ref } from "vue";
import { state as s, fail, seek, selection, snap, send, playheadMs } from "../stores/studio";
import { selectClips } from "../stores/clips";
import { stripBoxes } from "./clipStrip";
import { prefs } from "../stores/preferences";

export const labelWidth = 122;
export const maxZoom = 1000;
export const maxPreviewStretch = 2.5;

export function drag(
  e: PointerEvent,
  move: (ev: PointerEvent) => void,
  end: (ev: PointerEvent) => void,
  cancel: () => void,
  el = e.currentTarget as HTMLElement,
) {
  const session = new AbortController();
  const { signal } = session;
  el.setPointerCapture(e.pointerId);
  el.addEventListener("pointermove", move, { signal });
  el.addEventListener(
    "pointerup",
    (ev) => {
      session.abort();
      end(ev);
    },
    { signal },
  );
  el.addEventListener(
    "lostpointercapture",
    () => {
      session.abort();
      cancel();
    },
    { signal },
  );
}
export function useTimelinePointer(scroll: Ref<HTMLElement | undefined>, duration: Ref<number>) {
  const left = ref(0),
    viewport = ref(1200);
  const scrubAt = ref<number>();
  const playhead = computed(() => scrubAt.value ?? playheadMs.value);
  const px = (ms: number) => (ms * s.zoom) / 1000;
  const fitZoom = computed(() =>
    Math.max(0.01, Math.min(maxZoom, ((viewport.value - 2) * 1000) / duration.value)),
  );
  const minZoom = fitZoom;
  // During a continuous zoom, scale the last detailed drawing between
  // redraws. The ruler, playhead and input coordinates always use s.zoom.
  const previewScale = ref<number>();
  const zooming = computed(() => previewScale.value !== undefined);
  const renderScale = computed(() => previewScale.value ?? s.zoom);
  let settleTimer = 0;
  function finishZoom() {
    clearTimeout(settleTimer);
    previewScale.value = undefined;
  }
  onScopeDispose(finishZoom);
  watch(scroll, (el, _, cleanup) => {
    if (!el) return;
    function measure() {
      // A browser rounds scrollLeft to device pixels. Feeding that rounding
      // back into the next zoom step multiplies the error on long gestures.
      const offset = el!.scrollLeft;
      if (previewScale.value == null || Math.abs(offset - left.value) > 1) left.value = offset;
      viewport.value = Math.max(1, el!.clientWidth - labelWidth);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("pointerdown", finishZoom, true);
    cleanup(() => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("pointerdown", finishZoom, true);
    });
  });
  watch(
    () => s.fit,
    () => {
      finishZoom();
      s.zoom = fitZoom.value;
      if (scroll.value) scroll.value.scrollLeft = 0;
      left.value = 0;
    },
  );
  let browsing = false;
  watch(
    () => snap.value.playing,
    () => {
      browsing = false;
    },
  );
  watch(playheadMs, (ms) => {
    const el = scroll.value;
    if (!el || scrubAt.value != null || previewScale.value != null || !snap.value.playing) return;
    const x = px(ms);
    // Don't immediately undo a manual pan during playback. Resume following
    // when the playhead enters the viewport or the transport restarts.
    if (browsing && (x < left.value || x > left.value + viewport.value)) return;
    browsing = false;
    if (x < left.value || x > left.value + viewport.value - 14) el.scrollLeft = Math.max(0, x - 50);
  });
  function position(e: MouseEvent) {
    const el = scroll.value!;
    return Math.max(
      0,
      ((e.clientX - el.getBoundingClientRect().left + el.scrollLeft - labelWidth) * 1000) / s.zoom,
    );
  }
  let pendingView = false;
  function navigateView(zoom: number, offset: number, preview = false) {
    // Invalidate the viewport once, with the new scale and offset together.
    // Only write the DOM scroll position after Vue has resized the timeline.
    zoom = Math.max(minZoom.value, Math.min(zoom, maxZoom));
    if (preview && zoom !== s.zoom) {
      const ratio = zoom / renderScale.value;
      // When zooming out, paint ahead at a smaller scale. Otherwise the next
      // wheel event immediately uncovers more than a viewport's padding.
      previewScale.value =
        ratio < 0.9
          ? Math.max(minZoom.value, zoom / 2)
          : ratio > maxPreviewStretch
            ? zoom
            : renderScale.value;
      clearTimeout(settleTimer);
      settleTimer = window.setTimeout(finishZoom, 120);
    } else if (!preview) finishZoom();
    s.zoom = zoom;
    left.value = Math.max(0, Math.min(offset, px(duration.value) - viewport.value));
    if (pendingView) return;
    pendingView = true;
    void nextTick(() => {
      pendingView = false;
      if (scroll.value) scroll.value.scrollLeft = left.value;
    });
  }
  function zoomTo(value: number, anchor: number) {
    const at =
      ((pendingView || previewScale.value != null ? left.value : scroll.value!.scrollLeft) +
        anchor) /
      s.zoom;
    const zoom = Math.max(minZoom.value, Math.min(value, maxZoom));
    navigateView(zoom, at * zoom - anchor, true);
  }
  function wheel(e: WheelEvent) {
    const el = scroll.value!;
    const mode = prefs.timelineWheel;
    const zoom = e.altKey || e.metaKey || (e.ctrlKey && mode !== "premiere");
    const unit = e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? 32 : viewport.value;
    if (zoom) {
      e.preventDefault();
      if (!e.deltaY) return;
      const anchor = Math.max(0, e.clientX - el.getBoundingClientRect().left - labelWidth);
      const steps = Math.max(-3, Math.min(3, (e.deltaY * unit) / 100));
      zoomTo(s.zoom * Math.pow(1.25, -steps), anchor);
      return;
    }
    // Intercept modified vertical scrolling so the WebView cannot map Ctrl
    // to page zoom or Shift to horizontal scrolling.
    if (e.ctrlKey || (mode === "standard" && e.shiftKey)) {
      e.preventDefault();
      el.scrollTop += (e.deltaY || e.deltaX) * (e.deltaMode === 2 ? el.clientHeight : unit);
      return;
    }
    const rawX = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const maxLeft = px(duration.value) - viewport.value;
    if (maxLeft <= 0) return;
    if (!rawX && !e.shiftKey && (mode === "vertical" || (e.target as Element).closest(".lane > b")))
      return;
    e.preventDefault();
    const origin = pendingView || zooming.value ? left.value : el.scrollLeft;
    const offset = Math.max(0, Math.min(maxLeft, origin + (rawX ? e.deltaX : e.deltaY) * unit));
    if (offset === origin) return;
    browsing = snap.value.playing;
    left.value = offset;
    if (!pendingView) el.scrollLeft = offset;
  }
  function slider(e: Event) {
    const anchor = px(playhead.value) - left.value;
    zoomTo(
      Math.exp(Number((e.target as HTMLInputElement).value)),
      anchor >= 0 && anchor < viewport.value ? anchor : viewport.value / 2,
    );
  }
  function at(e: PointerEvent) {
    return Math.min(position(e), s.p?.media?.duration_ms ?? duration.value);
  }
  const areaDraft = ref<{ in_ms: number | null; out_ms: number | null }>();
  const area = computed(() => areaDraft.value ?? snap.value.work_area);
  function rangeDrag(e: PointerEvent, edge?: "in_ms" | "out_ms") {
    if (e.button !== 0) return;
    const initial = snap.value.work_area ?? { in_ms: null, out_ms: null, enabled: false };
    const start = at(e);
    function move(ev: PointerEvent) {
      const t = at(ev);
      const bounds = edge
        ? { ...initial, [edge]: t }
        : { in_ms: Math.min(start, t), out_ms: Math.max(start, t) };
      if (bounds.out_ms === null || bounds.out_ms > (bounds.in_ms ?? 0)) areaDraft.value = bounds;
    }
    const clear = () => {
      areaDraft.value = undefined;
    };
    drag(
      e,
      move,
      async (ev) => {
        move(ev);
        if (!areaDraft.value) return;
        try {
          await send("work_area", { area: { ...areaDraft.value, enabled: initial.enabled } });
        } catch (err) {
          fail(err);
        } finally {
          clear();
        }
      },
      clear,
    );
  }
  function scrub(e: PointerEvent) {
    if (e.button !== 0) return;
    if (e.shiftKey) {
      rangeDrag(e);
      return;
    }
    let frame = 0;
    let last = at(e);
    scrubAt.value = last;
    void seek(last).catch(fail);
    function show() {
      frame = 0;
      last = scrubAt.value!;
      void seek(last).catch(fail);
    }
    function finish() {
      if (frame) cancelAnimationFrame(frame);
      scrubAt.value = undefined;
    }
    drag(
      e,
      (ev) => {
        scrubAt.value = at(ev);
        if (!frame) frame = requestAnimationFrame(show);
      },
      (ev) => {
        const end = at(ev);
        finish();
        if (last !== end) void seek(end).catch(fail);
      },
      finish,
    );
  }
  const marquee = ref<{ left: string; top: string; width: string; height: string }>();
  function boxSelect(e: PointerEvent) {
    if (e.button !== 0) return;
    const el = scroll.value!;
    const origin = el.getBoundingClientRect();
    const x = e.clientX - origin.left + el.scrollLeft;
    const y = e.clientY - origin.top + el.scrollTop;
    const keep = e.ctrlKey || e.metaKey || e.shiftKey ? selection.value.map((c) => c.id) : [];
    const dx = el.scrollLeft - origin.left;
    const dy = el.scrollTop - origin.top;
    const clips = Array.from(el.querySelectorAll<HTMLElement>("[data-clip]"), (clip) => {
      const r = clip.getBoundingClientRect();
      return {
        id: clip.dataset.clip!,
        x: r.left + dx,
        y: r.top + dy,
        w: r.width,
        h: r.height,
      };
    });
    for (const canvas of el.querySelectorAll<HTMLCanvasElement>("canvas.clip-strip")) {
      for (const item of stripBoxes(canvas))
        clips.push({ ...item, x: item.x + dx, y: item.y + dy });
    }
    // While dragging, only paint the rectangle. Committing the selection on
    // every pixel also changes the inspector and promotes a new primary card.
    function bounds(ev: PointerEvent) {
      const x2 = Math.max(labelWidth, ev.clientX - origin.left + el.scrollLeft);
      const y2 = Math.max(0, ev.clientY - origin.top + el.scrollTop);
      const w = Math.abs(x - x2),
        h = Math.abs(y - y2);
      if (w + h >= 4) return { l: Math.min(x, x2), t: Math.min(y, y2), w, h };
    }
    drag(
      e,
      (ev) => {
        const box = bounds(ev);
        marquee.value = box && {
          left: box.l + "px",
          top: box.t + "px",
          width: box.w + "px",
          height: box.h + "px",
        };
      },
      (ev) => {
        marquee.value = undefined;
        const box = bounds(ev);
        if (!box) return selectClips(keep);
        const { l, t, w, h } = box;
        const ids = new Set(keep);
        for (const c of clips)
          if (c.x < l + w && c.x + c.w > l && c.y < t + h && c.y + c.h > t) ids.add(c.id);
        selectClips([...ids]);
      },
      () => {
        marquee.value = undefined;
      },
    );
  }
  return {
    left,
    viewport,
    minZoom,
    zooming,
    renderScale,
    playhead,
    px,
    position,
    navigateView,
    wheel,
    slider,
    area,
    rangeDrag,
    scrub,
    boxSelect,
    marquee,
  };
}
