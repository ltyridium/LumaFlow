use lumaflow_core::{
    batch,
    eval::{evaluate, evaluate_clip_params, sample_param_preview, Frame, GroupOverride, LiveState},
    legacy::{default_sources, export_csv, LegacyFrame},
    model::{effect_catalog, Effect, Project, Rgb, TimeRange},
    output::{Output, OutputTarget},
    protocol::{encode_dmx_rgb565_payload, frame_to_legacy_10ch},
    validate::validate_project,
};
use serde_json::json;

const BLUE: Rgb = Rgb::new(102, 204, 255);

fn show(mode: u8, start_ms: f64, duration_ms: f64) -> Project {
    let mut p = Project::empty("blink");
    p.tracks[0].clips.push(
        serde_json::from_value(json!({
            "id":"blink","target":"left",
            "range":{"base":"media","start_ms":start_ms,"duration_ms":duration_ms},
            "effect":{"type":"legacy_blink","mode":mode,"color":"preset:blue"}
        }))
        .unwrap(),
    );
    p
}

fn at(p: &Project, ms: f64) -> Frame {
    evaluate(p, ms, &LiveState::default()).unwrap()
}

#[test]
fn absolute_half_open_edges_and_scrubbing() {
    for (mode, half) in [(1, 550.), (2, 160.), (3, 80.)] {
        for start in [10.1, 251312.9645, 8047831.77777] {
            let end = start + 10002. * half;
            let p = show(mode, start, end - start);
            assert!(validate_project(&p).is_empty());
            for ms in [start.next_down(), end] {
                let f = at(&p, ms);
                assert_eq!(f.fixtures["left"], Rgb::BLACK);
                assert!(f.legacy_blink_dark.is_empty() && f.legacy_functions.is_empty());
                assert!(serde_json::to_value(&f)
                    .unwrap()
                    .get("legacy_blink_dark")
                    .is_none());
            }
            assert_eq!(at(&p, start).legacy_blink_dark["left"], false);
            for n in [1, 2, 3, 10001, 10000, 17, 1] {
                let edge = start + f64::from(n) * half;
                let dark = n % 2 != 0;
                for (ms, expected) in [
                    (edge.next_down(), !dark),
                    (edge, dark),
                    (edge.next_up(), dark),
                ] {
                    let f = at(&p, ms);
                    assert_eq!(f.fixtures["left"], BLUE);
                    assert_eq!(f.legacy_functions["left"], mode);
                    assert_eq!(f.legacy_blink_dark["left"], expected, "{start} {ms} {n}");
                    assert_eq!(f.legacy_blink_dark.len(), 1);
                    assert_eq!(
                        f.display_rgb("left"),
                        Some(if expected { Rgb::BLACK } else { BLUE })
                    );
                }
            }
        }
    }
}

#[test]
fn media_trim_and_musical_offset_preserve_hardware_time() {
    let mut p = show(3, 125., 1000.);
    p.tracks[0].clips[0].source_offset = 125.;
    assert!(at(&p, 125.).legacy_blink_dark["left"]);
    assert!(!at(&p, 160.).legacy_blink_dark["left"]);
    p.songs.push(
        serde_json::from_value(json!({
            "id":"s","name":"s","start_ms":0,"end_ms":4000,"anchor_ms":0,
            "tempo_nodes":[{"qbeat":0,"bpm":120},{"qbeat":1,"bpm":60}]
        }))
        .unwrap(),
    );
    p.tracks[0].clips[0].range = TimeRange::Music {
        song_id: "s".into(),
        start_qbeat: 1.,
        duration_qbeats: 1.,
    };
    p.tracks[0].clips[0].source_offset = 0.25; // source is at 375 ms
    assert!(at(&p, 500.).legacy_blink_dark["left"]);
    assert!(!at(&p, 535.).legacy_blink_dark["left"]);
    assert!(at(&p, 615.).legacy_blink_dark["left"]);
    batch::apply(
        &mut p,
        vec![json!({"op":"stretch","id":"blink","factor":2})],
    )
    .unwrap();
    assert!(matches!(
        p.tracks[0].clips[0].effect,
        Effect::LegacyBlink { mode: 3, .. }
    ));
}

#[test]
fn overlay_blackout_and_fallback_to_raw_commands() {
    let mut p = show(2, 10., 400.);
    p.tracks[0].legacy = Some(
        vec![LegacyFrame {
            time_ms: 0.,
            channels: [[11, 15, 0, 0]; 10],
        }]
        .into(),
    );
    let active = at(&p, 180.);
    assert!(active.legacy_blink_dark["left"]);
    assert_eq!(active.legacy_functions["left"], 2);
    assert_eq!(active.legacy_functions["right"], 11);
    assert!(!active.legacy_blink_dark.contains_key("right"));
    let mut preview = active.clone();
    let ble = Output {
        target: OutputTarget::BleState,
        source: Some("left".into()),
    };
    ble.preview(&p, &mut preview).unwrap();
    assert!(preview.legacy_functions.is_empty() && preview.legacy_blink_dark.is_empty());
    assert!(preview.fixtures.values().all(|c| *c == Rgb::BLACK));
    let ended = at(&p, 410.);
    assert_eq!(ended.legacy_functions["left"], 11);
    assert_eq!(ended.display_rgb("left"), Some(Rgb::new(255, 0, 0)));
    assert!(ended.legacy_blink_dark.is_empty());
    let old_frame = serde_json::to_value(&ended).unwrap();
    assert_eq!(serde_json::from_value::<Frame>(old_frame).unwrap(), ended);

    p.tracks[0].clips.push(
        serde_json::from_value(json!({
            "id":"cover","target":"left",
            "range":{"base":"media","start_ms":200,"duration_ms":50},
            "effect":{"type":"solid","color":"#00FF00"}
        }))
        .unwrap(),
    );
    let covered = at(&p, 200.);
    assert_eq!(covered.fixtures["left"], Rgb::new(0, 255, 0));
    assert!(!covered.legacy_functions.contains_key("left"));
    assert!(covered.legacy_blink_dark.is_empty());
    assert!(at(&p, 250.).legacy_blink_dark["left"]);

    let mut live = LiveState::default();
    live.group_overrides.push(GroupOverride {
        target: "left".into(),
        color: BLUE,
        alpha: 0.5,
        dimmer: 1.,
    });
    let manual = evaluate(&p, 250., &live).unwrap();
    assert!(manual.legacy_blink_dark.is_empty());
    assert!(!manual.legacy_functions.contains_key("left"));
    live.group_overrides.clear();
    live.blackout = true;
    let off = evaluate(&p, 250., &live).unwrap();
    assert!(off.legacy_blink_dark.is_empty() && off.legacy_functions.is_empty());
    assert_eq!(frame_to_legacy_10ch(&p, &off), [(0, Rgb::BLACK); 10]);
}

#[test]
fn transmit_functions_on_legacy_links_and_gate_rgb_only_links() {
    use OutputTarget::*;
    let p = show(3, 0., 200.);
    let on = at(&p, 0.);
    let dark = at(&p, 100.);
    for target in [Rf433, TlvD8, BleState, Dmx128, Dmx240] {
        let output = Output {
            target,
            source: Some("left".into()),
        };
        let lit_bytes = output.encode(&p, &on, 1, 1).unwrap().bytes;
        let bytes = output.encode(&p, &dark, 1, 1).unwrap().bytes;
        let mut preview = dark.clone();
        output.preview(&p, &mut preview).unwrap();
        match target {
            Rf433 | TlvD8 => {
                assert_eq!(lit_bytes, bytes);
                assert_eq!(preview.fixtures["left"], BLUE);
                if target == Rf433 {
                    assert_eq!(bytes[1] >> 6, 3);
                } else {
                    assert_eq!(&bytes[4..6], &[0x36, 0xcf]);
                }
            }
            Dmx128 | Dmx240 => {
                assert_ne!(lit_bytes, bytes);
                assert_eq!(&bytes[4..6], &[0, 0]);
                assert_eq!(preview.fixtures["left"], Rgb::BLACK);
            }
            BleState => {
                assert_eq!(&lit_bytes[4..7], &[102, 204, 255]);
                assert_eq!(&bytes[4..7], &[0, 0, 0]);
                assert!(preview.fixtures.values().all(|c| *c == Rgb::BLACK));
            }
        }
    }
    assert_eq!(encode_dmx_rgb565_payload(&p, &dark, 4), vec![0; 4]);
    let mut data = Vec::new();
    export_csv(&p, &mut data, 10., &default_sources(&p)).unwrap();
    let csv = String::from_utf8(data).unwrap();
    assert!(csv.lines().nth(2).unwrap().starts_with("100,3,6,12,15,"));
    assert!(csv.lines().nth(3).unwrap().starts_with("200,0,0,0,0,"));
}

#[test]
fn modes_are_validated_and_color_supports_dynamic_parameters() {
    for invalid in [0, 4, 10, 11, 255] {
        let p = show(invalid, 0., 1000.);
        assert!(validate_project(&p)
            .iter()
            .any(|v| v.path.ends_with(".effect.mode")));
        assert!(evaluate(&p, 0., &LiveState::default()).is_err());
    }
    assert!(effect_catalog()
        .iter()
        .any(|e| e.effect_type == "legacy_blink"));
    let mut p = show(1, 0., 1000.);
    let effect = json!({"type":"legacy_blink","mode":1,"color":{
        "h":{"source":"expr","formula":"120 * u"},"s":1.0,"v":1.0
    }});
    p.tracks[0].clips[0].effect = serde_json::from_value(effect.clone()).unwrap();
    let c = &p.tracks[0].clips[0];
    assert_eq!(serde_json::to_value(&c.effect).unwrap(), effect);
    assert!(validate_project(&p).is_empty());
    let values = evaluate_clip_params(&p, c, &c.effect, 500.).unwrap();
    assert_eq!(values.numbers["mode"], 1.);
    assert_eq!(values.numbers["color.h"], 60.);
    let preview = sample_param_preview(&p, c, &c.effect, "color", 16).unwrap();
    assert_eq!(preview.colors.len(), 16);
    assert_eq!(at(&p, 0.).fixtures["left"], Rgb::new(255, 0, 0));
    let dark = at(&p, 750.);
    assert!(dark.legacy_blink_dark["left"]);
    assert_eq!(dark.fixtures["left"].g, 255);
}
