use clap::{Args, Subcommand};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Args)]
pub struct Client {
    /// Session folder shown in Studio. Defaults to LUMAFLOW_STUDIO.
    #[arg(long)]
    session: Option<PathBuf>,
    #[command(subcommand)]
    cmd: Action,
}

#[derive(Subcommand)]
enum Action {
    Status,
    Read,
    /// Get the current media's analysis candidates
    Analysis,
    /// Extract bass or tune ADSR on the open, unsaved project
    Energy(super::EnergyOptions),
    /// Add a Legacy base track to the unsaved project
    ImportCsv {
        csv: PathBuf,
    },
    /// Sample the open project, including unsaved clips
    ExportCsv(super::legacy::CsvTarget),
    /// Package the open project, including unsaved edits
    ExportShow {
        destination: PathBuf,
        #[arg(long,default_value="full",value_parser=super::parse_mode)]
        mode: lumaflow_core::package::Mode,
        #[arg(long, value_enum, default_value = "dmx128")]
        format: super::EncodeFormat,
        #[arg(long)]
        ble_source: Option<String>,
    },
    Seek {
        ms: f64,
    },
    /// Set the Studio work area in milliseconds and enable looping
    Loop {
        start: f64,
        end: f64,
    },
    ClearLoop,
    Play,
    Pause,
    /// Force lights off without pausing the clock
    Blackout {
        #[arg(value_parser = ["on", "off"])]
        state: String,
    },
    /// Set master dimmer (0 to 1) in this session
    Master {
        level: f32,
    },
    ReleaseOverrides,
    Stop {
        /// Send lights-off before disconnecting
        #[arg(long)]
        off: bool,
    },
    Undo,
    Redo,
    Save,
    /// Save the open project to a new .luma path and switch to it
    SaveAs {
        file: PathBuf,
    },
    /// Lock one clip, or unlock it as a separate undoable operation
    LockClip {
        #[arg(long)]
        clip: String,
        #[arg(long)]
        unlock: bool,
    },
    Apply {
        changes: PathBuf,
        #[arg(long)]
        dry_run: bool,
    },
}

fn export_source(dir: &Path) -> Result<lumaflow_core::model::Project, String> {
    serde_json::from_value(exchange(dir, json!({"op":"export_source"}))?).map_err(|e| e.to_string())
}

pub fn run(client: Client) -> Result<(), String> {
    let dir = client
        .session
        .or_else(|| env::var_os("LUMAFLOW_STUDIO").map(PathBuf::from))
        .ok_or(
            "请在 Studio「文件 → AI 协作与脚本」中启用会话，再用 --session 或 LUMAFLOW_STUDIO 指定会话目录",
        )?;
    let request = match client.cmd {
        Action::Status => json!({"op":"status"}),
        Action::Read => json!({"op":"read"}),
        Action::Analysis => json!({"op":"analysis"}),
        Action::Energy(options) => {
            let mut input = exchange(&dir, json!({"op":"energy_source"}))?;
            let mut media = serde_json::from_value(input["media"].take()).map_err(|e| e.to_string())?;
            let summary = options.update(&mut media, std::path::Path::new("."))?;
            exchange(&dir, json!({
                "op":"apply", "revision": input["revision"],
                "changes":[{"op":"set","media":media}]
            }))?;
            println!("{summary}");
            return Ok(());
        }
        Action::ImportCsv { csv } => {
            json!({"op":"import_csv","path":csv.canonicalize().map_err(|e|e.to_string())?})
        }
        Action::ExportCsv(args) => {
            return super::legacy::export_project(&export_source(&dir)?, args);
        }
        Action::ExportShow {
            destination,
            mode,
            format,
            ble_source,
        } => {
            let p = export_source(&dir)?;
            let output = lumaflow_core::output::Output {
                target: format.into(),
                source: ble_source,
            };
            super::export_project(&p, None, &destination, mode, output)?;
            println!("Exported {}", destination.display());
            return Ok(());
        }
        Action::Loop { start, end } => json!({"op":"loop","start":start,"end":end}),
        Action::ClearLoop => json!({"op":"clear_loop"}),
        Action::Stop { off } => json!({"op":"stop","off":off}),
        Action::Seek { ms } if ms >= 0. && ms.is_finite() => json!({"op":"seek","ms":ms}),
        Action::Seek { .. } => return Err("seek expects nonnegative milliseconds".into()),
        Action::Play => json!({"op":"play"}),
        Action::Pause => json!({"op":"pause"}),
        Action::Blackout { state } => json!({"op":"blackout","on":state == "on"}),
        Action::Master { level } => json!({"op":"master","level":level}),
        Action::ReleaseOverrides => json!({"op":"release_overrides"}),
        Action::Undo => json!({"op":"undo"}),
        Action::Redo => json!({"op":"redo"}),
        Action::Save => json!({"op":"save"}),
        Action::SaveAs { file } => {
            let path = std::path::absolute(file).map_err(|e| e.to_string())?;
            json!({"op":"save_as","path":path})
        }
        Action::LockClip { clip, unlock } => json!({"op":"lock_clip","clip":clip,"locked":!unlock}),
        Action::Apply { changes, dry_run } => {
            let mut ops = crate::batch::read(&changes)?;
            for op in &mut ops {
                if op["op"] == "set" {
                    if let Some(path) = op["media"]["path"].as_str() {
                        op["media"]["path"] =
                            json!(std::path::absolute(path).map_err(|e| e.to_string())?);
                    }
                }
            }
            json!({"op":"apply","changes":ops,"dry_run":dry_run})
        }
    };
    let result = exchange(&dir, request)?;
    println!("{}", serde_json::to_string_pretty(&result).unwrap());
    Ok(())
}

fn exchange(dir: &Path, request: Value) -> Result<Value, String> {
    let id = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let file = |ext: &str| dir.join(format!("{id}.{ext}"));
    fs::write(file("tmp"), request.to_string())
        .and_then(|_| fs::rename(file("tmp"), file("request")))
        .map_err(|e| format!("无法访问 Studio 会话 {}: {e}", dir.display()))?;
    let start = Instant::now();
    loop {
        match fs::read(file("reply")) {
            Ok(bytes) => {
                let _ = fs::remove_file(file("reply"));
                let mut reply: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
                if let Some(msg) = reply["error"].as_str() {
                    return Err(msg.to_owned());
                }
                return Ok(reply["result"].take());
            }
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
        if start.elapsed() > Duration::from_secs(30) {
            let _ = fs::remove_file(file("request"));
            return Err("Studio 未应答，请核对会话及工程状态".into());
        }
        thread::sleep(Duration::from_millis(30));
    }
}
