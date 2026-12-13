use std::collections::BTreeMap;
use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::model::{
    ChaseDirection, Clip, Effect, Interpolation, Keyframe, Project, Rgb, SongRegion, TimeRange,
};
use crate::music::clip_media_range;
use crate::param::{
    eval_curve, eval_gradient, hsv_to_rgb, rgb_to_hex, simplify_curve, ClipParamValues, ColorHsv,
    ColorParam, CurvePoint, EvalCtx, Expr, Func, Param, ParamPreview,
};
use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupOverride {
    pub target: String,
    pub color: Rgb,
    #[serde(default = "default_one")]
    pub dimmer: f32,
    #[serde(default = "default_one")]
    pub alpha: f32,
}

fn default_one() -> f32 {
    1.0
}

/// Real-time live console state layered on top of a `.luma` project without mutating disk files.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveState {
    #[serde(default = "default_one")]
    pub master_dimmer: f32,
    #[serde(default)]
    pub blackout: bool,
    /// Real-time parameter/effect overrides keyed by clip ID.
    #[serde(default)]
    pub clip_overrides: BTreeMap<String, Effect>,
    /// Temporary manual color overlays applied after timeline tracks.
    #[serde(default)]
    pub group_overrides: Vec<GroupOverride>,
}

impl Default for LiveState {
    fn default() -> Self {
        Self {
            master_dimmer: 1.0,
            blackout: false,
            clip_overrides: BTreeMap::new(),
            group_overrides: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Frame {
    pub time_ms: u64,
    pub fixtures: BTreeMap<String, Rgb>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub legacy_functions: BTreeMap<String, u8>,
    /// Present only for native LegacyBlink fixtures. False means lit, true means dark.
    /// Raw legacy commands retain their original behavior and never set this map.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub legacy_blink_dark: BTreeMap<String, bool>,
}

impl Frame {
    /// Color for a display or an output which cannot transmit a blink function.
    pub fn display_rgb(&self, id: &str) -> Option<Rgb> {
        let rgb = *self.fixtures.get(id)?;
        Some(if self.legacy_blink_dark.get(id) == Some(&true) {
            Rgb::BLACK
        } else {
            rgb
        })
    }
}

fn blink_dark(time_ms: f64, source_ms: f64, mode: u8) -> Result<bool, CoreError> {
    let half_ms = crate::model::legacy_blink_half_ms(mode).ok_or_else(|| {
        CoreError::InvalidArgument("legacy_blink mode must be 1, 2 or 3".into())
    })?;
    // Subtracting fractional timestamps can round an exact edge into the
    // preceding interval. Decide the side of the nearest edge in media time.
    let n = ((time_ms - source_ms) / half_ms).round();
    let edge = source_ms + n * half_ms;
    let interval = if time_ms < edge { n - 1.0 } else { n };
    Ok(interval.rem_euclid(2.0) == 1.0)
}

#[derive(Debug, Clone, Copy)]
struct FixtureState {
    color: [f32; 3],
    dimmer: f32,
    function: u8,
    blink_dark: Option<bool>,
}

impl FixtureState {
    fn from_legacy([function, r, g, b]: [u8; 4]) -> Self {
        Self {
            color: [r, g, b].map(|v| f32::from(v) / 15.0),
            dimmer: 1.0,
            function,
            blink_dark: None,
        }
    }

    fn paint(&mut self, color: [f32; 3], alpha: f32) {
        if alpha > 0.0 {
            self.color = lerp_rgb(self.color, color, alpha);
            self.function = 0;
            self.blink_dark = None;
        }
    }
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn lerp_rgb(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        lerp(a[0], b[0], t),
        lerp(a[1], b[1], t),
        lerp(a[2], b[2], t),
    ]
}

pub fn eval_envelope(keyframes: &[Keyframe], local_time: f64) -> f32 {
    if keyframes.is_empty() {
        return 1.0;
    }
    if local_time <= keyframes[0].time {
        return keyframes[0].value.clamp(0.0, 1.0);
    }
    let last = &keyframes[keyframes.len() - 1];
    if local_time >= last.time {
        return last.value.clamp(0.0, 1.0);
    }
    for pair in keyframes.windows(2) {
        let (k0, k1) = (&pair[0], &pair[1]);
        if local_time >= k0.time && local_time < k1.time {
            let span = k1.time - k0.time;
            if span <= 1e-9 || k0.interpolation == Interpolation::Hold {
                return k0.value.clamp(0.0, 1.0);
            }
            let mut u = ((local_time - k0.time) / span).clamp(0.0, 1.0);
            if k0.interpolation == Interpolation::EaseInOut {
                u = 0.5 - 0.5 * (PI * u).cos();
            }
            return lerp(k0.value, k1.value, u as f32).clamp(0.0, 1.0);
        }
    }
    last.value.clamp(0.0, 1.0)
}

fn clip_fade_alpha(time_ms: f64, start_ms: f64, end_ms: f64, clip: &Clip) -> f32 {
    let mut alpha = 1.0_f64;
    if clip.fade_in_ms > 0.0 {
        let u = ((time_ms - start_ms) / clip.fade_in_ms).clamp(0.0, 1.0);
        alpha = if clip.fade_in_curve.is_empty() {
            u
        } else {
            eval_curve(&clip.fade_in_curve, u).clamp(0.0, 1.0)
        };
    }
    if clip.fade_out_ms > 0.0 {
        alpha = alpha.min(((end_ms - time_ms) / clip.fade_out_ms).clamp(0.0, 1.0));
    }
    alpha as f32
}

fn clip_time_info<'a>(
    project: &'a Project,
    clip: &Clip,
    start_ms: f64,
    end_ms: f64,
    time_ms: f64,
) -> Result<(f64, f64, f64, f64, Option<&'a SongRegion>, EvalCtx), CoreError> {
    // Positioning a clip in milliseconds must not replace the song ruler
    // with a 120 BPM clock. Source time remains separate for t and envelopes.
    let grid = project
        .songs
        .iter()
        .find(|s| time_ms >= s.start_ms && time_ms < s.end_ms);
    let song_beat = grid.map(|s| s.displayed_beat(time_ms));
    let (effect_beat, source_ms, env_coord, song) = match &clip.range {
        TimeRange::Music {
            song_id,
            start_qbeat,
            ..
        } => {
            let song = project
                .song(song_id)
                .ok_or_else(|| CoreError::UnknownReference {
                    kind: "song",
                    id: song_id.clone(),
                })?;
            let cur_qb = song.media_ms_to_qbeat(time_ms);
            let lqb = (cur_qb - start_qbeat) + clip.source_offset;
            let source_ms = if clip.source_offset == 0.0 {
                start_ms
            } else {
                song.qbeat_to_media_ms(start_qbeat - clip.source_offset)
            };
            (
                lqb / song.meter.qbeats_per_beat(),
                source_ms,
                lqb,
                Some(song),
            )
        }
        TimeRange::Media { start_ms: s, .. } => {
            let lms = (time_ms - s) + clip.source_offset;
            (
                song_beat.unwrap_or(lms / 500.0),
                s - clip.source_offset,
                lms,
                grid,
            )
        }
    };
    let local_ms = time_ms - source_ms;
    let span = (end_ms - start_ms).max(1e-6);
    let u = ((time_ms - start_ms) / span).clamp(0.0, 1.0);
    let beat = song_beat.unwrap_or(local_ms / 500.);
    let bar = beat / grid.map_or(4., |s| f64::from(s.meter.numerator.max(1)));
    let energy = project.media.as_ref().and_then(|m| m.energy.as_deref());
    let ctx = EvalCtx::from_energy(u, local_ms / 1000.0, beat, bar, time_ms, energy);
    Ok((effect_beat, source_ms, env_coord, local_ms, song, ctx))
}

fn integrate_beat_cycles(
    project: &Project,
    clip: &Clip,
    start_ms: f64,
    end_ms: f64,
    source_ms: f64,
    time_ms: f64,
    effect_beat: f64,
    period: &Param,
) -> Result<f64, CoreError> {
    if let Some(p) = period.as_const() {
        return Ok(effect_beat / p.max(1e-6));
    }
    let prepared = period.prepare()?;
    let span_ms = time_ms - source_ms;
    let steps = ((span_ms.abs() / 12.0).ceil() as usize).clamp(8, 1200);
    let dt = span_ms / steps as f64;
    let (mut prev_beat, _, _, _, _, prev_ctx) =
        clip_time_info(project, clip, start_ms, end_ms, source_ms)?;
    let mut prev_rate = 1.0 / period.eval_prepared(prepared.as_ref(), &prev_ctx).max(0.05);
    // A constant-valued expression must start at the same phase as a number.
    let mut cycles = prev_beat * prev_rate;
    for i in 1..=steps {
        let cur_ms = if i == steps {
            time_ms
        } else {
            source_ms + dt * i as f64
        };
        let (cur_beat, _, _, _, _, cur_ctx) =
            clip_time_info(project, clip, start_ms, end_ms, cur_ms)?;
        let cur_rate = 1.0 / period.eval_prepared(prepared.as_ref(), &cur_ctx).max(0.05);
        cycles += 0.5 * (prev_rate + cur_rate) * (cur_beat - prev_beat);
        prev_beat = cur_beat;
        prev_rate = cur_rate;
    }
    Ok(cycles)
}

fn integrate_hz_cycles(
    project: &Project,
    clip: &Clip,
    start_ms: f64,
    end_ms: f64,
    source_ms: f64,
    time_ms: f64,
    local_ms: f64,
    rate_hz: &Param,
) -> Result<f64, CoreError> {
    if let Some(r) = rate_hz.as_const() {
        return Ok((local_ms / 1000.0) * r.max(1e-6));
    }
    let prepared = rate_hz.prepare()?;
    let span_ms = time_ms - source_ms;
    if span_ms.abs() < 1e-9 {
        return Ok(0.0);
    }
    let steps = ((span_ms.abs() / 12.0).ceil() as usize).clamp(8, 1200);
    let dt = span_ms / steps as f64;
    let mut cycles = 0.0;
    let (_, _, _, _, _, prev_ctx) = clip_time_info(project, clip, start_ms, end_ms, source_ms)?;
    let mut prev_rate = rate_hz.eval_prepared(prepared.as_ref(), &prev_ctx).max(0.05);
    for i in 1..=steps {
        let cur_ms = source_ms + dt * i as f64;
        let (_, _, _, _, _, cur_ctx) = clip_time_info(project, clip, start_ms, end_ms, cur_ms)?;
        let cur_rate = rate_hz.eval_prepared(prepared.as_ref(), &cur_ctx).max(0.05);
        cycles += 0.5 * (prev_rate + cur_rate) * (dt / 1000.0);
        prev_rate = cur_rate;
    }
    Ok(cycles)
}

/// Pure deterministic frame evaluation at `time_ms` with optional live console overrides.
pub fn evaluate(project: &Project, time_ms: f64, live: &LiveState) -> Result<Frame, CoreError> {
    let legacy = project
        .tracks
        .iter()
        .rev()
        .filter(|t| !t.muted)
        .find_map(|track| crate::legacy::frame_at(track.legacy.as_ref()?, time_ms));
    let mut states: BTreeMap<String, FixtureState> = project
        .fixtures
        .iter()
        .map(|f| {
            let channel = legacy.and_then(|frame| frame.channels.get(f.legacy_channel? as usize));
            (
                f.id.clone(),
                FixtureState::from_legacy(channel.copied().unwrap_or_default()),
            )
        })
        .collect();

    for track in &project.tracks {
        if track.muted {
            continue;
        }
        for clip in &track.clips {
            let (start_ms, end_ms) = clip_media_range(project, clip)?;
            if time_ms < start_ms || time_ms >= end_ms {
                continue;
            }

            let target_ids = project.resolve_target(&clip.target)?;
            let effect = live.clip_overrides.get(&clip.id).unwrap_or(&clip.effect);
            let fade = clip_fade_alpha(time_ms, start_ms, end_ms, clip);

            let (mut effect_beat, source_ms, env_coord, mut local_ms, song, ctx) =
                clip_time_info(project, clip, start_ms, end_ms, time_ms)?;

            // Do not integrate a discontinuous jump between two song clocks.
            let beat_start = match (&clip.range, song) {
                (TimeRange::Media { .. }, Some(s)) => source_ms.max(s.start_ms),
                (TimeRange::Media { .. }, None) => project
                    .songs
                    .iter()
                    .filter(|s| s.end_ms <= time_ms)
                    .fold(source_ms, |start, s| start.max(s.end_ms)),
                _ => source_ms,
            };
            let mut env = eval_envelope(&clip.dimmer_envelope, env_coord);
            let mut fm_beat_offset = 0.0;
            let mut fm_ms_offset = 0.0;
            if let Some(m) = clip.modulation {
                let energy = project
                    .media
                    .as_ref()
                    .and_then(|media| media.energy.as_ref())
                    .ok_or_else(|| CoreError::InvalidArgument("片段调制需要提取音频能量".into()))?;
                env *= 1. - m.am * (1. - energy.level(time_ms, m.use_adsr));
                if m.fm != 0.
                    && !matches!(effect, Effect::Solid { .. } | Effect::LegacyBlink { .. })
                {
                    if matches!(effect, Effect::Strobe { .. }) {
                        fm_ms_offset = m.fm * energy.integral_ms(source_ms, time_ms, m.use_adsr);
                        local_ms += fm_ms_offset;
                    } else {
                        let beats = match song {
                            Some(song) => {
                                energy.integral_beats(song, beat_start, time_ms, m.use_adsr)
                                    / song.meter.qbeats_per_beat()
                            }
                            None => energy.integral_ms(beat_start, time_ms, m.use_adsr) / 500.,
                        };
                        fm_beat_offset = m.fm * beats;
                        effect_beat += fm_beat_offset;
                    }
                }
            }

            match effect {
                Effect::Solid { color, dimmer } => {
                    let rgb = color.eval_rgb(project, &ctx)?;
                    let dim_v = (dimmer.eval(&ctx)? as f32).clamp(0.0, 1.0);
                    let dim = (dim_v * env).clamp(0.0, 1.0);
                    for fid in &target_ids {
                        if let Some(st) = states.get_mut(fid) {
                            st.paint(rgb, fade);
                            st.dimmer = lerp(st.dimmer, dim, fade);
                        }
                    }
                }
                Effect::Breathe {
                    color,
                    min_dimmer,
                    max_dimmer,
                    period_beats,
                    phase,
                } => {
                    let rgb = color.eval_rgb(project, &ctx)?;
                    let min_d = (min_dimmer.eval(&ctx)? as f32).clamp(0.0, 1.0);
                    let max_d = (max_dimmer.eval(&ctx)? as f32).clamp(0.0, 1.0);
                    let phase_v = phase.eval(&ctx)?;
                    let base_cycles = integrate_beat_cycles(
                        project,
                        clip,
                        start_ms,
                        end_ms,
                        beat_start,
                        time_ms,
                        effect_beat,
                        period_beats,
                    )?;
                    let fm_cycles = if period_beats.is_dynamic() && fm_beat_offset != 0.0 {
                        fm_beat_offset / period_beats.eval(&ctx)?.max(0.05)
                    } else {
                        0.0
                    };
                    let cycle = (base_cycles + fm_cycles + phase_v).rem_euclid(1.0);
                    let wave = 0.5 - 0.5 * (2.0 * PI * cycle).cos();
                    let dim = (lerp(min_d, max_d, wave as f32) * env).clamp(0.0, 1.0);
                    for fid in &target_ids {
                        if let Some(st) = states.get_mut(fid) {
                            st.paint(rgb, fade);
                            st.dimmer = lerp(st.dimmer, dim, fade);
                        }
                    }
                }
                Effect::Alternate {
                    group_a,
                    group_b,
                    color_a,
                    color_b,
                    switch_every_beats,
                } => {
                    let a_ids = project.resolve_target(group_a)?;
                    let b_ids = if group_b.is_empty() {
                        Vec::new()
                    } else {
                        project.resolve_target(group_b)?
                    };
                    let col_a = color_a.eval_rgb(project, &ctx)?;
                    let col_b = color_b.eval_rgb(project, &ctx)?;
                    let base_cycles = integrate_beat_cycles(
                        project,
                        clip,
                        start_ms,
                        end_ms,
                        beat_start,
                        time_ms,
                        effect_beat,
                        switch_every_beats,
                    )?;
                    let fm_cycles = if switch_every_beats.is_dynamic() && fm_beat_offset != 0.0 {
                        fm_beat_offset / switch_every_beats.eval(&ctx)?.max(0.05)
                    } else {
                        0.0
                    };
                    let step = (base_cycles + fm_cycles).floor() as i64;
                    let swapped = step.rem_euclid(2) == 1;
                    let (cur_a, cur_b) = if swapped {
                        (col_b, col_a)
                    } else {
                        (col_a, col_b)
                    };

                    for fid in &target_ids {
                        let maybe_col = if a_ids.contains(fid) {
                            Some(cur_a)
                        } else if b_ids.contains(fid) {
                            Some(cur_b)
                        } else {
                            None
                        };
                        if let (Some(col), Some(st)) = (maybe_col, states.get_mut(fid)) {
                            st.paint(col, fade);
                            st.dimmer *= lerp(1.0, env, fade);
                        }
                    }
                }
                Effect::Chase {
                    color,
                    bg_color,
                    period_beats,
                    width,
                    direction,
                } => {
                    let fg = color.eval_rgb(project, &ctx)?;
                    let bg = bg_color.eval_rgb(project, &ctx)?;
                    let width_v = (width.eval(&ctx)? as f32).clamp(0.01, 1.0);
                    let base_cycles = integrate_beat_cycles(
                        project,
                        clip,
                        start_ms,
                        end_ms,
                        beat_start,
                        time_ms,
                        effect_beat,
                        period_beats,
                    )?;
                    let fm_cycles = if period_beats.is_dynamic() && fm_beat_offset != 0.0 {
                        fm_beat_offset / period_beats.eval(&ctx)?.max(0.05)
                    } else {
                        0.0
                    };
                    let cycle = (base_cycles + fm_cycles).rem_euclid(1.0);
                    let head = match direction {
                        ChaseDirection::Forward => cycle,
                        ChaseDirection::Reverse => 1.0 - cycle,
                        ChaseDirection::Bounce => {
                            if cycle < 0.5 {
                                cycle * 2.0
                            } else {
                                (1.0 - cycle) * 2.0
                            }
                        }
                    };
                    let half_w = (width_v as f64) * 0.5;
                    let count = target_ids.len().max(1);
                    for (idx, fid) in target_ids.iter().enumerate() {
                        let pos = if count == 1 {
                            0.5
                        } else {
                            idx as f64 / (count - 1) as f64
                        };
                        let raw_dist = (pos - head).abs();
                        let dist = match direction {
                            ChaseDirection::Bounce => raw_dist,
                            _ => raw_dist.min(1.0 - raw_dist),
                        };
                        let intensity = (1.0 - (dist / half_w)).clamp(0.0, 1.0) as f32;
                        let col = lerp_rgb(bg, fg, intensity);
                        if let Some(st) = states.get_mut(fid) {
                            st.paint(col, fade);
                            st.dimmer = lerp(st.dimmer, env, fade);
                        }
                    }
                }
                Effect::LegacyBlink { color, mode } => {
                    let dark = blink_dark(time_ms, source_ms, *mode)?;
                    let rgb = color.eval_rgb(project, &ctx)?;
                    if fade > 0.0 {
                        for fid in &target_ids {
                            if let Some(st) = states.get_mut(fid) {
                                st.paint(rgb, fade);
                                st.dimmer = lerp(st.dimmer, env, fade);
                                st.function = *mode;
                                st.blink_dark = Some(dark);
                            }
                        }
                    }
                }
                Effect::Strobe {
                    color,
                    rate_hz,
                    duty,
                } => {
                    let rgb = color.eval_rgb(project, &ctx)?;
                    let duty_v = duty.eval(&ctx)?.clamp(0.0, 1.0);
                    let base_cycles = integrate_hz_cycles(
                        project,
                        clip,
                        start_ms,
                        end_ms,
                        source_ms,
                        time_ms,
                        local_ms,
                        rate_hz,
                    )?;
                    let fm_cycles = if rate_hz.is_dynamic() && fm_ms_offset != 0.0 {
                        (fm_ms_offset / 1000.0) * rate_hz.eval(&ctx)?.max(0.05)
                    } else {
                        0.0
                    };
                    let cycle = (base_cycles + fm_cycles).rem_euclid(1.0);
                    let on = cycle < duty_v;
                    let dim = if on { env } else { 0.0 };
                    for fid in &target_ids {
                        if let Some(st) = states.get_mut(fid) {
                            st.paint(rgb, fade);
                            st.dimmer = lerp(st.dimmer, dim, fade);
                        }
                    }
                }
            }
        }
    }

    // Apply live manual group overlays.
    for ov in &live.group_overrides {
        let target_ids = project.resolve_target(&ov.target)?;
        let rgb = ov.color.to_f32();
        let alpha = ov.alpha.clamp(0.0, 1.0);
        let dim = ov.dimmer.clamp(0.0, 1.0);
        for fid in &target_ids {
            if let Some(st) = states.get_mut(fid) {
                st.paint(rgb, alpha);
                st.dimmer = lerp(st.dimmer, dim, alpha);
            }
        }
    }

    let master = if live.blackout {
        0.0
    } else {
        live.master_dimmer.clamp(0.0, 1.0)
    };

    let mut legacy_functions = BTreeMap::new();
    let mut legacy_blink_dark = BTreeMap::new();
    let fixtures = states
        .into_iter()
        .map(|(fid, st)| {
            if !live.blackout && st.function != 0 {
                legacy_functions.insert(fid.clone(), st.function);
                if let Some(dark) = st.blink_dark {
                    legacy_blink_dark.insert(fid.clone(), dark);
                }
            }
            let scale = st.dimmer.clamp(0.0, 1.0) * master;
            let final_rgb = Rgb::from_f32([
                st.color[0] * scale,
                st.color[1] * scale,
                st.color[2] * scale,
            ]);
            (fid, final_rgb)
        })
        .collect();

    Ok(Frame {
        time_ms: time_ms.max(0.0).round() as u64,
        fixtures,
        legacy_functions,
        legacy_blink_dark,
    })
}

pub fn quantize_rgb565(rgb: Rgb) -> u16 {
    let r5 = (rgb.r >> 3) as u16;
    let g6 = (rgb.g >> 2) as u16;
    let b5 = (rgb.b >> 3) as u16;
    (r5 << 11) | (g6 << 5) | b5
}

pub fn expand_rgb565(val: u16) -> Rgb {
    let r5 = ((val >> 11) & 0x1F) as u8;
    let g6 = ((val >> 5) & 0x3F) as u8;
    let b5 = (val & 0x1F) as u8;
    Rgb::new(
        (r5 << 3) | (r5 >> 2),
        (g6 << 2) | (g6 >> 4),
        (b5 << 3) | (b5 >> 2),
    )
}

pub fn quantize_rgb4(rgb: Rgb) -> (u8, u8, u8) {
    (
        ((rgb.r as f32 / 17.0).round() as u8).min(15),
        ((rgb.g as f32 / 17.0).round() as u8).min(15),
        ((rgb.b as f32 / 17.0).round() as u8).min(15),
    )
}

enum ParamRef<'a> {
    Num(&'a Param),
    Color(&'a ColorParam),
    HsvChannel(&'a ColorHsv, char),
}

fn effect_param_ref<'a>(effect: &'a Effect, key: &str) -> Option<ParamRef<'a>> {
    if let Some((base, sub)) = key.split_once('.') {
        let ch = match sub {
            "h" => 'h',
            "s" => 's',
            "v" => 'v',
            _ => return None,
        };
        if let Some(ParamRef::Color(ColorParam::Hsv(hsv))) = effect_param_ref(effect, base) {
            return Some(ParamRef::HsvChannel(hsv, ch));
        }
        return None;
    }
    match (effect, key) {
        (Effect::Solid { color, .. }, "color") => Some(ParamRef::Color(color)),
        (Effect::Solid { dimmer, .. }, "dimmer") => Some(ParamRef::Num(dimmer)),
        (Effect::Breathe { color, .. }, "color") => Some(ParamRef::Color(color)),
        (Effect::Breathe { min_dimmer, .. }, "min_dimmer") => Some(ParamRef::Num(min_dimmer)),
        (Effect::Breathe { max_dimmer, .. }, "max_dimmer") => Some(ParamRef::Num(max_dimmer)),
        (Effect::Breathe { period_beats, .. }, "period_beats") => Some(ParamRef::Num(period_beats)),
        (Effect::Breathe { phase, .. }, "phase") => Some(ParamRef::Num(phase)),
        (Effect::Alternate { color_a, .. }, "color_a") => Some(ParamRef::Color(color_a)),
        (Effect::Alternate { color_b, .. }, "color_b") => Some(ParamRef::Color(color_b)),
        (
            Effect::Alternate {
                switch_every_beats, ..
            },
            "switch_every_beats",
        ) => Some(ParamRef::Num(switch_every_beats)),
        (Effect::Chase { color, .. }, "color") => Some(ParamRef::Color(color)),
        (Effect::Chase { bg_color, .. }, "bg_color") => Some(ParamRef::Color(bg_color)),
        (Effect::Chase { period_beats, .. }, "period_beats") => Some(ParamRef::Num(period_beats)),
        (Effect::Chase { width, .. }, "width") => Some(ParamRef::Num(width)),
        (Effect::Strobe { color, .. }, "color") => Some(ParamRef::Color(color)),
        (Effect::LegacyBlink { color, .. }, "color") => Some(ParamRef::Color(color)),
        (Effect::Strobe { rate_hz, .. }, "rate_hz") => Some(ParamRef::Num(rate_hz)),
        (Effect::Strobe { duty, .. }, "duty") => Some(ParamRef::Num(duty)),
        _ => None,
    }
}

/// Evaluate all parameters of a single clip at `time_ms` for live UI readouts.
pub fn evaluate_clip_params(
    project: &Project,
    clip: &Clip,
    effect: &Effect,
    time_ms: f64,
) -> Result<ClipParamValues, CoreError> {
    let (start_ms, end_ms) = clip_media_range(project, clip)?;
    let in_range = time_ms >= start_ms && time_ms < end_ms;
    let clamped_ms = time_ms.clamp(start_ms, (end_ms - 1e-3).max(start_ms));
    let (_, _, _, _, _, ctx) = clip_time_info(project, clip, start_ms, end_ms, clamped_ms)?;
    let mut out = ClipParamValues {
        bass: ctx.bass,
        adsr: ctx.adsr,
        u: ctx.u,
        beat: ctx.beat,
        in_range,
        ..Default::default()
    };
    fn put_num(out: &mut ClipParamValues, ctx: &EvalCtx, k: &str, p: &Param) {
        if let Ok(v) = p.eval(ctx) {
            out.numbers.insert(k.to_string(), v);
        }
    }
    fn put_col(out: &mut ClipParamValues, project: &Project, ctx: &EvalCtx, k: &str, c: &ColorParam) {
        if let Ok(rgb) = c.eval_rgb(project, ctx) {
            out.colors.insert(k.to_string(), rgb_to_hex(rgb));
        }
        match c {
            ColorParam::Fixed(_) => {}
            ColorParam::Gradient(g) => {
                if let Ok(pos) = g.position.eval(ctx) {
                    out.numbers
                        .insert(format!("{k}.position"), pos.clamp(0.0, 1.0));
                }
            }
            ColorParam::Hsv(hsv) => {
                if let Ok(h) = hsv.h.eval(ctx) {
                    out.numbers.insert(format!("{k}.h"), h.rem_euclid(360.0));
                }
                if let Ok(s) = hsv.s.eval(ctx) {
                    out.numbers.insert(format!("{k}.s"), s.clamp(0.0, 1.0));
                }
                if let Ok(v) = hsv.v.eval(ctx) {
                    out.numbers.insert(format!("{k}.v"), v.clamp(0.0, 1.0));
                }
            }
        }
    }
    match effect {
        Effect::Solid { color, dimmer } => {
            put_col(&mut out, project, &ctx, "color", color);
            put_num(&mut out, &ctx, "dimmer", dimmer);
        }
        Effect::Breathe {
            color,
            min_dimmer,
            max_dimmer,
            period_beats,
            phase,
        } => {
            put_col(&mut out, project, &ctx, "color", color);
            put_num(&mut out, &ctx, "min_dimmer", min_dimmer);
            put_num(&mut out, &ctx, "max_dimmer", max_dimmer);
            put_num(&mut out, &ctx, "period_beats", period_beats);
            put_num(&mut out, &ctx, "phase", phase);
        }
        Effect::Alternate {
            color_a,
            color_b,
            switch_every_beats,
            ..
        } => {
            put_col(&mut out, project, &ctx, "color_a", color_a);
            put_col(&mut out, project, &ctx, "color_b", color_b);
            put_num(&mut out, &ctx, "switch_every_beats", switch_every_beats);
        }
        Effect::Chase {
            color,
            bg_color,
            period_beats,
            width,
            ..
        } => {
            put_col(&mut out, project, &ctx, "color", color);
            put_col(&mut out, project, &ctx, "bg_color", bg_color);
            put_num(&mut out, &ctx, "period_beats", period_beats);
            put_num(&mut out, &ctx, "width", width);
        }
        Effect::LegacyBlink { color, mode } => {
            put_col(&mut out, project, &ctx, "color", color);
            out.numbers.insert("mode".into(), f64::from(*mode));
        }
        Effect::Strobe {
            color,
            rate_hz,
            duty,
        } => {
            put_col(&mut out, project, &ctx, "color", color);
            put_num(&mut out, &ctx, "rate_hz", rate_hz);
            put_num(&mut out, &ctx, "duty", duty);
        }
    }
    Ok(out)
}

// Use the same displayed beats as the ruler, including pickups, compound
// meters and clips that span the end of one song and the start of another.
fn preview_grid(project: &Project, start: f64, end: f64) -> Vec<(f64, String)> {
    let mut beats = Vec::new();
    for song in &project.songs {
        let a = start.max(song.start_ms);
        let b = end.min(song.end_ms);
        if b <= a || song.tempo_nodes.is_empty() {
            continue;
        }
        let first = song.displayed_beat(a).ceil() as i64;
        let last = song.displayed_beat(b).floor() as i64;
        let meter = i64::from(song.meter.numerator.max(1));
        // Bound the number of SVG lines for unusually long clips. Keep bar
        // boundaries when thinning, even if the clip starts between beats.
        let count = last.saturating_sub(first);
        let stride = if count > 512 {
            (count / 512 / meter + 1) * meter
        } else {
            1
        };
        let first = first.saturating_add((-first.rem_euclid(stride)).rem_euclid(stride));
        for i in (first..=last).step_by(stride as usize) {
            let ms = song.qbeat_to_media_ms(i as f64 * song.meter.qbeats_per_beat());
            if ms >= song.end_ms {
                break;
            }
            let bar = i.div_euclid(meter) + 1;
            let beat = i.rem_euclid(meter) + 1;
            let label = if beat == 1 {
                bar.to_string()
            } else {
                format!("{bar}.{beat}")
            };
            beats.push((((ms - start) / (end - start)).clamp(0., 1.), label));
        }
    }
    beats.sort_by(|a, b| a.0.total_cmp(&b.0));
    beats
}

/// Refine jumps independently of the regular preview samples. The same
/// transitions drive the plotted line, the color strip and baked hold keys.
fn preview_steps(
    project: &Project,
    clip: &Clip,
    param: &ParamRef<'_>,
    prepared: Option<&Expr>,
    start: f64,
    end: f64,
) -> Result<Vec<(f64, f64, String)>, CoreError> {
    let (driver, gradient) = match param {
        ParamRef::Num(p) => (*p, None),
        ParamRef::Color(ColorParam::Gradient(g)) => (&g.position, Some(g)),
        _ => return Ok(Vec::new()),
    };
    let span = end - start;
    let sample = |u: f64| -> Result<f64, CoreError> {
        let ctx = clip_time_info(project, clip, start, end, start + span * u)?.5;
        let value = driver.eval_prepared(prepared, &ctx);
        Ok(if gradient.is_some() {
            value.clamp(0., 1.)
        } else {
            value
        })
    };
    let color = |v: f64| -> Result<String, CoreError> {
        match gradient {
            Some(g) => Ok(rgb_to_hex(eval_gradient(project, &g.stops, v)?)),
            None => Ok(String::new()),
        }
    };
    // Baking a switch must not reintroduce linear color ramps in the UI.
    if let Some(points) = driver.hold_points() {
        return points
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let t = if i == 0 { 0. } else { p.t };
                let v = if gradient.is_some() {
                    p.v.clamp(0., 1.)
                } else {
                    p.v
                };
                Ok((t, v, color(v)?))
            })
            .collect();
    }
    if !matches!(prepared, Some(Expr::Call(Func::Step, _))) {
        return Ok(Vec::new());
    }
    let mut previous = sample(0.)?;
    let mut steps = vec![(0., previous, color(previous)?)];
    let n = (span / 40.).ceil().clamp(256., 8192.) as usize;
    for i in 1..=n {
        let mut hi = i as f64 / n as f64;
        let value = sample(hi)?;
        if value == previous {
            continue;
        }
        let mut lo = (i - 1) as f64 / n as f64;
        for _ in 0..36 {
            let mid = (lo + hi) * 0.5;
            if sample(mid)? == previous {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        if hi < 1. - 1e-10 {
            steps.push((hi, value, color(value)?));
        }
        previous = value;
    }
    Ok(steps)
}

/// Sample a single parameter across a clip's visible range for the visual parameter editor.
pub fn sample_param_preview(
    project: &Project,
    clip: &Clip,
    effect: &Effect,
    param_key: &str,
    samples: usize,
) -> Result<ParamPreview, CoreError> {
    let (start_ms, end_ms) = clip_media_range(project, clip)?;
    let n = samples.clamp(16, 480);
    let span = (end_ms - start_ms).max(1e-6);
    let param_ref = effect_param_ref(effect, param_key)
        .ok_or_else(|| CoreError::InvalidArgument(format!("未知参数: {param_key}")))?;

    let mut error = None;
    let mut prep = |p: &Param| match p.prepare() {
        Ok(ast) => ast,
        Err(e) => {
            if error.is_none() {
                error = Some(e.to_string());
            }
            None
        }
    };
    let (prepared, hsv_prepared) = match param_ref {
        ParamRef::Num(p) => (prep(p), None),
        ParamRef::Color(ColorParam::Gradient(g)) => (prep(&g.position), None),
        ParamRef::Color(ColorParam::Fixed(_)) => (None, None),
        ParamRef::Color(ColorParam::Hsv(hsv)) | ParamRef::HsvChannel(hsv, _) => {
            (None, Some((prep(&hsv.h), prep(&hsv.s), prep(&hsv.v))))
        }
    };

    let mut values = Vec::with_capacity(n);
    let mut colors = Vec::new();
    let mut bass = Vec::with_capacity(n);
    let mut adsr = Vec::with_capacity(n);
    for i in 0..n {
        let frac = if n <= 1 {
            0.0
        } else {
            i as f64 / (n - 1) as f64
        };
        let ms = start_ms + span * frac;
        let (_, _, _, _, _, ctx) = clip_time_info(project, clip, start_ms, end_ms, ms)?;
        bass.push(ctx.bass);
        adsr.push(ctx.adsr);
        match param_ref {
            ParamRef::Num(p) => {
                values.push(if error.is_some() {
                    0.0
                } else {
                    p.eval_prepared(prepared.as_ref(), &ctx)
                });
            }
            ParamRef::Color(c) => {
                let pos = match c {
                    ColorParam::Fixed(_) => 0.0,
                    ColorParam::Gradient(g) => {
                        if error.is_some() {
                            0.0
                        } else {
                            g.position
                                .eval_prepared(prepared.as_ref(), &ctx)
                                .clamp(0.0, 1.0)
                        }
                    }
                    ColorParam::Hsv(hsv) => {
                        if error.is_some() {
                            0.0
                        } else {
                            let (ph, _, _) = hsv_prepared.as_ref().unwrap();
                            hsv.h.eval_prepared(ph.as_ref(), &ctx).rem_euclid(360.0)
                        }
                    }
                };
                values.push(pos);
                let rgb = match c {
                    ColorParam::Hsv(hsv) => {
                        if error.is_some() {
                            [0.0, 0.0, 0.0]
                        } else {
                            let (ph, ps, pv) = hsv_prepared.as_ref().unwrap();
                            hsv_to_rgb(
                                hsv.h.eval_prepared(ph.as_ref(), &ctx),
                                hsv.s.eval_prepared(ps.as_ref(), &ctx),
                                hsv.v.eval_prepared(pv.as_ref(), &ctx),
                            )
                        }
                    }
                    _ => c
                        .eval_rgb_prepared(project, prepared.as_ref(), &ctx)
                        .unwrap_or([0.0, 0.0, 0.0]),
                };
                colors.push(rgb_to_hex(rgb));
            }
            ParamRef::HsvChannel(hsv, ch) => {
                let (ph, ps, pv) = hsv_prepared.as_ref().unwrap();
                if error.is_some() {
                    values.push(0.0);
                    colors.push("#000000".into());
                } else {
                    let h = hsv.h.eval_prepared(ph.as_ref(), &ctx);
                    let s = hsv.s.eval_prepared(ps.as_ref(), &ctx);
                    let v = hsv.v.eval_prepared(pv.as_ref(), &ctx);
                    let val = match ch {
                        'h' => h.rem_euclid(360.0),
                        's' => s.clamp(0.0, 1.0),
                        _ => v.clamp(0.0, 1.0),
                    };
                    values.push(val);
                    colors.push(rgb_to_hex(hsv_to_rgb(h, s, v)));
                }
            }
        }
    }

    Ok(ParamPreview {
        values,
        steps: preview_steps(
            project,
            clip,
            &param_ref,
            prepared.as_ref(),
            start_ms,
            end_ms,
        )?,
        colors,
        bass,
        adsr,
        beats: preview_grid(project, start_ms, end_ms),
        start_ms,
        end_ms,
        error,
    })
}

/// Bake a dynamic parameter (`Expr` or `Audio`) into simplified `CurvePoint`s for manual editing.
pub fn bake_param_curve(
    project: &Project,
    clip: &Clip,
    effect: &Effect,
    param_key: &str,
    max_points: usize,
) -> Result<Vec<CurvePoint>, CoreError> {
    let preview = sample_param_preview(project, clip, effect, param_key, 240)?;
    if let Some(err) = preview.error {
        return Err(CoreError::InvalidArgument(err));
    }
    if !preview.steps.is_empty() && preview.steps.len() <= max_points {
        return Ok(preview
            .steps
            .into_iter()
            .map(|(t, v, _)| CurvePoint {
                t,
                v,
                interp: Interpolation::Hold,
            })
            .collect());
    }
    let n = preview.values.len().max(2);
    let samples: Vec<(f64, f64)> = preview
        .values
        .into_iter()
        .enumerate()
        .map(|(i, v)| (i as f64 / (n - 1) as f64, v))
        .collect();
    Ok(simplify_curve(&samples, 0.008, max_points.clamp(4, 64)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{SongRegion, TempoNode, TimeSignature};

    fn demo_project() -> Project {
        let mut p = Project::empty("Demo");
        p.songs.push(SongRegion {
            id: "song_a".into(),
            name: "Song A".into(),
            start_ms: 0.0,
            end_ms: 80_000.0,
            anchor_ms: 0.0,
            markers: vec![],
            meter: TimeSignature::default(),
            tempo_nodes: vec![TempoNode {
                qbeat: 0.0,
                bpm: 120.0,
            }],
        });
        p.tracks[0].clips.push(Clip {
            id: "chorus".into(),
            modulation: None,
            locked: false,
            name: "Chorus Alternate".into(),
            target: "all".into(),
            range: TimeRange::Music {
                song_id: "song_a".into(),
                start_qbeat: 128.0,
                duration_qbeats: 32.0,
            },
            source_offset: 0.0,
            fade_in_ms: 0.0,
            fade_in_curve: vec![],
            fade_out_ms: 0.0,
            dimmer_envelope: vec![],
            effect: Effect::Alternate {
                group_a: "left".into(),
                group_b: "right".into(),
                color_a: "preset:blue".into(),
                color_b: "preset:pink".into(),
                switch_every_beats: 2.0.into(),
            },
        });
        p
    }

    #[test]
    fn envelope_changes_on_hold_boundary_and_survives_trim() {
        let mut project = demo_project();
        let clip = &mut project.tracks[0].clips[0];
        clip.source_offset = 1.;
        clip.dimmer_envelope = [0., 2., 4.]
            .into_iter()
            .map(|time| Keyframe {
                time,
                value: if time == 2. { 0. } else { 1. },
                interpolation: Interpolation::Hold,
            })
            .collect();
        let at = |ms| {
            evaluate(&project, ms, &LiveState::default())
                .unwrap()
                .fixtures["left"]
        };
        assert_ne!(at(64499.), Rgb::BLACK);
        assert_eq!(at(64500.), Rgb::BLACK);
        assert_ne!(at(65500.), Rgb::BLACK);
        let keys = &mut project.tracks[0].clips[0].dimmer_envelope;
        keys[1].time = 0.;
        assert!(crate::validate::ensure_valid(&project).is_err());
    }

    #[test]
    fn alternate_switches_every_two_beats_and_live_override_works() {
        let p = demo_project();
        let f0 = evaluate(&p, 64_000.0, &LiveState::default()).unwrap();
        assert_eq!(f0.fixtures["left"], Rgb::from_hex("#66CCFF").unwrap());
        assert_eq!(f0.fixtures["right"], Rgb::from_hex("#FF66AA").unwrap());

        // +2 beats at 120 BPM = +1000 ms => colors swap
        let f1 = evaluate(&p, 65_000.0, &LiveState::default()).unwrap();
        assert_eq!(f1.fixtures["left"], Rgb::from_hex("#FF66AA").unwrap());
        assert_eq!(f1.fixtures["right"], Rgb::from_hex("#66CCFF").unwrap());

        // Real-time live override: switch every 1 beat instead of 2 beats!
        let mut live = LiveState::default();
        live.clip_overrides.insert(
            "chorus".into(),
            Effect::Alternate {
                group_a: "left".into(),
                group_b: "right".into(),
                color_a: "preset:blue".into(),
                color_b: "preset:pink".into(),
                switch_every_beats: 1.0.into(),
            },
        );
        // At +500 ms (+1 beat), it already swapped!
        let f_live = evaluate(&p, 64_500.0, &live).unwrap();
        assert_eq!(f_live.fixtures["left"], Rgb::from_hex("#FF66AA").unwrap());

        // Blackout wins over everything
        live.blackout = true;
        let f_black = evaluate(&p, 64_500.0, &live).unwrap();
        assert_eq!(f_black.fixtures["left"], Rgb::BLACK);
        assert_eq!(f_black.fixtures["right"], Rgb::BLACK);
    }
}
