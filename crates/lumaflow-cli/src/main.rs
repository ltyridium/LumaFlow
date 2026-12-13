mod batch;
mod legacy;
mod studio;

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use lumaflow_core::eval::{evaluate, LiveState};
use lumaflow_core::model::{effect_catalog, Clip, MediaRef, Project};
use lumaflow_core::modulation::{Adsr, AudioEnergy, EnergyInput};
use lumaflow_core::output::{Output, OutputTarget};
use lumaflow_core::package::{self, Mode};
use lumaflow_core::validate::validate_project;
use serde_json::json;

#[derive(Parser)]
#[command(name = "lumaflow", version, about = "LumaFlow CLI for scripting and AI agents")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(clap::Args)]
struct EnergyOptions {
    /// Low-pass cutoff, 26–7900 Hz. Defaults to 150 Hz for a new source.
    #[arg(long)]
    cutoff_hz: Option<u32>,
    /// Gate opening level (0.01–1)
    #[arg(long)]
    threshold: Option<f32>,
    #[arg(long)]
    attack_ms: Option<u32>,
    #[arg(long)]
    decay_ms: Option<u32>,
    /// Sustain level relative to the initial peak (0–1)
    #[arg(long)]
    sustain: Option<f32>,
    #[arg(long)]
    release_ms: Option<u32>,
    /// Decode the linked media again even if the cutoff has not changed
    #[arg(long)]
    refresh: bool,
}

impl EnergyOptions {
    fn update(self, media: &mut MediaRef, dir: &Path) -> Result<String, String> {
        let previous = media.energy.as_ref().map(|energy| energy.input());
        let cutoff_hz = self.cutoff_hz.unwrap_or_else(|| previous.map_or(150, |v| v.cutoff_hz));
        let a = previous.map(|v| v.adsr).unwrap_or_default();
        let adsr = Adsr {
            threshold: self.threshold.unwrap_or(a.threshold),
            attack_ms: self.attack_ms.unwrap_or(a.attack_ms),
            decay_ms: self.decay_ms.unwrap_or(a.decay_ms),
            sustain: self.sustain.unwrap_or(a.sustain),
            release_ms: self.release_ms.unwrap_or(a.release_ms),
        };
        let levels = if let Some(v) = previous.filter(|v| !self.refresh && v.cutoff_hz == cutoff_hz) {
            v.levels.clone()
        } else {
            lumaflow_runtime::analysis::AudioJob::default().energy(&dir.join(&media.path), cutoff_hz)?
        };
        let count = levels.len();
        media.energy = Some(AudioEnergy::try_from(EnergyInput { cutoff_hz, adsr, levels })?.into());
        Ok(format!("25–{cutoff_hz} Hz, {count} samples at 10 ms"))
    }
}

#[derive(Clone, Copy, ValueEnum)]
enum EncodeFormat {
    Dmx128,
    Dmx240,
    TlvD8,
    Rf433,
    BleState,
}

impl From<EncodeFormat> for OutputTarget {
    fn from(format: EncodeFormat) -> Self {
        match format {
            EncodeFormat::Dmx128 => Self::Dmx128,
            EncodeFormat::Dmx240 => Self::Dmx240,
            EncodeFormat::TlvD8 => Self::TlvD8,
            EncodeFormat::Rf433 => Self::Rf433,
            EncodeFormat::BleState => Self::BleState,
        }
    }
}

fn parse_mode(mode: &str) -> Result<Mode, String> {
    match mode {
        "full" => Ok(Mode::Full),
        "lite" => Ok(Mode::Lite),
        _ => Err("expected full or lite".into()),
    }
}

#[derive(Subcommand)]
enum Commands {
    /// Insert a Legacy 10CH base track into a .luma project
    ImportCsv(legacy::Import),
    /// Sample the timeline to a 10-channel RGB444 CSV
    ExportCsv(legacy::Export),
    /// Control an open Studio session through its local directory
    Studio(studio::Client),
    /// Print the built-in AI collaboration guide (no Skill installation required)
    Guide {
        /// Print the CLI and .luma schema reference instead
        #[arg(long)]
        schema: bool,
    },
    /// Create a new starter .luma project file
    Init {
        file: PathBuf,
        #[arg(long, default_value = "Untitled Show")]
        name: String,
        /// Start with one centered glow stick mapped to CH0
        #[arg(long)]
        ch0: bool,
    },
    /// List built-in effects and their parameters
    Catalog {
        #[arg(long)]
        json: bool,
    },
    /// Inspect project summary (songs, fixtures, groups, tracks, clips)
    Inspect {
        file: PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// Print the complete editable project as JSON
    Read { file: PathBuf },
    /// Extract low-frequency energy from the linked media into a project for AM and FM
    Energy {
        file: PathBuf,
        #[command(flatten)]
        options: EnergyOptions,
    },
    /// Analyze local media or verify a local model's JSON report
    Analyze {
        media: PathBuf,
        #[arg(long)]
        import: Option<PathBuf>,
        /// Refine section candidates with the installed All-In-One models
        #[arg(long, conflicts_with = "import")]
        allin1: bool,
        /// Harmonix folds to average (1 or 3, default 3; 8 requires an existing eight-fold environment)
        #[arg(long, requires = "allin1")]
        folds: Option<u8>,
        #[arg(long)]
        output: Option<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// Protect a clip from editing, or explicitly unlock it
    LockClip {
        file: PathBuf,
        #[arg(long)]
        clip: String,
        #[arg(long)]
        unlock: bool,
    },
    /// Apply an ordered JSON array of set/put/remove operations and print the resulting project
    Apply {
        file: PathBuf,
        /// JSON file, or - to read from stdin
        changes: PathBuf,
        /// Validate and print the result without writing to disk
        #[arg(long)]
        dry_run: bool,
    },
    /// Export an editable project to a .lumashow package
    ExportShow {
        file: PathBuf,
        destination: PathBuf,
        /// full includes the media, lite includes its fingerprint
        #[arg(long, default_value = "full", value_parser = parse_mode)]
        mode: Mode,
        #[arg(long, value_enum, default_value = "dmx128")]
        format: EncodeFormat,
        /// Fixture id or group:<id> for BLE v1
        #[arg(long)]
        ble_source: Option<String>,
    },
    /// Validate project references, ranges, and effect parameters
    Validate {
        file: PathBuf,
        #[arg(long)]
        json: bool,
    },
    /// Evaluate lighting state at a given media timestamp (ms)
    Eval {
        file: PathBuf,
        #[arg(long)]
        time_ms: f64,
        #[arg(long, default_value_t = 1.0)]
        master: f32,
        #[arg(long)]
        blackout: bool,
        #[arg(long)]
        json: bool,
    },
    /// Add a clip (JSON) to a track, validate, and atomically save
    AddClip {
        file: PathBuf,
        #[arg(long)]
        track: String,
        #[arg(long)]
        clip_json: String,
    },
    /// Replace an existing clip by ID, validate, and atomically save
    UpdateClip {
        file: PathBuf,
        #[arg(long)]
        clip: String,
        #[arg(long)]
        clip_json: String,
    },
    /// Remove a clip by ID and atomically save
    RemoveClip {
        file: PathBuf,
        #[arg(long)]
        clip: String,
    },
    /// Encode the evaluated frame into a hardware wire format
    Encode {
        file: PathBuf,
        /// Apply an exported Studio LED calibration before encoding
        #[arg(long)]
        calibration: Option<PathBuf>,
        #[arg(long)]
        time_ms: f64,
        #[arg(long, value_enum)]
        format: EncodeFormat,
        /// BLE v1 全场单色模式，指定 fixture_id 或 group:<id>
        #[arg(long)]
        ble_source: Option<String>,
        #[arg(long, default_value_t = 0x1234)]
        session: u16,
        #[arg(long, default_value_t = 1)]
        seq: u16,
        #[arg(long)]
        json: bool,
    },
}

fn load_project(path: &Path) -> Result<Project, String> {
    let raw =
        fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    serde_json::from_str(&raw).map_err(|e| format!("failed to parse {}: {e}", path.display()))
}

fn write_atomic(path: &Path, write: impl FnOnce(File) -> Result<(), String>) -> Result<(), String> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let file =
        File::create_new(&tmp).map_err(|e| format!("failed to create {}: {e}", tmp.display()))?;
    let result = write(file).and_then(|()| {
        fs::rename(&tmp, path).map_err(|e| format!("failed to replace {}: {e}", path.display()))
    });
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

fn commit_project(
    path: &Path,
    before: Option<&Project>,
    after: &Project,
    dry_run: bool,
) -> Result<(), String> {
    if let Some(old) = before {
        lumaflow_core::validate::check_locked(old, after, false)?;
    }
    let issues = validate_project(after);
    if !issues.is_empty() {
        let msg = serde_json::to_string_pretty(&issues).unwrap_or_default();
        return Err(format!("refusing to save invalid project:\n{msg}"));
    }
    if dry_run || before == Some(after) {
        return Ok(());
    }
    write_atomic(path, |mut file| {
        serde_json::to_writer_pretty(&mut file, after).map_err(|e| e.to_string())?;
        writeln!(file).map_err(|e| e.to_string())
    })
}

fn export_show(path: &Path, destination: &Path, mode: Mode, output: Output) -> Result<(), String> {
    let project = load_project(path)?;
    export_project(&project, Some(path), destination, mode, output)
}

fn export_project(
    project: &Project,
    path: Option<&Path>,
    destination: &Path,
    mode: Mode,
    output: Output,
) -> Result<(), String> {
    if !destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lumashow"))
    {
        return Err("destination must end in .lumashow".into());
    }
    let dir = path.and_then(Path::parent).unwrap_or(Path::new("."));
    let media_path = project.media.as_ref().map(|m| dir.join(&m.path));
    if let Ok(dest) = destination.canonicalize() {
        for source in path.into_iter().chain(media_path.as_deref()) {
            if source.canonicalize().is_ok_and(|p| p == dest) {
                return Err("export would overwrite the project or media".into());
            }
        }
    }
    let mut media = media_path
        .map(|m| File::open(&m).map_err(|e| format!("failed to open {}: {e}", m.display())))
        .transpose()?;
    write_atomic(destination, |file| {
        package::export(
            file,
            project,
            mode,
            output,
            media.as_mut().map(|f| f as &mut dyn Read),
        )
        .map_err(|e| e.to_string())
    })
}

fn to_hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn run() -> Result<(), String> {
    let cli = Cli::parse();
    match cli.command {
        Commands::ImportCsv(args) => legacy::import(args)?,
        Commands::ExportCsv(args) => legacy::export(args)?,
        Commands::Studio(client) => studio::run(client)?,
        Commands::Guide { schema } => {
            let guide = if schema {
                include_str!("../../../skills/lumaflow/references/cli-and-schema.md")
            } else {
                include_str!("../../../skills/lumaflow/SKILL.md")
            };
            print!("{guide}");
        }
        Commands::Init { file, name, ch0 } => {
            if file.exists() {
                return Err(format!("file already exists: {}", file.display()));
            }
            let project = if ch0 { Project::single_stick(name) } else { Project::empty(name) };
            commit_project(&file, None, &project, false)?;
            println!("Created {}", file.display());
        }
        Commands::Energy { file, options } => {
            let old = load_project(&file)?;
            let mut project = old.clone();
            let media = project.media.as_mut().ok_or("工程未关联媒体")?;
            let summary = options.update(media, file.parent().unwrap_or(Path::new(".")))?;
            if old != load_project(&file)? {
                return Err("提取期间工程已变化，请重新操作".into());
            }
            commit_project(&file, Some(&old), &project, false)?;
            println!("{summary}");
        }
        Commands::Analyze {
            media,
            import,
            allin1,
            folds,
            output,
            json,
        } => {
            use lumaflow_runtime::analysis;
            let mut report = analysis::analyze(&media)?.report;
            if let Some(path) = &import {
                report = analysis::read_report(path, report)?;
            } else if allin1 {
                report = analysis::AudioJob::default().refine_sections(&media, report, folds.unwrap_or(3), |done|eprintln!("All-In-One {done}"))?;
            }
            if let Some(path) = output {
                if let Ok(dest) = path.canonicalize() {
                    if std::iter::once(&media)
                        .chain(&import)
                        .any(|p| p.canonicalize().is_ok_and(|x| x == dest))
                    {
                        return Err("analysis output would replace an input".into());
                    }
                }
                write_atomic(&path, |file| {
                    serde_json::to_writer_pretty(file, &report).map_err(|e| e.to_string())
                })?;
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&report).unwrap());
            } else {
                println!(
                    "{:.2} s, {} songs, {} gaps",
                    report.duration_ms / 1000.,
                    report.songs.len(),
                    report.gaps.len()
                );
                for song in &report.songs {
                    println!(
                        "{}  {:.0}–{:.0} ms  {} BPM  downbeat {:.0} ms  {} markers",
                        song.name,
                        song.start_ms,
                        song.end_ms,
                        song.tempo_nodes[0].bpm,
                        song.anchor_ms,
                        song.markers.len()
                    );
                }
            }
        }
        Commands::Read { file } => {
            println!(
                "{}",
                serde_json::to_string_pretty(&load_project(&file)?).unwrap()
            );
        }
        Commands::LockClip { file, clip, unlock } => {
            let mut project = load_project(&file)?;
            let item = project
                .tracks
                .iter_mut()
                .flat_map(|t| &mut t.clips)
                .find(|c| c.id == clip)
                .ok_or_else(|| format!("clip not found: {clip}"))?;
            item.locked = !unlock;
            commit_project(&file, None, &project, false)?;
            println!("{}", json!({"clip":clip, "locked": !unlock}));
        }
        Commands::Apply {
            file,
            changes,
            dry_run,
        } => {
            let before = load_project(&file)?;
            let mut after = before.clone();
            lumaflow_core::batch::apply(&mut after, batch::read(&changes)?)?;
            commit_project(&file, Some(&before), &after, dry_run)?;
            println!("{}", serde_json::to_string_pretty(&after).unwrap());
        }
        Commands::ExportShow {
            file,
            destination,
            mode,
            format,
            ble_source,
        } => {
            export_show(
                &file,
                &destination,
                mode,
                Output {
                    target: format.into(),
                    source: ble_source,
                },
            )?;
            println!("Exported {}", destination.display());
        }
        Commands::Catalog { json: as_json } => {
            let entries = effect_catalog();
            if as_json {
                println!("{}", serde_json::to_string_pretty(&entries).unwrap());
            } else {
                for e in entries {
                    println!(
                        "{} (contributes: {})",
                        e.effect_type,
                        e.contributes.join(", ")
                    );
                    for (k, desc) in e.params {
                        println!("  - {k}: {desc}");
                    }
                }
            }
        }
        Commands::Inspect {
            file,
            json: as_json,
        } => {
            let p = load_project(&file)?;
            let clip_count: usize = p.tracks.iter().map(|t| t.clips.len()).sum();
            if as_json {
                let summary = json!({
                    "name": p.name,
                    "description": p.description,
                    "version": p.version,
                    "media": p.media,
                    "songs": p.songs.iter().map(|s| json!({
                        "id": s.id, "name": s.name, "start_ms": s.start_ms, "end_ms": s.end_ms,
                        "anchor_ms": s.anchor_ms, "meter": s.meter, "tempo_nodes": s.tempo_nodes,
                        "markers": s.marker_spans().collect::<Vec<_>>()
                    })).collect::<Vec<_>>(),
                    "fixtures": p.fixtures.len(),
                    "groups": p.groups.iter().map(|g| &g.id).collect::<Vec<_>>(),
                    "presets": p.presets.iter().map(|pr| json!({"id": pr.id, "color": pr.color})).collect::<Vec<_>>(),
                    "tracks": p.tracks.iter().map(|t| json!({
                        "id": t.id, "clips": t.clips.iter().map(|c| &c.id).collect::<Vec<_>>()
                    })).collect::<Vec<_>>(),
                    "total_clips": clip_count,
                });
                println!("{}", serde_json::to_string_pretty(&summary).unwrap());
            } else {
                println!("Project: {} (v{})", p.name, p.version);
                if !p.description.is_empty() {
                    println!("  Description: {}", p.description);
                }
                println!("  Songs:    {}", p.songs.len());
                println!("  Fixtures: {}", p.fixtures.len());
                println!("  Groups:   {}", p.groups.len());
                println!("  Presets:  {}", p.presets.len());
                println!("  Tracks:   {} ({clip_count} clips)", p.tracks.len());
            }
        }
        Commands::Validate {
            file,
            json: as_json,
        } => {
            let p = load_project(&file)?;
            let issues = validate_project(&p);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "valid": issues.is_empty(),
                        "issues": issues,
                    }))
                    .unwrap()
                );
            } else if issues.is_empty() {
                println!("OK: {} is valid", file.display());
            } else {
                for iss in &issues {
                    eprintln!("{} -> {}", iss.path, iss.message);
                }
            }
            if !issues.is_empty() {
                return Err(format!("{} validation issue(s)", issues.len()));
            }
        }
        Commands::Eval {
            file,
            time_ms,
            master,
            blackout,
            json: as_json,
        } => {
            let p = load_project(&file)?;
            let live = LiveState {
                master_dimmer: master,
                blackout,
                ..LiveState::default()
            };
            let frame = evaluate(&p, time_ms, &live).map_err(|e| e.to_string())?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&frame).unwrap());
            } else {
                println!("Frame @ {} ms:", frame.time_ms);
                for (fid, rgb) in &frame.fixtures {
                    let function = match frame.legacy_functions.get(fid) {
                        Some(mode) => {
                            let phase = match frame.legacy_blink_dark.get(fid) {
                                Some(true) => " dark",
                                Some(false) => " lit",
                                None => "",
                            };
                            format!(" FN {mode}{phase}")
                        }
                        None => String::new(),
                    };
                    println!(
                        "  {fid:<16} {} ({},{},{}){function}",
                        rgb.to_hex(),
                        rgb.r,
                        rgb.g,
                        rgb.b
                    );
                }
            }
        }
        Commands::AddClip {
            file,
            track,
            clip_json,
        } => {
            let before = load_project(&file)?;
            let mut p = before.clone();
            let clip: Clip =
                serde_json::from_str(&clip_json).map_err(|e| format!("invalid clip JSON: {e}"))?;
            let tr = p
                .tracks
                .iter_mut()
                .find(|t| t.id == track)
                .ok_or_else(|| format!("track not found: {track}"))?;
            let id = clip.id.clone();
            tr.clips.push(clip);
            commit_project(&file, Some(&before), &p, false)?;
            println!("Added clip '{id}' to track '{track}'");
        }
        Commands::UpdateClip {
            file,
            clip: clip_id,
            clip_json,
        } => {
            let before = load_project(&file)?;
            let mut p = before.clone();
            let replacement: Clip =
                serde_json::from_str(&clip_json).map_err(|e| format!("invalid clip JSON: {e}"))?;
            let slot = p
                .tracks
                .iter_mut()
                .flat_map(|t| &mut t.clips)
                .find(|c| c.id == clip_id)
                .ok_or_else(|| format!("clip not found: {clip_id}"))?;
            *slot = replacement;
            commit_project(&file, Some(&before), &p, false)?;
            println!("Updated clip '{clip_id}'");
        }
        Commands::RemoveClip {
            file,
            clip: clip_id,
        } => {
            let before = load_project(&file)?;
            let mut p = before.clone();
            if !lumaflow_core::batch::remove_clip(&mut p, &clip_id) {
                return Err(format!("clip not found: {clip_id}"));
            }
            commit_project(&file, Some(&before), &p, false)?;
            println!("Removed clip '{clip_id}'");
        }
        Commands::Encode {
            file,
            calibration,
            time_ms,
            format,
            ble_source,
            session,
            seq,
            json: as_json,
        } => {
            let p = load_project(&file)?;
            let mut frame =
                evaluate(&p, time_ms, &LiveState::default()).map_err(|e| e.to_string())?;
            if let Some(path) = calibration {
                let profile: lumaflow_core::color::Calibration =
                    serde_json::from_reader(File::open(path).map_err(|e| e.to_string())?)
                        .map_err(|e| e.to_string())?;
                profile.lut().map_err(|e| e.to_string())?.apply(&mut frame);
            }
            let target = format.into();
            let output = Output {
                target,
                source: ble_source,
            };
            let issues = output.issues(&p);
            if !issues.is_empty() {
                return Err(issues.join(", "));
            }
            let wire = output.encode(&p, &frame, session, seq)?;
            let hex = to_hex(&wire.bytes);
            if as_json {
                let mut result = json!({"format":target});
                if matches!(target, OutputTarget::Rf433 | OutputTarget::BleState) {
                    result["air_hex"] = json!(hex);
                    if let Some(uuid) = wire.uuid {
                        result["mobile_uuid"] = json!(uuid);
                    }
                } else {
                    result["tlv_hex"] = json!(hex);
                    result["tlv_len"] = json!(wire.bytes.len());
                }
                println!("{}", serde_json::to_string_pretty(&result).unwrap());
            } else {
                println!("{target:?} ({} bytes): {hex}", wire.bytes.len());
                if let Some(uuid) = wire.uuid {
                    println!("BLE v1 全场单色模式 UUID: {uuid}");
                }
            }
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(msg) => {
            eprintln!("error: {msg}");
            ExitCode::FAILURE
        }
    }
}
