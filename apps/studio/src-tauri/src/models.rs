//! Optional model setup. Only the native folder picker can supply a Python path.
use super::{err, Result};
use lumaflow_runtime::analysis::models;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    ready: bool,
    home: PathBuf,
    install_home: PathBuf,
    portable: bool,
    using_bundle: bool,
    eight_folds: bool,
    can_install: bool,
    external: bool,
    issue: Option<String>,
}

pub fn directory(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(err)?.join("models"))
}

fn status(dir: &Path) -> ModelStatus {
    let install_home = dir.join("allin1");
    let chosen = models::studio_home(dir);
    let bundled = models::portable_home();
    let issue = chosen
        .as_deref()
        .and_then(|p| models::check_files(p, false).err())
        .or_else(|| {
            let bin = bundled.as_ref()?.parent()?;
            ["ffmpeg.exe", "ffprobe.exe"]
                .into_iter()
                .find(|tool| !bin.join(tool).is_file())
                .map(|tool| format!("离线版缺少 {tool}，请重新安装或完整解压。"))
        });
    ModelStatus {
        ready: chosen.is_some() && issue.is_none(),
        using_bundle: bundled.is_some() && chosen == bundled,
        portable: bundled.is_some(),
        eight_folds: chosen.as_deref().is_some_and(models::has_eight_folds),
        home: chosen.unwrap_or_else(|| install_home.clone()),
        install_home,
        can_install: cfg!(all(windows, target_arch = "x86_64")),
        external: models::external_cli().is_some(),
        issue,
    }
}

#[tauri::command]
pub async fn local_models(app: AppHandle) -> Result<ModelStatus> {
    let dir = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || status(&dir))
        .await
        .map_err(err)
}

// Serialize changes across Studio windows and processes. A failed import or
// interrupted download must leave the last working choice in place.
fn setup_lock(dir: &Path) -> Result<fs::File> {
    fs::create_dir_all(dir).map_err(err)?;
    let file = fs::File::create(dir.join("allin1.lock")).map_err(err)?;
    file.try_lock()
        .map_err(|_| "另一个 Studio 窗口正在配置模型环境")?;
    Ok(file)
}

fn activate(dir: &Path, home: &Path) -> Result<ModelStatus> {
    let tmp = dir.join("allin1-home.tmp");
    fs::write(&tmp, serde_json::to_vec(home).map_err(err)?).map_err(err)?;
    fs::rename(tmp, models::selection_file(dir)).map_err(err)?;
    Ok(status(dir))
}

#[tauri::command]
pub async fn use_bundled_models(app: AppHandle) -> Result<ModelStatus> {
    let dir = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = setup_lock(&dir)?;
        let home = models::portable_home().ok_or("找不到随包环境")?;
        models::check_files(&home, true)?;
        let file = models::selection_file(&dir);
        if file.is_file() {
            fs::remove_file(file).map_err(err)?;
        }
        Ok(status(&dir))
    })
    .await
    .map_err(err)?
}

fn import(dir: &Path, home: &Path) -> Result<ModelStatus> {
    let _lock = setup_lock(dir)?;
    models::verify_import(home)?;
    activate(dir, home)
}

#[tauri::command]
pub async fn import_models(app: AppHandle) -> Result<Option<ModelStatus>> {
    let dir = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .set_title("All-In-One · env + weights")
            .blocking_pick_folder();
        let Some(folder) = picked else {
            return Ok(None);
        };
        import(&dir, &folder.into_path().map_err(err)?).map(Some)
    })
    .await
    .map_err(err)?
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn install(dir: &Path, progress: Channel<String>) -> Result<ModelStatus> {
    use std::{
        io::{BufRead, BufReader},
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let _lock = setup_lock(dir)?;
    let home = dir.join("allin1");
    fs::create_dir_all(&home).map_err(err)?;
    // Both the NSIS and portable builds contain these small text files. Never
    // execute an install script from a project, an import, or the working dir.
    for (name, content) in [
        ("structure.py", models::ADAPTER),
        ("weights.json", models::WEIGHTS.as_bytes()),
        (
            "requirements-win.txt",
            include_bytes!("../../../../models/allin1/requirements-win.txt"),
        ),
        (
            "install.ps1",
            include_bytes!("../../../../models/allin1/install.ps1"),
        ),
    ] {
        fs::write(home.join(name), content).map_err(err)?;
    }
    let shell = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 目录")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut child = Command::new(shell)
        .current_dir(&home)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "RemoteSigned",
            "-File",
        ])
        .arg(home.join("install.ps1"))
        .arg("-Auto")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|e| format!("无法启动 Windows PowerShell。{e}"))?;
    let events = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(events)
            .split(b'\n')
            .map_while(std::result::Result::ok)
        {
            if let Some(stage) = String::from_utf8_lossy(&line)
                .trim()
                .strip_prefix("LUMAFLOW ")
            {
                let _ = progress.send(stage.to_owned());
            }
        }
    });
    let output = child.wait_with_output().map_err(err)?;
    let _ = reader.join();
    if !output.status.success() {
        return Err(format!(
            "部署失败，请检查网络和磁盘空间后重试。\n{}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    // install.ps1 has already checked every digest and imported the adapter.
    models::check_files(&home, false)?;
    activate(dir, &home)
}

#[tauri::command]
pub async fn install_models(app: AppHandle, progress: Channel<String>) -> Result<ModelStatus> {
    #[cfg(all(windows, target_arch = "x86_64"))]
    {
        let dir = directory(&app)?;
        tauri::async_runtime::spawn_blocking(move || install(&dir, progress))
            .await
            .map_err(err)?
    }
    #[cfg(not(all(windows, target_arch = "x86_64")))]
    {
        let _ = (app, progress);
        Err("一键部署仅支持 Windows x64".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_import_does_not_replace_the_saved_choice() {
        let dir = std::env::temp_dir().join(format!("lumaflow-model-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let original = dir.join("原始环境");
        activate(&dir, &original).unwrap();
        assert!(import(&dir, &dir.join("not-installed")).is_err());
        assert_eq!(models::selected(&dir), Some(original));
        let _lock = setup_lock(&dir).unwrap();
        assert!(setup_lock(&dir).is_err());
        drop(_lock);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    #[ignore = "requires an existing trusted All-In-One environment"]
    fn import_real_environment() {
        let home = PathBuf::from(std::env::var_os("LUMAFLOW_ALLIN1_HOME").unwrap());
        let dir = std::env::temp_dir().join(format!("lumaflow-import-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        assert!(import(&dir, &home).unwrap().ready);
        assert_eq!(status(&dir).home, home);
        fs::remove_dir_all(&dir).unwrap();
    }
}
