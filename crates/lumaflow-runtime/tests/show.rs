#![cfg(feature = "console")]

use lumaflow_core::{
    model::{MediaRef, Project},
    output::Output,
    package::{self, Mode},
};
use lumaflow_runtime::api::{control, open_show, status};
use serde_json::Value;
use std::{
    fs::{self, File},
    path::Path,
};

#[test]
fn exported_show_runs_with_verified_media() {
    let root = std::env::temp_dir().join(format!("lf-show-{}", std::process::id()));
    let cache = root.join("cache");
    fs::create_dir_all(&root).unwrap();
    let mut project: Project =
        serde_json::from_str(include_str!("../../../examples/demo_multisong.luma")).unwrap();
    project.media = Some(MediaRef {
        path: "concert.wav".into(),
        energy: Some(serde_json::from_value(serde_json::json!({
            "cutoff_hz":150, "levels":[0, 255, 30, 0]
        })).unwrap()),
        duration_ms: None,
        sha256: None,
    });
    project.tracks[0].clips[0].modulation = Some(lumaflow_core::modulation::Modulation {
        am: 1., fm: 0.5, use_adsr: true,
    });
    let media = &b"concert data for checksum"[..];
    let linked = root.join("concert.wav");
    fs::write(&linked, media).unwrap();
    let load = |path: &Path, external: Option<&Path>| -> Result<Value, String> {
        let response = open_show(
            path.display().to_string(),
            cache.display().to_string(),
            external.map(|p| p.display().to_string()),
        )?;
        Ok(serde_json::from_str(&response).unwrap())
    };
    let full = root.join("full.lumashow");
    let lite = root.join("lite.lumashow");
    for (path, mode) in [(&full, Mode::Full), (&lite, Mode::Lite)] {
        package::export(
            File::create(path).unwrap(),
            &project,
            mode,
            Output::default(),
            Some(&mut &media[..]),
        )
        .unwrap();
    }
    let response = load(&full, None).unwrap();
    let path = Path::new(response["project"]["media"]["path"].as_str().unwrap());
    assert_eq!(fs::read(path).unwrap(), media);
    assert_eq!(response["duration"], 160000.0);
    assert!(response["project"]["media"].get("energy").is_none());
    assert_eq!(response["project"]["tracks"][0]["clips"][0]["modulation"]["am"], 1.0);
    fs::write(path, b"damaged cache").unwrap();
    load(&full, None).unwrap();
    assert_eq!(fs::read(path).unwrap(), media);
    assert_eq!(load(&lite, None).unwrap()["relink"], "concert.wav");
    assert!(load(&lite, Some(&full)).unwrap_err().contains("SHA-256"));
    assert_eq!(
        load(&lite, Some(&linked)).unwrap()["project"]["media"]["path"],
        linked.display().to_string()
    );
    control(r#"{"op":"media","ms":63980,"running":false}"#.into()).unwrap();
    control(r#"{"op":"offset","ms":20}"#.into()).unwrap();
    let info: Value = serde_json::from_str(&status()).unwrap();
    assert_eq!(info["state"]["frame"]["time_ms"], 64000);
    assert_eq!(info["active"][0], "chorus_a");
    // The sampled bass has ended. AM at 100% now attenuates the entire clip.
    let dimmed = &info["state"]["frame"]["fixtures"]["left"];
    assert_eq!(dimmed, &serde_json::json!({"r":0, "g":0, "b":0}));
    control(r#"{"op":"play"}"#.into()).unwrap();
    assert!(load(&lite, Some(&linked)).is_err());
    control(r#"{"op":"pause"}"#.into()).unwrap();
    fs::remove_dir_all(root).unwrap();
}
