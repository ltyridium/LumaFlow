use crate::model::{Clip, Effect, Project, TimeRange};
use serde_json::{from_value, Value};

pub fn apply(project: &mut Project, ops: Vec<Value>) -> Result<(), String> {
    for (i, op) in ops.into_iter().enumerate() {
        edit(project, op).map_err(|e| format!("change[{i}]: {e}"))?;
    }
    Ok(())
}

fn text<'a>(obj: &'a Value, key: &str) -> Result<&'a str, String> {
    obj[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("expected a nonempty {key}"))
}

fn put<T>(items: &mut Vec<T>, value: T, key: fn(&T) -> &str) {
    if let Some(slot) = items.iter_mut().find(|item| key(item) == key(&value)) {
        *slot = value;
    } else {
        items.push(value);
    }
}

fn remove<T>(items: &mut Vec<T>, id: &str, key: fn(&T) -> &str) -> bool {
    if let Some(i) = items.iter().position(|item| key(item) == id) {
        items.remove(i);
        true
    } else {
        false
    }
}

pub fn remove_clip(project: &mut Project, id: &str) -> bool {
    project
        .tracks
        .iter_mut()
        .any(|t| remove(&mut t.clips, id, |v| &v.id))
}

fn edit(p: &mut Project, mut op: Value) -> Result<(), Box<dyn std::error::Error>> {
    match text(&op, "op")? {
        "stretch" => {
            let id = text(&op, "id")?;
            let factor = op["factor"]
                .as_f64()
                .filter(|v| *v > 0.)
                .ok_or("expected positive factor")?;
            let clip = p
                .tracks
                .iter_mut()
                .flat_map(|t| &mut t.clips)
                .find(|c| c.id == id)
                .ok_or_else(|| format!("clip not found: {id}"))?;
            match &mut clip.range {
                TimeRange::Music {
                    duration_qbeats, ..
                } => *duration_qbeats *= factor,
                TimeRange::Media { duration_ms, .. } => *duration_ms *= factor,
            }
            clip.source_offset *= factor;
            clip.fade_in_ms *= factor;
            clip.fade_out_ms *= factor;
            for key in &mut clip.dimmer_envelope {
                key.time *= factor;
            }
            match &mut clip.effect {
                Effect::Breathe { period_beats, .. } | Effect::Chase { period_beats, .. } => {
                    period_beats.scale(factor)
                }
                Effect::Alternate {
                    switch_every_beats, ..
                } => switch_every_beats.scale(factor),
                Effect::Strobe { rate_hz, .. } => rate_hz.scale(1.0 / factor),
                Effect::Solid { .. } | Effect::LegacyBlink { .. } => (),
            }
        }
        "set" => {
            if op.get("name").is_none()
                && op.get("description").is_none()
                && op.get("media").is_none()
            {
                return Err("set expects name, description or media".into());
            }
            if let Some(name) = op.get("name") {
                p.name = from_value(name.clone())?;
            }
            if let Some(description) = op.get("description") {
                p.description = from_value(description.clone())?;
            }
            if let Some(media) = op.get("media") {
                p.media = from_value(media.clone())?;
            }
        }
        "put" => {
            let value = op.get_mut("value").ok_or("put expects value")?.take();
            text(&value, "id")?;
            match text(&op, "kind")? {
                "song" => put(&mut p.songs, from_value(value)?, |v| &v.id),
                "fixture" => put(&mut p.fixtures, from_value(value)?, |v| &v.id),
                "group" => put(&mut p.groups, from_value(value)?, |v| &v.id),
                "preset" => put(&mut p.presets, from_value(value)?, |v| &v.id),
                "track" => put(&mut p.tracks, from_value(value)?, |v| &v.id),
                "clip" => {
                    let track = text(&op, "track")?;
                    let clip: Clip = from_value(value)?;
                    let dest = p
                        .tracks
                        .iter()
                        .position(|t| t.id == track)
                        .ok_or_else(|| format!("track not found: {track}"))?;
                    for t in p.tracks.iter_mut().filter(|t| t.id != track) {
                        remove(&mut t.clips, &clip.id, |c| &c.id);
                    }
                    put(&mut p.tracks[dest].clips, clip, |v| &v.id);
                }
                kind => return Err(format!("unknown kind: {kind}").into()),
            }
        }
        "remove" => {
            let id = text(&op, "id")?;
            let kind = text(&op, "kind")?;
            let found = match kind {
                "song" => remove(&mut p.songs, id, |v| &v.id),
                "fixture" => remove(&mut p.fixtures, id, |v| &v.id),
                "group" => remove(&mut p.groups, id, |v| &v.id),
                "preset" => remove(&mut p.presets, id, |v| &v.id),
                "track" => remove(&mut p.tracks, id, |v| &v.id),
                "clip" => remove_clip(p, id),
                _ => return Err(format!("unknown kind: {kind}").into()),
            };
            if !found {
                return Err(format!("{kind} not found: {id}").into());
            }
        }
        other => return Err(format!("unknown operation: {other}").into()),
    }
    Ok(())
}
