use lumaflow_core::package::{self, Mode};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct Workspace(PathBuf);

impl Workspace {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "lumaflow-cli-{}-{:?}-{stamp}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir(&dir).unwrap();
        let ws = Self(dir);
        ws.ok(&["init", "show.luma"]);
        ws
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_lumaflow"));
        cmd.current_dir(&self.0).args(args);
        cmd
    }

    fn ok(&self, args: &[&str]) -> Vec<u8> {
        let out = self.command(args).output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        out.stdout
    }

    fn changes(&self, changes: Value) {
        fs::write(self.0.join("changes.json"), changes.to_string()).unwrap();
    }

    fn apply(&self) -> Value {
        serde_json::from_slice(&self.ok(&["apply", "show.luma", "changes.json"])).unwrap()
    }

    fn contents(&self) -> Vec<u8> {
        fs::read(self.0.join("show.luma")).unwrap()
    }

    fn studio_request(&self, args: &[&str], input: &str, reply: Value) -> (Value, Output) {
        let session = self.0.join("session");
        fs::create_dir_all(&session).unwrap();
        let mut child = self
            .command(&["studio", "--session", "session"])
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let start = Instant::now();
        let request = loop {
            if let Some(path) = fs::read_dir(&session)
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .find(|path| path.extension().is_some_and(|ext| ext == "request"))
            {
                break path;
            }
            assert!(child.try_wait().unwrap().is_none());
            assert!(start.elapsed() < Duration::from_secs(5));
            std::thread::sleep(Duration::from_millis(10));
        };
        let message = serde_json::from_slice(&fs::read(&request).unwrap()).unwrap();
        fs::remove_file(&request).unwrap();
        let tmp = request.with_extension("part");
        fs::write(&tmp, reply.to_string()).unwrap();
        fs::rename(tmp, request.with_extension("reply")).unwrap();
        (message, child.wait_with_output().unwrap())
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn guide_prints_the_bundled_documents_outside_the_repository() {
    let ws = Workspace::new();
    assert_eq!(
        ws.ok(&["guide"]),
        include_bytes!("../../../skills/lumaflow/SKILL.md").as_slice()
    );
    assert_eq!(
        ws.ok(&["guide", "--schema"]),
        include_bytes!("../../../skills/lumaflow/references/cli-and-schema.md").as_slice()
    );
}

#[test]
fn project_description_round_trips_and_can_be_cleared() {
    let ws = Workspace::new();
    let original = ws.contents();
    assert!(serde_json::from_slice::<Value>(&original)
        .unwrap()
        .get("description")
        .is_none());

    let note = "官方回放\nhttps://www.bilibili.com/video/BV1B4n4zGEuv";
    ws.changes(json!([{"op":"set","description":note}]));
    assert_eq!(ws.apply()["description"], note);
    let summary: Value =
        serde_json::from_slice(&ws.ok(&["inspect", "show.luma", "--json"])).unwrap();
    assert_eq!(summary["description"], note);

    ws.changes(json!([{"op":"set","description":""}]));
    assert!(ws.apply().get("description").is_none());
    assert_eq!(ws.contents(), original);
}

#[test]
fn energy_retunes_the_saved_source_without_decoding_the_media() {
    let ws = Workspace::new();
    ws.changes(json!([{"op":"set","media":{
        "path":"offline.wav",
        "energy":{"cutoff_hz":180,"adsr":{"threshold":0.38,"release_ms":120},"levels":[1,190,43]}
    }}]));
    ws.apply();
    ws.ok(&["energy","show.luma","--attack-ms","40"]);
    let p:Value = serde_json::from_slice(&ws.contents()).unwrap();
    let source=&p["media"]["energy"];
    assert_eq!(source["cutoff_hz"],180);
    assert_eq!(source["levels"],json!([1,190,43]));
    assert_eq!(source["adsr"]["release_ms"],120);
    assert_eq!(source["adsr"]["attack_ms"],40);
    let before=ws.contents();
    assert!(!ws.command(&["energy","show.luma","--sustain","1.7"]).output().unwrap().status.success());
    assert_eq!(ws.contents(),before);
}

#[test]
fn init_ch0_maps_one_centered_light() {
    let ws = Workspace::new();
    ws.ok(&["init", "stick.luma", "--ch0"]);
    let p: Value = serde_json::from_slice(&ws.ok(&["read", "stick.luma"])).unwrap();
    let fixtures = p["fixtures"].as_array().unwrap();
    assert_eq!(fixtures.len(), 1);
    let lamp = &fixtures[0];
    assert_eq!(lamp["legacy_channel"], 0);
    assert_eq!(lamp["dmx_channel"], 0);
    assert_eq!((lamp["x"].as_f64(), lamp["y"].as_f64()), (Some(0.5), Some(0.5)));
}

#[test]
fn edit_project_by_id_and_preview_without_saving() {
    let ws = Workspace::new();
    let original = ws.contents();
    let clip = json!({
        "id":"c", "target":"front",
        "range":{"base":"music","song_id":"s","start_qbeat":0,"duration_qbeats":4},
        "effect":{"type":"solid","color":"preset:gold"}
    });
    ws.changes(json!([
        {"op":"set","name":"灯光","media":{"path":"song.mp3"}},
        {"op":"put","kind":"clip","track":"main","value":clip},
        {"op":"put","kind":"track","value":{"id":"top","name":"Top"}},
        {"op":"put","kind":"song","value":{
            "id":"s","name":"Part A","start_ms":0,"end_ms":4000,"anchor_ms":250,
            "tempo_nodes":[{"qbeat":4,"bpm":100},{"qbeat":0,"bpm":120}]
        }},
        {"op":"put","kind":"group","value":{"id":"front","name":"Front","fixture_ids":["mid"]}},
        {"op":"put","kind":"fixture","value":{"id":"mid","name":"Middle","dmx_channel":4}},
        {"op":"put","kind":"preset","value":{"id":"gold","name":"Gold","color":"#FFCC33"}}
    ]));
    let preview: Value =
        serde_json::from_slice(&ws.ok(&["apply", "show.luma", "changes.json", "--dry-run"]))
            .unwrap();
    assert_eq!(original, ws.contents());
    let result = ws.apply();
    assert_eq!(result, preview);
    assert_eq!(result["songs"][0]["tempo_nodes"][0]["bpm"], 120.0);
    assert_eq!(result["tracks"][0]["clips"][0]["id"], "c");
    assert_eq!(result["name"], "灯光");
    assert_eq!(result["media"]["path"], "song.mp3");
    assert_eq!(
        result,
        serde_json::from_slice::<Value>(&ws.ok(&["read", "show.luma"])).unwrap()
    );

    ws.changes(json!([
        {"op":"put","kind":"clip","track":"top","value":clip},
        {"op":"put","kind":"preset","value":{"id":"gold","name":"Gold","color":"#FFAA33"}}
    ]));
    let moved = ws.apply();
    assert_eq!(moved["tracks"][0]["clips"], json!([]));
    assert_eq!(moved["tracks"][1]["clips"][0]["id"], "c");
    assert_eq!(moved["presets"].as_array().unwrap().len(), 3);
    assert_eq!(moved["presets"][2]["color"], "#FFAA33");

    ws.changes(json!([
        {"op":"remove","kind":"song","id":"s"},
        {"op":"remove","kind":"fixture","id":"mid"},
        {"op":"remove","kind":"group","id":"front"},
        {"op":"remove","kind":"preset","id":"gold"},
        {"op":"remove","kind":"clip","id":"c"},
        {"op":"remove","kind":"track","id":"top"},
        {"op":"set","media":null}
    ]));
    let restored = ws.apply();
    assert!(restored.get("media").is_none());
    assert_eq!(restored["songs"], json!([]));
    assert_eq!(restored["name"], "灯光");
}

#[test]
fn failed_changes_do_not_touch_the_original() {
    let ws = Workspace::new();
    let original = ws.contents();
    for invalid in [
        json!({"op":"remove","kind":"fixture","id":"left"}),
        json!({"op":"remove","kind":"track","id":"missing"}),
        json!({"op":"put","kind":"song","value":{"id":"s"}}),
    ] {
        ws.changes(json!([{"op":"set","name":"renamed"}, invalid]));
        for dry_run in [true, false] {
            let mut cmd = ws.command(&["apply", "show.luma", "changes.json"]);
            if dry_run {
                cmd.arg("--dry-run");
            }
            let out = cmd.output().unwrap();
            assert!(!out.status.success());
            assert!(!out.stderr.is_empty());
            assert_eq!(ws.contents(), original);
        }
    }
}

#[test]
fn locks_survive_parent_replacement_and_clip_operations() {
    let ws = Workspace::new();
    let clip = json!({
        "id":"laser","target":"all",
        "range":{"base":"media","start_ms":0,"duration_ms":1000},
        "effect":{"type":"strobe","rate_hz":4,"color":"preset:blue"},
        "dimmer_envelope":[{"time":300,"value":0.4}],"fade_in_ms":100
    });
    ws.changes(json!([{"op":"put","kind":"clip","track":"main","value":clip}]));
    ws.apply();
    ws.ok(&["lock-clip", "show.luma", "--clip", "laser"]);
    let saved = ws.contents();
    for op in [
        json!({"op":"remove","kind":"track","id":"main"}),
        json!({"op":"put","kind":"track","value":{"id":"main","name":"Main","clips":[]}}),
        json!({"op":"put","kind":"clip","track":"main","value":clip}),
        json!({"op":"stretch","id":"laser","factor":2.0}),
    ] {
        ws.changes(json!([{"op":"set","name":"changed"},op]));
        let out = ws
            .command(&["apply", "show.luma", "changes.json"])
            .output()
            .unwrap();
        assert!(String::from_utf8_lossy(&out.stderr).contains("locked"));
        assert_eq!(ws.contents(), saved);
    }
    assert!(!ws
        .command(&["remove-clip", "show.luma", "--clip", "laser"])
        .output()
        .unwrap()
        .status
        .success());
    ws.changes(
        json!([{"op":"put","kind":"preset","value":{"id":"blue","name":"Blue","color":"#2255aa"}}]),
    );
    assert_eq!(ws.apply()["tracks"][0]["clips"][0]["locked"], true);
    ws.ok(&["lock-clip", "show.luma", "--clip", "laser", "--unlock"]);
    ws.changes(json!([{"op":"stretch","id":"laser","factor":2.0}]));
    let result = ws.apply();
    let stretched = &result["tracks"][0]["clips"][0];
    assert_eq!(stretched["range"]["duration_ms"], 2000.);
    assert_eq!(stretched["effect"]["rate_hz"], 2.);
    assert_eq!(stretched["fade_in_ms"], 200.);
    assert_eq!(stretched["dimmer_envelope"][0]["time"], 600.);
}

#[test]
fn apply_accepts_stdin() {
    let ws = Workspace::new();
    let mut child = ws
        .command(&["apply", "show.luma", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(br#"[{"op":"set","name":"stdin"}]"#)
        .unwrap();
    let result = child.wait_with_output().unwrap();
    assert!(result.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&result.stdout).unwrap()["name"],
        "stdin"
    );
}

#[test]
fn studio_apply_preserves_dry_run_and_resolves_relative_media() {
    let ws = Workspace::new();
    let mut changes = json!([
        {"op":"set","name":"预演","media":{"path":"local track.wav"}},
        {"op":"set","media":null}
    ]);
    ws.changes(changes.clone());
    let input = changes.to_string();
    changes[0]["media"]["path"] = json!(ws.0.join("local track.wav"));
    for (args, stdin, dry_run) in [
        (&["apply", "-", "--dry-run"][..], input.as_str(), true),
        (&["apply", "changes.json"], "", false),
    ] {
        let (message, output) = ws.studio_request(args, stdin, json!({"result":{"ok":true}}));
        assert!(output.status.success());
        assert_eq!(
            message,
            json!({"op":"apply","changes":changes,"dry_run":dry_run})
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&output.stdout).unwrap(),
            json!({"ok":true})
        );
    }
}

#[test]
fn studio_exports_require_a_distinct_permission_from_read() {
    let ws = Workspace::new();
    let (read, output) = ws.studio_request(&["read"], "", json!({"result":{"name":"demo"}}));
    assert_eq!(read, json!({"op":"read"}));
    assert!(output.status.success());
    for args in [["export-show", "out.lumashow"], ["export-csv", "out.csv"]] {
        let (request, output) = ws.studio_request(&args, "", json!({"error":"export denied"}));
        assert_eq!(request, json!({"op":"export_source"}));
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("export denied"));
        assert!(!ws.0.join(args[1]).exists());
    }
}

#[test]
fn export_resolves_relative_media_and_preserves_existing_files_on_error() {
    let ws = Workspace::new();
    fs::create_dir(ws.0.join("show")).unwrap();
    fs::rename(ws.0.join("show.luma"), ws.0.join("show/project.luma")).unwrap();
    fs::write(ws.0.join("show/song.mp3"), b"media bytes").unwrap();
    ws.changes(json!([{"op":"set","media":{"path":"song.mp3"}}]));
    ws.ok(&["apply", "show/project.luma", "changes.json"]);
    for (name, mode) in [("full", Mode::Full), ("lite", Mode::Lite)] {
        ws.ok(&[
            "export-show",
            "show/project.luma",
            "out.lumashow",
            "--mode",
            name,
            "--format",
            "ble-state",
            "--ble-source",
            "group:all",
        ]);
        let mut media = Vec::new();
        let (manifest, project) =
            package::load(File::open(ws.0.join("out.lumashow")).unwrap(), &mut media).unwrap();
        assert_eq!(manifest.mode, mode);
        assert_eq!(manifest.output.source.as_deref(), Some("group:all"));
        assert!(manifest.sha256.is_some());
        assert_eq!(project.media.unwrap().path, "media/song.mp3");
        if mode == Mode::Full {
            assert_eq!(media, b"media bytes");
        } else {
            assert!(media.is_empty());
        }
    }
    let original = fs::read(ws.0.join("out.lumashow")).unwrap();
    let failure = ws
        .command(&[
            "export-show",
            "show/project.luma",
            "out.lumashow",
            "--format",
            "ble-state",
        ])
        .output()
        .unwrap();
    assert!(!failure.status.success());
    assert_eq!(fs::read(ws.0.join("out.lumashow")).unwrap(), original);
    assert!(!ws
        .command(&["export-show", "show/project.luma", "show/song.mp3"])
        .output()
        .unwrap()
        .status
        .success());
    assert_eq!(
        fs::read(ws.0.join("show/song.mp3")).unwrap(),
        b"media bytes"
    );
}
