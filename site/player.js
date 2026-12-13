// Interactive single-zone concert stage lightshow & silky anti-aliased musical timeline
// Driven by Rust-sampled frames from site/cues.js (LUMAFLOW_SHOW).

(() => {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function formatClock(ms, withCentis) {
    const clamped = Math.max(0, Math.round(ms));
    const totalSec = Math.floor(clamped / 1000);
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    const base = String(min).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
    if (!withCentis) return base;
    const centis = Math.floor((clamped % 1000) / 10);
    return base + "." + String(centis).padStart(2, "0");
  }

  function hexToRgb(hex) {
    const clean = hex.startsWith("#") ? hex.slice(1) : hex;
    const n = parseInt(clean, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function luma(rgb) {
    return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  }

  function seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // Copy button for CLI snippet
  for (const btn of document.querySelectorAll("[data-copy-target]")) {
    btn.addEventListener("click", async () => {
      const el = document.getElementById(btn.getAttribute("data-copy-target"));
      if (!el || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(el.textContent.trim());
        const prev = btn.textContent;
        btn.textContent = "已复制 ✓";
        setTimeout(() => { btn.textContent = prev; }, 1600);
      } catch {
        // Ignore clipboard denial in restricted contexts.
      }
    });
  }

  if (typeof LUMAFLOW_SHOW === "undefined" || !LUMAFLOW_SHOW || !LUMAFLOW_SHOW.frames?.length) {
    return;
  }

  const show = LUMAFLOW_SHOW;
  const deck = document.querySelector(".deck");
  const titleEl = deck.querySelector(".deck-title");
  const subEl = deck.querySelector(".deck-sub");
  const clockEl = deck.querySelector(".clock");
  const concertClockEl = deck.querySelector(".clock-concert");
  const crowdTintEl = deck.querySelector(".crowd-tint");
  const crowdDimmerEl = deck.querySelector(".crowd-dimmer");
  const stageFxCanvas = deck.querySelector("canvas.stage-fx");
  const cueHexEl = deck.querySelector(".cue-hex");
  const cueModeEl = deck.querySelector(".cue-mode");
  const cueClipEl = deck.querySelector(".cue-clip");
  const cueClipSepEl = deck.querySelector(".cue-clip-sep");
  const playBtn = deck.querySelector(".play-btn");
  const sectionsEl = deck.querySelector(".sections");
  const rulerEl = deck.querySelector(".ruler");
  const ribbonCanvas = deck.querySelector("canvas.ribbon");
  const playheadEl = deck.querySelector(".playhead");
  const scrubber = deck.querySelector(".scrubber");

  const paletteHex = show.palette || ["#000000"];
  const paletteRgb = paletteHex.map(hexToRgb);
  const frames = show.frames; // [relMs, colorIdx, strobeMode]
  const clipLabels = show.clipLabels || []; // [startMs, endMs, label]
  const stepMs = show.stepMs || 50;
  const startMs = show.startMs || 0;
  const endMs = show.endMs;
  const duration = Math.max(stepMs, endMs - startMs);
  const clockOffsetMs = show.clockOffsetMs || 0;
  const bpm = show.bpm || 128;
  const sections = show.sections || [];

  const STROBE_HALF_MS = { 1: 550, 2: 160, 3: 80 };
  const STROBE_LABELS = {
    0: "常亮",
    1: "FN 1 · 慢闪",
    2: "FN 2 · 中闪",
    3: "FN 3 · 快闪",
  };

  if (show.title) titleEl.textContent = show.title;
  subEl.textContent = `${show.concert || "洛天依 2025《流光协奏》官方回放"} · 全场灯控`;

  if (show.source) {
    const exampleLink = document.querySelector(".start-example-link");
    if (exampleLink) {
      exampleLink.href = `https://github.com/ltyridium/LumaFlow/blob/main/${show.source}`;
    }
  }

  function frameRgb(frame) {
    return paletteRgb[frame[1]] || [0, 0, 0];
  }

  function frameHex(frame) {
    return paletteHex[frame[1]] || "#000000";
  }

  function frameStrobe(frame) {
    return typeof frame[2] === "number" ? frame[2] : 0;
  }

  function findFrameIndex(targetMs) {
    let lo = 0;
    let hi = frames.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid][0] <= targetMs) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  function findClipLabel(targetMs) {
    // Active clips are sorted by startMs; pick latest active span covering targetMs
    let best = "";
    for (let i = 0; i < clipLabels.length; i++) {
      const [s, e, label] = clipLabels[i];
      if (s > targetMs) break;
      if (targetMs >= s && targetMs < e) best = label;
    }
    return best;
  }

  // Build section jump pills
  const sectionButtons = sections.map((sec, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = sec.label;
    btn.dataset.section = String(idx);
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => seek(sec.ms, true));
    sectionsEl.append(btn);
    return btn;
  });

  // Subtle out-of-focus bokeh pools strictly inside the bottom ~24% real crowd foreground
  // Avoids covering the lyrics (x: 0.05..0.24) and concert emblem (x: 0.78..0.97)
  const rand = seededRandom(20251005);
  const crowdBokeh = [];
  for (let i = 0; i < 42; i++) {
    const nx = 0.03 + rand() * 0.94;
    const ny = 0.785 + rand() * 0.195;
    const nearText = (nx < 0.24 && ny > 0.83) || (nx > 0.77 && ny > 0.79);
    crowdBokeh.push({
      nx,
      ny,
      radius: (10 + rand() * 24) * (nearText ? 0.55 : 1),
      weight: (0.4 + rand() * 0.6) * (nearText ? 0.32 : 1),
      phase: rand() * Math.PI * 2,
    });
  }

  // State
  let playing = false;
  let currentMs = typeof show.defaultMs === "number" ? show.defaultMs : startMs;
  let currentFrameIdx = -1;
  let activeSectionIdx = -1;
  let currentClipLabel = "";
  let lastRaf = 0;
  let rafId = 0;
  let animTime = 0;

  let targetRgb = [255, 102, 255];
  let smoothRgb = [255, 102, 255];

  scrubber.min = String(startMs);
  scrubber.max = String(Math.max(startMs, endMs - 10));

  function updateVisualCss(rgb, strobeGain) {
    const maxCh = Math.max(rgb[0], rgb[1], rgb[2]) / 255;
    const energy = Math.min(1, Math.max(luma(rgb), maxCh * 0.82) * strobeGain);
    const r = Math.min(255, Math.round(rgb[0] * Math.min(1.12, strobeGain)));
    const g = Math.min(255, Math.round(rgb[1] * Math.min(1.12, strobeGain)));
    const b = Math.min(255, Math.round(rgb[2] * Math.min(1.12, strobeGain)));
    const liveCss = `rgb(${r}, ${g}, ${b})`;
    const glowCss = energy > 0.04 ? liveCss : "#66ccff";

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--live-color", liveCss);
    rootStyle.setProperty("--live-glow", glowCss);

    // Re-tint the bottom 24% real crowd lightsticks cleanly using max-channel chroma strength
    crowdTintEl.style.opacity = maxCh > 0.04 ? String(Math.min(0.96, 0.72 + maxCh * 0.24)) : "0";
    // Dim the crowd smoothly on blackouts (#000000) or strobe dark phases (preserving vivid blues)
    const dimOpacity = Math.max(0, Math.min(0.78, (1 - Math.pow(energy, 0.55)) * 0.78));
    crowdDimmerEl.style.opacity = dimOpacity.toFixed(3);
  }

  function drawStageFx(timeSec, strobeGain) {
    const width = stageFxCanvas.clientWidth;
    const height = stageFxCanvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const tw = Math.round(width * dpr);
    const th = Math.round(height * dpr);
    if (stageFxCanvas.width !== tw || stageFxCanvas.height !== th) {
      stageFxCanvas.width = tw;
      stageFxCanvas.height = th;
    }

    const ctx = stageFxCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const lum = Math.min(1, luma(smoothRgb) * strobeGain);
    if (lum < 0.03) return;

    const r = smoothRgb[0] | 0;
    const g = smoothRgb[1] | 0;
    const b = smoothRgb[2] | 0;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    // 1. Subtle atmospheric top-rim & side edge spill (keeps center stage & Luo Tianyi 100% crisp)
    const topHaze = ctx.createLinearGradient(0, 0, 0, height * 0.16);
    topHaze.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.10 * lum).toFixed(3)})`);
    topHaze.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = topHaze;
    ctx.fillRect(0, 0, width, height * 0.16);

    // 2. Luminous crowd-sea atmospheric wash strictly within bottom ~24% foreground
    const crowdTop = height * 0.74;
    const crowdWash = ctx.createLinearGradient(0, crowdTop, 0, height);
    crowdWash.addColorStop(0, "rgba(0,0,0,0)");
    crowdWash.addColorStop(0.28, `rgba(${r}, ${g}, ${b}, ${(0.14 * lum).toFixed(3)})`);
    crowdWash.addColorStop(0.72, `rgba(${r}, ${g}, ${b}, ${(0.22 * lum).toFixed(3)})`);
    crowdWash.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(0.16 * lum).toFixed(3)})`);
    ctx.fillStyle = crowdWash;
    ctx.fillRect(0, crowdTop, width, height - crowdTop);

    // 3. Soft depth-aware optical crowd bokeh strictly in the real lightstick foreground band
    const beatHz = bpm / 60;
    const scale = width / 1160;
    for (let i = 0; i < crowdBokeh.length; i++) {
      const p = crowdBokeh[i];
      const shimmer =
        playing && !reducedMotion
          ? 0.78 + 0.22 * Math.sin(timeSec * Math.PI * beatHz * 0.5 + p.phase)
          : 0.9;
      const rad = p.radius * Math.max(0.55, scale) * (0.85 + lum * 0.35);
      const x = p.nx * width;
      const y = p.ny * height;
      const a = Math.min(0.26, 0.16 * lum * p.weight * shimmer);
      const grad = ctx.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(${Math.min(255, r + 55)}, ${Math.min(255, g + 55)}, ${Math.min(255, b + 55)}, ${a.toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${(a * 0.45).toFixed(3)})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function currentStrobeGain() {
    const frame = frames[Math.max(0, currentFrameIdx)];
    const mode = frameStrobe(frame);
    if (!playing || reducedMotion || mode <= 0) return 1;
    const halfMs = STROBE_HALF_MS[mode] || 80;
    const phase = (currentMs % (halfMs * 2)) / (halfMs * 2);
    return phase < 0.5 ? 1.12 : 0.14;
  }

  function updateTelemetry(frame, ms) {
    const hex = frameHex(frame);
    const strobe = frameStrobe(frame);
    cueHexEl.textContent = hex;
    cueModeEl.textContent = STROBE_LABELS[strobe] || STROBE_LABELS[0];
    cueModeEl.classList.toggle("is-strobe", strobe > 0);

    const clip = findClipLabel(ms);
    if (clip !== currentClipLabel) {
      currentClipLabel = clip;
      cueClipEl.textContent = clip;
      cueClipEl.hidden = !clip;
      cueClipSepEl.hidden = !clip;
    }
  }

  function seek(ms, snapSmooth = false) {
    currentMs = Math.max(startMs, Math.min(endMs - 1, ms));
    scrubber.value = String(Math.round(currentMs));

    clockEl.textContent = formatClock(currentMs, true);
    if (clockOffsetMs > 0) {
      concertClockEl.textContent = "回放 " + formatClock(clockOffsetMs + currentMs, false);
    } else {
      concertClockEl.textContent = "";
    }
    scrubber.setAttribute("aria-valuetext", clockEl.textContent);

    const pct = ((currentMs - startMs) / duration) * 100;
    playheadEl.style.left = pct + "%";

    const idx = findFrameIndex(currentMs);
    const frame = frames[idx];
    if (idx !== currentFrameIdx) {
      currentFrameIdx = idx;
      targetRgb = frameRgb(frame);
      if (snapSmooth || reducedMotion) {
        smoothRgb = [targetRgb[0], targetRgb[1], targetRgb[2]];
      }
      updateTelemetry(frame, currentMs);
    } else {
      if (snapSmooth) {
        smoothRgb = [targetRgb[0], targetRgb[1], targetRgb[2]];
      }
      const clip = findClipLabel(currentMs);
      if (clip !== currentClipLabel) {
        currentClipLabel = clip;
        cueClipEl.textContent = clip;
        cueClipEl.hidden = !clip;
        cueClipSepEl.hidden = !clip;
      }
    }

    let secIdx = -1;
    for (let i = sections.length - 1; i >= 0; i--) {
      if (currentMs >= sections[i].ms) {
        secIdx = i;
        break;
      }
    }
    if (secIdx !== activeSectionIdx) {
      activeSectionIdx = secIdx;
      sectionButtons.forEach((btn, i) => btn.setAttribute("aria-pressed", String(i === secIdx)));
    }

    if (!playing) {
      const gain = currentStrobeGain();
      updateVisualCss(smoothRgb, gain);
      drawStageFx(animTime, gain);
    }
  }

  function stepSmooth(dtSec) {
    const dt = Math.min(0.05, Math.max(0.008, dtSec));
    const attack = 1 - Math.exp(-dt * 26);
    const decay = 1 - Math.exp(-dt * 12);
    for (let c = 0; c < 3; c++) {
      const diff = targetRgb[c] - smoothRgb[c];
      smoothRgb[c] += diff * (diff > 0 ? attack : decay);
    }
  }

  // Pixel-bin anti-aliased single-zone color flow ribbon + strobe-rhythm strip
  function drawRibbon() {
    const width = Math.floor(ribbonCanvas.clientWidth);
    if (!width) return;

    const padX = 2;
    const padTop = 5;
    const mainH = 32;
    const gapH = 5;
    const strobeH = 8;
    const padBot = 5;
    const totalH = padTop + mainH + gapH + strobeH + padBot;
    ribbonCanvas.style.height = totalH + "px";

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ribbonCanvas.width = Math.round(width * dpr);
    ribbonCanvas.height = Math.round(totalH * dpr);
    const ctx = ribbonCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = "#050812";
    ctx.fillRect(0, 0, width, totalH);

    const innerW = Math.max(1, width - padX * 2);
    const msPerPx = duration / innerW;
    const mainY = padTop;
    const strobeY = padTop + mainH + gapH;

    // Clipped rounded container for main silky color ribbon
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(padX, mainY, innerW, mainH, 6);
    ctx.clip();
    ctx.fillStyle = "#0b1120";
    ctx.fillRect(padX, mainY, innerW, mainH);

    // Precompute per-pixel time-weighted average RGB & dominant strobe mode in O(N + W)
    const strobeBins = new Uint8Array(innerW);
    let fi = 0;
    for (let px = 0; px < innerW; px++) {
      const binStart = startMs + px * msPerPx;
      const binEnd = binStart + msPerPx;

      while (fi + 1 < frames.length && frames[fi + 1][0] <= binStart) {
        fi++;
      }

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      let maxStrobe = 0;

      let j = fi;
      while (j < frames.length) {
        const fStart = frames[j][0];
        if (fStart >= binEnd) break;
        const fEnd = j + 1 < frames.length ? frames[j + 1][0] : endMs;
        const oStart = Math.max(binStart, fStart);
        const oEnd = Math.min(binEnd, fEnd);
        const w = oEnd - oStart;
        if (w > 0) {
          const rgb = frameRgb(frames[j]);
          rSum += rgb[0] * w;
          gSum += rgb[1] * w;
          bSum += rgb[2] * w;
          wSum += w;
          const st = frameStrobe(frames[j]);
          if (st > maxStrobe) maxStrobe = st;
        }
        if (fEnd >= binEnd) break;
        j++;
      }

      strobeBins[px] = maxStrobe;
      if (wSum > 0) {
        const r = Math.round(rSum / wSum);
        const g = Math.round(gSum / wSum);
        const b = Math.round(bSum / wSum);
        if (r + g + b > 6) {
          ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
          ctx.fillRect(padX + px, mainY, 1.35, mainH);
        }
      }
    }

    // Subtle DAW-style vertical gloss sheen so the ribbon feels tactile & dimensional
    const sheen = ctx.createLinearGradient(0, mainY, 0, mainY + mainH);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0.22)");
    sheen.addColorStop(0.28, "rgba(255, 255, 255, 0.04)");
    sheen.addColorStop(0.75, "rgba(0, 0, 0, 0.06)");
    sheen.addColorStop(1, "rgba(0, 0, 0, 0.28)");
    ctx.fillStyle = sheen;
    ctx.fillRect(padX, mainY, innerW, mainH);
    ctx.restore();

    // Clipped rounded strobe-rhythm strip below main ribbon
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(padX, strobeY, innerW, strobeH, 4);
    ctx.clip();
    ctx.fillStyle = "rgba(140, 175, 225, 0.08)";
    ctx.fillRect(padX, strobeY, innerW, strobeH);

    const strobeColors = ["", "#66ccff", "#ffc86b", "#ff5ed4"];
    let runStart = -1;
    let runMode = 0;
    for (let px = 0; px <= innerW; px++) {
      const m = px < innerW ? strobeBins[px] : 0;
      if (m !== runMode) {
        if (runMode > 0 && runStart >= 0) {
          ctx.fillStyle = strobeColors[runMode];
          ctx.fillRect(padX + runStart, strobeY, Math.max(1.5, px - runStart), strobeH);
        }
        runMode = m;
        runStart = m > 0 ? px : -1;
      }
    }
    ctx.restore();

    // Ruler timestamps & section markers
    rulerEl.replaceChildren();
    const xOf = t => padX + ((t - startMs) * innerW) / duration;
    const targetTicks = width < 420 ? 4 : width < 720 ? 6 : 8;
    const rawStep = duration / targetTicks;
    const niceSteps = [10000, 15000, 20000, 30000, 45000, 60000];
    const tickStep = niceSteps.find(s => s >= rawStep) || 60000;

    for (let t = startMs; t <= endMs; t += tickStep) {
      const px = xOf(t);
      if (width - px < 26 && t !== startMs) break;
      const span = document.createElement("span");
      span.style.left = px + "px";
      span.textContent = formatClock(t, false);
      rulerEl.append(span);
    }

    for (const sec of sections) {
      const px = xOf(sec.ms);
      if (px < 0 || px > width) continue;
      const pin = document.createElement("i");
      pin.className = "section-pin";
      pin.style.left = px + "px";
      pin.title = sec.label;
      rulerEl.append(pin);
    }
  }

  // Playback loop
  function tick(now) {
    if (lastRaf) {
      const dtMs = Math.min(100, now - lastRaf);
      animTime += dtMs / 1000;
      const nextMs = startMs + ((currentMs - startMs + dtMs) % duration);
      seek(nextMs, false);
      stepSmooth(dtMs / 1000);
    }
    const gain = currentStrobeGain();
    updateVisualCss(smoothRgb, gain);
    drawStageFx(animTime, gain);
    lastRaf = now;
    rafId = requestAnimationFrame(tick);
  }

  function setPlaying(on) {
    if (playing === on) return;
    playing = on;
    deck.classList.toggle("playing", on);
    playBtn.setAttribute("aria-label", on ? "暂停灯效" : "播放灯效");
    lastRaf = 0;
    if (on) {
      rafId = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(rafId);
      const gain = currentStrobeGain();
      updateVisualCss(smoothRgb, gain);
      drawStageFx(animTime, gain);
    }
  }

  playBtn.addEventListener("click", () => setPlaying(!playing));
  scrubber.addEventListener("input", () => seek(Number(scrubber.value), true));

  document.addEventListener("keydown", evt => {
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return;
    const tag = evt.target?.tagName;
    if (tag === "TEXTAREA" || (tag === "INPUT" && evt.target !== scrubber)) return;
    if (evt.code === "Space") {
      if (tag === "BUTTON" || tag === "A") return;
      evt.preventDefault();
      setPlaying(!playing);
    } else if (evt.code === "ArrowRight" && evt.target === scrubber) {
      evt.preventDefault();
      seek(currentMs + 1000, true);
    } else if (evt.code === "ArrowLeft" && evt.target === scrubber) {
      evt.preventDefault();
      seek(currentMs - 1000, true);
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) setPlaying(false);
  });

  // Initialize at defaultMs (111:15.28 "Light me up" peak)
  deck.hidden = false;
  seek(currentMs, true);
  drawRibbon();
  const initGain = currentStrobeGain();
  updateVisualCss(smoothRgb, initGain);
  drawStageFx(0, initGain);

  const ro = new ResizeObserver(() => {
    drawRibbon();
    drawStageFx(animTime, currentStrobeGain());
  });
  ro.observe(ribbonCanvas);
  ro.observe(stageFxCanvas);
})();
