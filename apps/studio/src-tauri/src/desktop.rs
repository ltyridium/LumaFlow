use super::{err, Result};
use serde_json::{json, Value};
use std::{env, path::PathBuf, process::Command};
use tauri::AppHandle;

#[tauri::command]
pub fn about_info(app: AppHandle) -> Value {
    json!({
        "version": app.package_info().version.to_string(),
        "tauri": tauri::VERSION,
        "webview": tauri::webview_version().ok(),
        "os": env::consts::OS,
        "arch": env::consts::ARCH,
        "project": lumaflow_core::model::CURRENT_FORMAT_VERSION,
    })
}

// The WebView selects a known destination. Never pass a URL or command from the project to the OS.
#[tauri::command]
pub fn open_about_link(target: &str) -> Result<()> {
    let url = match target {
        "github" => "https://github.com/ltyridium/LumaFlow",
        "author" => "https://space.bilibili.com/38596041",
        "luotianyi" => "https://space.bilibili.com/36081646",
        _ => return Err("Unknown link".into()),
    };
    #[cfg(windows)]
    let browser =
        PathBuf::from(env::var_os("SystemRoot").ok_or("Missing SystemRoot")?).join("explorer.exe");
    #[cfg(target_os = "macos")]
    let browser = "/usr/bin/open";
    #[cfg(not(any(windows, target_os = "macos")))]
    let browser = "xdg-open";
    let mut child = Command::new(browser).arg(url).spawn().map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || child.wait());
    Ok(())
}

// Windows file associations and the Linux desktop entry pass the project as the first argument.
#[tauri::command]
pub fn startup_project() -> Option<PathBuf> {
    let path = PathBuf::from(env::args_os().nth(1)?);
    path.extension()?
        .eq_ignore_ascii_case("luma")
        .then_some(path)
}

#[cfg(test)]
mod tests {
    #[test]
    fn external_links_only_accept_known_names() {
        assert!(super::open_about_link("https://example.org").is_err());
        assert!(super::open_about_link("").is_err());
    }
}
