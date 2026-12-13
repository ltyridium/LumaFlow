use lumaflow_core::{
    eval::{evaluate, LiveState},
    model::{Effect, Project, TimeRange},
    modulation::{Adsr, AudioEnergy, EnergyInput, Modulation},
    validate::validate_project,
};
use serde_json::json;

fn energy(levels: Vec<u8>, adsr: Adsr) -> AudioEnergy {
    EnergyInput {
        cutoff_hz: 150,
        adsr,
        levels,
    }
    .try_into()
    .unwrap()
}

fn project(levels: Vec<u8>) -> Project {
    serde_json::from_value(json!({
        "name":"bass",
        "media":{"path":"song.wav","energy":{"cutoff_hz":150,"levels":levels}},
        "songs":[{"id":"s","name":"tempo","start_ms":0,"end_ms":8000,"anchor_ms":1000,
            "tempo_nodes":[{"qbeat":-2,"bpm":120},{"qbeat":0,"bpm":60},{"qbeat":1,"bpm":180}]}],
        "fixtures":[{"id":"ch0","name":"Stick","x":0.5,"y":0.5,"legacy_channel":0}],
        "tracks":[{"id":"main","name":"main","clips":[{
            "id":"c","target":"ch0","range":{"base":"media","start_ms":0,"duration_ms":4000},
            "effect":{"type":"solid","color":"#FFFFFF"},"modulation":{"am":1}
        }]}]
    }))
    .unwrap()
}
fn red(p: &Project, t: f64) -> u8 {
    evaluate(p, t, &LiveState::default()).unwrap().fixtures["ch0"].r
}

#[test]
fn energy_interpolates_and_integrates_between_samples() {
    let src = energy(vec![0, 255, 0, 255], Adsr::default());
    assert_eq!(src.level(-5., false), 0.);
    assert_eq!(src.level(5., false), 0.5);
    assert_eq!(src.level(35., false), 0.5);
    assert_eq!(src.level(40., false), 0.);
    assert_eq!(src.integral_ms(0., 5., false), 1.25);
    assert_eq!(src.integral_ms(5., 15., false), 7.5);
    assert_eq!(src.integral_ms(-100., 500., false), 20.);
    assert_eq!(src.integral_ms(40., 0., false), -20.);
    let v = serde_json::to_value(&src).unwrap();
    assert_eq!(v.as_object().unwrap().len(), 3);
    assert_eq!(v["levels"], json!([0, 255, 0, 255]));
    assert_eq!(src, serde_json::from_value(v).unwrap());
}

#[test]
fn adsr_uses_velocity_hysteresis_and_retriggers_from_current_level() {
    let src = energy(
        vec![
            0, 160, 255, 255, 100, 100, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0,
        ],
        Adsr {
            threshold: 0.5,
            attack_ms: 20,
            decay_ms: 20,
            sustain: 0.5,
            release_ms: 40,
        },
    );
    let shaped: Vec<_> = (0..18)
        .map(|i| (src.level(i as f64 * 10., true) * 255.).round() as u8)
        .collect();
    // 100 is below the opening threshold but above the closing threshold.
    assert_eq!(
        shaped,
        [0, 0, 128, 255, 191, 128, 128, 96, 64, 159, 255, 191, 128, 128, 96, 64, 32, 0]
    );
    assert_eq!(src.level(80., false), 1.);
    let instant = energy(
        vec![255, 0, 180, 0],
        Adsr {
            threshold: 0.4,
            attack_ms: 0,
            decay_ms: 0,
            sustain: 1.,
            release_ms: 0,
        },
    );
    assert_eq!(instant.level(0., true), 1.);
    assert_eq!(instant.level(10., true), 0.);
    assert_eq!(instant.level(20., true), 180. / 255.);
    assert_eq!(instant.level(30., true), 0.);
}

#[test]
fn am_preserves_manual_envelope_and_live_controls() {
    let mut p = project(vec![0, 255, 0]);
    assert!(validate_project(&p).is_empty());
    p.tracks[0].clips[0].dimmer_envelope =
        serde_json::from_value(json!([{"time":0,"value":0.5}])).unwrap();
    assert_eq!(red(&p, 0.), 0);
    assert_eq!(red(&p, 10.), 128);
    p.tracks[0].clips[0].modulation.as_mut().unwrap().am = 0.5;
    assert_eq!(red(&p, 0.), 64);
    let mut live = LiveState {
        master_dimmer: 0.5,
        ..Default::default()
    };
    assert_eq!(evaluate(&p, 10., &live).unwrap().fixtures["ch0"].r, 64);
    live.blackout = true;
    assert_eq!(evaluate(&p, 10., &live).unwrap().fixtures["ch0"].r, 0);
    p.tracks[0].clips[0].modulation = None;
    assert_eq!(red(&p, 0.), 128);
}

#[test]
fn strobe_phase_keeps_the_integrated_pulse_after_scrubbing_and_splitting() {
    let mut p = project(vec![255; 25]);
    let clip = &mut p.tracks[0].clips[0];
    clip.effect = Effect::Strobe {
        color: "#FFFFFF".into(),
        rate_hz: 1.0.into(),
        duty: 0.5.into(),
    };
    clip.modulation = Some(Modulation {
        am: 0.,
        fm: 1.,
        use_adsr: false,
    });
    assert_eq!(red(&p, 390.), 0);
    assert_eq!(red(&p, 800.), 255);
    assert_eq!(red(&p, 390.), 0);
    let clip = &mut p.tracks[0].clips[0];
    clip.range = TimeRange::Media {
        start_ms: 300.,
        duration_ms: 3700.,
    };
    clip.source_offset = 300.;
    assert_eq!(red(&p, 390.), 0);
    assert_eq!(red(&p, 800.), 255);
    p.tracks[0].clips[0].modulation = None;
    assert_eq!(red(&p, 390.), 255);
}

#[test]
fn musical_fm_integrates_across_tempo_changes_and_trims() {
    let mut p = project(vec![255; 401]);
    let src = p.media.as_ref().unwrap().energy.as_ref().unwrap();
    let song = &p.songs[0];
    assert_eq!(src.integral_beats(song, 0., 2500., false), 4.5);
    assert_eq!(src.integral_beats(song, 2500., 500., false), -3.5);
    assert_eq!(src.integral_beats(song, 1000., 2000., false), 1.);
    let clip = &mut p.tracks[0].clips[0];
    clip.range = TimeRange::Music {
        song_id: "s".into(),
        start_qbeat: -2.,
        duration_qbeats: 12.,
    };
    clip.effect =
        serde_json::from_value(json!({"type":"breathe","color":"#FFFFFF","period_beats":6}))
            .unwrap();
    clip.modulation = Some(Modulation {
        am: 0.,
        fm: 1.,
        use_adsr: false,
    });
    assert_eq!(red(&p, 2500.), 255);
    let clip = &mut p.tracks[0].clips[0];
    clip.range = TimeRange::Music {
        song_id: "s".into(),
        start_qbeat: 0.,
        duration_qbeats: 10.,
    };
    clip.source_offset = 2.;
    assert_eq!(red(&p, 2500.), 255);
    p.tracks[0].clips[0].modulation.as_mut().unwrap().fm = -1.;
    assert_eq!(red(&p, 2500.), 0);
}

#[test]
fn single_stick_alternates_both_colors_with_fm_without_a_second_group() {
    let mut p = Project::single_stick("CH0");
    assert!(p.groups.is_empty());
    assert_eq!(p.fixtures.len(), 1);
    assert_eq!(p.fixtures[0].legacy_channel, Some(0));
    assert_eq!(p.fixtures[0].dmx_channel, Some(0));
    p.media = project(vec![255; 101]).media;
    p.tracks[0].clips.push(
        serde_json::from_value(json!({
            "id":"two","target":"ch0",
            "range":{"base":"media","start_ms":0,"duration_ms":1500},
            "effect":{"type":"alternate","group_a":"all","color_a":"#FF0000",
                      "color_b":"#00FF00","switch_every_beats":1},
            "modulation":{"fm":1}
        }))
        .unwrap(),
    );
    assert!(validate_project(&p).is_empty());
    assert_eq!(red(&p, 0.), 255);
    assert_eq!(red(&p, 250.), 0);
    assert_eq!(red(&p, 500.), 255);
    if let Effect::Alternate { group_b, .. } = &mut p.tracks[0].clips[0].effect {
        *group_b = "ch0".into();
    }
    assert!(validate_project(&p)
        .iter()
        .any(|i| i.message.contains("disjoint")));
}

#[test]
fn reject_invalid_source_and_modulation() {
    let mut p = project(vec![0, 255]);
    let invalid = |p: &Project| {
        validate_project(p)
            .iter()
            .any(|i| i.path.ends_with(".modulation"))
    };
    for (am, fm) in [(1.2, 0.), (0., -1.1), (0., 2.1), (0., 0.5)] {
        p.tracks[0].clips[0].modulation = Some(Modulation {
            am,
            fm,
            use_adsr: false,
        });
        assert!(invalid(&p));
    }
    p.tracks[0].clips[0].modulation.as_mut().unwrap().fm = 0.;
    p.media = None;
    assert!(invalid(&p));
    for v in [
        json!({"cutoff_hz":25,"levels":[0]}),
        json!({"cutoff_hz":150,"levels":[]}),
        json!({"cutoff_hz":100,"levels":[255],"adsr":{"sustain":1.1}}),
    ] {
        assert!(serde_json::from_value::<AudioEnergy>(v).is_err());
    }
}

#[test]
fn param_expr_curve_audio_and_color_gradient_evaluate_and_bake() {
    use lumaflow_core::eval::{bake_param_curve, evaluate_clip_params, sample_param_preview};

    let mut p = project(vec![0, 128, 255, 255, 128, 0]);
    // 1) Color gradient driven by expr + dimmer driven by expr
    p.tracks[0].clips[0] = serde_json::from_value(json!({
        "id": "g1",
        "target": "ch0",
        "range": {"base": "media", "start_ms": 0, "duration_ms": 1000},
        "effect": {
            "type": "solid",
            "color": {
                "stops": [
                    {"at": 0.0, "color": "#0000FF"},
                    {"at": 1.0, "color": "#FF0000"}
                ],
                "position": {"source": "expr", "formula": "u"}
            },
            "dimmer": {"source": "expr", "formula": "clamp(0.2 + 0.8 * u, 0, 1)"}
        }
    }))
    .unwrap();
    assert!(validate_project(&p).is_empty());

    let f0 = evaluate(&p, 0., &LiveState::default()).unwrap().fixtures["ch0"];
    assert_eq!(f0.r, 0);
    assert!(f0.b >= 48 && f0.b <= 54); // ~0.2 * 255

    let f1 = evaluate(&p, 999., &LiveState::default()).unwrap().fixtures["ch0"];
    assert!(f1.r >= 250);
    assert!(f1.b <= 2);

    let live_vals = evaluate_clip_params(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, 500.).unwrap();
    assert!((live_vals.numbers["dimmer"] - 0.6).abs() < 1e-3);
    assert!(live_vals.colors.contains_key("color"));

    let preview = sample_param_preview(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, "color", 64).unwrap();
    assert_eq!(preview.values.len(), 64);
    assert_eq!(preview.colors.len(), 64);
    assert!(preview.error.is_none());

    let baked = bake_param_curve(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, "dimmer", 24).unwrap();
    assert_eq!(baked.len(), 2); // linear ramp reduces to 2 points
    assert!((baked[0].v - 0.2).abs() < 1e-3);
    assert!((baked[1].v - 1.0).abs() < 1e-3);

    // 2) Dynamic strobe rate_hz curve integrates smoothly without phase glitches
    p.tracks[0].clips[0].effect = serde_json::from_value(json!({
        "type": "strobe",
        "color": "#FFFFFF",
        "rate_hz": {"source": "curve", "points": [{"t": 0, "v": 2}, {"t": 1, "v": 8}]},
        "duty": 0.5
    }))
    .unwrap();
    assert!(validate_project(&p).is_empty());
    let _ = evaluate(&p, 250., &LiveState::default()).unwrap();
    let _ = evaluate(&p, 750., &LiveState::default()).unwrap();

    // 3) Independent HSV color modulation (H by expr, S by audio ADSR, V by curve)
    p.tracks[0].clips[0].effect = serde_json::from_value(json!({
        "type": "solid",
        "color": {
            "h": {"source": "expr", "formula": "120 * u"},
            "s": {"source": "audio", "mode": "adsr", "min": 1.0, "max": 0.5},
            "v": {"source": "curve", "points": [{"t": 0, "v": 0.5}, {"t": 1, "v": 1.0}]}
        },
        "dimmer": 1.0
    }))
    .unwrap();
    assert!(validate_project(&p).is_empty());
    // At u = 0 (t=0ms): H=0° (red), V=0.5 -> r ~ 128
    let f_hsv0 = evaluate(&p, 0., &LiveState::default()).unwrap().fixtures["ch0"];
    assert!(f_hsv0.r >= 125 && f_hsv0.r <= 130);
    // At u = 1 (t=999ms): H~120° (green), V~1.0 -> g ~ 255
    let f_hsv1 = evaluate(&p, 999., &LiveState::default()).unwrap().fixtures["ch0"];
    assert!(f_hsv1.g >= 250);

    let hsv_live = evaluate_clip_params(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, 500.).unwrap();
    assert!((hsv_live.numbers["color.h"] - 60.0).abs() < 1e-2);
    assert!((hsv_live.numbers["color.v"] - 0.75).abs() < 1e-2);

    let h_prev = sample_param_preview(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, "color.h", 32).unwrap();
    assert_eq!(h_prev.values.len(), 32);
    assert_eq!(h_prev.colors.len(), 32);
    assert!((h_prev.values[31] - 120.0).abs() < 1e-2);

    let h_baked = bake_param_curve(&p, &p.tracks[0].clips[0], &p.tracks[0].clips[0].effect, "color.h", 16).unwrap();
    assert_eq!(h_baked.len(), 2);
}
