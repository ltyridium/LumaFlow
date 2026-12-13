use serde::{Deserialize, Serialize};

use crate::CoreError;

pub const CURRENT_FORMAT_VERSION: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const BLACK: Self = Self { r: 0, g: 0, b: 0 };

    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    pub fn from_hex(s: &str) -> Result<Self, CoreError> {
        let hex = s.strip_prefix('#').unwrap_or(s);
        if !hex.is_ascii() || hex.len() != 6 {
            return Err(CoreError::InvalidColor(s.to_string()));
        }
        let r = u8::from_str_radix(&hex[0..2], 16)
            .map_err(|_| CoreError::InvalidColor(s.to_string()))?;
        let g = u8::from_str_radix(&hex[2..4], 16)
            .map_err(|_| CoreError::InvalidColor(s.to_string()))?;
        let b = u8::from_str_radix(&hex[4..6], 16)
            .map_err(|_| CoreError::InvalidColor(s.to_string()))?;
        Ok(Self { r, g, b })
    }

    pub fn to_hex(self) -> String {
        format!("#{:02X}{:02X}{:02X}", self.r, self.g, self.b)
    }

    pub fn to_f32(self) -> [f32; 3] {
        [
            self.r as f32 / 255.0,
            self.g as f32 / 255.0,
            self.b as f32 / 255.0,
        ]
    }

    pub fn from_f32(rgb: [f32; 3]) -> Self {
        Self {
            r: (rgb[0].clamp(0.0, 1.0) * 255.0).round() as u8,
            g: (rgb[1].clamp(0.0, 1.0) * 255.0).round() as u8,
            b: (rgb[2].clamp(0.0, 1.0) * 255.0).round() as u8,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    #[serde(default = "default_version")]
    pub version: u32,
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<MediaRef>,
    #[serde(default)]
    pub songs: Vec<SongRegion>,
    #[serde(default)]
    pub fixtures: Vec<Fixture>,
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub presets: Vec<Preset>,
    #[serde(default)]
    pub tracks: Vec<Track>,
}

fn default_version() -> u32 {
    CURRENT_FORMAT_VERSION
}

fn sorted_tempo<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<TempoNode>, D::Error> {
    let mut nodes = Vec::<TempoNode>::deserialize(d)?;
    nodes.sort_by(|a, b| a.qbeat.total_cmp(&b.qbeat));
    Ok(nodes)
}

impl Project {
    pub fn empty(name: impl Into<String>) -> Self {
        Self {
            version: CURRENT_FORMAT_VERSION,
            name: name.into(),
            description: String::new(),
            media: None,
            songs: Vec::new(),
            fixtures: vec![
                Fixture {
                    id: "left".into(),
                    name: "Left".into(),
                    x: 0.25,
                    y: 0.5,
                    dmx_channel: Some(0),
                    legacy_channel: Some(0),
                },
                Fixture {
                    id: "right".into(),
                    name: "Right".into(),
                    x: 0.75,
                    y: 0.5,
                    dmx_channel: Some(2),
                    legacy_channel: Some(1),
                },
            ],
            groups: vec![
                Group {
                    id: "all".into(),
                    name: "All".into(),
                    fixture_ids: vec!["left".into(), "right".into()],
                },
                Group {
                    id: "left".into(),
                    name: "Left".into(),
                    fixture_ids: vec!["left".into()],
                },
                Group {
                    id: "right".into(),
                    name: "Right".into(),
                    fixture_ids: vec!["right".into()],
                },
            ],
            presets: vec![
                Preset {
                    id: "blue".into(),
                    name: "Blue".into(),
                    color: "#66CCFF".into(),
                },
                Preset {
                    id: "pink".into(),
                    name: "Pink".into(),
                    color: "#FF66AA".into(),
                },
            ],
            tracks: vec![Track {
                id: "main".into(),
                name: "Main".into(),
                muted: false,
                legacy: None,
                clips: Vec::new(),
            }],
        }
    }

    pub fn single_stick(name: impl Into<String>) -> Self {
        Self {
            fixtures: vec![Fixture {
                id: "ch0".into(),
                name: "CH0 · 荧光棒".into(),
                x: 0.5,
                y: 0.5,
                dmx_channel: Some(0),
                legacy_channel: Some(0),
            }],
            groups: vec![],
            ..Self::empty(name)
        }
    }

    pub fn song(&self, id: &str) -> Option<&SongRegion> {
        self.songs.iter().find(|s| s.id == id)
    }

    pub fn group(&self, id: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.id == id)
    }

    pub fn preset(&self, id: &str) -> Option<&Preset> {
        self.presets.iter().find(|p| p.id == id)
    }

    pub fn resolve_color(&self, color_ref: &str) -> Result<Rgb, CoreError> {
        if let Some(preset_id) = color_ref.strip_prefix("preset:") {
            let preset = self
                .preset(preset_id)
                .ok_or_else(|| CoreError::UnknownReference {
                    kind: "preset",
                    id: preset_id.to_string(),
                })?;
            Rgb::from_hex(&preset.color)
        } else {
            Rgb::from_hex(color_ref)
        }
    }

    /// Resolve a target string (`"all"`, a group ID, or a fixture ID) into ordered fixture IDs.
    pub fn resolve_target(&self, target: &str) -> Result<Vec<String>, CoreError> {
        if target == "all" {
            return Ok(self.fixtures.iter().map(|f| f.id.clone()).collect());
        }
        if let Some(group) = self.group(target) {
            return Ok(group.fixture_ids.clone());
        }
        if self.fixtures.iter().any(|f| f.id == target) {
            return Ok(vec![target.to_string()]);
        }
        Err(CoreError::UnknownReference {
            kind: "target",
            id: target.to_string(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MediaRef {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy: Option<std::sync::Arc<crate::modulation::AudioEnergy>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeSignature {
    pub numerator: u8,
    pub denominator: u8,
}

impl Default for TimeSignature {
    fn default() -> Self {
        Self {
            numerator: 4,
            denominator: 4,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TempoNode {
    /// Quarter-beat offset from the song's first beat (0.0 = bar 1 beat 1).
    pub qbeat: f64,
    /// Quarter-beats per minute.
    pub bpm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Marker {
    pub id: String,
    pub name: String,
    pub qbeat: f64,
}

#[derive(Debug, Serialize)]
pub struct MarkerSpan {
    pub song_id: String,
    pub id: String,
    pub name: String,
    pub qbeat: f64,
    pub start_ms: f64,
    pub end_ms: f64,
}

fn sorted_markers<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Marker>, D::Error> {
    let mut markers = Vec::<Marker>::deserialize(d)?;
    markers.sort_by(|a, b| a.qbeat.total_cmp(&b.qbeat));
    Ok(markers)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SongRegion {
    pub id: String,
    pub name: String,
    pub start_ms: f64,
    pub end_ms: f64,
    /// Media timestamp (ms) of bar 1, beat 1 (qbeat = 0).
    pub anchor_ms: f64,
    #[serde(default)]
    pub meter: TimeSignature,
    #[serde(deserialize_with = "sorted_tempo")]
    pub tempo_nodes: Vec<TempoNode>,
    #[serde(
        default,
        deserialize_with = "sorted_markers",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub markers: Vec<Marker>,
}

impl SongRegion {
    pub fn marker_spans(&self) -> impl Iterator<Item = MarkerSpan> + '_ {
        self.markers
            .iter()
            .enumerate()
            .map(move |(i, marker)| MarkerSpan {
                song_id: self.id.clone(),
                id: marker.id.clone(),
                name: marker.name.clone(),
                qbeat: marker.qbeat,
                start_ms: self.qbeat_to_media_ms(marker.qbeat),
                end_ms: self
                    .markers
                    .get(i + 1)
                    .map_or(self.end_ms, |next| self.qbeat_to_media_ms(next.qbeat)),
            })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fixture {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    /// 0-based even DMX start channel for 2.4G RGB565_2CH (0, 2, 4, ...).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dmx_channel: Option<u16>,
    /// Legacy 10CH slot (0..9) for 433 / GATT D8 output.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_channel: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub fixture_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy: Option<std::sync::Arc<Vec<crate::legacy::LegacyFrame>>>,
    #[serde(default)]
    pub clips: Vec<Clip>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "base", rename_all = "snake_case")]
pub enum TimeRange {
    Music {
        song_id: String,
        start_qbeat: f64,
        duration_qbeats: f64,
    },
    Media {
        start_ms: f64,
        duration_ms: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Interpolation {
    Hold,
    #[default]
    Linear,
    EaseInOut,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Keyframe {
    /// Local time in clip coordinates (qbeats for Music clips, ms for Media clips).
    pub time: f64,
    /// Normalized multiplier in 0.0..=1.0.
    pub value: f32,
    #[serde(default)]
    pub interpolation: Interpolation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Clip {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modulation: Option<crate::modulation::Modulation>,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub name: String,
    pub target: String,
    pub range: TimeRange,
    #[serde(default)]
    pub source_offset: f64,
    #[serde(default)]
    pub fade_in_ms: f64,
    /// Opacity over the fade-in interval, normalized from (0, 0) to (1, 1).
    /// An empty curve keeps the linear fade used by older projects.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fade_in_curve: Vec<crate::param::CurvePoint>,
    #[serde(default)]
    pub fade_out_ms: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dimmer_envelope: Vec<Keyframe>,
    pub effect: Effect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChaseDirection {
    #[default]
    Forward,
    Reverse,
    Bounce,
}

fn default_param_zero() -> crate::param::Param {
    crate::param::Param::Const(0.0)
}

fn default_param_one() -> crate::param::Param {
    crate::param::Param::Const(1.0)
}

fn default_param_chase_width() -> crate::param::Param {
    crate::param::Param::Const(0.25)
}

fn default_param_strobe_duty() -> crate::param::Param {
    crate::param::Param::Const(0.5)
}

fn default_color_black() -> crate::param::ColorParam {
    crate::param::ColorParam::Fixed("#000000".to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Effect {
    Solid {
        color: crate::param::ColorParam,
        #[serde(default = "default_param_one")]
        dimmer: crate::param::Param,
    },
    Breathe {
        color: crate::param::ColorParam,
        #[serde(default = "default_param_zero")]
        min_dimmer: crate::param::Param,
        #[serde(default = "default_param_one")]
        max_dimmer: crate::param::Param,
        period_beats: crate::param::Param,
        #[serde(default = "default_param_zero")]
        phase: crate::param::Param,
    },
    Alternate {
        group_a: String,
        #[serde(default)]
        group_b: String,
        color_a: crate::param::ColorParam,
        color_b: crate::param::ColorParam,
        switch_every_beats: crate::param::Param,
    },
    Chase {
        color: crate::param::ColorParam,
        #[serde(default = "default_color_black")]
        bg_color: crate::param::ColorParam,
        period_beats: crate::param::Param,
        #[serde(default = "default_param_chase_width")]
        width: crate::param::Param,
        #[serde(default)]
        direction: ChaseDirection,
    },
    Strobe {
        color: crate::param::ColorParam,
        rate_hz: crate::param::Param,
        #[serde(default = "default_param_strobe_duty")]
        duty: crate::param::Param,
    },
    /// The receiver blinks at a fixed rate. Its command always carries the lit RGB.
    LegacyBlink {
        color: crate::param::ColorParam,
        mode: u8,
    },
}

pub(crate) fn legacy_blink_half_ms(mode: u8) -> Option<f64> {
    match mode {
        1 => Some(550.0),
        2 => Some(160.0),
        3 => Some(80.0),
        _ => None,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct EffectCatalogEntry {
    pub effect_type: &'static str,
    pub contributes: &'static [&'static str],
    pub params: &'static [(&'static str, &'static str)],
}

pub fn effect_catalog() -> Vec<EffectCatalogEntry> {
    vec![
        EffectCatalogEntry {
            effect_type: "solid",
            contributes: &["color", "dimmer"],
            params: &[("color", "#RRGGBB or preset:<id>"), ("dimmer", "0.0..=1.0")],
        },
        EffectCatalogEntry {
            effect_type: "breathe",
            contributes: &["color", "dimmer"],
            params: &[
                ("color", "#RRGGBB or preset:<id>"),
                ("min_dimmer", "0.0..=1.0"),
                ("max_dimmer", "0.0..=1.0"),
                ("period_beats", "> 0 (quarter beats)"),
                ("phase", "0.0..1.0 cycle offset"),
            ],
        },
        EffectCatalogEntry {
            effect_type: "alternate",
            contributes: &["color"],
            params: &[
                ("group_a", "group or fixture id"),
                ("group_b", "optional disjoint group or fixture. Omit to cycle both colors on A"),
                ("color_a", "#RRGGBB or preset:<id>"),
                ("color_b", "#RRGGBB or preset:<id>"),
                ("switch_every_beats", "> 0 (quarter beats)"),
            ],
        },
        EffectCatalogEntry {
            effect_type: "chase",
            contributes: &["color", "dimmer"],
            params: &[
                ("color", "#RRGGBB or preset:<id>"),
                ("bg_color", "#RRGGBB or preset:<id>"),
                ("period_beats", "> 0 (quarter beats)"),
                ("width", "0.0..=1.0 normalized pulse width"),
                ("direction", "forward | reverse | bounce"),
            ],
        },
        EffectCatalogEntry {
            effect_type: "strobe",
            contributes: &["color", "dimmer"],
            params: &[
                ("color", "#RRGGBB or preset:<id>"),
                ("rate_hz", "> 0"),
                ("duty", "0.0..=1.0"),
            ],
        },
        EffectCatalogEntry {
            effect_type: "legacy_blink",
            contributes: &["color", "function"],
            params: &[
                ("color", "ColorParam (#RRGGBB, preset:<id>, gradient or HSV)"),
                ("mode", "1 slow (550 ms) | 2 medium (160 ms) | 3 fast (80 ms) per half-cycle"),
            ],
        },
    ]
}
