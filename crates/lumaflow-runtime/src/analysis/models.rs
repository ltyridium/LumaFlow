//! Shared discovery and integrity checks for the optional All-In-One environment.
use lumaflow_core::package::copy_hash;
use serde::Deserialize;
use std::{
    env, fs,
    path::{Path, PathBuf},
};

pub const WEIGHTS: &str = include_str!("../../../../models/allin1/weights.json");
const LEGACY_FOLDS: &str = include_str!("../../../../models/allin1/legacy-folds.json");
pub const ADAPTER: &[u8] = include_bytes!("../../../../models/allin1/structure.py");

pub fn python(home: &Path) -> PathBuf {
    // The offline package uses a relocatable interpreter, not a venv whose
    // pyvenv.cfg points to the machine that built it.
    if cfg!(windows) && home.join("env/python.exe").is_file() {
        return home.join("env/python.exe");
    }
    home.join(if cfg!(windows) {
        "env/Scripts/python.exe"
    } else {
        "env/bin/python"
    })
}

pub fn portable_home() -> Option<PathBuf> {
    let home = env::current_exe().ok()?.parent()?.join("offline/allin1");
    home.is_dir().then_some(home)
}

pub fn media_tool(name: &str) -> PathBuf {
    if let Some(exe) = env::current_exe()
        .ok()
        .and_then(|p| Some(p.parent()?.join("offline").join(format!("{name}.exe"))))
        .filter(|p| p.is_file())
    {
        return exe;
    }
    PathBuf::from(name)
}

pub fn selection_file(dir: &Path) -> PathBuf {
    // A stale virtualenv imported in a standard build must not shadow a
    // freshly installed offline distribution on the same computer.
    dir.join(if portable_home().is_some() {
        "offline-allin1-home.json"
    } else {
        "allin1-home.json"
    })
}

pub fn selected(dir: &Path) -> Option<PathBuf> {
    let saved = fs::read(selection_file(dir)).ok()?;
    serde_json::from_slice::<PathBuf>(&saved)
        .ok()
        .filter(|p| p.is_absolute())
}

fn from_env() -> Option<PathBuf> {
    let value = env::var_os("LUMAFLOW_ALLIN1_HOME").filter(|v| !v.is_empty())?;
    std::path::absolute(value).ok()
}

// Only developer builds may discover the checkout. Release binaries must not
// look for Python on the machine or drive where they happened to be built.
fn checkout() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    {
        let home = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()?
            .parent()?
            .join("models/allin1");
        if python(&home).is_file() {
            return Some(home);
        }
    }
    None
}

pub fn studio_home(dir: &Path) -> Option<PathBuf> {
    let chosen = selected(dir);
    if let Some(portable) = portable_home() {
        return Some(
            chosen
                .filter(|home| check_files(home, false).is_ok())
                .unwrap_or(portable),
        );
    }
    chosen.or_else(from_env).or_else(checkout)
}

pub(super) fn cli_home() -> Option<PathBuf> {
    from_env()
        .or_else(|| {
            #[cfg(windows)]
            if let Some(local) = env::var_os("LOCALAPPDATA") {
                return studio_home(&PathBuf::from(local).join("com.lumaflow.studio/models"));
            }
            None
        })
        .or_else(portable_home)
        .or_else(checkout)
}

pub fn external_cli() -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    let name = if cfg!(windows) {
        "allin1.exe"
    } else {
        "allin1"
    };
    env::split_paths(&path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|file| file.is_file())
}

#[derive(Deserialize)]
struct Weight {
    name: String,
    sha256: String,
}

/// Listing the environment only needs a presence check. Import and inference
/// verify against the built-in manifest, even if the folder has its own copy.
pub fn check_files(home: &Path, verify: bool) -> Result<(), String> {
    let runtime = python(home);
    if !runtime.is_file() {
        return Err(format!(
            "找不到 {}，请选择包含 env 和 weights 的 allin1 目录。",
            runtime.display()
        ));
    }
    check_weights(home, WEIGHTS, verify)
}

pub fn has_eight_folds(home: &Path) -> bool {
    check_weights(home, LEGACY_FOLDS, true).is_ok()
}

fn check_weights(home: &Path, manifest: &str, verify: bool) -> Result<(), String> {
    let weights: Vec<Weight> = serde_json::from_str(manifest).map_err(|e| e.to_string())?;
    for Weight { name, sha256 } in weights {
        let path = home.join("weights").join(&name);
        if !path.is_file() {
            return Err(format!(
                "缺少模型权重 weights/{name}，请重新部署或选择完整目录。"
            ));
        }
        if verify {
            let file = fs::File::open(path).map_err(|e| format!("{name}: {e}"))?;
            let digest = copy_hash(file, std::io::sink()).map_err(|e| format!("{name}: {e}"))?;
            if digest != sha256 {
                return Err(format!(
                    "权重 {name} 的 SHA-256 校验失败，请重新部署或更换目录。"
                ));
            }
        }
    }
    Ok(())
}

/// Only called for a folder the user explicitly chose to trust. A copied venv
/// may still point at an interpreter that no longer exists.
pub fn verify_import(home: &Path) -> Result<(), String> {
    check_files(home, true)?;
    super::model_workspace(|dir| {
        let adapter = dir.join("structure.py");
        fs::write(&adapter, ADAPTER).map_err(|e| e.to_string())?;
        let output = super::command(python(home))
            .env("LUMAFLOW_ALLIN1_HOME", home)
            .env("HF_HUB_OFFLINE", "1")
            .args(["-I", "-B", "-X", "utf8", "-c",
                "import runpy, sys, torchaudio, onnxruntime, demucs_infer.states; runpy.run_path(sys.argv[1]); print('ready')"])
            .arg(adapter)
            .output()
            .map_err(|e| format!("无法启动所选环境的 Python，请检查原安装路径。{e}"))?;
        if !output.status.success()
            || String::from_utf8_lossy(&output.stdout).lines().last() != Some("ready")
        {
            return Err(format!("Python 或模型依赖不可用。移动过的环境可能仍指向旧路径，请在原位置导入或重新部署。\n{}",
                String::from_utf8_lossy(&output.stderr).trim()));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis::model_workspace;

    #[test]
    fn release_includes_only_quick_and_balanced_folds() {
        let weights: Vec<Weight> = serde_json::from_str(WEIGHTS).unwrap();
        assert_eq!(weights.len(), 7);
        assert_eq!(
            weights.iter().filter(|w| w.name.ends_with(".onnx")).count(),
            4
        );
        for k in 0..3 {
            assert!(weights
                .iter()
                .any(|w| w.name.starts_with(&format!("harmonix-fold{k}-"))));
        }
    }

    #[test]
    fn rejects_incomplete_and_tampered_environments() {
        model_workspace(|home| {
            assert!(check_files(home, false).unwrap_err().contains("env"));
            fs::create_dir_all(python(home).parent().unwrap()).unwrap();
            fs::write(python(home), []).unwrap();
            assert!(check_files(home, false).unwrap_err().contains("weights"));
            fs::create_dir(home.join("weights")).unwrap();
            for entry in serde_json::from_str::<Vec<Weight>>(WEIGHTS).unwrap() {
                fs::write(home.join("weights").join(entry.name), b"invalid").unwrap();
            }
            fs::write(home.join("weights.json"), b"[]").unwrap();
            check_files(home, false)?;
            assert!(!has_eight_folds(home));
            assert!(check_files(home, true).unwrap_err().contains("SHA-256"));
            Ok(())
        })
        .unwrap();
    }
}
