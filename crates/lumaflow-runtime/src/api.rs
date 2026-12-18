use crate::{Command, Runtime};
use lumaflow_core::{
    model::Project,
    output::Output,
    package::{self, Mode},
    validate::ensure_valid,
};
use serde_json::json;
use std::{
    fs::{self, File},
    io::{self, BufReader},
    path::{Path, PathBuf},
    sync::OnceLock,
};

fn runtime() -> &'static Runtime {
    static RT: OnceLock<Runtime> = OnceLock::new();
    RT.get_or_init(|| Runtime::new(Project::empty("Console")))
}

fn load(
    path: &Path,
    cache: &Path,
    external: Option<String>,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let file = BufReader::new(File::open(path)?);
    let mut output = Output::default();
    let mut p: Project;
    let mut embedded = false;
    if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("lumashow"))
    {
        fs::create_dir_all(cache)?;
        let temp = cache.join("import.part");
        let (meta, project) = package::load(file, File::create(&temp)?)?;
        p = project;
        output = meta.output;
        if let Some(m) = &mut p.media {
            if meta.mode == Mode::Full {
                let ext = Path::new(&m.path)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("bin");
                let dest = cache.join(format!("{}.{}", m.sha256.as_ref().unwrap(), ext));
                if dest.exists()
                    && package::copy_hash(File::open(&dest)?, io::sink())?
                        == *m.sha256.as_ref().unwrap()
                {
                    fs::remove_file(&temp)?
                } else {
                    fs::rename(&temp, &dest)?
                }
                m.path = dest.to_string_lossy().into_owned();
                embedded = true;
            } else {
                fs::remove_file(&temp)?;
                if external.is_none() {
                    return Ok(json!({"relink":meta.filename}).to_string());
                }
            }
        } else {
            fs::remove_file(temp)?;
        }
    } else {
        p = serde_json::from_reader(file)?;
        ensure_valid(&p)?;
    }
    if let Some(m) = &mut p.media {
        if !embedded {
            let linked = external
                .map(PathBuf::from)
                .unwrap_or_else(|| path.parent().unwrap().join(&m.path));
            if !linked.is_file() {
                return Ok(json!({"relink":m.path}).to_string());
            }
            if let Some(expected) = &m.sha256 {
                if &package::copy_hash(File::open(&linked)?, io::sink())? != expected {
                    return Err("媒体 SHA-256 不匹配".into());
                }
            }
            m.path = linked.to_string_lossy().into_owned();
        }
    }
    let rt = runtime();
    let duration = lumaflow_core::legacy::duration_ms(&p);
    let mut summary = p.clone();
    if let Some(media) = &mut summary.media {
        media.energy = None;
    }
    for track in &mut summary.tracks {
        track.legacy = None;
    }
    let response = json!({"project":summary,"output":output,"duration":duration}).to_string();
    rt.replace(p, true)?;
    rt.command(Command::Output { output })?;
    Ok(response)
}

pub fn open_show(path: String, cache: String, external: Option<String>) -> Result<String, String> {
    load(Path::new(&path), Path::new(&cache), external).map_err(|e| e.to_string())
}
pub fn control(json: String) -> Result<(), String> {
    runtime().command(serde_json::from_str(&json).map_err(|e| e.to_string())?)
}
pub fn connect_udp(address: String) -> Result<(), String> {
    runtime().udp(&address)
}

/// Enumerate on demand without opening a device or taking the playback lock.
/// On targets without serialport support, report no ports instead of failing.
pub fn serial_ports() -> Result<Vec<String>, String> {
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    {
        let mut names = std::collections::BTreeSet::new();
        for port in serialport::available_ports().map_err(|e| e.to_string())? {
            let name = port.port_name.trim();
            if !name.is_empty() {
                names.insert(name.to_owned());
            }
        }
        Ok(names.into_iter().collect())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        Ok(Vec::new())
    }
}

#[flutter_rust_bridge::frb(ignore)]
pub fn device_frame(op: String, data: Vec<u8>) -> Result<Vec<u8>, String> {
    use lumaflow_core::{model::Rgb, protocol::*};
    match (op.as_str(), data.as_slice()) {
        ("read", []) => Ok(encode_tlv_b1_read_config()),
        ("write", &[universe, ch, 0, 1, brightness_limit, gamma_profile, fixture_id])
            if ch <= 126 && ch % 2 == 0 =>
        {
            Ok(encode_tlv_b2_write_config(RxFixtureConfig {
                universe,
                dmx_start_channel: ch.into(),
                fixture_profile: 1,
                brightness_limit,
                gamma_profile,
                fixture_id,
            }))
        }
        ("color", &[r, g, b]) => Ok(encode_tlv_d8_stream(&[(0, Rgb::new(r, g, b)); 10])),
        ("reply", frame) => {
            let (cmd, payload) = parse_tlv(frame).map_err(|e| e.to_string())?;
            match (cmd, payload.as_slice()) {
                (CMD_READ_CONFIG, [_, _, _, 1, _, _, _]) | (CMD_ENTER_OTA, [0]) => Ok(payload),
                _ => Err(format!("设备返回 {cmd:02X} {payload:02X?}")),
            }
        }
        ("image", bytes) => {
            check_rx_image(bytes).map_err(|e| e.to_string())?;
            Ok(vec![])
        }
        ("iap", []) => build_tlv(CMD_ENTER_OTA, &[]).map_err(|e| e.to_string()),
        _ => Err("设备参数或通道无效".into()),
    }
}
pub fn status() -> String {
    let rt = runtime();
    let session = rt.state.lock().unwrap();
    let mut snapshot = session.snapshot.clone();
    if let Some(lut) = &session.lut {
        lut.apply(&mut snapshot.frame);
    }
    let project = session.project.clone();
    let output = session.output.clone();
    drop(session);
    snapshot.wire = None;
    if snapshot.issues.is_empty() {
        if let Err(message) = output.preview(&project, &mut snapshot.frame) {
            snapshot.issues.push(message)
        }
    }
    let time = snapshot.sample_ms;
    let active: Vec<_> = project
        .tracks
        .iter()
        .filter(|t| !t.muted)
        .flat_map(|t| &t.clips)
        .filter(|c| {
            lumaflow_core::music::clip_media_range(&project, c)
                .is_ok_and(|(a, b)| a <= time && time < b)
        })
        .map(|c| &c.id)
        .collect();
    json!({"state":snapshot,"active":active}).to_string()
}
