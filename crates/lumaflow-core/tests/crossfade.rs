use lumaflow_core::{
    eval::{evaluate, LiveState},
    model::{Project, Rgb},
    validate::validate_project,
};
use serde_json::json;

fn overlap(from: &str, to: &str) -> Project {
    let mut p = Project::empty("Crossfade");
    p.tracks[0].clips = serde_json::from_value(json!([
        {"id":"a","target":"all","range":{"base":"media","start_ms":0,"duration_ms":2000},
         "effect":{"type":"solid","color":from}},
        {"id":"b","target":"all","range":{"base":"media","start_ms":1000,"duration_ms":2000},
         "source_offset":250,"fade_in_ms":1000,"fade_out_ms":200,
         "effect":{"type":"solid","color":to}}
    ]))
    .unwrap();
    p
}

fn color(p: &Project, ms: f64) -> Rgb {
    evaluate(p, ms, &LiveState::default()).unwrap().fixtures["left"]
}

#[test]
fn old_fades_stay_linear_and_omit_the_curve() {
    let p = overlap("#FF0000", "#0000FF");
    assert!(json!(p.tracks[0].clips[1]).get("fade_in_curve").is_none());
    assert_eq!(color(&p, 1250.), Rgb::new(191, 0, 64));
    assert_eq!(color(&p, 2900.), Rgb::new(0, 0, 128));
}

#[test]
fn crossfade_uses_overlap_time_and_allows_holds_and_local_reversals() {
    let mut p = overlap("#FF0000", "#0000FF");
    p.tracks[0].clips[1].fade_in_curve = serde_json::from_value(json!([
        {"t":0,"v":0,"interp":"hold"}, {"t":0.25,"v":0.8},
        {"t":0.5,"v":0.6,"interp":"ease_in_out"}, {"t":1,"v":1}
    ]))
    .unwrap();
    assert!(validate_project(&p).is_empty());
    assert_eq!(p, serde_json::from_value::<Project>(json!(p)).unwrap());
    assert_eq!(color(&p, 1249.99), Rgb::new(255, 0, 0));
    assert_eq!(color(&p, 1250.), Rgb::new(51, 0, 204));
    assert_eq!(color(&p, 1500.), Rgb::new(102, 0, 153));
    assert_eq!(color(&p, 1625.), Rgb::new(87, 0, 168));
    assert_eq!(color(&p, 2000.), Rgb::new(0, 0, 255));
    assert_eq!(color(&p, 2900.), Rgb::new(0, 0, 128));
}

#[test]
fn fading_to_black_applies_opacity_once_and_rounds_at_output() {
    let mut p = overlap("#FF8800", "#000000");
    p.tracks[0].clips[1].fade_in_curve = serde_json::from_value(json!([
        {"t":0,"v":0}, {"t":0.25,"v":0.996}, {"t":0.5,"v":0.998},
        {"t":0.75,"v":0.999}, {"t":1,"v":1}
    ]))
    .unwrap();
    assert_eq!(color(&p, 1250.), Rgb::new(1, 1, 0));
    assert_eq!(color(&p, 1500.), Rgb::new(1, 0, 0));
    assert_eq!(color(&p, 1750.), Rgb::BLACK);
}

#[test]
fn only_active_curves_require_unit_endpoints_ordered_times_and_bounded_values() {
    let mut p = overlap("#FF0000", "#0000FF");
    for points in [
        vec![(0., 0.)],
        vec![(0.1, 0.), (1., 1.)],
        vec![(0., 0.1), (1., 1.)],
        vec![(0., 0.), (0.9, 1.)],
        vec![(0., 0.), (1., 0.9)],
        vec![(0., 0.), (0.5, 0.4), (0.5, 0.6), (1., 1.)],
        vec![(0., 0.), (0.7, 0.4), (0.4, 0.6), (1., 1.)],
        vec![(0., 0.), (0.5, -0.01), (1., 1.)],
        vec![(0., 0.), (0.5, 1.01), (1., 1.)],
    ] {
        p.tracks[0].clips[1].fade_in_curve = points
            .into_iter()
            .map(|(t, v)| lumaflow_core::param::CurvePoint {
                t,
                v,
                interp: Default::default(),
            })
            .collect();
        let issues = validate_project(&p);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].path, "$.tracks[0].clips[1].fade_in_curve");
    }
    p.tracks[0].clips[1].fade_in_ms = 0.;
    assert!(validate_project(&p).is_empty());
    assert_eq!(color(&p, 1000.), Rgb::new(0, 0, 255));
}
