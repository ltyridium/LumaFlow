use crate::eval::{evaluate, quantize_rgb4, Frame, LiveState};
use crate::model::{Fixture, Project, Rgb, Track};
use crate::music::clip_media_range;
use crate::validate::ensure_valid;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{Read, Write};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LegacyFrame {
    pub time_ms: f64,
    /// Raw CSV [function, red, green, blue]. Only the wire encoder reduces function to two bits.
    pub channels: [[u8; 4]; 10],
}

pub type Sources = [Option<String>; 10];

pub fn frame_at(frames: &[LegacyFrame], ms: f64) -> Option<&LegacyFrame> {
    let end = frames.partition_point(|frame| frame.time_ms <= ms);
    frames[..end].last()
}

pub fn validate_frames(frames: &[LegacyFrame]) -> Result<(), String> {
    if frames.is_empty() {
        return Err("Legacy 轨道没有数据帧".into());
    }
    let mut prev = 0.;
    for (i, frame) in frames.iter().enumerate() {
        if !frame.time_ms.is_finite() || frame.time_ms < prev {
            return Err(format!("第 {} 帧时间须非负并按时间排序", i + 1));
        }
        prev = frame.time_ms;
        if frame
            .channels
            .iter()
            .any(|c| c[1..].iter().any(|v| *v > 15))
        {
            return Err(format!("第 {} 帧 RGB 值须为 0..15", i + 1));
        }
    }
    Ok(())
}

fn columns() -> Vec<String> {
    let mut fields = vec!["frame_time_ms".into()];
    for ch in 0..10 {
        for field in ["function", "red", "green", "blue"] {
            fields.push(format!("ch{ch}_{field}"));
        }
    }
    fields
}

fn parse_csv(input: impl Read) -> Result<Vec<LegacyFrame>, String> {
    let mut reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .flexible(true)
        .from_reader(input);
    let headers = reader.headers().map_err(|e| e.to_string())?;
    let names = columns();
    let indices: Vec<_> = names
        .iter()
        .map(|name| {
            headers
                .iter()
                .position(|h| h == name)
                .ok_or_else(|| format!("CSV 缺少列 {name}"))
        })
        .collect::<Result<_, _>>()?;
    let mut frames = Vec::new();
    for (i, row) in reader.records().enumerate() {
        let row = row.map_err(|e| e.to_string())?;
        let cell = |col: usize| row.get(indices[col]).unwrap_or("");
        let invalid = |col: usize| format!("CSV 第 {} 行 {} 无效", i + 2, names[col]);
        let time_ms = cell(0).parse::<f64>().map_err(|_| invalid(0))?;
        let mut channels = [[0; 4]; 10];
        for (j, value) in channels.iter_mut().flatten().enumerate() {
            *value = cell(j + 1).parse::<u8>().map_err(|_| invalid(j + 1))?;
        }
        frames.push(LegacyFrame { time_ms, channels });
    }
    frames.sort_by(|a, b| a.time_ms.total_cmp(&b.time_ms));
    validate_frames(&frames)?;
    Ok(frames)
}

fn unique_id(base: &str, taken: impl Fn(&str) -> bool) -> String {
    let mut id = base.to_owned();
    let mut n = 1;
    while taken(&id) {
        n += 1;
        id = format!("{base}-{n}");
    }
    id
}

pub fn import_csv(p: &mut Project, input: impl Read, name: &str) -> Result<String, String> {
    let frames = parse_csv(input)?;
    for ch in 0..10 {
        if p.fixtures.iter().any(|f| f.legacy_channel == Some(ch)) {
            continue;
        }
        let id = unique_id(&format!("legacy-{ch}"), |id| {
            p.fixtures.iter().any(|f| f.id == id) || p.group(id).is_some()
        });
        let dmx_channel = (0..240)
            .step_by(2)
            .find(|&dmx| p.fixtures.iter().all(|f| f.dmx_channel != Some(dmx)));
        if let Some(group) = p.groups.iter_mut().find(|g| g.id == "all") {
            group.fixture_ids.push(id.clone());
        }
        p.fixtures.push(Fixture {
            id,
            name: format!("Legacy CH{ch}"),
            x: (f32::from(ch) + 0.5) / 10.,
            y: 0.8,
            dmx_channel,
            legacy_channel: Some(ch),
        });
    }
    let id = unique_id("legacy", |id| p.tracks.iter().any(|t| t.id == id));
    let index = p.tracks.iter().take_while(|t| t.legacy.is_some()).count();
    p.tracks.insert(
        index,
        Track {
            id: id.clone(),
            name: name.into(),
            muted: false,
            clips: vec![],
            legacy: Some(frames.into()),
        },
    );
    Ok(id)
}

pub fn duration_ms(p: &Project) -> f64 {
    let mut end = p.media.as_ref().and_then(|m| m.duration_ms).unwrap_or(0.);
    for song in &p.songs {
        end = end.max(song.end_ms);
    }
    for track in &p.tracks {
        if let Some(last) = track.legacy.as_ref().and_then(|frames| frames.last()) {
            end = end.max(last.time_ms);
        }
        for clip in &track.clips {
            if let Ok((_, until)) = clip_media_range(p, clip) {
                end = end.max(until);
            }
        }
    }
    end
}

pub fn default_sources(p: &Project) -> Sources {
    std::array::from_fn(|ch| {
        let mut matches = p
            .fixtures
            .iter()
            .filter(|f| f.legacy_channel == Some(ch as u8));
        let only = matches.next()?;
        matches.next().is_none().then(|| only.id.clone())
    })
}

fn resolve<'a>(p: &'a Project, sources: &Sources) -> Result<Vec<Vec<&'a str>>, String> {
    sources
        .iter()
        .enumerate()
        .map(|(ch, source)| {
            let Some(id) = source else {
                return Ok(Vec::new());
            };
            if let Some(group) = id.strip_prefix("group:") {
                if let Some(g) = p.group(group).filter(|g| !g.fixture_ids.is_empty()) {
                    return Ok(g.fixture_ids.iter().map(String::as_str).collect());
                }
            } else if let Some(f) = p.fixtures.iter().find(|f| f.id == *id) {
                return Ok(vec![f.id.as_str()]);
            }
            Err(format!("CH{ch} 来源无效或为空 {id}"))
        })
        .collect()
}

pub fn uncovered(p: &Project, sources: &Sources) -> Result<Vec<String>, String> {
    let used: HashSet<_> = resolve(p, sources)?.into_iter().flatten().collect();
    Ok(p.fixtures
        .iter()
        .filter(|f| !used.contains(f.id.as_str()))
        .map(|f| f.id.clone())
        .collect())
}

fn sample(frame: &Frame, ids: &[&str]) -> (u8, Rgb) {
    let channel = |id: &str| {
        (
            frame.legacy_functions.get(id).copied().unwrap_or(0),
            frame.fixtures[id],
        )
    };
    if let [id] = ids {
        return channel(id);
    }
    let mut counts = Vec::<((u8, Rgb), usize)>::new();
    for &id in ids {
        let pixel = channel(id);
        if let Some((_, count)) = counts.iter_mut().find(|(k, _)| k.1 == pixel.1) {
            *count += 1;
        } else {
            counts.push((pixel, 1));
        }
    }
    let Some(((first, color), _)) = counts
        .into_iter()
        .rev()
        .max_by_key(|entry| entry.1)
    else {
        return (0, Rgb::BLACK);
    };
    // Keep the existing dominant color rule. Within that color prefer the
    // most common function, preserving the first raw code on a tie.
    let mut modes = Vec::<(u8, usize)>::new();
    let normalize = |n: u8| match n {
        10 | 11 => n - 8,
        _ => n,
    };
    for &id in ids {
        let (raw, rgb) = channel(id);
        if rgb != color {
            continue;
        }
        if let Some((_, n)) = modes.iter_mut().find(|(m, _)| normalize(*m) == normalize(raw)) {
            *n += 1;
        } else {
            modes.push((raw, 1));
        }
    }
    let winner = modes.into_iter().rev().max_by_key(|entry| entry.1);
    (winner.map_or(first, |entry| entry.0), color)
}

pub fn export_csv(p: &Project, out: impl Write, hz: f64, sources: &Sources) -> Result<u64, String> {
    if !hz.is_finite() || hz <= 0. {
        return Err("采样频率须大于零".into());
    }
    ensure_valid(p).map_err(|e| e.to_string())?;
    let slots = resolve(p, sources)?;
    if slots.iter().all(Vec::is_empty) {
        return Err("至少为一个通道选择灯具或分组".into());
    }
    let end = duration_ms(p);
    let last = (end * hz / 1000.).ceil() as u64;
    let live = LiveState::default();
    let mut csv = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(out);
    csv.write_record(columns()).map_err(|e| e.to_string())?;
    for i in 0..=last {
        let ms = if i == last {
            end
        } else {
            i as f64 * 1000. / hz
        };
        let frame = evaluate(p, ms, &live).map_err(|e| e.to_string())?;
        let mut row = csv::StringRecord::new();
        row.push_field(&ms.to_string());
        for ids in &slots {
            let (function, rgb) = sample(&frame, ids);
            let (r, g, b) = quantize_rgb4(rgb);
            for value in [function, r, g, b] {
                row.push_field(&value.to_string());
            }
        }
        csv.write_record(&row).map_err(|e| e.to_string())?;
    }
    csv.flush().map_err(|e| e.to_string())?;
    Ok(last + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eval::GroupOverride;
    use crate::output::Output;
    use crate::package::{self, Mode};
    use crate::protocol::frame_to_legacy_10ch;
    use std::io::Cursor;

    fn csv_fixture() -> String {
        let mut fields = columns();
        fields.reverse();
        let mut result = format!("\u{feff}marker,{}\r\n", fields.join(","));
        for (ms, red) in [(100.25, 2), (0.125, 1), (100.25, 15)] {
            result.push_str(&format!(
                "\"ignored,label\",{}{ms}\r\n",
                format!("0,0,{red},11,").repeat(10)
            ));
        }
        result
    }

    #[test]
    fn shuffled_columns_fractional_time_and_duplicate_order_survive_delivery() {
        let mut p = Project::empty("Legacy");
        import_csv(&mut p, csv_fixture().as_bytes(), "Track").unwrap();
        assert_eq!(p.fixtures.len(), 10);
        assert_eq!(duration_ms(&p), 100.25);
        let mut data = Cursor::new(Vec::new());
        package::export(&mut data, &p, Mode::Lite, Output::default(), None).unwrap();
        data.set_position(0);
        let (_, loaded) = package::load(data, std::io::sink()).unwrap();
        assert_eq!(loaded, p);
        let live = LiveState::default();
        let before = evaluate(&loaded, 0., &live).unwrap();
        assert_eq!(before.fixtures["left"], Rgb::BLACK);
        let early = evaluate(&loaded, 0.125, &live).unwrap();
        assert_eq!(early.fixtures["left"], Rgb::new(17, 0, 0));
        let last = evaluate(&loaded, 100.25, &live).unwrap();
        assert!(last.legacy_functions.values().all(|f| *f == 11));
        assert_eq!(last.legacy_functions.len(), 10);
        assert_eq!(
            frame_to_legacy_10ch(&loaded, &last),
            [(3, Rgb::new(255, 0, 0)); 10]
        );
        p.tracks[0].muted = true;
        assert_eq!(
            evaluate(&p, 100.25, &live).unwrap().fixtures["left"],
            Rgb::BLACK
        );
    }

    #[test]
    fn v2_overlays_and_blackout_clear_only_the_replaced_functions() {
        let mut p = Project::empty("Timeline");
        p.tracks[0].clips.push(
            serde_json::from_str(
                r##"{
            "id":"clip","target":"left",
            "range":{"base":"media","start_ms":50,"duration_ms":100},
            "effect":{"type":"solid","color":"#00ff00"}
        }"##,
            )
            .unwrap(),
        );
        import_csv(&mut p, csv_fixture().as_bytes(), "Track").unwrap();
        let mut live = LiveState::default();
        live.group_overrides.push(GroupOverride {
            target: "right".into(),
            color: Rgb::new(0, 0, 255),
            dimmer: 1.,
            alpha: 1.,
        });
        let frame = evaluate(&p, 100.25, &live).unwrap();
        let slots = frame_to_legacy_10ch(&p, &frame);
        assert_eq!(slots[0], (0, Rgb::new(0, 255, 0)));
        assert_eq!(slots[1], (0, Rgb::new(0, 0, 255)));
        assert_eq!(slots[9], (3, Rgb::new(255, 0, 0)));
        live.blackout = true;
        let off = evaluate(&p, 100.25, &live).unwrap();
        assert_eq!(frame_to_legacy_10ch(&p, &off), [(0, Rgb::BLACK); 10]);
    }

    #[test]
    fn group_sample_votes_on_function_within_the_dominant_color() {
        let mut frame = evaluate(&Project::empty("group"), 0., &Default::default()).unwrap();
        let red = Rgb::new(255, 0, 0);
        for (id, code) in [("a", 0), ("b", 3), ("c", 11)] {
            frame.fixtures.insert(id.into(), red);
            frame.legacy_functions.insert(id.into(), code);
        }
        assert_eq!(sample(&frame, &["a", "b", "c"]), (3, red));
        assert_eq!(sample(&frame, &["a", "c", "b"]), (11, red));
        assert_eq!(sample(&frame, &["a", "b"]), (0, red));
        assert_eq!(sample(&frame, &["c"]), (11, red));
    }

    #[test]
    fn sample_uses_explicit_sources_and_includes_fractional_end() {
        let mut p = Project::empty("Export");
        import_csv(&mut p, csv_fixture().as_bytes(), "Track").unwrap();
        p.fixtures[0].legacy_channel = Some(1);
        let mut sources = default_sources(&p);
        assert_eq!(sources[1], None);
        assert_eq!(uncovered(&p, &sources).unwrap(), ["left", "right"]);
        sources[0] = Some("group:all".into());
        assert!(uncovered(&p, &sources).unwrap().is_empty());
        let mut out = vec![];
        assert_eq!(export_csv(&p, &mut out, 20., &sources).unwrap(), 4);
        let frames = parse_csv(&out[..]).unwrap();
        assert_eq!(
            frames.iter().map(|f| f.time_ms).collect::<Vec<_>>(),
            [0., 50., 100., 100.25]
        );
        assert_eq!(frames[1].channels[0], [11, 1, 0, 0]);
        assert_eq!(frames[1].channels[1], [0; 4]);
        assert_eq!(frames[3].channels[9], [11, 15, 0, 0]);
        sources[1] = Some("group:missing".into());
        assert!(export_csv(&p, std::io::sink(), 20., &sources).is_err());
    }

    #[test]
    fn malformed_fields_leave_project_intact() {
        let mut p = Project::empty("Import");
        let original = p.clone();
        for invalid in [
            csv_fixture().replace("ch7_green", "extra"),
            csv_fixture().replace(",15,11,", ",16,11,"),
            csv_fixture().replace("0.125", "NaN"),
        ] {
            assert!(import_csv(&mut p, invalid.as_bytes(), "Broken").is_err());
            assert_eq!(p, original);
        }
    }
}
