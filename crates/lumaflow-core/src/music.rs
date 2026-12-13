use crate::model::{Clip, Project, SongRegion, TimeRange, TimeSignature};
use crate::CoreError;

const MS_PER_MINUTE: f64 = 60_000.0;

impl TimeSignature {
    /// Number of quarter-beats per bar (4/4 -> 4.0, 6/8 -> 3.0).
    pub fn qbeats_per_bar(self) -> f64 {
        self.numerator as f64 * (4.0 / self.denominator as f64)
    }

    /// Number of quarter-beats per displayed beat (4/4 -> 1.0, 6/8 -> 0.5).
    pub fn qbeats_per_beat(self) -> f64 {
        4.0 / self.denominator as f64
    }
}

impl SongRegion {
    /// Zero-based beat on the editor ruler. A tempo-map round trip can put a
    /// step at 255.9999999999999 instead of exactly on the start of bar 65.
    pub fn displayed_beat(&self, ms: f64) -> f64 {
        let beat = self.media_ms_to_qbeat(ms) / self.meter.qbeats_per_beat();
        let nearest = (beat * 2.).round() / 2.;
        if (beat - nearest).abs() < 1e-10 {
            nearest
        } else {
            beat
        }
    }

    /// Convert 1-based (bar, beat) display coordinates to 0-based quarter-beats.
    pub fn bar_beat_to_qbeat(&self, bar: u32, beat: f64) -> f64 {
        let bar_idx = bar.saturating_sub(1) as f64;
        bar_idx * self.meter.qbeats_per_bar() + (beat - 1.0) * self.meter.qbeats_per_beat()
    }

    fn ms_from_first_node(&self, qbeat: f64) -> f64 {
        let mut prev = &self.tempo_nodes[0];
        let mut ms = 0.0;
        for node in &self.tempo_nodes[1..] {
            if qbeat <= node.qbeat {
                break;
            }
            ms += (node.qbeat - prev.qbeat) * MS_PER_MINUTE / prev.bpm;
            prev = node;
        }
        ms + (qbeat - prev.qbeat) * MS_PER_MINUTE / prev.bpm
    }

    /// The downbeat stays at qbeat zero even with tempo changes in the pickup.
    pub fn qbeat_to_media_ms(&self, target_qb: f64) -> f64 {
        if self.tempo_nodes.is_empty() {
            return self.anchor_ms;
        }
        self.anchor_ms + (self.ms_from_first_node(target_qb) - self.ms_from_first_node(0.0))
    }

    /// Exact inverse of `qbeat_to_media_ms`: convert media timestamp (ms) to quarter-beat.
    pub fn media_ms_to_qbeat(&self, target_ms: f64) -> f64 {
        let nodes = &self.tempo_nodes;
        if nodes.is_empty() {
            return 0.0;
        }

        let mut ms = self.anchor_ms - self.ms_from_first_node(0.0);
        let mut prev = &nodes[0];
        for node in &nodes[1..] {
            let next_ms = ms + (node.qbeat - prev.qbeat) * MS_PER_MINUTE / prev.bpm;
            if target_ms <= next_ms {
                break;
            }
            ms = next_ms;
            prev = node;
        }
        prev.qbeat + (target_ms - ms) * prev.bpm / MS_PER_MINUTE
    }

    /// Grid spacing is expressed in displayed beats of this song's meter.
    pub fn snapped_qbeat(&self, ms: f64, beats: f64) -> f64 {
        let q = self.media_ms_to_qbeat(ms);
        if beats <= 0.0 {
            return q;
        }
        let step = beats * self.meter.qbeats_per_beat();
        let snapped = (q / step).round() * step;
        let region = self.start_ms..self.end_ms;
        if region.contains(&ms) && !region.contains(&self.qbeat_to_media_ms(snapped)) {
            return q;
        }
        snapped
    }
}

pub fn clip_media_range(project: &Project, clip: &Clip) -> Result<(f64, f64), CoreError> {
    match &clip.range {
        TimeRange::Media {
            start_ms,
            duration_ms,
        } => Ok((*start_ms, start_ms + duration_ms)),
        TimeRange::Music {
            song_id,
            start_qbeat,
            duration_qbeats,
        } => {
            let song = project
                .song(song_id)
                .ok_or_else(|| CoreError::UnknownReference {
                    kind: "song",
                    id: song_id.clone(),
                })?;
            let start = song.qbeat_to_media_ms(*start_qbeat);
            let end = song.qbeat_to_media_ms(start_qbeat + duration_qbeats);
            Ok((start, end))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::TempoNode;

    #[test]
    fn pickup_tempo_changes_keep_downbeat_at_anchor() {
        let song: SongRegion = serde_json::from_str(
            r#"{
            "id":"s","name":"Pickup","start_ms":0,"end_ms":20000,"anchor_ms":4000,
            "tempo_nodes":[{"qbeat":-4,"bpm":120},{"qbeat":-2,"bpm":60},{"qbeat":0,"bpm":150}]
        }"#,
        )
        .unwrap();
        for (q, ms) in [
            (-5., 500.),
            (-4., 1000.),
            (-2., 2000.),
            (0., 4000.),
            (1., 4400.),
        ] {
            assert_eq!(song.qbeat_to_media_ms(q), ms);
            assert_eq!(song.media_ms_to_qbeat(ms), q);
        }
    }

    #[test]
    fn compound_meter_snaps_in_displayed_beats() {
        let song: SongRegion = serde_json::from_str(
            r#"{
            "id":"s","name":"6/8","start_ms":0,"end_ms":20000,"anchor_ms":1000,
            "meter":{"numerator":6,"denominator":8},"tempo_nodes":[{"qbeat":0,"bpm":120}]
        }"#,
        )
        .unwrap();
        assert_eq!(song.snapped_qbeat(1251., 1.), song.bar_beat_to_qbeat(1, 2.));
        assert_eq!(song.snapped_qbeat(874., 0.5), -0.25);
        assert_eq!(song.snapped_qbeat(1100., 0.), 0.2);
        // A marker just before the exclusive end must stay in this song.
        assert_eq!(song.snapped_qbeat(19990., 1.), song.media_ms_to_qbeat(19990.));
    }

    #[test]
    fn piecewise_bpm_roundtrip_and_continuity() {
        let song = SongRegion {
            id: "s1".into(),
            name: "Song A".into(),
            start_ms: 0.0,
            end_ms: 120_000.0,
            anchor_ms: 1_000.0,
            markers: vec![],
            meter: TimeSignature {
                numerator: 4,
                denominator: 4,
            },
            tempo_nodes: vec![
                TempoNode {
                    qbeat: 0.0,
                    bpm: 120.0,
                },
                TempoNode {
                    qbeat: 16.0,
                    bpm: 150.0,
                },
            ],
        };

        // 0..16 qbeats at 120 BPM = 8000 ms => 9000 ms
        assert!((song.qbeat_to_media_ms(16.0) - 9_000.0).abs() < 1e-6);
        // 16..26 qbeats (+10 beats) at 150 BPM = 4000 ms => 13000 ms
        assert!((song.qbeat_to_media_ms(26.0) - 13_000.0).abs() < 1e-6);
        assert!((song.media_ms_to_qbeat(13_000.0) - 26.0).abs() < 1e-6);
    }

    #[test]
    fn bar_33_at_120_bpm_is_64_seconds() {
        let song = SongRegion {
            id: "a".into(),
            name: "A".into(),
            start_ms: 0.0,
            end_ms: 80_000.0,
            anchor_ms: 0.0,
            markers: vec![],
            meter: TimeSignature::default(),
            tempo_nodes: vec![TempoNode {
                qbeat: 0.0,
                bpm: 120.0,
            }],
        };
        let qb = song.bar_beat_to_qbeat(33, 1.0);
        assert!((qb - 128.0).abs() < 1e-9);
        assert!((song.qbeat_to_media_ms(qb) - 64_000.0).abs() < 1e-6);
    }
}
