mod audio;
mod desktop;
mod legacy;
mod models;
mod project_edit;
mod session;
mod timeline;
use lumaflow_core::color::{Calibration, LEVELS};
use lumaflow_core::{
    model::Project,
    output::Output,
    package::{self, Mode},
    validate::{validate_project, ValidationIssue},
};
use lumaflow_runtime::{Command, Runtime, Snapshot};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};

type Result<T> = std::result::Result<T, String>;
#[derive(Default)]
struct Watch(Mutex<Option<RecommendedWatcher>>);

fn watch(app: &AppHandle, state: &Watch, path: &Path) -> Result<()> {
    let full = path.canonicalize().map_err(err)?;
    let dir = full.parent().ok_or("工程目录不存在")?.to_owned();
    let app = app.clone();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(e) = event {
            if (e.kind.is_create() || e.kind.is_modify())
                && e.paths.iter().any(|x| x.file_name() == full.file_name())
            {
                let _ = app.emit("project-file-changed", &full);
            }
        }
    })
    .map_err(err)?;
    watcher
        .watch(&dir, RecursiveMode::NonRecursive)
        .map_err(err)?;
    *state.0.lock().unwrap() = Some(watcher);
    Ok(())
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
fn read_project(
    path: Option<String>,
    rt: State<Runtime>,
) -> Result<(Option<PathBuf>, Project, bool, Option<String>)> {
    let Some(path) = path.map(PathBuf::from) else {
        // Packaged builds have no source tree. A demo should always prompt for a save location.
        let demo = serde_json::from_str(include_str!("../../../../examples/demo_multisong.luma"))
            .map_err(err)?;
        return Ok((None, demo, false, None));
    };
    let mut p: Project = serde_json::from_reader(File::open(&path).map_err(err)?).map_err(err)?;
    if let Some(m) = &mut p.media {
        if let Some(dir) = path.parent() {
            m.path = std::path::absolute(dir.join(&m.path)).map_err(err)?.to_string_lossy().into_owned();
        }
    }
    let old = rt.project();
    let unchanged = old.as_ref() == &p;
    let lock_error = lumaflow_core::validate::check_locked(&old, &p, true).err();
    Ok((
        Some(path.canonicalize().map_err(err)?),
        p,
        unchanged,
        lock_error,
    ))
}

#[tauri::command]
fn new_project(ch0: bool) -> Project {
    if ch0 {
        Project::single_stick("单棒演出 CH0")
    } else {
        Project::empty("新建演出")
    }
}

#[tauri::command]
async fn project_update(
    project: Project,
    reset: bool,
    path: Option<PathBuf>,
    reuse: Option<Vec<String>>,
    reuse_energy: Option<lumaflow_core::modulation::Adsr>,
    app: AppHandle,
    watcher: State<'_, Watch>,
    rt: State<'_, Runtime>,
) -> Result<Vec<ValidationIssue>> {
    let issues = project_edit::apply(&rt, project, reset, reuse, reuse_energy, &[])?;
    if reset {
        if let Some(path) = path {
            watch(&app, &watcher, &path)?
        } else {
            *watcher.0.lock().unwrap() = None
        }
    }
    Ok(issues)
}

#[tauri::command]
fn save_project(
    path: PathBuf,
    create: Option<bool>,
    rt: State<Runtime>,
    app: AppHandle,
    watcher: State<Watch>,
) -> Result<PathBuf> {
    let p = rt.project();
    let issues = validate_project(&p);
    if !issues.is_empty() {
        return Err(issues[0].message.clone());
    }
    let data = serde_json::to_vec_pretty(p.as_ref()).map_err(err)?;
    if create == Some(true) {
        use std::io::Write;
        if !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("luma"))
        {
            return Err("另存工程请选择新的 .luma 文件".into());
        }
        File::create_new(&path)
            .and_then(|mut f| f.write_all(&data))
            .map_err(err)?;
    } else {
        let tmp = path.with_extension("studio.tmp");
        fs::write(&tmp, data).map_err(err)?;
        fs::rename(tmp, &path).map_err(err)?;
    }
    watch(&app, &watcher, &path)?;
    path.canonicalize().map_err(err)
}

#[tauri::command]
async fn export_show(
    path: PathBuf,
    mode: Mode,
    output: Output,
    rt: State<'_, Runtime>,
) -> Result<()> {
    let p = rt.project();
    tauri::async_runtime::spawn_blocking(move || {
        let mut file = p
            .media
            .as_ref()
            .map(|m| File::open(&m.path))
            .transpose()
            .map_err(err)?;
        let tmp = path.with_extension("lumashow.tmp");
        let out = File::create(&tmp).map_err(err)?;
        if let Err(e) = package::export(
            out,
            &p,
            mode,
            output,
            file.as_mut().map(|f| f as &mut dyn Read),
        ) {
            let _ = fs::remove_file(tmp);
            return Err(err(e));
        }
        fs::rename(tmp, path).map_err(err)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
fn control(cmd: Command, rt: State<Runtime>) -> Result<()> {
    rt.command(cmd)
}

#[tauri::command]
fn calibration_preview(
    profile: Option<Calibration>,
    colors: Vec<String>,
) -> Result<serde_json::Value> {
    let profile = profile.unwrap_or_default();
    let lut = profile.lut().map_err(err)?;
    let after = colors
        .iter()
        .map(|hex| {
            let rgb = lumaflow_core::model::Rgb::from_hex(hex).map_err(err)?;
            Ok(lut.map(rgb).to_hex())
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(serde_json::json!({
        "profile": profile,
        "levels": LEVELS,
        "after": after,
        "channels": lut.0.map(|row| row.to_vec())
    }))
}

#[tauri::command]
fn calibration_import(path: PathBuf) -> Result<Calibration> {
    let profile: Calibration =
        serde_json::from_reader(File::open(path).map_err(err)?).map_err(err)?;
    profile.lut().map_err(err)?;
    Ok(profile)
}

#[tauri::command]
fn calibration_export(path: PathBuf, profile: Calibration) -> Result<()> {
    profile.lut().map_err(err)?;
    fs::write(path, serde_json::to_vec_pretty(&profile).map_err(err)?).map_err(err)
}

#[tauri::command]
fn snapshot(preview: Option<Output>, wire: bool, rt: State<Runtime>) -> Result<Snapshot> {
    let mut snap = match &preview {
        Some(mode) => rt.calibrated_snapshot(mode.target),
        None => rt.snapshot(),
    };
    if !wire {
        snap.wire = None
    }
    if let Some(mode) = preview {
        let p = rt.project();
        let issues = mode.issues(&p);
        if issues.is_empty() {
            mode.preview(&p, &mut snap.frame)?
        } else {
            snap.issues.extend(issues);
            snap.issues.sort();
            snap.issues.dedup();
        }
    }
    Ok(snap)
}

#[tauri::command]
fn ports() -> Result<Vec<String>> {
    Ok(serialport::available_ports()
        .map_err(err)?
        .into_iter()
        .map(|p| p.port_name)
        .collect())
}

#[tauri::command]
fn connect(address: String, baud: Option<u32>, rt: State<Runtime>) -> Result<()> {
    if let Some(rate) = baud {
        rt.connect(
            serialport::new(address, rate)
                .timeout(Duration::from_millis(50))
                .open()
                .map_err(err)?,
        )
    } else {
        rt.udp(&address)
    }
}

#[tauri::command]
fn allow_media(path: PathBuf, app: AppHandle) -> Result<()> {
    app.asset_protocol_scope().allow_file(path).map_err(err)
}

pub fn run(context: tauri::Context<tauri::Wry>) {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Watch::default())
        .manage(audio::AudioJobs::default())
        .manage(session::Session::default())
        .manage(timeline::TimelineCache::default())
        .manage(Runtime::new(Project::empty("Studio")))
        .invoke_handler(tauri::generate_handler![
            desktop::about_info,
            desktop::open_about_link,
            desktop::startup_project,
            read_project,
            new_project,
            project_update,
            project_edit::project_edit,
            save_project,
            export_show,
            control,
            snapshot,
            ports,
            connect,
            allow_media,
            timeline::timeline,
            timeline::preview_envelope,
            timeline::point,
            timeline::adjacent_frame,
            timeline::clip_params_live,
            timeline::param_preview,
            timeline::bake_param,
            timeline::simplify_drawn_curve,
            calibration_preview,
            calibration_import,
            calibration_export,
            audio::analyze_audio,
            audio::extract_energy,
            audio::energy_preview,
            audio::lowpass,
            audio::spectrum,
            audio::cancel_audio,
            audio::run_model,
            models::local_models,
            models::install_models,
            models::import_models,
            models::use_bundled_models,
            audio::candidate_sections,
            audio::read_analysis,
            audio::merge_analysis,
            session::cli_session,
            session::cli_reply,
            session::cli_apply,
            legacy::import_csv,
            legacy::export_csv,
            legacy::csv_mapping
        ])
        .run(context)
        .expect("Studio startup failed");
}
