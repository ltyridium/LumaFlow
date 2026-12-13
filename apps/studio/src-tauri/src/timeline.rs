use super::{err, Result};
use lumaflow_core::{
    eval::{
        bake_param_curve, eval_envelope, evaluate, evaluate_clip_params, sample_param_preview,
        LiveState,
    },
    model::{Clip, Effect, Interpolation, Keyframe, MarkerSpan, Project, TimeRange, Track},
    music::clip_media_range,
    param::{
        simplify_curve, ClipParamValues, ColorParam, CurvePoint, ModParam, Param, ParamPreview,
    },
};
use lumaflow_runtime::Runtime;
use serde::Serialize;
use std::{
    borrow::Cow,
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::State;

#[tauri::command]
pub async fn adjacent_frame(ms: f64, forward: bool, rt: State<'_, Runtime>) -> Result<f64> {
    let Some(media) = rt.project().media.clone() else {
        return Ok((ms + if forward { 1000. / 30. } else { -1000. / 30. }).max(0.));
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut probe = std::process::Command::new(lumaflow_runtime::analysis::models::media_tool("ffprobe"));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            probe.creation_flags(0x08000000);
        }
        let at = ms / 1000.;
        let range = format!("{}%{}", (at - 1.).max(0.), at + 1.);
        let output = probe
            .args([
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-select_streams",
                "v:0",
                "-read_intervals",
                &range,
                "-show_entries",
                "frame=best_effort_timestamp_time",
                "-of",
                "csv=p=0",
            ])
            .arg(media.path)
            .output()
            .map_err(err)?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        let times = String::from_utf8_lossy(&output.stdout);
        let mut frames = times
            .lines()
            .filter_map(|line| line.split(',').next()?.parse::<f64>().ok())
            .map(|s| s * 1000.);
        let next = if forward {
            frames.find(|t| *t > ms + 0.01)
        } else {
            frames.filter(|t| *t < ms - 0.01).last()
        };
        Ok(next.unwrap_or_else(|| {
            if times.trim().is_empty() {
                (ms + if forward { 1000. / 30. } else { -1000. / 30. }).max(0.)
            } else {
                ms
            }
        }))
    })
    .await
    .map_err(err)?
}

#[derive(Serialize)]
pub struct EnvelopeShape {
    points: Vec<(f64, f32)>,
    handles: Vec<(usize, f64)>,
}

#[derive(Serialize)]
pub struct EnvelopeEdit {
    keys: Vec<Keyframe>,
    shape: EnvelopeShape,
}

fn envelope_shape(project: &Project, clip: &Clip, start: f64, end: f64) -> Result<EnvelopeShape> {
    let keys = &clip.dimmer_envelope;
    let mut samples = Vec::new();
    let mut handles = Vec::new();
    let offset = clip.source_offset;
    let (length, song) = match &clip.range {
        TimeRange::Media { duration_ms, .. } => (*duration_ms, None),
        TimeRange::Music {
            song_id,
            start_qbeat,
            duration_qbeats,
        } => {
            let song = project.song(song_id).ok_or("歌曲不存在")?;
            for node in &song.tempo_nodes {
                let local = node.qbeat - start_qbeat;
                if local > 0. && local < *duration_qbeats {
                    samples.push(offset + local)
                }
            }
            (*duration_qbeats, Some((song, *start_qbeat)))
        }
    };
    let x = |time: f64| match song {
        Some((song, first)) => {
            (song.qbeat_to_media_ms(first + time - offset) - start) / (end - start)
        }
        None => (time - offset) / length,
    };
    samples.extend([offset, offset + length]);
    for (i, key) in keys.iter().enumerate() {
        if (offset..=offset + length).contains(&key.time) {
            handles.push((i, x(key.time)));
            samples.push(key.time);
        }
        if key.interpolation == Interpolation::EaseInOut {
            if let Some(next) = keys.get(i + 1) {
                let a = key.time.max(offset);
                let b = next.time.min(offset + length);
                if b > a {
                    samples.extend((1..32).map(|k| a + (b - a) * k as f64 / 32.));
                }
            }
        }
    }
    samples.sort_by(f64::total_cmp);
    samples.dedup();
    let mut points = Vec::new();
    for t in samples {
        let pos = x(t);
        let value = eval_envelope(keys, t);
        let i = keys.partition_point(|k| k.time < t);
        if t > offset
            && i > 0
            && keys[i - 1].interpolation == Interpolation::Hold
            && keys[i - 1].value != value
        {
            points.push((pos, keys[i - 1].value));
        }
        points.push((pos, value));
    }
    Ok(EnvelopeShape { points, handles })
}

#[tauri::command]
pub fn preview_envelope(
    id: String,
    index: Option<usize>,
    at_ms: f64,
    level: f32,
    rt: State<Runtime>,
) -> Result<EnvelopeEdit> {
    let project = rt.project();
    let clip = project
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .find(|c| c.id == id)
        .ok_or("片段不存在")?;
    change_envelope(&project, clip, index, at_ms, level)
}

fn change_envelope(
    p: &Project,
    original: &Clip,
    index: Option<usize>,
    at_ms: f64,
    level: f32,
) -> Result<EnvelopeEdit> {
    if original.locked {
        return Err("片段已锁定".into());
    }
    let mut clip = original.clone();
    let (start, end) = clip_media_range(p, &clip).map_err(err)?;
    let ms = at_ms.clamp(start, end);
    let (local, length) = match &clip.range {
        TimeRange::Media { duration_ms, .. } => (ms - start, *duration_ms),
        TimeRange::Music {
            song_id,
            start_qbeat,
            duration_qbeats,
        } => (
            p.song(song_id).ok_or("歌曲不存在")?.media_ms_to_qbeat(ms) - start_qbeat,
            *duration_qbeats,
        ),
    };
    let time = clip.source_offset + local.clamp(0., length);
    let value = level.clamp(0., 1.);
    let keys = &mut clip.dimmer_envelope;
    if let Some(i) = index {
        if i >= keys.len() {
            return Err("关键帧不存在".into());
        }
        let min = if i == 0 {
            clip.source_offset
        } else {
            (keys[i - 1].time + 1e-6).max(clip.source_offset)
        };
        let end = clip.source_offset + length;
        let max = keys.get(i + 1).map_or(end, |k| end.min(k.time - 1e-6));
        if min <= max {
            keys[i].time = time.clamp(min, max)
        }
        keys[i].value = value;
    } else {
        if keys.iter().any(|k| (k.time - time).abs() < 1e-6) {
            return Err("此位置已有关键帧".into());
        }
        let i = keys.partition_point(|k| k.time < time);
        let interpolation = keys[..i]
            .last()
            .map_or(Interpolation::Linear, |k| k.interpolation);
        keys.insert(
            i,
            Keyframe {
                time,
                value,
                interpolation,
            },
        );
    }
    let shape = envelope_shape(p, &clip, start, end)?;
    Ok(EnvelopeEdit {
        keys: clip.dimmer_envelope,
        shape,
    })
}

#[derive(Serialize)]
pub struct Band {
    id: String,
    start: f64,
    end: f64,
    rows: Vec<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    color_steps: Vec<(f64, String)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    envelope: Option<EnvelopeShape>,
}
#[derive(Serialize)]
pub struct Timeline {
    pub revision: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<u32>,
    pub removed: Vec<String>,
    pub bands: Vec<Band>,
    pub ticks: Vec<(f64, String)>,
    pub markers: Vec<MarkerSpan>,
    pub duration: f64,
}

#[derive(Default)]
pub struct TimelineCache(Mutex<TimelineState>);

#[derive(Default)]
struct TimelineState {
    requested: u32,
    ready: Option<(u32, Arc<Project>)>,
}

impl TimelineCache {
    // Multiple in-flight edits may use the same confirmed base. Never publish a
    // partially rendered project, or let a slow older render displace a newer one.
    fn begin(&self, since: Option<u32>) -> (u32, Option<Arc<Project>>) {
        let mut state = self.0.lock().unwrap();
        state.requested = state.requested.wrapping_add(1);
        let previous = state
            .ready
            .as_ref()
            .filter(|(revision, _)| Some(*revision) == since)
            .map(|(_, p)| Arc::clone(p));
        (state.requested, previous)
    }

    fn finish(&self, revision: u32, project: Arc<Project>) {
        let mut state = self.0.lock().unwrap();
        if state.requested == revision {
            let previous = state.ready.replace((revision, project));
            drop(state);
            drop(previous);
        }
    }
}

fn legacy_band(track: &Track, end: f64) -> Option<Band> {
    // Keep navigation edges. Studio already has the original timestamped frames
    // and draws the visible interval directly, including short flashes.
    let start = track.legacy.as_ref()?.first()?.time_ms;
    Some(Band {
        id: format!("legacy:{}", track.id),
        envelope: None,
        color_steps: Vec::new(),
        start,
        end,
        rows: Vec::new(),
    })
}

// A legacy navigation band and a clip share the frontend's ID namespace.
// An ambiguous ID on either side requires an ordered full response.
fn index_bands(p: &Project) -> Option<HashMap<Cow<'_, str>, Option<&Clip>>> {
    let size = p.tracks.iter().map(|t| t.clips.len()).sum::<usize>();
    let mut bands = HashMap::with_capacity(size + p.tracks.len());
    for track in &p.tracks {
        for clip in &track.clips {
            if bands
                .insert(Cow::Borrowed(clip.id.as_str()), Some(clip))
                .is_some()
            {
                return None;
            }
        }
        if let Some(band) = legacy_band(track, 0.) {
            if bands.insert(Cow::Owned(band.id), None).is_some() {
                return None;
            }
        }
    }
    Some(bands)
}

#[tauri::command]
pub fn point(
    ms: f64,
    song: Option<String>,
    snap: f64,
    as_ms: Option<bool>,
    rt: State<Runtime>,
) -> Result<f64> {
    if let Some(id) = song {
        let p = rt.project();
        let s = p.song(&id).ok_or("歌曲不存在")?;
        let beat = s.snapped_qbeat(ms, snap);
        Ok(if as_ms == Some(true) {
            s.qbeat_to_media_ms(beat)
        } else {
            beat
        })
    } else {
        Ok(ms.round())
    }
}

#[tauri::command]
pub async fn timeline(
    rt: State<'_, Runtime>,
    cache: State<'_, TimelineCache>,
    since: Option<u32>,
) -> Result<Timeline> {
    let (revision, previous) = cache.begin(since);
    let p = rt.project();
    let snapshot = Arc::clone(&p);
    let result = tauri::async_runtime::spawn_blocking(move || {
        render_timeline(&snapshot, revision, since.zip(previous.as_deref()))
    })
    .await
    .map_err(err)??;
    cache.finish(revision, p);
    Ok(result)
}

fn append_grid(p: &Project, result: &mut Timeline) {
    for song in &p.songs {
        let n = i64::from(song.meter.numerator);
        if n == 0
            || song.meter.denominator == 0
            || song.tempo_nodes.is_empty()
            || song.tempo_nodes.iter().any(|node| node.bpm <= 0.)
        {
            continue;
        }
        result.markers.extend(song.marker_spans());
        let beat = song.meter.qbeats_per_beat();
        let first = (song.media_ms_to_qbeat(song.start_ms) / beat).floor() as i64;
        let end = (song.media_ms_to_qbeat(song.end_ms) / beat).ceil() as i64;
        for i in (first..end).take(100_000) {
            let time = song.qbeat_to_media_ms(i as f64 * beat);
            if time >= song.start_ms && time < song.end_ms {
                let label = format!("{}.{}", i.div_euclid(n) + 1, i.rem_euclid(n) + 1);
                result.ticks.push((time, label));
            }
        }
    }
}

// Only use the parameter's raw colors when they are also the final output.
// The uniformly sampled rows remain available for compact cards and strips.
fn color_steps(p: &Project, clip: &Clip) -> Result<Vec<(f64, String)>> {
    let Effect::Solid {
        color: ColorParam::Gradient(gradient),
        dimmer,
    } = &clip.effect
    else {
        return Ok(Vec::new());
    };
    if !(matches!(gradient.position, Param::Mod(ModParam::Expr { .. }))
        || gradient.position.hold_points().is_some())
        || dimmer.as_const() != Some(1.)
        || !clip.dimmer_envelope.is_empty()
        || clip.modulation.is_some()
        || clip.fade_in_ms != 0.
        || clip.fade_out_ms != 0.
    {
        return Ok(Vec::new());
    }
    // Step positions are independent of the regular preview sample count.
    let preview = sample_param_preview(p, clip, &clip.effect, "color", 16).map_err(err)?;
    Ok(preview
        .steps
        .into_iter()
        .map(|(u, _, rgb)| (u, rgb))
        .collect())
}

fn render_timeline(
    p: &Project,
    revision: u32,
    previous: Option<(u32, &Project)>,
) -> Result<Timeline> {
    let mut result = Timeline {
        revision,
        base: None,
        removed: vec![],
        bands: vec![],
        ticks: vec![],
        markers: vec![],
        duration: lumaflow_core::legacy::duration_ms(p),
    };
    let reusable = previous.and_then(|(base, old)| {
        if p.version != old.version
            || p.media != old.media
            || p.songs != old.songs
            || p.fixtures != old.fixtures
            || p.groups != old.groups
            || p.presets != old.presets
        {
            return None;
        }
        let before = index_bands(old)?;
        let now = index_bands(p)?;
        result.base = Some(base);
        result.removed = before
            .keys()
            .filter(|id| !now.contains_key::<str>(id.as_ref()))
            .map(|id| id.to_string())
            .collect();
        result.removed.sort_unstable();
        Some(before)
    });
    if reusable.is_none() {
        append_grid(p, &mut result);
    }

    // Each preview is isolated from its track and siblings. Clone only the
    // shared inputs, not thousands of other clips that won't be sampled.
    let mut one = Project {
        version: p.version,
        name: p.name.clone(),
        description: p.description.clone(),
        media: p.media.clone(),
        songs: p.songs.clone(),
        fixtures: p.fixtures.clone(),
        groups: p.groups.clone(),
        presets: p.presets.clone(),
        tracks: vec![Track {
            id: String::new(),
            name: String::new(),
            muted: false,
            legacy: None,
            clips: Vec::with_capacity(1),
        }],
    };
    let live = LiveState::default();
    for clip in p.tracks.iter().flat_map(|t| &t.clips) {
        if reusable
            .as_ref()
            .and_then(|bands| bands.get(clip.id.as_str()).copied().flatten())
            == Some(clip)
        {
            continue;
        }
        let (start, end) = clip_media_range(p, clip).map_err(err)?;
        result.duration = result.duration.max(end);
        let ids = p.resolve_target(&clip.target).map_err(err)?;
        let row_count = ids.len().min(6);
        let mut rows = vec![Vec::new(); row_count];
        one.tracks[0].clips.clear();
        one.tracks[0].clips.push(clip.clone());
        let count = ((end - start) / 40.).ceil().clamp(24., 512.) as usize;
        for i in 0..count {
            let frame = evaluate(
                &one,
                start + (end - start) * (i as f64 + 0.5) / count as f64,
                &live,
            )
            .map_err(err)?;
            for (j, row) in rows.iter_mut().enumerate() {
                let id = &ids[j * (ids.len() - 1) / (row_count - 1).max(1)];
                if let Some(c) = frame.display_rgb(id) {
                    row.push(c.to_hex())
                }
            }
        }
        result.bands.push(Band {
            id: clip.id.clone(),
            color_steps: if rows.is_empty() {
                Vec::new()
            } else {
                color_steps(p, clip)?
            },
            envelope: if clip.dimmer_envelope.is_empty() {
                None
            } else {
                Some(envelope_shape(p, clip, start, end)?)
            },
            start,
            end,
            rows,
        });
    }
    let end = result.duration;
    result
        .bands
        .extend(p.tracks.iter().filter_map(|t| legacy_band(t, end)));
    Ok(result)
}

#[tauri::command]
pub fn clip_params_live(
    clip_id: String,
    time_ms: f64,
    effect_override: Option<Effect>,
    rt: State<Runtime>,
) -> Result<ClipParamValues> {
    let p = rt.project();
    let clip = p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .find(|c| c.id == clip_id)
        .ok_or("片段不存在")?;
    let eff = effect_override.as_ref().unwrap_or(&clip.effect);
    evaluate_clip_params(&p, clip, eff, time_ms).map_err(err)
}

#[tauri::command]
pub fn param_preview(
    clip_id: String,
    param_key: String,
    samples: Option<usize>,
    effect_override: Option<Effect>,
    rt: State<Runtime>,
) -> Result<ParamPreview> {
    let p = rt.project();
    let clip = p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .find(|c| c.id == clip_id)
        .ok_or("片段不存在")?;
    let eff = effect_override.as_ref().unwrap_or(&clip.effect);
    sample_param_preview(&p, clip, eff, &param_key, samples.unwrap_or(160)).map_err(err)
}

#[tauri::command]
pub fn bake_param(
    clip_id: String,
    param_key: String,
    max_points: Option<usize>,
    effect_override: Option<Effect>,
    rt: State<Runtime>,
) -> Result<Vec<CurvePoint>> {
    let p = rt.project();
    let clip = p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .find(|c| c.id == clip_id)
        .ok_or("片段不存在")?;
    let eff = effect_override.as_ref().unwrap_or(&clip.effect);
    bake_param_curve(&p, clip, eff, &param_key, max_points.unwrap_or(32)).map_err(err)
}

#[tauri::command]
pub fn simplify_drawn_curve(
    samples: Vec<(f64, f64)>,
    max_points: Option<usize>,
) -> Vec<CurvePoint> {
    simplify_curve(&samples, 0.012, max_points.unwrap_or(36))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn demo() -> Project {
        serde_json::from_str(include_str!("../../../../examples/demo_multisong.luma")).unwrap()
    }

    #[test]
    fn timeline_color_steps_follow_song_beats_from_an_off_grid_media_start() {
        let mut p = Project::empty("夏虫");
        p.songs.push(
            serde_json::from_value(json!({
                "id":"part_12", "name":"夏虫", "start_ms":1655014.23, "end_ms":1909800,
                "anchor_ms":1655292.23, "tempo_nodes":[{"qbeat":0,"bpm":82}]
            }))
            .unwrap(),
        );
        let clip: Clip = serde_json::from_value(json!({
            "id":"pulse_0038", "target":"all",
            "range":{"base":"media","start_ms":1841159.638,"duration_ms":45511.309},
            "effect":{"type":"solid","color":{
                "stops":[{"at":0,"color":"#00FFFF"},{"at":1,"color":"#FF6600"}],
                "position":{"source":"expr","formula":"step(0.5, fract(beat*0.25))"}
            }}
        }))
        .unwrap();
        p.tracks[0].clips.push(clip);
        let timeline = render_timeline(&p, 1, None).unwrap();
        let band = &timeline.bands[0];
        // The clip starts 13.75 ms after beat 254, inside the orange half-cycle.
        assert_eq!(band.color_steps.len(), 32);
        assert_eq!(band.color_steps[0].0, 0.);
        for (i, (u, color)) in band.color_steps.iter().enumerate() {
            let expected = if i % 2 == 0 { "#FF6600" } else { "#00FFFF" };
            assert!(color.eq_ignore_ascii_case(expected));
            if i > 0 {
                let ms = band.start + u * (band.end - band.start);
                let beat_ms = p.songs[0].qbeat_to_media_ms((254 + 2 * i) as f64);
                assert!((ms - beat_ms).abs() < 0.001, "step {i}: {ms} vs {beat_ms}");
            }
        }

        let mut faded = p.clone();
        faded.tracks[0].clips[0].fade_out_ms = 500.;
        let delta = render_timeline(&faded, 2, Some((1, &p))).unwrap();
        assert!(json!(delta.bands[0]).get("color_steps").is_none());
        assert!(!delta.bands[0].rows[0].is_empty());
    }

    #[test]
    fn timeline_delta_matches_full_after_move_cut_paste_and_legacy_changes() {
        let mut before = demo();
        before.songs[0].markers.push(lumaflow_core::model::Marker {
            id: "m".into(),
            name: "Verse".into(),
            qbeat: 0.,
        });
        let mut csv = Project::empty("csv").tracks.remove(0);
        csv.id = "csv".into();
        csv.legacy = Some(Arc::new(vec![lumaflow_core::legacy::LegacyFrame {
            time_ms: 4321.,
            channels: [[0; 4]; 10],
        }]));
        before.tracks.push(csv);

        let mut after = before.clone();
        let clips = &mut after.tracks[0].clips;
        let mut pasted = clips.remove(0);
        pasted.id = "paste".into();
        clips[0].range = TimeRange::Media {
            start_ms: 161000.,
            duration_ms: 2000.,
        };
        let unchanged = clips.pop().unwrap();
        after.tracks[1].clips = vec![unchanged, pasted];
        let original = render_timeline(&before, 1, None).unwrap();
        let delta = render_timeline(&after, 2, Some((1, &before))).unwrap();
        let full = render_timeline(&after, 2, None).unwrap();
        assert_eq!(delta.base, Some(1));
        assert_eq!(delta.removed, ["chorus_a"]);
        assert_eq!(delta.bands.len(), 3);
        assert!(delta.bands.iter().all(|b| b.id != "intro_b"));
        assert!(delta.ticks.is_empty() && delta.markers.is_empty());
        assert_eq!(delta.duration, 163000.);
        assert_eq!(delta.duration, full.duration);
        assert_eq!(original.ticks, full.ticks);
        assert_eq!(json!(original.markers), json!(full.markers));
        let mut merged = HashMap::new();
        for band in original.bands.iter().chain(&delta.bands) {
            merged.insert(&band.id, json!(band));
        }
        for id in &delta.removed {
            merged.remove(id);
        }
        assert_eq!(merged.len(), full.bands.len());
        for band in &full.bands {
            assert_eq!(merged[&band.id], json!(band));
        }
        let mut trimmed = after.clone();
        trimmed.tracks[1].legacy = None;
        trimmed.tracks[0].clips.clear();
        let cut = render_timeline(&trimmed, 3, Some((2, &after))).unwrap();
        assert_eq!(cut.removed, ["legacy:csv", "mc_talk"]);
        assert!(cut.bands.is_empty());
        assert_eq!(cut.duration, 160000.);
    }

    #[test]
    fn timeline_falls_back_to_full_for_global_changes_or_ambiguous_ids() {
        let before = demo();
        let mut changed = before.clone();
        changed.songs[0].tempo_nodes[0].bpm = 123.;
        let mut duplicate = before.clone();
        duplicate.tracks[0].clips[0].id = "intro_b".into();
        for (old, new) in [
            (&before, &changed),
            (&before, &duplicate),
            (&duplicate, &before),
        ] {
            let full = render_timeline(new, 2, Some((1, old))).unwrap();
            assert!(json!(full).get("base").is_none());
            assert_eq!(full.bands.len(), 3);
            assert!(!full.ticks.is_empty());
        }
    }

    #[test]
    fn timeline_cache_rejects_mismatched_bases_and_late_results() {
        let cache = TimelineCache::default();
        let (first, initial) = cache.begin(None);
        assert!(initial.is_none());
        cache.finish(first, Arc::new(demo()));
        let (slow, a) = cache.begin(Some(first));
        let (fast, b) = cache.begin(Some(first));
        assert!(Arc::ptr_eq(&a.unwrap(), &b.unwrap()));
        let newest = Arc::new(Project::empty("newest"));
        cache.finish(fast, newest.clone());
        cache.finish(slow, Arc::new(demo()));
        assert!(cache.begin(Some(first)).1.is_none());
        assert!(cache.begin(None).1.is_none());
        assert!(Arc::ptr_eq(&cache.begin(Some(fast)).1.unwrap(), &newest));
    }

    #[test]
    #[ignore = "manual full-show render and JSON payload comparison"]
    fn timeline_liuguang_single_move() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/2025-liuguang-official-replay.luma");
        let before: Project = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let mut after = before.clone();
        let TimeRange::Media { start_ms, .. } = &mut after.tracks[0].clips[0].range else {
            panic!("expected a media clip");
        };
        *start_ms += 100.;
        // Measure the remaining cost of sending a whole edited project to the
        // runtime separately from rendering and serializing its timeline.
        let input = serde_json::to_vec(&after).unwrap();
        let runtime = Runtime::new(before.clone());
        let start = std::time::Instant::now();
        let decoded: Project = serde_json::from_slice(&input).unwrap();
        let decode = start.elapsed();
        let issues = lumaflow_core::validate::validate_project(&decoded);
        runtime.replace(decoded, false).unwrap();
        println!(
            "project: {} bytes, decode {decode:?}, including validation and replace {:?}, {} issues",
            input.len(),
            start.elapsed(),
            issues.len(),
        );
        for (label, previous) in [("full", None), ("delta", Some((1, &before)))] {
            let start = std::time::Instant::now();
            let line = render_timeline(&after, 2, previous).unwrap();
            let render = start.elapsed();
            let bytes = serde_json::to_vec(&line).unwrap().len();
            println!(
                "{label}: {} bands, {bytes} bytes, render {render:?}, including JSON {:?}",
                line.bands.len(),
                start.elapsed()
            );
            if previous.is_some() {
                assert_eq!(line.bands.len(), 1);
            }
        }
    }

    #[test]
    fn native_blink_band_shows_dark_half_cycles() {
        let mut p = Project::empty("test");
        let clip: Clip = serde_json::from_value(json!({
            "id":"fn3","target":"all","range":{"base":"media","start_ms":500,"duration_ms":960},
            "effect":{"type":"legacy_blink","color":"#ff0000","mode":3}
        })).unwrap();
        p.tracks.push(Track {
            id: "hardware".into(), name: "Hardware".into(), muted: false,
            legacy: None, clips: vec![clip],
        });
        let timeline = render_timeline(&p, 1, None).unwrap();
        let band = timeline.bands.iter().find(|b| b.id == "fn3").unwrap();
        let row = &band.rows[0];
        assert_eq!(row.len(), 24);
        for (index, color) in row.iter().enumerate() {
            assert_eq!(color.to_ascii_lowercase(), if index % 4 < 2 { "#ff0000" } else { "#000000" });
        }
    }

    #[test]
    fn legacy_navigation_preserves_absolute_times_without_resampling() {
        use lumaflow_core::legacy::LegacyFrame;
        let mut p = Project::empty("test");
        let frames = [4291128.346419, 4291853.262992, 11704216.667].map(|time_ms| LegacyFrame {
            time_ms,
            channels: [[3, 15, 15, 15]; 10],
        });
        p.tracks.push(Track {
            id: "csv".into(),
            name: "CSV".into(),
            muted: false,
            legacy: Some(Vec::from(frames).into()),
            clips: vec![],
        });
        let timeline = render_timeline(&p, 1, None).unwrap();
        let band = timeline
            .bands
            .iter()
            .find(|b| b.id == "legacy:csv")
            .unwrap();
        assert_eq!(band.start, 4291128.346419);
        assert_eq!(band.end, 11704216.667);
        assert!(band.rows.is_empty());
    }

    #[test]
    fn keyframes_follow_tempo_changes_and_source_offset() {
        let mut p: Project =
            serde_json::from_str(include_str!("../../../../examples/demo_multisong.luma")).unwrap();
        p.songs[0]
            .tempo_nodes
            .push(lumaflow_core::model::TempoNode {
                qbeat: 2.,
                bpm: 60.,
            });
        let mut c:Clip=serde_json::from_value(json!({
            "id":"c","target":"all","range":{"base":"music","song_id":"song_a","start_qbeat":0,"duration_qbeats":4},
            "effect":{"type":"solid","color":"#00ff00"},"source_offset":1,
            "dimmer_envelope":[{"time":1,"value":0,"interpolation":"hold"},{"time":3,"value":1,"interpolation":"ease_in_out"},{"time":5,"value":0}]
        })).unwrap();
        let shape = envelope_shape(&p, &c, 0., 3000.).unwrap();
        assert_eq!(shape.handles[1], (1, 1. / 3.));
        assert_eq!(shape.points[1], (1. / 3., 0.));
        assert_eq!(shape.points[2], (1. / 3., 1.));
        assert!(shape.points.len() > 30);
        let inserted = change_envelope(&p, &c, None, 500., 0.3).unwrap();
        assert_eq!(inserted.keys[1].interpolation, Interpolation::Hold);
        let edit = change_envelope(&p, &c, Some(1), 2000., 0.3).unwrap();
        assert_eq!(edit.keys[1].time, 4.);
        assert_eq!(edit.keys[1].value, 0.3);
        assert_eq!(edit.shape.handles[1], (1, 2. / 3.));
        c.locked = true;
        assert!(change_envelope(&p, &c, Some(0), 2000., 1.).is_err());
    }

    #[test]
    fn media_keyframe_cannot_cross_its_neighbor() {
        let p = Project::empty("test");
        let c: Clip = serde_json::from_value(json!({
            "id":"c","target":"all","range":{"base":"media","start_ms":500,"duration_ms":500},
            "effect":{"type":"solid","color":"#00ff00"},"source_offset":250,
            "dimmer_envelope":[{"time":0,"value":0},{"time":350,"value":1},{"time":560,"value":0.5}]
        }))
        .unwrap();
        let added = change_envelope(&p, &c, None, 750., 0.8).unwrap();
        assert_eq!(added.keys[2].time, 500.);
        assert_eq!(added.shape.handles[1], (2, 0.5));
        let edited = change_envelope(&p, &c, Some(1), 1200., -1.).unwrap();
        assert!(edited.keys[1].time < 560.);
        assert_eq!(edited.keys[1].value, 0.);
        assert_eq!(edited.shape.handles.len(), 2);
    }
}
