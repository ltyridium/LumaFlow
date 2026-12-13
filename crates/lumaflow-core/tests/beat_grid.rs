use lumaflow_core::{
    eval::{bake_param_curve, evaluate, evaluate_clip_params, sample_param_preview, LiveState},
    model::{Interpolation, Project, TimeRange},
    param::eval_curve,
};
use serde_json::json;

fn replay() -> Project {
    // 夏虫 · 双色交替 · 2步 × 31. The cut is 13.75 ms after beat 254.
    serde_json::from_value(json!({
        "name":"夏虫",
        "songs":[{"id":"part_12","name":"夏虫","start_ms":1655014.23,"end_ms":1909800,
            "anchor_ms":1655292.23,"tempo_nodes":[{"qbeat":0,"bpm":82}]}],
        "fixtures":[{"id":"ch0","name":"Stick","x":0.5,"y":0.5}],
        "tracks":[{"id":"main","name":"main","clips":[{
            "id":"pulse_0038","target":"all",
            "range":{"base":"media","start_ms":1841159.638,"duration_ms":45511.309},
            "effect":{"type":"solid","color":{"stops":[
                {"at":0,"color":"#00FFFF"},{"at":1,"color":"#FF6600"}],
                "position":{"source":"expr","formula":"step(0.5, fract(beat*0.25))"}}}
        }]}]
    }))
    .unwrap()
}

fn red(p: &Project, ms: f64) -> u8 {
    evaluate(p, ms, &LiveState::default()).unwrap().fixtures["ch0"].r
}

#[test]
fn step_on_real_song_grid_matches_playback_readout_preview_and_baking() {
    let p = replay();
    let song = &p.songs[0];
    let c = &p.tracks[0].clips[0];
    let preview = sample_param_preview(&p, c, &c.effect, "color", 180).unwrap();
    assert_eq!(preview.beats[0].1, "64.4");
    assert_eq!(preview.beats[1].1, "65");
    assert_eq!(preview.steps.len(), 32);
    let baked = bake_param_curve(&p, c, &c.effect, "color", 32).unwrap();
    assert_eq!(baked.len(), 32);
    assert!(baked.iter().all(|k| k.interp == Interpolation::Hold));
    for i in 1..32 {
        let beat = (254 + i * 2) as f64;
        let ms = song.qbeat_to_media_ms(beat);
        let u = (ms - preview.start_ms) / (preview.end_ms - preview.start_ms);
        let v = f64::from(i % 2 == 0);
        let live = evaluate_clip_params(&p, c, &c.effect, ms).unwrap();
        assert_eq!(live.beat, beat);
        assert_eq!(live.colors["color"], preview.steps[i].2);
        assert_eq!(preview.steps[i].1, v);
        assert!((preview.steps[i].0 - u).abs() < 1e-9);
        assert_eq!(eval_curve(&baked, u), v);
        assert_eq!(eval_curve(&baked, u - 1e-6), 1. - v);
        assert_eq!(red(&p, ms - 0.01), ((1. - v) * 255.) as u8);
        assert_eq!(red(&p, ms), (v * 255.) as u8);
        assert_eq!(red(&p, ms + 0.01), (v * 255.) as u8);
    }
    let mut baked_clip = c.clone();
    baked_clip.effect = serde_json::from_value(json!({
        "type":"solid","color":{"stops":[{"at":0,"color":"#00FFFF"},{"at":1,"color":"#FF6600"}],
        "position":{"source":"curve","points":baked}}
    }))
    .unwrap();
    let after = sample_param_preview(&p, &baked_clip, &baked_clip.effect, "color", 16).unwrap();
    assert_eq!(preview.steps, after.steps);
}

#[test]
fn both_clip_bases_follow_pickups_tempo_meter_and_the_next_song() {
    let mut p = replay();
    p.songs = serde_json::from_value(json!([
        {"id":"a","name":"A","start_ms":500,"end_ms":3500,"anchor_ms":1000,
          "meter":{"numerator":6,"denominator":8},
          "tempo_nodes":[{"qbeat":0,"bpm":120},{"qbeat":2,"bpm":60}]},
        {"id":"b","name":"B","start_ms":4000,"end_ms":8000,"anchor_ms":4000,
          "tempo_nodes":[{"qbeat":0,"bpm":90}]}
    ]))
    .unwrap();
    for (range, offset) in [
        (
            TimeRange::Media {
                start_ms: 600.,
                duration_ms: 6400.,
            },
            120.,
        ),
        (
            TimeRange::Music {
                song_id: "a".into(),
                start_qbeat: -0.8,
                duration_qbeats: 7.8,
            },
            0.24,
        ),
    ] {
        let c = &mut p.tracks[0].clips[0];
        c.range = range;
        c.source_offset = offset;
        c.effect = serde_json::from_value(json!({"type":"solid","color":"#FFFFFF",
            "dimmer":{"source":"expr","formula":"bar"}}))
        .unwrap();
        let c = &p.tracks[0].clips[0];
        let live = |ms| evaluate_clip_params(&p, c, &c.effect, ms).unwrap();
        assert_eq!(live(750.).beat, -1.);
        assert_eq!(live(1000.).beat, 0.);
        assert_eq!(live(1750.).beat, 3.);
        assert_eq!(live(1750.).numbers["dimmer"], 0.5);
        assert_eq!(live(2500.).beat, 5.);
        assert_eq!(live(3000.).numbers["dimmer"], 1.);
        assert!((live(3500.).beat - 6.04).abs() < 1e-10);
        assert_eq!(live(4000.).beat, 0.);
        assert_eq!(live(6000.).beat, 3.);
        assert_eq!(live(6000.).numbers["dimmer"], 0.75);
        let view = sample_param_preview(&p, c, &c.effect, "dimmer", 32).unwrap();
        let labels: Vec<_> = view.beats.iter().map(|(_, s)| s.as_str()).collect();
        assert_eq!(
            &labels[..9],
            &["0.6", "1", "1.2", "1.3", "1.4", "1.5", "1.6", "2", "1"]
        );
    }
}

#[test]
fn native_media_cycles_follow_the_same_beat_as_their_phase_parameter() {
    let mut p = replay();
    let t = p.songs[0].qbeat_to_media_ms(256.);
    for interval in [json!(2), json!({"source":"expr","formula":"2"})] {
        p.tracks[0].clips[0].effect = serde_json::from_value(json!({
            "type":"alternate","group_a":"all","color_a":"#00FFFF","color_b":"#FF6600",
            "switch_every_beats": interval
        }))
        .unwrap();
        assert_eq!(red(&p, t - 1.), 255);
        assert_eq!(red(&p, t), 0);
        assert_eq!(red(&p, t + 1.), 0);
    }
    p.tracks[0].clips[0].effect = serde_json::from_value(json!({
        "type":"breathe","color":"#FFFFFF","period_beats":9.8,
        "phase":{"source":"expr","formula":"fract(0.5-beat/9.8)"}
    }))
    .unwrap();
    for time in [t, t + 500., t + 1800.] {
        assert_eq!(red(&p, time), 255);
    }
}
