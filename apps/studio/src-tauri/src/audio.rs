use super::{err, Result};
use lumaflow_core::model::{MarkerSpan, SongRegion};
use lumaflow_runtime::{
    analysis::{self, Analysis, AudioJob, Report},
    Runtime,
};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{Channel, JavaScriptChannelId, Response},
    AppHandle, Manager, State, Webview,
};

#[derive(Default)]
pub struct AudioJobs {
    energy: Mutex<Arc<AudioJob>>,
    spectrum: Mutex<Arc<AudioJob>>,
    wave: Mutex<Arc<AudioJob>>,
    analysis: Mutex<Arc<AudioJob>>,
    model: Mutex<Arc<AudioJob>>,
}

fn start(slot: &Mutex<Arc<AudioJob>>) -> Arc<AudioJob> {
    let job = Arc::new(AudioJob::default());
    let previous = std::mem::replace(&mut *slot.lock().unwrap(), job.clone());
    previous.cancel();
    job
}

#[tauri::command]
pub fn cancel_audio(lane: &str, jobs: State<AudioJobs>) -> Result<()> {
    let slot = match lane {
        "energy" => &jobs.energy,
        "spectrum" => &jobs.spectrum,
        "wave" => &jobs.wave,
        "analysis" => &jobs.analysis,
        "model" => &jobs.model,
        _ => return Err("未知音频任务".into()),
    };
    let job = slot.lock().unwrap().clone();
    job.cancel();
    Ok(())
}

#[tauri::command]
pub async fn extract_energy(
    path: PathBuf,
    cutoff_hz: u32,
    jobs: State<'_, AudioJobs>,
) -> Result<Response> {
    let job = start(&jobs.energy);
    tauri::async_runtime::spawn_blocking(move || job.energy(&path, cutoff_hz).map(Response::new))
        .await.map_err(err)?
}

#[tauri::command]
pub fn energy_preview(start_ms: f64, rt: State<Runtime>) -> Vec<(f32, f32)> {
    let project = rt.project();
    let Some(source) = project.media.as_ref().and_then(|m| m.energy.as_ref()) else {
        return vec![];
    };
    (0..=240).map(|i| {
        let t = start_ms + i as f64 * lumaflow_core::modulation::STEP_MS;
        (source.level(t, false), source.level(t, true))
    }).collect()
}

#[tauri::command]
pub async fn spectrum(
    path: PathBuf,
    options: analysis::SpectrumOptions,
    app: AppHandle,
    jobs: State<'_, AudioJobs>,
) -> Result<Response> {
    let job = start(&jobs.spectrum);
    let cache = app.path().app_cache_dir().map_err(err)?.join("spectra");
    tauri::async_runtime::spawn_blocking(move || job.spectrogram(&path, &cache, &options))
        .await
        .map_err(err)?
        .map(Response::new)
}

#[tauri::command]
pub async fn lowpass(
    path: PathBuf,
    cutoff: u32,
    media_duration_ms: f64,
    progress: Option<JavaScriptChannelId>,
    webview: Webview,
    jobs: State<'_, AudioJobs>,
) -> Result<Response> {
    let job = start(&jobs.wave);
    let cache = webview
        .path()
        .app_cache_dir()
        .map_err(err)?
        .join("waveforms");
    let progress: Option<Channel<Response>> = progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let key = analysis::media_key(&path)?;
        let file = cache.join(format!("{key}_{cutoff}_{media_duration_ms}_v1.bin"));
        if let Ok(bytes) = fs::read(&file) {
            if bytes.len() == (media_duration_ms / 5.).ceil() as usize {
                return Ok(Response::new(bytes));
            }
        }
        let peaks = job.lowpass(&path, cutoff, media_duration_ms, |chunk| {
            if let Some(channel) = &progress {
                let _ = channel.send(Response::new(chunk));
            }
        })?;
        let _ = fs::create_dir_all(cache).and_then(|_| fs::write(file, &peaks));
        Ok(Response::new(peaks))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn analyze_audio(
    path: PathBuf,
    refresh: Option<bool>,
    app: AppHandle,
    jobs: State<'_, AudioJobs>,
) -> Result<Analysis> {
    let job = start(&jobs.analysis);
    let cache = app.path().app_cache_dir().map_err(err)?.join("analysis");
    tauri::async_runtime::spawn_blocking(move || {
        let file = cache.join(format!("{}_v2.json", analysis::media_key(&path)?));
        if !refresh.unwrap_or(false) {
            if let Some(data) = fs::read(&file)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            {
                return Ok(data);
            }
        }
        let data = job.analyze(&path)?;
        if let Ok(bytes) = serde_json::to_vec(&data) {
            let _ = fs::create_dir_all(cache).and_then(|_| fs::write(file, bytes));
        }
        Ok(data)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn candidate_sections(song: SongRegion) -> Vec<MarkerSpan> {
    song.marker_spans().collect()
}

#[tauri::command]
pub async fn run_model(
    path: PathBuf,
    base: Report,
    folds: Option<u8>,
    external: bool,
    progress: Channel<usize>,
    app: AppHandle,
    jobs: State<'_, AudioJobs>,
) -> Result<Report> {
    let job = start(&jobs.model);
    tauri::async_runtime::spawn_blocking(move || {
        let home = if external {
            None
        } else {
            let dir = super::models::directory(&app)?;
            Some(analysis::models::studio_home(&dir).ok_or("请先配置 All-In-One 环境")?)
        };
        job.refine_with(&path, base, folds.unwrap_or(3), home.as_deref(), |done| {
            let _ = progress.send(done);
        })
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn read_analysis(path: PathBuf, base: Report) -> Result<Report> {
    tauri::async_runtime::spawn_blocking(move || analysis::read_report(&path, base))
        .await
        .map_err(err)?
}

#[tauri::command]
pub fn merge_analysis(
    songs: Vec<SongRegion>,
    replace_unused: bool,
    rt: State<Runtime>,
) -> Result<Vec<SongRegion>> {
    analysis::merge(&rt.project(), songs, replace_unused)
}
