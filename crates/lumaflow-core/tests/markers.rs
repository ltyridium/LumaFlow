use lumaflow_core::{model::Project, validate::validate_project};
use serde_json::json;

fn demo() -> Project {
    serde_json::from_value(json!({
        "version": 2,
        "name": "Show",
        "songs": [{
            "id": "song", "name": "Demo", "start_ms": 0, "end_ms": 80000,
            "anchor_ms": 0, "tempo_nodes": [{"qbeat":0,"bpm":120}]
        }]
    }))
    .unwrap()
}

#[test]
fn old_projects_round_trip_without_markers() {
    let p = demo();
    assert!(p.songs[0].markers.is_empty());
    assert!(serde_json::to_value(p).unwrap()["songs"][0]
        .get("markers")
        .is_none());
}

#[test]
fn marks_are_ordered_and_track_pickup_tempo_and_song_end() {
    let mut doc = serde_json::to_value(demo()).unwrap();
    let song = &mut doc["songs"][0];
    song["anchor_ms"] = json!(1000);
    song["tempo_nodes"] = json!([{"qbeat":0,"bpm":120},{"qbeat":2,"bpm":60}]);
    song["markers"] = json!([
        {"id":"b","name":"副歌","qbeat":4},
        {"id":"a","name":"引子","qbeat":-2}
    ]);
    let mut p: Project = serde_json::from_value(doc).unwrap();
    assert!(validate_project(&p).is_empty());
    let song = &mut p.songs[0];
    let spans: Vec<_> = song.marker_spans().collect();
    assert_eq!(spans[0].name, "引子");
    assert_eq!(spans[0].start_ms, 0.);
    assert_eq!(spans[0].end_ms, 4000.);
    assert_eq!(spans[1].start_ms, spans[0].end_ms);
    assert_eq!(spans[1].end_ms, song.end_ms);
    song.tempo_nodes[1].bpm = 120.;
    assert_eq!(song.marker_spans().nth(1).unwrap().start_ms, 3000.);
}

#[test]
fn invalid_markers_identify_their_fields() {
    let mut doc = serde_json::to_value(demo()).unwrap();
    doc["songs"][0]["markers"] = json!([
        {"id":"m","name":"主歌","qbeat":0},
        {"id":"m","name":"  ","qbeat":0},
        {"id":"end","name":"尾奏","qbeat":160}
    ]);
    let p: Project = serde_json::from_value(doc).unwrap();
    let issues = validate_project(&p);
    for suffix in ["[1].id", "[1].name", "[1].qbeat", "[2].qbeat"] {
        assert!(issues
            .iter()
            .any(|issue| issue.path == format!("$.songs[0].markers{suffix}")));
    }
}
