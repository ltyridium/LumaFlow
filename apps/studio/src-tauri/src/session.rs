use super::{err, Result};
use lumaflow_core::{
    batch,
    model::Project,
    validate::{check_locked, validate_project},
};
use lumaflow_runtime::Runtime;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Session(Mutex<Option<(PathBuf, RecommendedWatcher)>>);

#[derive(serde::Serialize)]
pub struct SessionInfo {
    dir: PathBuf,
    cli: Option<PathBuf>,
}

impl SessionInfo {
    fn new(dir: PathBuf, studio_dir: &Path) -> Self {
        let exe = format!("lumaflow{}", std::env::consts::EXE_SUFFIX);
        let existing = |path: PathBuf| path.is_file().then_some(path);
        let cli = existing(studio_dir.join(&exe));
        // Local development uses separate Cargo targets for Studio and the CLI.
        #[cfg(debug_assertions)]
        let cli = cli.or_else(|| {
            let repo = Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(3)?;
            existing(repo.join("target").join("debug").join(exe))
        });
        Self { dir, cli }
    }
}

fn valid(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
}

fn take(path: &Path) -> Option<Value> {
    if path.extension()? != "request" {
        return None;
    }
    let id = path.file_stem()?.to_str()?;
    if !valid(id) {
        return None;
    }
    let data = fs::read(path).ok()?;
    fs::remove_file(path).ok()?;
    let request: Value = serde_json::from_slice(&data).ok()?;
    Some(json!({"id":id,"request":request}))
}

fn watch_requests(
    dir: &Path,
    accept: impl Fn(Value) + Send + 'static,
) -> Result<RecommendedWatcher> {
    let watched_dir = dir.to_owned();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(e) = event {
            for path in e.paths {
                if let Some(mut msg) = take(&path) {
                    msg["dir"] = json!(watched_dir);
                    accept(msg);
                }
            }
        }
    })
    .map_err(err)?;
    watcher
        .watch(dir, RecursiveMode::NonRecursive)
        .map_err(err)?;
    Ok(watcher)
}

#[tauri::command]
pub fn cli_session(
    on: bool,
    app: AppHandle,
    session: State<Session>,
) -> Result<Option<SessionInfo>> {
    let mut state = session.0.lock().unwrap();
    if let Some((dir, watcher)) = state.take() {
        drop(watcher);
        let _ = fs::remove_dir(dir);
    }
    if !on {
        return Ok(None);
    }
    let exe = std::env::current_exe().map_err(err)?;
    let studio_dir = exe.parent().ok_or("无法定位 Studio 目录")?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(err)?
        .join(format!("studio-{stamp}"));
    fs::create_dir_all(&dir).map_err(err)?;
    let watcher = watch_requests(&dir, move |msg| {
        let _ = app.emit("studio-request", msg);
    })?;
    *state = Some((dir.clone(), watcher));
    Ok(Some(SessionInfo::new(dir, studio_dir)))
}

#[tauri::command]
pub fn cli_reply(
    dir: PathBuf,
    id: String,
    result: Value,
    error: Option<String>,
    session: State<Session>,
) -> Result<()> {
    session.respond(&dir, &id, result, error)
}

impl Session {
    fn respond(
        &self,
        requested: &Path,
        id: &str,
        result: Value,
        error: Option<String>,
    ) -> Result<()> {
        if !valid(id) {
            return Err("会话请求编号无效".into());
        }
        let state = self.0.lock().unwrap();
        let (dir, _) = state.as_ref().ok_or("本机会话已关闭")?;
        if dir != requested {
            return Err("本机会话已更换".into());
        }
        let tmp = dir.join(format!("{id}.part"));
        fs::write(
            &tmp,
            serde_json::to_vec(&json!({"error":error,"result":result})).map_err(err)?,
        )
        .map_err(err)?;
        fs::rename(tmp, dir.join(format!("{id}.reply"))).map_err(err)
    }
}

#[tauri::command]
pub fn cli_apply(changes: Vec<Value>, rt: State<Runtime>) -> Result<Project> {
    let original = rt.project();
    let mut draft = (*original).clone();
    batch::apply(&mut draft, changes)?;
    check_locked(&original, &draft, false)?;
    if let Some(issue) = validate_project(&draft).first() {
        return Err(format!("{} · {}", issue.path, issue.message));
    }
    Ok(draft)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prefers_bundled_cli_in_the_studio_directory() {
        let dir = std::env::temp_dir().join(format!("Studio user's tools {}", std::process::id()));
        let cli = dir.join(format!("lumaflow{}", std::env::consts::EXE_SUFFIX));
        fs::create_dir(&dir).unwrap();
        fs::write(&cli, b"").unwrap();
        let session = SessionInfo::new(dir.join("studio-42"), &dir);
        assert_eq!(
            serde_json::to_value(session).unwrap(),
            json!({"dir": dir.join("studio-42"), "cli": cli})
        );
        fs::remove_file(cli).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn local_request_roundtrip() {
        use std::{sync::mpsc, time::Duration};
        let dir = std::env::temp_dir().join(format!("studio-cli-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let (tx, rx) = mpsc::channel();
        let watcher = watch_requests(&dir, move |msg| tx.send(msg).unwrap()).unwrap();
        let client = std::env::var_os("LUMAFLOW_TEST_CLI").map(|exe| {
            std::process::Command::new(exe)
                .args(["studio", "--session"])
                .arg(&dir)
                .args(["seek", "64000"])
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        });
        if client.is_none() {
            fs::write(dir.join("1-1.tmp"), br#"{"op":"seek","ms":64000.0}"#).unwrap();
            fs::rename(dir.join("1-1.tmp"), dir.join("1-1.request")).unwrap();
        }
        let req = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(req["dir"], json!(dir));
        let id = req["id"].as_str().unwrap();
        let rt = Runtime::new(Project::empty("local"));
        let cmd = serde_json::from_value(req["request"].clone()).unwrap();
        rt.command(cmd).unwrap();
        let result = json!({"position_ms":rt.snapshot().position});
        let session = Session(Mutex::new(Some((dir.clone(), watcher))));
        assert!(session
            .respond(&dir.join("old"), id, Value::Null, None)
            .is_err());
        assert!(!dir.join(format!("{id}.reply")).exists());
        session.respond(&dir, id, result.clone(), None).unwrap();
        if let Some(client) = client {
            let output = client.wait_with_output().unwrap();
            assert!(output.status.success());
            assert_eq!(
                serde_json::from_slice::<Value>(&output.stdout).unwrap(),
                result
            );
        } else {
            let path = dir.join("1-1.reply");
            assert_eq!(
                serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap()["result"],
                result
            );
            fs::remove_file(path).unwrap();
        }
        assert_eq!(result["position_ms"], 64000.);
        drop(session);
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn ignores_partial_requests_and_delivers_once() {
        let path = std::env::temp_dir().join(format!("{}-1.tmp", std::process::id()));
        fs::write(&path, br#"{"op":"seek","ms":123}"#).unwrap();
        assert!(take(&path).is_none());
        let dest = path.with_extension("request");
        fs::rename(path, &dest).unwrap();
        assert_eq!(take(&dest).unwrap()["request"]["ms"], 123);
        assert!(take(&dest).is_none());
    }
}
