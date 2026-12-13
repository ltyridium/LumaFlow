use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::model::{Effect, Project, TimeRange, CURRENT_FORMAT_VERSION};
use crate::music::clip_media_range;
use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub path: String,
    pub message: String,
}

pub fn validate_project(project: &Project) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();

    if project.version != CURRENT_FORMAT_VERSION {
        issues.push(ValidationIssue {
            path: "$.version".into(),
            message: format!(
                "unsupported project version {}, expected {CURRENT_FORMAT_VERSION}",
                project.version
            ),
        });
    }

    // Unique IDs and basic field validity
    let mut fixture_ids = HashSet::new();
    for (i, f) in project.fixtures.iter().enumerate() {
        if !fixture_ids.insert(f.id.as_str()) {
            issues.push(ValidationIssue {
                path: format!("$.fixtures[{i}].id"),
                message: format!("duplicate fixture id '{}'", f.id),
            });
        }
        if !(0.0..=1.0).contains(&f.x) || !(0.0..=1.0).contains(&f.y) {
            issues.push(ValidationIssue {
                path: format!("$.fixtures[{i}]"),
                message: "坐标必须在 0..1 内".into(),
            });
        }
        if let Some(ch) = f.dmx_channel {
            if ch % 2 != 0 {
                issues.push(ValidationIssue {
                    path: format!("$.fixtures[{i}].dmx_channel"),
                    message: format!("dmx_channel {ch} must be even for RGB565_2CH"),
                });
            }
        }
        if let Some(ch) = f.legacy_channel {
            if ch >= 10 {
                issues.push(ValidationIssue {
                    path: format!("$.fixtures[{i}].legacy_channel"),
                    message: format!("legacy_channel {ch} must be in 0..9"),
                });
            }
        }
    }

    let mut group_ids = HashSet::new();
    for (i, g) in project.groups.iter().enumerate() {
        if !group_ids.insert(g.id.as_str()) {
            issues.push(ValidationIssue {
                path: format!("$.groups[{i}].id"),
                message: format!("duplicate group id '{}'", g.id),
            });
        }
        for fid in &g.fixture_ids {
            if !fixture_ids.contains(fid.as_str()) {
                issues.push(ValidationIssue {
                    path: format!("$.groups[{i}].fixture_ids"),
                    message: format!("unknown fixture id '{fid}'"),
                });
            }
        }
    }

    let mut preset_ids = HashSet::new();
    for (i, p) in project.presets.iter().enumerate() {
        if !preset_ids.insert(p.id.as_str()) {
            issues.push(ValidationIssue {
                path: format!("$.presets[{i}].id"),
                message: format!("duplicate preset id '{}'", p.id),
            });
        }
        if crate::model::Rgb::from_hex(&p.color).is_err() {
            issues.push(ValidationIssue {
                path: format!("$.presets[{i}].color"),
                message: format!("invalid hex color '{}'", p.color),
            });
        }
    }

    let mut song_ids = HashSet::new();
    for (i, s) in project.songs.iter().enumerate() {
        if !song_ids.insert(s.id.as_str()) {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}].id"),
                message: format!("duplicate song id '{}'", s.id),
            });
        }
        if s.end_ms <= s.start_ms {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}]"),
                message: "end_ms must be greater than start_ms".into(),
            });
        }
        if let Some(other) = project.songs[..i]
            .iter()
            .find(|other| other.start_ms < s.end_ms && s.start_ms < other.end_ms)
        {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}]"),
                message: format!("歌曲「{}」与「{}」区间重叠", s.name, other.name),
            });
        }
        if s.meter.numerator == 0 || s.meter.denominator == 0 {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}].meter"),
                message: "time signature numerator and denominator must be > 0".into(),
            });
        }
        if s.tempo_nodes.is_empty() {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}].tempo_nodes"),
                message: "song must define at least one tempo node".into(),
            });
        }
        if s.tempo_nodes.windows(2).any(|w| w[0].qbeat >= w[1].qbeat) {
            issues.push(ValidationIssue {
                path: format!("$.songs[{i}].tempo_nodes"),
                message: "tempo positions must be strictly increasing".into(),
            });
        }
        for (j, node) in s.tempo_nodes.iter().enumerate() {
            if node.bpm <= 0.0 || !node.bpm.is_finite() {
                issues.push(ValidationIssue {
                    path: format!("$.songs[{i}].tempo_nodes[{j}].bpm"),
                    message: format!("invalid bpm {}", node.bpm),
                });
            }
        }
        let mut marker_ids = HashSet::new();
        for (j, marker) in s.markers.iter().enumerate() {
            let path = format!("$.songs[{i}].markers[{j}]");
            if marker.id.trim().is_empty() || !marker_ids.insert(&marker.id) {
                issues.push(ValidationIssue {
                    path: format!("{path}.id"),
                    message: "段落标记 ID 必须在歌内唯一且非空".into(),
                });
            }
            if marker.name.trim().is_empty() {
                issues.push(ValidationIssue {
                    path: format!("{path}.name"),
                    message: "段落标记名称不能为空".into(),
                });
            }
            let ms = s.qbeat_to_media_ms(marker.qbeat);
            if !ms.is_finite() || ms < s.start_ms - 1e-6 || ms >= s.end_ms {
                issues.push(ValidationIssue {
                    path: format!("{path}.qbeat"),
                    message: format!("段落「{}」超出歌曲「{}」范围", marker.name, s.name),
                });
            }
            if j > 0 && s.markers[j - 1].qbeat >= marker.qbeat {
                issues.push(ValidationIssue {
                    path: format!("{path}.qbeat"),
                    message: "段落标记必须按拍位递增且不能重叠".into(),
                });
            }
        }
    }

    let mut track_ids = HashSet::new();
    let mut clip_ids = HashSet::new();
    for (ti, track) in project.tracks.iter().enumerate() {
        if let Some(frames) = &track.legacy {
            if let Err(message) = crate::legacy::validate_frames(frames) {
                issues.push(ValidationIssue {
                    path: format!("$.tracks[{ti}].legacy"),
                    message,
                });
            }
        }
        if !track_ids.insert(&track.id) {
            issues.push(ValidationIssue {
                path: format!("$.tracks[{ti}].id"),
                message: format!("duplicate track id '{}'", track.id),
            });
        }
        for (ci, clip) in track.clips.iter().enumerate() {
            let base = format!("$.tracks[{ti}].clips[{ci}]");
            if !clip_ids.insert(clip.id.as_str()) {
                issues.push(ValidationIssue {
                    path: format!("{base}.id"),
                    message: format!("duplicate clip id '{}'", clip.id),
                });
            }
            if project.resolve_target(&clip.target).is_err() {
                issues.push(ValidationIssue {
                    path: format!("{base}.target"),
                    message: format!("unknown target '{}'", clip.target),
                });
            }
            match &clip.range {
                TimeRange::Music {
                    song_id,
                    duration_qbeats,
                    ..
                } => {
                    if !song_ids.contains(song_id.as_str()) {
                        issues.push(ValidationIssue {
                            path: format!("{base}.range.song_id"),
                            message: format!("unknown song_id '{song_id}'"),
                        });
                    }
                    if *duration_qbeats <= 0.0 {
                        issues.push(ValidationIssue {
                            path: format!("{base}.range.duration_qbeats"),
                            message: "duration_qbeats must be > 0".into(),
                        });
                    }
                }
                TimeRange::Media { duration_ms, .. } => {
                    if *duration_ms <= 0.0 {
                        issues.push(ValidationIssue {
                            path: format!("{base}.range.duration_ms"),
                            message: "duration_ms must be > 0".into(),
                        });
                    }
                }
            }
            if let Ok((s_ms, e_ms)) = clip_media_range(project, clip) {
                let dur = e_ms - s_ms;
                if clip.fade_in_ms < 0.0
                    || clip.fade_out_ms < 0.0
                    || clip.fade_in_ms + clip.fade_out_ms > dur + 1e-6
                {
                    issues.push(ValidationIssue {
                        path: format!("{base}.fade"),
                        message: "fade_in_ms + fade_out_ms exceeds clip duration or is negative"
                            .into(),
                    });
                }
            }

            let fade = &clip.fade_in_curve;
            if clip.fade_in_ms > 0.0 && !fade.is_empty() {
                let first = &fade[0];
                let last = &fade[fade.len() - 1];
                if (first.t, first.v) != (0., 0.) || (last.t, last.v) != (1., 1.) {
                    issues.push(ValidationIssue {
                        path: format!("{base}.fade_in_curve"),
                        message: "淡入曲线须从 (0, 0) 开始，到 (1, 1) 结束".into(),
                    });
                } else if fade.windows(2).any(|w| w[0].t >= w[1].t)
                    || fade
                        .iter()
                        .any(|p| !p.t.is_finite() || !(0.0..=1.0).contains(&p.v))
                {
                    issues.push(ValidationIssue {
                        path: format!("{base}.fade_in_curve"),
                        message: "淡入曲线的时间须严格递增，进度须在 0 到 1 之间".into(),
                    });
                }
            }

            if let Some(m) = clip.modulation {
                let reason = if project.media.as_ref().and_then(|a| a.energy.as_ref()).is_none() {
                    Some("请先提取媒体低频能量")
                } else if !(0.0..=1.).contains(&m.am) || !(-1.0..=2.).contains(&m.fm) {
                    Some("AM 须为 0–100%，FM 须为 -100–200%")
                } else if m.fm != 0. && matches!(clip.effect, Effect::Solid { .. }) {
                    Some("固定色没有可调频率，请使用 AM 或选择周期效果")
                } else if m.fm != 0. && matches!(clip.effect, Effect::LegacyBlink { .. }) {
                    Some("硬件闪烁的频率由模式固定，请关闭 FM")
                } else {
                    None
                };
                if let Some(message) = reason {
                    issues.push(ValidationIssue {
                        path: format!("{base}.modulation"),
                        message: message.into(),
                    });
                }
            }
            let keys = &clip.dimmer_envelope;
            if keys.windows(2).any(|pair| pair[0].time >= pair[1].time)
                || keys
                    .iter()
                    .any(|k| !k.time.is_finite() || !(0.0..=1.0).contains(&k.value))
            {
                issues.push(ValidationIssue {
                    path: format!("{base}.dimmer_envelope"),
                    message: "包络关键帧时间必须严格递增，亮度须在 0 到 1 之间".into(),
                });
            }
            validate_effect(
                project,
                &clip.effect,
                &format!("{base}.effect"),
                &mut issues,
            );
        }
    }

    issues
}

fn validate_effect(
    project: &Project,
    effect: &Effect,
    path: &str,
    issues: &mut Vec<ValidationIssue>,
) {
    let has_energy = project
        .media
        .as_ref()
        .and_then(|m| m.energy.as_ref())
        .is_some();
    fn push_color(
        project: &Project,
        has_energy: bool,
        path: &str,
        field: &str,
        c: &crate::param::ColorParam,
        issues: &mut Vec<ValidationIssue>,
    ) {
        if let Err(msg) = c.validate(project, has_energy) {
            issues.push(ValidationIssue {
                path: format!("{path}.{field}"),
                message: msg,
            });
        }
    }
    fn push_param(
        has_energy: bool,
        path: &str,
        field: &str,
        p: &crate::param::Param,
        positive: bool,
        issues: &mut Vec<ValidationIssue>,
    ) {
        if let Err(msg) = p.validate(positive, has_energy) {
            issues.push(ValidationIssue {
                path: format!("{path}.{field}"),
                message: msg,
            });
        }
    }

    match effect {
        Effect::Solid { color, dimmer } => {
            push_color(project, has_energy, path, "color", color, issues);
            push_param(has_energy, path, "dimmer", dimmer, false, issues);
        }
        Effect::Breathe {
            color,
            min_dimmer,
            max_dimmer,
            period_beats,
            phase,
        } => {
            push_color(project, has_energy, path, "color", color, issues);
            push_param(has_energy, path, "min_dimmer", min_dimmer, false, issues);
            push_param(has_energy, path, "max_dimmer", max_dimmer, false, issues);
            push_param(has_energy, path, "period_beats", period_beats, true, issues);
            push_param(has_energy, path, "phase", phase, false, issues);
        }
        Effect::Alternate {
            group_a,
            group_b,
            color_a,
            color_b,
            switch_every_beats,
        } => {
            push_color(project, has_energy, path, "color_a", color_a, issues);
            push_color(project, has_energy, path, "color_b", color_b, issues);
            push_param(
                has_energy,
                path,
                "switch_every_beats",
                switch_every_beats,
                true,
                issues,
            );
            let second = if group_b.is_empty() {
                Ok(Vec::new())
            } else {
                project.resolve_target(group_b)
            };
            match (project.resolve_target(group_a), second) {
                (Ok(a), Ok(b)) => {
                    let set_a: HashSet<&str> = a.iter().map(|s| s.as_str()).collect();
                    if b.iter().any(|id| set_a.contains(id.as_str())) {
                        issues.push(ValidationIssue {
                            path: path.into(),
                            message: "alternate group_a and group_b must be disjoint".into(),
                        });
                    }
                }
                (Err(e), _) => issues.push(ValidationIssue {
                    path: format!("{path}.group_a"),
                    message: e.to_string(),
                }),
                (_, Err(e)) => issues.push(ValidationIssue {
                    path: format!("{path}.group_b"),
                    message: e.to_string(),
                }),
            }
        }
        Effect::Chase {
            color,
            bg_color,
            period_beats,
            width,
            ..
        } => {
            push_color(project, has_energy, path, "color", color, issues);
            push_color(project, has_energy, path, "bg_color", bg_color, issues);
            push_param(has_energy, path, "period_beats", period_beats, true, issues);
            push_param(has_energy, path, "width", width, false, issues);
        }
        Effect::Strobe {
            color,
            rate_hz,
            duty,
        } => {
            push_color(project, has_energy, path, "color", color, issues);
            push_param(has_energy, path, "rate_hz", rate_hz, true, issues);
            push_param(has_energy, path, "duty", duty, false, issues);
        }
        Effect::LegacyBlink { color, mode } => {
            push_color(project, has_energy, path, "color", color, issues);
            if crate::model::legacy_blink_half_ms(*mode).is_none() {
                issues.push(ValidationIssue {
                    path: format!("{path}.mode"),
                    message: "legacy_blink mode must be 1, 2 or 3".into(),
                });
            }
        }
    }
}

pub fn check_locked(before: &Project, after: &Project, allow_unlock: bool) -> Result<(), String> {
    for track in &before.tracks {
        for clip in track.clips.iter().filter(|c| c.locked) {
            let next = after
                .tracks
                .iter()
                .find(|t| t.id == track.id)
                .and_then(|t| t.clips.iter().find(|c| c.id == clip.id));
            if next == Some(clip) {
                continue;
            }
            if allow_unlock && next.is_some_and(|c| !c.locked) {
                let mut unlocked = clip.clone();
                unlocked.locked = false;
                if next == Some(&unlocked) {
                    continue;
                }
            }
            return Err(format!("片段 {} 已锁定 (locked)，请先单独解锁", clip.id));
        }
    }
    Ok(())
}

pub fn ensure_valid(project: &Project) -> Result<(), CoreError> {
    let issues = validate_project(project);
    if issues.is_empty() {
        Ok(())
    } else {
        Err(CoreError::ValidationFailed(issues))
    }
}
