use super::{err, Result};
use lumaflow_core::{
    legacy::{self, Sources},
    model::Project,
};
use lumaflow_runtime::Runtime;
use serde::Serialize;
use std::{
    fs::{self, File},
    path::PathBuf,
};
use tauri::State;

#[tauri::command]
pub async fn import_csv(path: PathBuf, rt: State<'_, Runtime>) -> Result<Project> {
    let current = rt.project();
    tauri::async_runtime::spawn_blocking(move || {
        let mut p = (*current).clone();
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Legacy 10CH");
        legacy::import_csv(&mut p, File::open(&path).map_err(err)?, name)?;
        Ok(p)
    })
    .await
    .map_err(err)?
}

#[derive(Serialize)]
pub struct Mapping {
    sources: Sources,
    uncovered: Vec<String>,
}

#[tauri::command]
pub fn csv_mapping(sources: Option<Sources>, rt: State<'_, Runtime>) -> Result<Mapping> {
    let project = rt.project();
    let sources = sources.unwrap_or_else(|| legacy::default_sources(&project));
    let uncovered = legacy::uncovered(&project, &sources)?;
    Ok(Mapping { sources, uncovered })
}

#[tauri::command]
pub async fn export_csv(
    path: PathBuf,
    hz: f64,
    sources: Sources,
    rt: State<'_, Runtime>,
) -> Result<u64> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
    {
        return Err("请选择 .csv 文件".into());
    }
    let project = rt.project();
    tauri::async_runtime::spawn_blocking(move || {
        let tmp = path.with_extension(format!("csv.{}.tmp", std::process::id()));
        let out = File::create_new(&tmp).map_err(err)?;
        let result = legacy::export_csv(&project, out, hz, &sources).and_then(|rows| {
            fs::rename(&tmp, path).map_err(err)?;
            Ok(rows)
        });
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    })
    .await
    .map_err(err)?
}
