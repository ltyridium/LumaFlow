use crate::model::SongRegion;
use serde::{Deserialize, Serialize};

pub const STEP_MS: f64 = 10.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Modulation {
    pub am: f32,
    pub fm: f64,
    pub use_adsr: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Adsr {
    pub threshold: f32,
    pub attack_ms: u32,
    pub decay_ms: u32,
    pub sustain: f32,
    pub release_ms: u32,
}
impl Default for Adsr {
    fn default() -> Self {
        Self {
            threshold: 0.28,
            attack_ms: 10,
            decay_ms: 90,
            sustain: 0.35,
            release_ms: 140,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnergyInput {
    pub cutoff_hz: u32,
    #[serde(default)]
    pub adsr: Adsr,
    pub levels: Vec<u8>,
}

// Only the source samples and controls travel with the show.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "EnergyInput")]
pub struct AudioEnergy {
    #[serde(flatten)]
    input: EnergyInput,
    #[serde(skip)]
    shaped: Vec<u8>,
    #[serde(skip)]
    direct_area: Vec<f64>,
    #[serde(skip)]
    shaped_area: Vec<f64>,
}

impl Adsr {
    fn shape(self, levels: &[u8]) -> Vec<u8> {
        let (attack, decay, release) = (
            self.attack_ms as f32,
            self.decay_ms as f32,
            self.release_ms as f32,
        );
        let mut held = false;
        let mut start = 0;
        let (mut initial, mut peak) = (0., 0.);
        let value_at = |held: bool, t: f32, initial: f32, peak: f32| {
            if !held {
                if t < release {
                    initial * (1. - t / release)
                } else {
                    0.
                }
            } else if t < attack {
                initial + (peak - initial) * t / attack
            } else if t < attack + decay {
                peak * (1. - (1. - self.sustain) * (t - attack) / decay)
            } else {
                peak * self.sustain
            }
        };
        let close = self.threshold * 0.65;
        let mut out = Vec::with_capacity(levels.len());
        for (i, &level) in levels.iter().enumerate() {
            let input = level as f32 / 255.;
            let gate = input >= if held { close } else { self.threshold };
            let t = (i - start) as f32 * STEP_MS as f32;
            let mut value = value_at(held, t, initial, peak);
            if gate != held {
                held = gate;
                start = i;
                initial = value;
                if held {
                    // Capture the velocity of the attack, without opening the gate early.
                    peak = levels[i..]
                        .iter()
                        .take(5)
                        .map(|v| *v as f32 / 255.)
                        .take_while(|v| *v >= close)
                        .fold(input, f32::max);
                }
                value = value_at(held, 0., initial, peak);
            }
            out.push((255. * value).round() as u8);
        }
        out
    }
}

impl TryFrom<EnergyInput> for AudioEnergy {
    type Error = String;
    fn try_from(input: EnergyInput) -> Result<Self, String> {
        let a = input.adsr;
        if input.levels.is_empty() || !(26..=7900).contains(&input.cutoff_hz) {
            return Err("需要有效的低频能量采样和 26–7900 Hz 截止频率".into());
        }
        if !(0.01..=1.).contains(&a.threshold)
            || !(0.0..=1.).contains(&a.sustain)
            || a.attack_ms.max(a.decay_ms).max(a.release_ms) > 10000
        {
            return Err("ADSR 门限须为 1–100%，保持为 0–100%，时间为 0–10000 ms".into());
        }
        let shaped = input.adsr.shape(&input.levels);
        Ok(Self {
            direct_area: areas(&input.levels),
            shaped_area: areas(&shaped),
            input,
            shaped,
        })
    }
}

// Trapezoidal prefix integrals give identical phase after a seek, split or loop.
fn areas(samples: &[u8]) -> Vec<f64> {
    let mut area = Vec::with_capacity(samples.len());
    area.push(0.);
    let mut sum = 0.;
    for pair in samples.windows(2) {
        sum += (pair[0] as f64 + pair[1] as f64) * 0.5 * STEP_MS / 255.;
        area.push(sum);
    }
    area
}

impl AudioEnergy {
    pub fn input(&self) -> &EnergyInput {
        &self.input
    }

    fn sample(&self, ms: f64, adsr: bool) -> (f64, f64) {
        let (s, areas) = if adsr {
            (&self.shaped, &self.shaped_area)
        } else {
            (&self.input.levels, &self.direct_area)
        };
        if ms < 0. {
            return (0., 0.);
        }
        let t = ms / STEP_MS;
        let i = t as usize;
        if i >= s.len() {
            return (
                0.,
                areas[s.len() - 1] + s[s.len() - 1] as f64 * STEP_MS / 510.,
            );
        }
        let f = t - i as f64;
        let start = s[i] as f64 / 255.;
        let end = s.get(i + 1).copied().unwrap_or(0) as f64 / 255.;
        let value = start + (end - start) * f;
        (value, areas[i] + (start + value) * 0.5 * f * STEP_MS)
    }

    pub fn level(&self, ms: f64, adsr: bool) -> f32 {
        self.sample(ms, adsr).0 as f32
    }
    pub fn integral_ms(&self, start: f64, end: f64, adsr: bool) -> f64 {
        self.sample(end, adsr).1 - self.sample(start, adsr).1
    }
    pub fn integral_beats(&self, song: &SongRegion, start: f64, end: f64, adsr: bool) -> f64 {
        if end < start {
            return -self.integral_beats(song, end, start, adsr);
        }
        let mut at = start;
        let Some(first) = song.tempo_nodes.first() else {
            return 0.;
        };
        let mut prev = first;
        let mut node_ms = song.qbeat_to_media_ms(first.qbeat);
        let mut beats = 0.;
        for node in &song.tempo_nodes[1..] {
            node_ms += (node.qbeat - prev.qbeat) * 60000. / prev.bpm;
            if node_ms >= end {
                break;
            }
            if node_ms > at {
                beats += self.integral_ms(at, node_ms, adsr) * prev.bpm / 60000.;
                at = node_ms;
            }
            prev = node;
        }
        beats + self.integral_ms(at, end, adsr) * prev.bpm / 60000.
    }
}
