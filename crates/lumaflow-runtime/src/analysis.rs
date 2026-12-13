//! Offline desktop analysis. PCM is consumed in 10 ms blocks.
pub mod models;

use lumaflow_core::{
    model::{Marker, Project, SongRegion, TempoNode, TimeRange},
    validate::validate_project,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
};

const RATE: usize = 16_000;
const HOP: usize = RATE / 100;
const MS: f64 = 10.;

#[derive(Serialize, Deserialize)]
pub struct Analysis {
    pub report: Report,
    pub waveform: Waveform,
}

#[derive(Serialize, Deserialize)]
pub struct Report {
    pub duration_ms: f64,
    pub songs: Vec<SongRegion>,
    #[serde(default)]
    pub gaps: Vec<Gap>,
    #[serde(default)]
    pub confidence: BTreeMap<String, f32>,
}

#[derive(Serialize, Deserialize)]
pub struct Gap {
    pub start_ms: f64,
    pub end_ms: f64,
    pub kind: String,
}

#[derive(Serialize, Deserialize)]
pub struct Waveform {
    pub full: Vec<u8>,
}

#[derive(Default, Clone)]
struct Frame {
    peak: f32,
    halves: [f32; 2],
    energy: [f32; 3],
    onset: f32,
}

fn command(name: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(name);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

use std::{
    hash::{DefaultHasher, Hash, Hasher},
    process::{Child, ChildStdout},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

#[derive(Default)]
pub struct AudioJob {
    cancelled: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl AudioJob {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(process) = self.child.lock().unwrap().as_mut() {
            let _ = process.kill();
        }
    }

    fn read<T>(
        &self,
        cmd: &mut Command,
        parse: impl FnOnce(BufReader<ChildStdout>) -> std::io::Result<T>,
    ) -> Result<T, String> {
        let program = cmd.get_program().to_string_lossy().into_owned();
        let (out, mut errors) = {
            let mut guard = self.child.lock().unwrap();
            if self.cancelled.load(Ordering::Acquire) {
                return Err("已取消".into());
            }
            let mut child = cmd
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("无法启动 {program}。{e}"))?;
            let streams = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
            *guard = Some(child);
            streams
        };
        let stderr = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = errors.read_to_string(&mut s);
            s
        });
        let data = parse(BufReader::with_capacity(65536, out));
        let status = self
            .child
            .lock()
            .unwrap()
            .take()
            .unwrap()
            .wait()
            .map_err(|e| e.to_string())?;
        let stderr = stderr.join().unwrap();
        if self.cancelled.load(Ordering::Acquire) {
            return Err("已取消".into());
        }
        if !status.success() {
            if stderr.contains("matches no stream") {
                return Err("媒体没有可用音轨，请选择含音频的视频或单独的音频文件".into());
            }
            return Err(format!("{program} {}", stderr.trim()));
        }
        data.map_err(|e| e.to_string())
    }
}

fn media_command(path: &Path, start_ms: u64, duration_ms: Option<f64>) -> Command {
    let mut cmd = command(models::media_tool("ffmpeg"));
    cmd.args([
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
    ]);
    if start_ms > 0 {
        cmd.arg("-ss").arg(format!("{start_ms}ms"));
    }
    if let Some(ms) = duration_ms {
        cmd.arg("-t").arg(format!("{:.6}", ms / 1000.));
    }
    cmd.arg("-i").arg(path);
    cmd
}

// A cache lookup must not stream the video payload.
pub fn media_key(path: &Path) -> Result<String, String> {
    let metadata = path.metadata().map_err(|e| e.to_string())?;
    let mut id = DefaultHasher::new();
    path.hash(&mut id);
    metadata.len().hash(&mut id);
    metadata
        .modified()
        .map_err(|e| e.to_string())?
        .hash(&mut id);
    Ok(format!("{:016x}", id.finish()))
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "snake_case")]
pub enum SpectrumDetail {
    Overview,
    Standard,
    #[default]
    Fine,
}

#[derive(Deserialize)]
pub struct SpectrumOptions {
    pub low: u32,
    pub high: u32,
    pub fscale: String,
    pub color: String,
    pub media_duration_ms: f64,
    #[serde(default)]
    pub start_ms: u64,
    #[serde(default)]
    pub detail: SpectrumDetail,
}

// showspectrumpic uses integral sample steps. Align the last column to the end of this slice.
fn spectrum_size(samples: usize, min_hop: usize) -> (usize, usize) {
    let minimum = samples.div_ceil(12000).max(min_hop);
    (minimum..=minimum * 2)
        .map(|hop| {
            let width = ((samples + hop / 2) / hop).max(1);
            (width, width * hop)
        })
        .min_by_key(|&(_, len)| len.abs_diff(samples))
        .unwrap()
}

impl AudioJob {
    pub fn spectrogram(
        &self,
        path: &Path,
        cache: &Path,
        options: &SpectrumOptions,
    ) -> Result<Vec<u8>, String> {
        let SpectrumOptions {
            low,
            high,
            fscale,
            color,
            media_duration_ms,
            start_ms,
            detail,
        } = options;
        let remaining = media_duration_ms - *start_ms as f64;
        if low >= high
            || *high > 22050
            || remaining <= 0.
            || !matches!(fscale.as_str(), "lin" | "log")
            || !matches!(color.as_str(), "magma" | "viridis" | "channel")
        {
            return Err("无效的频谱范围、比例或配色".into());
        }
        let (max_ms, pps, height) = match detail {
            SpectrumDetail::Overview => (240000., 5, 128),
            SpectrumDetail::Standard => (60000., 50, 192),
            SpectrumDetail::Fine => (
                if *media_duration_ms <= 90000. {
                    90000.
                } else {
                    15000.
                },
                200,
                384,
            ),
        };
        let ms = remaining.min(max_ms);
        let rate = if *high <= 7000 && !matches!(detail, SpectrumDetail::Fine) {
            16000
        } else {
            48000
        };
        let (width, len) = spectrum_size((ms * rate as f64 / 1000.).round() as usize, rate / pps);
        let id = media_key(path)?;
        let file = cache.join(format!(
            "{id}_{start_ms}_{low}-{high}_{fscale}_{color}_{rate}_{width}x{height}_{len}.png"
        ));
        if let Ok(data) = std::fs::read(&file) {
            if data.starts_with(b"\x89PNG\r\n\x1a\n") && data.ends_with(b"IEND\xae\x42\x60\x82") {
                return Ok(data);
            }
        }
        let mono = if color == "channel" {
            ":saturation=0"
        } else {
            ""
        };
        let filter = format!(
            "[0:a:0]aresample={rate}:async=1:first_pts=0,aformat=channel_layouts=mono,\
         apad=whole_len={len},atrim=end_sample={len},\
         showspectrumpic=s={width}x{height}:legend=0:mode=combined:color={color}{mono}:\
         scale=log:fscale={fscale}:start={low}:stop={high}:drange=90"
        );
        let mut cmd = media_command(path, *start_ms, Some(ms));
        cmd.args([
            "-lavfi",
            &filter,
            "-frames:v",
            "1",
            "-an",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "-compression_level",
            "2",
            "pipe:1",
        ]);
        let png = self.read(&mut cmd, |mut out| {
            let mut data = Vec::new();
            out.read_to_end(&mut data)?;
            Ok(data)
        })?;
        if !png.starts_with(b"\x89PNG") {
            return Err("未读取到音频频谱".into());
        }
        let _ = std::fs::create_dir_all(cache).and_then(|_| std::fs::write(file, &png));
        Ok(png)
    }

    fn pcm(path: &Path, duration: Option<f64>, cutoff: Option<u32>) -> Command {
        let mut filter =
            "aresample=16000:async=1:first_pts=0,aformat=channel_layouts=mono".to_owned();
        if let Some(hz) = cutoff {
            filter.push_str(&format!(",highpass=f=25,lowpass=f={hz}:poles=2"));
        }
        if let Some(ms) = duration {
            let len = (ms * 16.).ceil() as usize;
            filter.push_str(&format!(",apad=whole_len={len},atrim=end_sample={len}"));
        }
        let mut cmd = media_command(path, 0, None);
        cmd.args([
            "-map", "0:a:0", "-vn", "-ac", "1", "-af", &filter, "-f", "s16le", "pipe:1",
        ]);
        cmd
    }

    pub fn analyze(&self, path: &Path) -> Result<Analysis, String> {
        if !path.is_file() {
            return Err(format!("媒体文件不存在 {}", path.display()));
        }
        // Raw ADTS streams have an estimated bitrate, not a container duration.
        let raw_aac = path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("aac"));
        let duration = if raw_aac {
            None
        } else {
            command(models::media_tool("ffprobe"))
                .args([
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "csv=p=0",
                ])
                .arg(path)
                .output()
                .ok()
                .and_then(|output| {
                    String::from_utf8_lossy(&output.stdout)
                        .trim()
                        .parse::<f64>()
                        .ok()
                })
                .filter(|v| v.is_finite() && *v > 0.)
                .map(|v| v * 1000.)
        };
        let (frames, samples) = self.read(&mut Self::pcm(path, duration, None), scan)?;
        if frames.is_empty() {
            return Err("未读取到音频采样".into());
        }
        Ok(summarize(
            &frames,
            duration.unwrap_or(samples as f64 * 1000. / RATE as f64),
        ))
    }

    /// The modulation bus uses short-window RMS, independent of waveform zoom and display gain.
    pub fn energy(&self, path: &Path, cutoff_hz: u32) -> Result<Vec<u8>, String> {
        if !(26..=7900).contains(&cutoff_hz) {
            return Err("低通截止频率应为 26–7900 Hz".into());
        }
        let values = self.read(&mut Self::pcm(path, None, Some(cutoff_hz)), |mut pcm| {
            let mut block = [0u8; HOP * 2];
            let mut levels = Vec::new();
            let mut prev = 0.;
            loop {
                let n = fill_pcm(&mut pcm, &mut block)?;
                if n < 2 { break; }
                let power = block[..n].chunks_exact(2).map(|b| {
                    let v = i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.;
                    v * v
                }).sum::<f32>() / (n / 2) as f32;
                levels.push(((prev + power) * 0.5).sqrt());
                prev = power;
            }
            Ok(levels)
        })?;
        if values.is_empty() { return Err("未读取到音频采样".into()); }
        let mut active: Vec<_> = values.iter().copied().filter(|v| *v > 0.001).collect();
        let peak = if active.is_empty() {
            1.
        } else {
            let rank = active.len() * 98 / 100;
            active.select_nth_unstable_by(rank, f32::total_cmp).1.max(0.01)
        };
        Ok(values.into_iter().map(|v| (255. * (v / peak).min(1.)).round() as u8).collect())
    }

    pub fn lowpass(
        &self,
        path: &Path,
        cutoff: u32,
        ms: f64,
        mut progress: impl FnMut(Vec<u8>),
    ) -> Result<Vec<u8>, String> {
        if !(26..=7900).contains(&cutoff) || ms <= 0. {
            return Err("低通截止频率应为 26–7900 Hz".into());
        }
        self.read(&mut Self::pcm(path, Some(ms), Some(cutoff)), |mut pcm| {
            let mut peaks = Vec::new();
            let mut block = [0u8; HOP];
            let mut sent = 0;
            loop {
                let used = fill_pcm(&mut pcm, &mut block)?;
                if used < 2 {
                    break;
                }
                let level = block[..used]
                    .chunks_exact(2)
                    .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
                    .max()
                    .unwrap();
                peaks.push(level);
                if ms > 90000. && peaks.len() - sent == 12000 {
                    progress(
                        peaks[sent..]
                            .iter()
                            .map(|v| (*v as u32 * 255 / 32768) as u8)
                            .collect(),
                    );
                    sent = peaks.len();
                }
            }
            let top = peaks.iter().copied().max().unwrap_or(1).max(1) as u32;
            Ok(peaks
                .into_iter()
                .map(|v| ((v as u32 * 255 + top / 2) / top) as u8)
                .collect())
        })
    }
}
pub fn analyze(path: &Path) -> Result<Analysis, String> {
    AudioJob::default().analyze(path)
}

fn fill_pcm(pcm: &mut impl Read, block: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < block.len() {
        let read = pcm.read(&mut block[n..])?;
        if read == 0 { break; }
        n += read;
    }
    Ok(n)
}

fn scan(mut pcm: impl Read) -> std::io::Result<(Vec<Frame>, usize)> {
    let mut block = [0_u8; HOP * 2];
    let mut samples = 0;
    let mut frames = Vec::new();
    let mut prev = [0_f32; 3];
    // The crossovers here feed onset detection only. The display uses FFmpeg PCM peaks.
    let (mut low, mut upper) = (0_f32, 0_f32);
    loop {
        let n = fill_pcm(&mut pcm, &mut block)?;
        if n < 2 {
            break;
        }
        samples += n / 2;
        let mut f = Frame::default();
        for (i, bytes) in block[..n].chunks_exact(2).enumerate() {
            let sample = i16::from_le_bytes([bytes[0], bytes[1]]) as f32 / 32768.;
            low += 0.06825 * (sample - low);
            upper += 0.62534 * (sample - upper);
            let mid = upper - low;
            let high = (sample - upper) * 1.633;
            f.peak = f.peak.max(sample.abs());
            let half = &mut f.halves[i / (HOP / 2)];
            *half = half.max(sample.abs());
            f.energy[0] += low * low;
            f.energy[1] += mid * mid;
            f.energy[2] += high * high;
        }
        for i in 0..3 {
            f.energy[i] = (f.energy[i] / (n / 2) as f32).sqrt();
            f.onset += (f.energy[i] - prev[i]).max(0.) * [1.5, 0.7, 1.3][i];
        }
        prev = f.energy;
        frames.push(f);
    }
    Ok((frames, samples))
}

fn peak_level(frames: &[Frame]) -> f32 {
    frames
        .iter()
        .map(|f| f.peak)
        .fold(0_f32, f32::max)
        .max(1. / 32768.)
}

fn peaks(frames: &[Frame]) -> Vec<u8> {
    let factor = 255. / peak_level(frames);
    frames
        .iter()
        .flat_map(|f| f.halves.map(|v| (v * factor).round() as u8))
        .collect()
}

fn summarize(frames: &[Frame], duration_ms: f64) -> Analysis {
    let peak = peak_level(frames);
    let waveform = Waveform {
        full: peaks(frames),
    };
    let mut report = Report {
        duration_ms,
        songs: vec![],
        gaps: vec![],
        confidence: BTreeMap::new(),
    };
    let threshold = (peak * 0.009).max(0.001);
    let cuts = transitions(frames);
    let mut start = None;
    let mut last = 0;
    for (i, f) in frames.iter().enumerate() {
        if f.peak > threshold {
            start.get_or_insert(i);
            last = i;
        } else if i - last >= 220 {
            if let Some(a) = start.take() {
                split_active(&mut report, frames, &cuts, a, last + 1);
            }
        }
    }
    if let Some(a) = start {
        split_active(&mut report, frames, &cuts, a, last + 1);
    }
    let mut pos = 0.;
    for song in &mut report.songs {
        sections(frames, song);
        if song.start_ms > pos {
            report.gaps.push(gap(frames, pos, song.start_ms, threshold));
        }
        pos = song.end_ms;
    }
    if pos < duration_ms {
        report.gaps.push(gap(frames, pos, duration_ms, threshold));
    }
    Analysis { waveform, report }
}

fn gap(frames: &[Frame], start_ms: f64, end_ms: f64, threshold: f32) -> Gap {
    let slice = &frames[(start_ms / MS) as usize..(end_ms / MS).ceil() as usize];
    let active = slice.iter().filter(|f| f.peak > threshold).count();
    Gap {
        start_ms,
        end_ms,
        kind: if active >= 30 { "speech" } else { "silence" }.into(),
    }
}

fn correlation(signal: &[f32], lag: usize) -> f32 {
    if lag >= signal.len() {
        return 0.;
    }
    let mut sum = 0.;
    let mut norm = 0.;
    for (&a, &b) in signal.iter().zip(&signal[lag..]) {
        sum += a * b;
        norm += a * a + b * b;
    }
    if norm > 0. {
        2. * sum / norm
    } else {
        0.
    }
}

fn pulse(frames: &[Frame], refine: bool) -> (f64, f32, usize) {
    let baseline = frames.iter().map(|f| f.onset).sum::<f32>() / frames.len() as f32;
    let raw: Vec<_> = frames
        .iter()
        .map(|f| (f.onset - baseline * 1.8).max(0.))
        .collect();
    let signal: Vec<_> = raw
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            v + 0.55 * (if i > 0 { raw[i - 1] } else { 0. } + raw.get(i + 1).copied().unwrap_or(0.))
        })
        .collect();
    // A sustained tone can repeat the same 10 ms frame pattern many times
    // per beat, giving an artificial correlation at every multiple of its lag.
    if (3..=10).any(|lag| correlation(&signal, lag) > 0.90) {
        return (0., 0., 0);
    }
    if !refine {
        let mut best = 0.;
        let mut period = 50.;
        for lag in 30..=100 {
            let strength = correlation(&signal, lag) + 0.25 * correlation(&signal, lag * 2);
            let score = strength * if (34..=80).contains(&lag) { 1. } else { 0.94 };
            if score > best {
                best = score;
                period = lag as f64;
            }
        }
        return (period, best / 1.25, 0);
    }
    // Longer lags distinguish a beat from a strong syncopation or double beat.
    // For quarter-frame periods the eight-beat lag is always an even integer.
    let mut ac = [0_f32; 801];
    for (lag, v) in ac.iter_mut().enumerate().skip(30) {
        if lag <= 400 || lag % 2 == 0 {
            *v = correlation(&signal, lag);
        }
    }
    let score = |p: f64| {
        let at = |n: f64| ac[(p * n).round() as usize];
        let value = 0.35 * at(1.) + 0.22 * at(2.) + 0.11 * at(3.) + 0.17 * at(4.) + 0.15 * at(8.);
        value * if (34.0..=80.0).contains(&p) { 1. } else { 0.94 }
    };
    let mut period = (120..=400)
        .map(|n| n as f64 / 4.)
        .max_by(|a, b| score(*a).total_cmp(&score(*b)))
        .unwrap();
    let best = score(period);
    if period >= 68.
        && score(period / 2.) > best * 0.88
        && ac[(period / 2.).round() as usize] >= ac[period.round() as usize] * 0.85
    {
        period /= 2.;
    }
    for beats in [4, 8, 16, 32, 64, 128, 256, 512] {
        let center = (period * beats as f64).round() as usize;
        if 2 * center >= signal.len() {
            break;
        }
        let peak = (center - 3..=center + 3)
            .map(|i| (i, correlation(&signal, i)))
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap();
        if peak.1 > best * 0.45 {
            let left = correlation(&signal, peak.0 - 1);
            let right = correlation(&signal, peak.0 + 1);
            let shift =
                ((right - left) / (2. * (2. * peak.1 - left - right)).max(1e-6)).clamp(-0.5, 0.5);
            period = (peak.0 as f64 + shift as f64) / beats as f64;
        }
    }
    let mut bpm = (6000. / period * 100.).round() / 100.;
    if (bpm - bpm.round()).abs() < 0.015 {
        bpm = bpm.round();
    }
    period = 6000. / bpm;
    let mut phase = vec![0_f32; period.round() as usize];
    let bins = phase.len();
    for (i, &strength) in signal.iter().enumerate() {
        let bin = ((i as f64 % period) / period * bins as f64).round() as usize % bins;
        phase[bin] += strength;
    }
    let at = (0..bins)
        .max_by(|&a, &b| phase[a].total_cmp(&phase[b]))
        .unwrap();
    let left = phase[(at + bins - 1) % bins];
    let right = phase[(at + 1) % bins];
    let shift =
        ((right - left) / (2. * (2. * phase[at] - left - right)).max(1e-6)).clamp(-0.5, 0.5);
    let mut offset = (at as f64 + shift as f64) * period / bins as f64 + 0.5;
    if offset >= period - 0.5 || (offset < 1.5 && frames[0].onset > baseline) {
        offset = 0.;
    }

    // Locate beat one in the default 4/4 meter, leaving any pickup before it.
    let bars = ((frames.len() as f64 - offset) / (4. * period)) as usize;
    if bars >= 8 {
        let mut accents = [0_f32; 4];
        for i in 0..bars * 4 {
            let center = (offset + i as f64 * period).round() as usize;
            for f in &frames[center.saturating_sub(2)..center + 7] {
                accents[i % 4] += f.onset;
            }
        }
        let downbeat = (0..4)
            .max_by(|&a, &b| accents[a].total_cmp(&accents[b]))
            .unwrap();
        if accents[downbeat] > 1.05 * accents[0] {
            offset += downbeat as f64 * period;
        }
    }
    (period, best, (offset * MS).round() as usize)
}

fn same_pulse(a: f64, b: f64, tolerance: f64) -> bool {
    let ratio = (a / b).log2();
    (ratio - ratio.round()).abs() < (1. + tolerance).log2()
}

const TRANSITION_STEP: usize = 25;

// Search for a local level drop between two stretches of music. The shorter
// window also catches quick fades that reach near-silence for only half a second.
fn transitions(frames: &[Frame]) -> Vec<usize> {
    const SIDE: usize = 3000;
    if frames.len() < SIDE * 2 {
        return vec![];
    }
    let mut levels = Vec::with_capacity(frames.len() + 1);
    let mut sum = 0_f64;
    levels.push(sum);
    for frame in frames {
        sum += frame.energy.iter().sum::<f32>() as f64;
        levels.push(sum);
    }
    let db =
        |a: usize, b: usize| 20. * ((levels[b] - levels[a]) / (b - a) as f64).max(1e-5).log10();
    let mut valleys = Vec::new();
    for t in (SIDE..=frames.len() - SIDE).step_by(TRANSITION_STEP) {
        let before = db(t - SIDE, t - 500);
        let after = db(t + 500, t + SIDE);
        let low = db(t - 200, t).min(db(t - 50, t) + 15.);
        let depth = (before + after) * 0.5 - low;
        if depth >= 16. {
            valleys.push((t, depth.min(35.) + 0.25 * after));
        }
    }
    // Within an intermission prefer the drop followed by stronger music.
    valleys.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut cuts = std::collections::BTreeSet::new();
    for (t, _) in valleys {
        if cuts
            .range(t.saturating_sub(SIDE * 2 - 1)..t + SIDE * 2)
            .next()
            .is_none()
        {
            cuts.insert(t);
        }
    }
    cuts.into_iter().collect()
}

fn split_active(report: &mut Report, frames: &[Frame], cuts: &[usize], start: usize, end: usize) {
    let mut from = start;
    let cuts = &cuts[cuts.partition_point(|&t| t <= start)..cuts.partition_point(|&t| t < end)];
    for next in cuts.iter().copied().chain([end]) {
        // A dip in the lead-in immediately after silence belongs to the same transition.
        if next != end && next - from < 2000 {
            // Preserve the original 10 ms onset inside the coarser search step.
            if next - from > TRANSITION_STEP {
                from = next;
            }
            continue;
        }
        if next != end && end - next < 2000 {
            continue;
        }
        // Rhythm can disappear for an entire bridge. Only a sustained, clear
        // change of pulse on both sides can split uninterrupted music.
        let mut previous = None::<f64>;
        for a in (from..next).step_by(400) {
            if next - a < 1600 {
                break;
            }
            let (period, strength, _) = pulse(&frames[a..a + 400], false);
            if a - from >= 1600
                && strength >= 0.45
                && previous.is_some_and(|p| !same_pulse(period, p, 0.15))
            {
                let before = pulse(&frames[a - 1600..a], false);
                let after = pulse(&frames[a..a + 1600], false);
                if before.1.min(after.1) >= 0.65
                    && !same_pulse(before.0, after.0, 0.15)
                    && same_pulse(period, after.0, 0.06)
                    && previous.is_some_and(|p| same_pulse(p, before.0, 0.06))
                {
                    candidate(report, frames, from, a);
                    from = a;
                }
            }
            previous = (strength >= 0.45).then_some(period);
        }
        candidate(report, frames, from, next);
        from = next;
    }
}

fn candidate(report: &mut Report, frames: &[Frame], start: usize, end: usize) {
    if end - start < 300 {
        return;
    }
    let sample = &frames[start..end];
    let (period, strength, phase) = pulse(sample, true);
    let threshold = if sample.len() < 800 { 0.35 } else { 0.20 };
    if strength < threshold {
        return;
    }
    let bpm = (6000. / period * 100.).round() / 100.;
    let anchor_ms = start as f64 * MS + phase as f64;
    // A brief drop can be a rest in the same song. Check that the next
    // downbeat still lands on the grid projected from the previous phrase.
    if let Some(prev) = report.songs.last_mut() {
        let previous_bpm = prev.tempo_nodes[0].bpm;
        let beats = prev.media_ms_to_qbeat(anchor_ms);
        let gap = start as f64 * MS - prev.end_ms;
        if gap < 4000.
            && prev.end_ms - prev.start_ms >= 30000.
            && sample.len() >= 3000
            && (bpm / previous_bpm - 1.).abs() < 0.002
            && (beats - beats.round()).abs() < 0.10
            && (gap == 0.
                || frames[(prev.end_ms / MS) as usize..start]
                    .iter()
                    .any(|f| f.peak > 0.001))
        {
            prev.end_ms = (end as f64 * MS).min(report.duration_ms);
            return;
        }
    }
    let n = report.songs.len() + 1;
    let id = format!("song_{n}");
    report
        .confidence
        .insert(id.clone(), (strength * 100.).round() / 100.);
    let song = SongRegion {
        id,
        name: format!("歌曲 {n}"),
        start_ms: start as f64 * MS,
        end_ms: (end as f64 * MS).min(report.duration_ms),
        anchor_ms,
        meter: Default::default(),
        tempo_nodes: vec![TempoNode { qbeat: 0., bpm }],
        markers: vec![],
    };
    report.songs.push(song);
}

// Compare adjacent groups of bars using log-band energy, onset density and transient strength.
type Bar = [f32; 5];

fn mean_bar(bars: &[Bar]) -> Bar {
    let mut avg = [0.; 5];
    for bar in bars {
        for (x, y) in avg.iter_mut().zip(bar) {
            *x += y;
        }
    }
    avg.map(|v| v / bars.len() as f32)
}

fn bar_distance(a: Bar, b: Bar) -> f32 {
    (a.iter().zip(b).map(|(x, y)| (x - y).powi(2)).sum::<f32>() / a.len() as f32).sqrt()
}

fn sections(frames: &[Frame], song: &mut SongRegion) {
    let mut bars = Vec::new();
    let end = (song.end_ms / MS).round() as usize;
    let bar_size = song.meter.qbeats_per_bar();
    let at = |n: usize| (song.qbeat_to_media_ms(n as f64 * bar_size) / MS).round() as usize;
    for n in 0.. {
        let (a, b) = (at(n), at(n + 1));
        if b > end {
            break;
        }
        let mut bar = [0_f32; 5];
        for f in &frames[a..b] {
            for (x, y) in bar.iter_mut().zip(f.energy) {
                *x += y;
            }
            bar[3] += f.onset;
            bar[4] = bar[4].max(f.onset);
        }
        for v in &mut bar[..4] {
            *v /= (b - a) as f32;
        }
        bars.push(bar);
    }
    if bars.len() < 6 {
        return;
    }
    let avg = mean_bar(&bars);
    for bar in &mut bars {
        for (x, y) in bar.iter_mut().zip(avg) {
            *x = (*x / y.max(1e-6) + 0.08).ln();
        }
    }

    let n = bars.len();
    let mut peaks = Vec::new();
    for i in 2..=n - 2 {
        let d = bar_distance(
            mean_bar(&bars[i.saturating_sub(3)..i]),
            mean_bar(&bars[i..(i + 3).min(n)]),
        );
        let edge = bar_distance(bars[i - 1], bars[i]);
        let novelty = 0.8 * d + 0.2 * edge;
        if novelty > 0.15 {
            peaks.push((i, novelty));
        }
    }
    peaks.sort_unstable_by(|a, b| b.1.total_cmp(&a.1));
    let mut edges = vec![0];
    let mut taken = vec![false; n];
    for (i, _) in peaks {
        if !taken[i] {
            edges.push(i);
            taken[i.saturating_sub(3)..(i + 4).min(n)].fill(true);
        }
    }
    if edges.len() == 1 {
        return;
    }
    edges.push(n);
    edges.sort_unstable();
    let parts: Vec<_> = edges
        .windows(2)
        .map(|w| mean_bar(&bars[w[0]..w[1]]))
        .collect();
    let power =
        |bar: Bar| 0.24 * bar[0] + 0.28 * bar[1] + 0.22 * bar[2] + 0.20 * bar[3] + 0.06 * bar[4];
    let mut levels: Vec<_> = bars.iter().copied().map(power).collect();
    levels.sort_unstable_by(f32::total_cmp);
    let (soft, loud) = (levels[n / 5], levels[n * 4 / 5]);
    let contrast = (loud - soft).min(0.55);
    let threshold = loud - 0.35 * contrast;
    for (j, &part) in parts.iter().enumerate() {
        let level = power(part);
        let recurring = (j.saturating_sub(24)..(j + 25).min(parts.len()))
            .any(|k| j.abs_diff(k) >= 2 && bar_distance(part, parts[k]) < 0.11);
        let label = if j == 0 && (level < threshold || edges[1] <= 4) {
            "前奏"
        } else if j + 1 == parts.len()
            && level < soft.min(-0.1) - 0.02
            && edges[j + 1] - edges[j] <= 10
        {
            "尾奏"
        } else if level >= threshold - if recurring { 0.10 * contrast } else { 0. } {
            "副歌"
        } else if j > 0 && song.markers.len() == 1 && song.markers[0].name == "前奏" && level < -0.8
        {
            "前奏"
        } else if level < soft.min(-0.18)
            && level < loud - 0.4
            && song.markers.len() >= 3
            && edges[j + 1] - edges[j] <= 10
        {
            if edges[j] * 2 >= n {
                "桥段"
            } else {
                "间奏"
            }
        } else {
            "主歌"
        };
        if !song.markers.last().is_some_and(|m| m.name == label) {
            song.markers.push(Marker {
                id: format!("part_{}", song.markers.len() + 1),
                name: label.into(),
                qbeat: edges[j] as f64 * bar_size,
            });
        }
    }
}

#[derive(Deserialize)]
struct AllInOne {
    bpm: f64,
    beats: Vec<f64>,
    #[serde(default)]
    downbeats: Vec<f64>,
    #[serde(default)]
    beat_positions: Vec<u32>,
    segments: Vec<Segment>,
}

#[derive(Deserialize)]
struct Segment {
    start: f64,
    end: f64,
    label: String,
}

fn structure_markers(song: &SongRegion, segments: &[Segment], offset: f64) -> Vec<Marker> {
    let mut markers = Vec::new();
    for segment in segments {
        let start = offset + segment.start * 1000.;
        let end = offset + segment.end * 1000.;
        if start >= song.end_ms || end <= song.start_ms || end <= start {
            continue;
        }
        let name = match segment.label.as_str() {
            "start" | "end" => continue,
            "intro" => "前奏",
            "verse" => "主歌",
            "chorus" => "副歌",
            "bridge" => "桥段",
            "inst" | "instrumental" => "间奏",
            "break" => "停顿",
            "solo" => "独奏",
            "outro" => "尾奏",
            other => other,
        };
        if markers.last().is_some_and(|m: &Marker| m.name == name) {
            continue;
        }
        if matches!(segment.label.as_str(), "verse" | "chorus")
            && !markers.is_empty()
            && song.end_ms - start < 2000.
        {
            continue;
        }
        markers.push(Marker {
            id: format!("part_{}", markers.len() + 1),
            name: name.into(),
            qbeat: song.media_ms_to_qbeat(start.max(song.start_ms)),
        });
    }
    markers
}

fn apply_sections(mut base: Report, predictions: Vec<Vec<Segment>>) -> Result<Report, String> {
    if predictions.len() != base.songs.len() {
        return Err("返回的模型结果数量与歌曲数量不匹配".into());
    }
    for (song, parts) in base.songs.iter_mut().zip(predictions) {
        if parts.iter().any(|p| {
            p.start < 0. || p.end < p.start || p.end * 1000. > song.end_ms - song.start_ms + 500.
        }) || parts.windows(2).any(|pair| pair[1].start < pair[0].end)
        {
            return Err(format!("{} 的曲式时间超出歌曲区间或发生重叠", song.name));
        }
        let labels = structure_markers(song, &parts, song.start_ms);
        if !labels.is_empty() {
            song.markers = labels;
        }
    }
    Ok(base)
}

fn apply_model(mut base: Report, model: AllInOne) -> Result<Report, String> {
    let duration = base.duration_ms;
    if model.bpm <= 0.
        || model
            .beats
            .iter()
            .chain(&model.downbeats)
            .any(|t| *t < 0. || t * 1000. > duration + 500.)
        || model
            .segments
            .iter()
            .any(|s| s.start < 0. || s.end < s.start || s.end * 1000. > duration + 500.)
    {
        return Err("All-In-One 的 BPM 或区间与当前媒体不符".into());
    }
    let multi = base.songs.len() > 1;
    if !multi {
        base.gaps.clear();
        base.songs = vec![SongRegion {
            id: "song_1".into(),
            name: "歌曲 1".into(),
            start_ms: 0.,
            end_ms: duration,
            anchor_ms: 0.,
            meter: Default::default(),
            tempo_nodes: vec![],
            markers: vec![],
        }];
    }
    base.confidence.clear();
    for song in &mut base.songs {
        let range = song.start_ms..song.end_ms;
        let beats: Vec<_> = model
            .beats
            .iter()
            .map(|t| t * 1000.)
            .filter(|v| range.contains(v))
            .collect();
        song.anchor_ms = model
            .downbeats
            .iter()
            .map(|t| t * 1000.)
            .find(|v| range.contains(v))
            .or_else(|| {
                model
                    .beats
                    .iter()
                    .zip(&model.beat_positions)
                    .map(|(t, pos)| (t * 1000., pos))
                    .find(|(v, p)| **p == 1 && range.contains(v))
                    .map(|(v, _)| v)
            })
            .or_else(|| beats.first().copied())
            .unwrap_or(song.anchor_ms);
        let mut bpm = model.bpm;
        if multi {
            let mut intervals: Vec<_> = beats
                .windows(2)
                .map(|w| w[1] - w[0])
                .filter(|t| *t > 0.)
                .collect();
            intervals.sort_by(f64::total_cmp);
            bpm = if intervals.len() >= 3 {
                (6_000_000. / intervals[intervals.len() / 2]).round() / 100.
            } else {
                song.tempo_nodes[0].bpm
            };
        }
        song.tempo_nodes = vec![TempoNode { qbeat: 0., bpm }];
        song.markers = structure_markers(song, &model.segments, 0.);
    }
    Ok(base)
}

#[cfg(test)]
fn run_step(cmd: &mut Command) -> Result<(), String> {
    let program = cmd.get_program().to_string_lossy().into_owned();
    let output = cmd
        .output()
        .map_err(|e| format!("无法启动 {program}，请检查安装和 PATH。{e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let lines = stderr.lines().rev().take(8).collect::<Vec<_>>();
    Err(format!(
        "{program} 退出 ({}) {}",
        output.status,
        lines.into_iter().rev().collect::<Vec<_>>().join("\n")
    ))
}

fn model_workspace<T>(run: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("lumaflow-allin1-{}-{stamp}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let result = run(&dir);
    std::fs::remove_dir_all(&dir).map_err(|e| format!("临时文件清理失败 {} {e}", dir.display()))?;
    result
}

impl AudioJob {
    pub fn refine_sections(
        &self,
        path: &Path,
        base: Report,
        folds: u8,
        progress: impl FnMut(usize),
    ) -> Result<Report, String> {
        self.refine_with(path, base, folds, models::cli_home().as_deref(), progress)
    }

    /// Studio selects the external CLI explicitly. Never switch to it if a
    /// previously selected environment is missing or damaged.
    pub fn refine_with(
        &self,
        path: &Path,
        base: Report,
        folds: u8,
        home: Option<&Path>,
        mut progress: impl FnMut(usize),
    ) -> Result<Report, String> {
        if !matches!(folds, 1 | 3 | 8) {
            return Err("请选择 1、3 或 8 个 Harmonix 模型".into());
        }
        let input = std::path::absolute(path).map_err(|e| e.to_string())?;
        model_workspace(|dir| {
            let Some(home) = home else {
                return self.external_model(dir, &input, base, &mut progress);
            };
            if base.songs.is_empty() {
                return Err("没有可供分析的歌曲，请先在时间轴标记歌曲".into());
            }
            models::check_files(home, true)?;
            if folds == 8 && !models::has_eight_folds(home) {
                return Err("当前环境支持单模型和三模型。八模型需要导入含全部八个权重的已有环境。".into());
            }
            let manifest = dir.join("songs.json");
            let out = dir.join("parts.json");
            serde_json::to_writer(File::create(&manifest).map_err(|e| e.to_string())?, &base)
                .map_err(|e| e.to_string())?;
            // Run our adapter, never a script supplied by the selected folder.
            let adapter = dir.join("structure.py");
            std::fs::write(&adapter, models::ADAPTER).map_err(|e| e.to_string())?;
            let mut cmd = command(models::python(home));
            cmd.env("LUMAFLOW_ALLIN1_HOME", home);
            cmd.env("LUMAFLOW_FFMPEG", models::media_tool("ffmpeg"));
            if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                cmd.env("LUMAFLOW_ALLIN1_CACHE", Path::new(&local).join("com.lumaflow.studio/allin1-cache"));
            }
            cmd.args(["-I", "-B", "-X", "utf8"])
                .arg(adapter)
                .arg(input)
                .arg(manifest)
                .arg(&out)
                .arg("--folds")
                .arg(folds.to_string());
            self.read(&mut cmd, |stream| {
                for line in stream.lines() {
                    if let Some(done) = line?
                        .strip_prefix("song ")
                        .and_then(|v| v.split_whitespace().next()?.parse().ok())
                    {
                        progress(done);
                    }
                }
                Ok(())
            })?;
            let parts = serde_json::from_reader(BufReader::new(
                File::open(out).map_err(|e| e.to_string())?,
            ))
            .map_err(|e| e.to_string())?;
            apply_sections(base, parts)
        })
    }

    fn external_model(
        &self,
        dir: &Path,
        input: &Path,
        base: Report,
        progress: &mut impl FnMut(usize),
    ) -> Result<Report, String> {
        let program = models::external_cli().ok_or("未找到 allin1，请先在 Studio 配置 All-In-One 环境，或设置 LUMAFLOW_ALLIN1_HOME")?;
        let multi = base.songs.len() > 1;
        let mut predictions = Vec::new();
        for i in 0..base.songs.len().max(1) {
            let (start, end) = if multi {
                let song = &base.songs[i];
                (song.start_ms, song.end_ms)
            } else {
                (0., base.duration_ms)
            };
            let stem = format!("track{i}");
            let wav = dir.join(format!("{stem}.wav"));
            let mut ffmpeg = media_command(input, start.round() as u64, Some(end - start));
            ffmpeg
                .args([
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-ac",
                    "2",
                    "-af",
                    "aresample=44100:async=1:first_pts=0",
                    "-c:a",
                    "pcm_s16le",
                ])
                .arg(&wav);
            self.read(&mut ffmpeg, |mut stream| {
                std::io::copy(&mut stream, &mut std::io::sink())
            })?;
            let mut cli = command(&program);
            cli.current_dir(dir)
                .arg(&wav)
                .args(["-o", "struct", "--no-multiprocess"]);
            self.read(&mut cli, |mut stream| {
                std::io::copy(&mut stream, &mut std::io::sink())
            })?;
            let result = dir.join(format!("struct/{stem}.json"));
            std::fs::remove_file(&wav).map_err(|e| e.to_string())?;
            progress(i + 1);
            if !multi {
                return read_report(&result, base);
            }
            let model: AllInOne = serde_json::from_reader(BufReader::new(
                File::open(result).map_err(|e| e.to_string())?,
            ))
            .map_err(|e| e.to_string())?;
            predictions.push(model.segments);
        }
        apply_sections(base, predictions)
    }
}

pub fn run_model(path: &Path, base: Report) -> Result<Report, String> {
    AudioJob::default().refine_sections(path, base, 3, |_| {})
}

pub fn read_report(path: &Path, base: Report) -> Result<Report, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let source: serde_json::Value =
        serde_json::from_reader(BufReader::new(file)).map_err(|e| e.to_string())?;
    let duration_ms = base.duration_ms;
    let mut report: Report = if source.get("segments").is_some() {
        apply_model(
            base,
            serde_json::from_value(source).map_err(|e| e.to_string())?,
        )?
    } else {
        serde_json::from_value(source).map_err(|e| e.to_string())?
    };
    if (duration_ms - report.duration_ms).abs() > 500. {
        return Err("分析时长与当前媒体不一致".into());
    }
    report
        .songs
        .sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms));
    if report.songs.iter().any(|s| {
        s.start_ms < 0.
            || s.end_ms > report.duration_ms
            || s.anchor_ms < s.start_ms
            || s.anchor_ms >= s.end_ms
    }) || report
        .gaps
        .iter()
        .any(|g| g.start_ms < 0. || g.end_ms > report.duration_ms || g.start_ms >= g.end_ms)
    {
        return Err("分析区间超出媒体或首拍不在歌曲内".into());
    }
    let project = Project {
        songs: report.songs,
        ..Project::empty("Analysis")
    };
    if let Some(issue) = validate_project(&project).first() {
        return Err(format!("{} {}", issue.path, issue.message));
    }
    report.songs = project.songs;
    Ok(report)
}

pub fn merge(
    project: &Project,
    songs: Vec<SongRegion>,
    replace_unused: bool,
) -> Result<Vec<SongRegion>, String> {
    let mut next = project.clone();
    if replace_unused {
        next.songs.retain(|old| {
            let used =
                project.tracks.iter().flat_map(|t| &t.clips).any(
                    |c| matches!(&c.range, TimeRange::Music{song_id,..} if song_id == &old.id),
                );
            used || !songs
                .iter()
                .any(|s| s.start_ms < old.end_ms && old.start_ms < s.end_ms)
        });
    }
    for mut song in songs {
        let id = song.id.clone();
        let mut suffix = 1;
        while next.song(&song.id).is_some() {
            song.id = format!("{id}_{suffix}");
            suffix += 1;
        }
        next.songs.push(song);
    }
    next.songs.sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms));
    if let Some(issue) = validate_project(&next).first() {
        return Err(format!("{} {}", issue.path, issue.message));
    }
    Ok(next.songs)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synth(seconds: usize, signal: impl Fn(f64) -> f64) -> Analysis {
        let pcm: Vec<_> = (0..seconds * RATE)
            .flat_map(|i| {
                let v = signal(i as f64 / RATE as f64);
                ((v * 32767.) as i16).to_le_bytes()
            })
            .collect();
        let (frames, samples) = scan(pcm.as_slice()).unwrap();
        assert_eq!(samples, seconds * RATE);
        summarize(&frames, seconds as f64 * 1000.)
    }

    fn tone(t: f64, hz: f64) -> f64 {
        (std::f64::consts::TAU * t * hz).sin()
    }

    #[test]
    fn reads_cached_waveforms_and_returns_only_peaks() {
        let cached = br#"{
            "report": {"duration_ms": 15, "songs": []},
            "waveform": {"full": [0, 128, 255], "onsets_ms": [5]}
        }"#;
        let data: Analysis = serde_json::from_slice(cached).unwrap();
        assert_eq!(
            serde_json::to_value(data.waveform).unwrap(),
            serde_json::json!({"full": [0, 128, 255]})
        );
    }

    #[test]
    fn identifies_two_tempos_silence_and_section_change() {
        let data = synth(47, |t| {
            let (offset, period, volume) = if (0.65..24.65).contains(&t) {
                (0.65, 0.5, if t < 8.65 { 0.2 } else { 0.8 })
            } else if t >= 27.65 {
                (27.65, 0.4, 0.5)
            } else {
                return 0.;
            };
            if (t - offset) % period < 0.06 {
                volume * tone(t, 80.)
            } else {
                0.
            }
        });
        let songs = &data.report.songs;
        assert_eq!(songs.len(), 2);
        assert_eq!(songs[0].anchor_ms, 650.);
        assert_eq!(songs[0].tempo_nodes[0].bpm, 120.);
        assert_eq!(songs[0].markers[1].qbeat, 16.);
        assert_eq!(songs[1].tempo_nodes[0].bpm, 150.);
        assert_eq!(data.report.gaps[1].kind, "silence");
        assert!(data.report.gaps[1].end_ms - data.report.gaps[1].start_ms >= 3000.);
        assert_eq!(data.waveform.full.len(), 9400);
        assert!(merge(&Project::empty("Show"), data.report.songs, false).is_ok());
    }

    #[test]
    fn recovers_fractional_frame_period_and_phase_over_the_whole_song() {
        let mut frames = vec![Frame::default(); 18_000];
        let beat_frames = 6000. / 134.;
        for i in 0..400 {
            let at = (13. + i as f64 * beat_frames).floor() as usize;
            frames[at].onset = if i < 130 {
                0.12
            } else if i % 4 == 2 {
                1.
            } else {
                0.8
            };
        }
        let (period, _, phase_ms) = pulse(&frames, true);
        assert!((6000. / period - 134.).abs() < 0.02);
        let downbeat_ms = 130. + 2. * beat_frames * MS;
        assert!((phase_ms as f64 - downbeat_ms).abs() <= 10.);
    }

    #[test]
    fn repeated_changes_in_timbre_survive_equal_peak_levels() {
        let song = synth(65, |t| {
            let high = (16.0..32.0).contains(&t) || t >= 48.;
            if t % 0.5 < 0.08 {
                0.8 * tone(t, if high { 4000. } else { 80. })
            } else {
                0.
            }
        });
        assert_eq!(song.report.songs.len(), 1);
        let markers = &song.report.songs[0].markers;
        let positions: Vec<_> = markers.iter().map(|m| m.qbeat).collect();
        assert_eq!(positions, [0., 32., 64., 96.]);
        assert_eq!(markers[1].name, markers[3].name);
    }

    #[test]
    fn concert_dip_above_noise_floor_separates_songs_but_not_a_rest_on_grid() {
        let show = |period: f64| {
            synth(88, |t| {
                // Continuous room sound keeps the valley above the silence gate.
                let room = 0.011 * tone(t, 411.);
                let beat = if t < 42. {
                    t % 0.5
                } else if t >= 46. {
                    (t - 46.) % period
                } else {
                    return room;
                };
                room + if beat < 0.09 {
                    0.7 * tone(t, 80.)
                } else {
                    0.12 * tone(t, 220.)
                }
            })
        };
        let rest = show(0.5);
        assert_eq!(rest.report.songs.len(), 1);
        let changed = show(0.4);
        assert_eq!(changed.report.songs.len(), 2);
        assert!((42000.0..=46250.).contains(&changed.report.songs[1].start_ms));
        assert_eq!(changed.report.songs[1].tempo_nodes[0].bpm, 150.);
    }

    #[test]
    fn first_attack_after_silence_is_not_rounded_up_to_the_next_valley_step() {
        let data = synth(83, |t| {
            if (38.0..42.23).contains(&t) {
                return 0.;
            }
            let phase = if t < 38. { t % 0.5 } else { (t - 42.23) % 0.4 };
            if phase < 0.08 {
                tone(t, 80.) * 0.9
            } else {
                tone(t, 220.) * 0.08
            }
        });
        assert_eq!(data.report.songs.len(), 2);
        assert_eq!(data.report.songs[1].start_ms, 42230.);
    }

    #[test]
    fn sustained_bridge_without_drums_stays_in_the_song() {
        let data = synth(72, |t| {
            0.22 * tone(t, 220.)
                + if !(24.0..40.0).contains(&t) && t % 0.5 < 0.07 {
                    0.6 * tone(t, 70.)
                } else {
                    0.
                }
        });
        assert_eq!(data.report.songs.len(), 1);
        assert_eq!(data.report.songs[0].end_ms, 72000.);
    }

    #[test]
    fn continuous_music_needs_a_sustained_non_octave_change() {
        let medley = |period: f64| {
            synth(40, |t| {
                let cycle = if t < 20. { t % 0.4 } else { (t - 20.) % period };
                if cycle < 0.06 {
                    tone(t, 80.)
                } else {
                    0.
                }
            })
        };
        let half_time = medley(0.8);
        assert_eq!(half_time.report.songs.len(), 1);
        let change = medley(0.5);
        assert_eq!(change.report.songs.len(), 2);
        assert_eq!(change.report.songs[0].tempo_nodes[0].bpm, 150.);
        assert_eq!(change.report.songs[1].tempo_nodes[0].bpm, 120.);
    }

    #[test]
    #[ignore = "requires FFmpeg on PATH"]
    fn spectrum_and_lowpass_share_media_time() {
        let dir = std::env::temp_dir().join(format!("lf-spectrum-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("clip.wav");
        run_step(
            command("ffmpeg")
                .args([
                    "-y",
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    r"aevalsrc=if(lt(t\,1)\,sin(2*PI*2100*t)\,sin(2*PI*80*t)):s=48000:d=2",
                ])
                .arg(&path),
        )
        .unwrap();
        let job = AudioJob::default();
        let lp = job.lowpass(&path, 100, 2000., |_| {}).unwrap();
        assert_eq!(lp.len(), 400);
        assert!(lp[100] < 4 && lp[300] > 200);
        let energy = job.energy(&path, 150).unwrap();
        assert_eq!(energy.len(), 200);
        assert!(energy[50] < 5 && energy[150] > 200);
        let rise = energy.iter().position(|&x| x > 100).unwrap();
        assert!(rise.abs_diff(100) <= 2);
        for (low, high, fscale) in [(20, 250, "log"), (250, 4000, "lin"), (2000, 12000, "log")] {
            let opts = SpectrumOptions {
                low,
                high,
                fscale: fscale.into(),
                color: "magma".into(),
                media_duration_ms: 2000.,
                start_ms: 0,
                detail: SpectrumDetail::Fine,
            };
            let png = job.spectrogram(&path, &dir, &opts).unwrap();
            assert_eq!(&png[16..24], &[0, 0, 1, 144, 0, 0, 1, 128]);
            assert_eq!(png, job.spectrogram(&path, &dir, &opts).unwrap());
            if low == 20 {
                let offset = SpectrumOptions {
                    start_ms: 500,
                    ..opts
                };
                let tile = job.spectrogram(&path, &dir, &offset).unwrap();
                assert_eq!(u32::from_be_bytes(tile[16..20].try_into().unwrap()), 300);
                let pic = dir.join("bass.png");
                std::fs::write(&pic, png).unwrap();
                let columns = command("ffmpeg")
                    .args(["-v", "error", "-i"])
                    .arg(pic)
                    .args([
                        "-vf",
                        "scale=400:1:flags=area",
                        "-pix_fmt",
                        "gray",
                        "-f",
                        "rawvideo",
                        "pipe:1",
                    ])
                    .output()
                    .unwrap()
                    .stdout;
                assert_eq!(columns.len(), lp.len());
                let transition = columns[50..]
                    .iter()
                    .position(|&v| v > columns[100] + 20)
                    .unwrap()
                    + 50;
                let kick = lp.iter().position(|&v| v > 100).unwrap();
                assert!(
                    transition.abs_diff(kick) <= 5,
                    "spectrum {transition}, wave {kick}"
                );
                let cropped = dir.join("offset.png");
                std::fs::write(&cropped, tile).unwrap();
                let columns = command("ffmpeg")
                    .args(["-v", "error", "-i"])
                    .arg(cropped)
                    .args([
                        "-vf",
                        "scale=300:1:flags=area",
                        "-pix_fmt",
                        "gray",
                        "-f",
                        "rawvideo",
                        "pipe:1",
                    ])
                    .output()
                    .unwrap()
                    .stdout;
                let transition = columns[30..]
                    .iter()
                    .position(|&v| v > columns[40] + 20)
                    .unwrap()
                    + 30;
                assert!(
                    (100 + transition).abs_diff(kick) <= 5,
                    "sought spectrum {transition}, wave {kick}"
                );
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn linear_peaks_do_not_lift_the_noise_floor() {
        assert_eq!(
            peaks(&[Frame {
                peak: 1.,
                halves: [1., 0.01],
                ..Default::default()
            }]),
            vec![255, 3]
        );
        assert_eq!(spectrum_size(66000 * 48, 240), (12000, 66000 * 48));
    }

    #[test]
    fn separates_low_mid_and_high_energy() {
        let pcm: Vec<_> = (0..3 * RATE)
            .flat_map(|i| {
                let v = tone(i as f64 / RATE as f64, [75., 800., 5800.][i / RATE]);
                ((v * 32767.) as i16).to_le_bytes()
            })
            .collect();
        let (frames, _) = scan(pcm.as_slice()).unwrap();
        for (band, i) in [50, 150, 250].into_iter().enumerate() {
            for other in 0..3 {
                if other != band {
                    assert!(frames[i].energy[band] > frames[i].energy[other]);
                }
            }
        }
    }

    #[test]
    fn no_pulse_does_not_create_a_default_tempo() {
        let silent = synth(6, |_| 0.);
        assert!(silent.report.songs.is_empty());
        assert_eq!(silent.report.gaps[0].kind, "silence");
        let sustained = synth(10, |t| tone(t, 440.));
        assert!(sustained.report.songs.is_empty());
        assert_eq!(sustained.report.gaps[0].kind, "speech");
    }

    #[test]
    fn local_sections_keep_precise_timing_and_group_adjacent_refrains() {
        let base: Report = serde_json::from_value(serde_json::json!({
          "duration_ms": 42000, "songs":[
            {"id":"s","name":"演出","start_ms":12000,"end_ms":42000,"anchor_ms":12400,
              "tempo_nodes":[{"qbeat":0,"bpm":134.02}]}
          ]
        }))
        .unwrap();
        let parts = serde_json::from_value(serde_json::json!([[
          {"start":0,"end":2,"label":"intro"},
          {"start":2,"end":14,"label":"chorus"},
          {"start":14,"end":25,"label":"chorus"},
          {"start":25,"end":29,"label":"solo"},
          {"start":29,"end":30,"label":"verse"}
        ]]))
        .unwrap();
        let r = apply_sections(base, parts).unwrap();
        let s = &r.songs[0];
        assert_eq!(s.anchor_ms, 12400.);
        assert_eq!(s.tempo_nodes[0].bpm, 134.02);
        assert_eq!(
            s.markers
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>(),
            ["前奏", "副歌", "独奏"]
        );
        assert!((s.marker_spans().nth(1).unwrap().start_ms - 14000.).abs() < 0.01);
        assert!(apply_sections(r, vec![]).is_err());
    }

    #[test]
    fn all_in_one_maps_seconds_to_each_song_and_preserves_pickups() {
        let base:Report = serde_json::from_value(serde_json::json!({
            "duration_ms":30000,
            "songs":[
                {"id":"a","name":"A","start_ms":0,"end_ms":12000,"anchor_ms":0,"tempo_nodes":[{"qbeat":0,"bpm":90}]},
                {"id":"b","name":"B","start_ms":15000,"end_ms":30000,"anchor_ms":15000,"tempo_nodes":[{"qbeat":0,"bpm":95}]}
            ]
        })).unwrap();
        let model = serde_json::from_value(serde_json::json!({
            "path":"example.wav","bpm":110,
            "beats":[0.5,1,1.5,2,15,15.4,15.8,16.2],"downbeats":[1,15.4],
            "beat_positions":[4,1,2,3,4,1,2,3],
            "segments":[
                {"start":0,"end":0.5,"label":"start"},
                {"start":0.5,"end":10,"label":"intro"},
                {"start":10,"end":14,"label":"chorus"},
                {"start":14,"end":29,"label":"verse"},
                {"start":29,"end":30,"label":"end"}
            ]
        }))
        .unwrap();
        let r = apply_model(base, model).unwrap();
        assert_eq!(r.songs[0].tempo_nodes[0].bpm, 120.);
        assert_eq!(r.songs[0].markers[0].qbeat, -1.);
        assert_eq!(r.songs[0].markers[1].name, "副歌");
        assert_eq!(r.songs[1].tempo_nodes[0].bpm, 150.);
        assert_eq!(r.songs[1].anchor_ms, 15400.);
        assert_eq!(r.songs[1].markers.len(), 1);
        assert_eq!(r.songs[1].marker_spans().next().unwrap().start_ms, 15000.);
    }

    #[test]
    fn model_workspace_reads_output_and_removes_temporary_data_on_success_or_failure() {
        let mut workspace = std::path::PathBuf::new();
        let report = model_workspace(|dir| {
            workspace = dir.to_owned();
            std::fs::create_dir(dir.join("struct")).unwrap();
            std::fs::write(
                dir.join("struct/track.json"),
                r#"{"bpm":100,"beats":[0.4,1.0],"downbeats":[1.0],"segments":[]}"#,
            )
            .unwrap();
            read_report(&dir.join("struct/track.json"), synth(3, |_| 0.).report)
        })
        .unwrap();
        assert_eq!(report.songs[0].anchor_ms, 1000.);
        assert!(!workspace.exists());
        let failed = model_workspace::<()>(|dir| {
            workspace = dir.to_owned();
            Err("command failed".into())
        });
        assert_eq!(failed.err().unwrap(), "command failed");
        assert!(!workspace.exists());
    }

    #[test]
    fn single_all_in_one_uses_file_tempo_and_beat_positions() {
        let base = synth(10, |_| 0.).report;
        let model = serde_json::from_value(serde_json::json!({
            "path":"example.wav", "bpm":100, "beats":[0.4,1,1.6,2.2],
            "beat_positions":[4,1,2,3],
            "segments":[{"start":1,"end":9,"label":"bridge"}]
        }))
        .unwrap();
        let r = apply_model(base, model).unwrap();
        assert_eq!(r.songs[0].anchor_ms, 1000.);
        assert_eq!(r.songs[0].tempo_nodes[0].bpm, 100.);
        assert_eq!(r.songs[0].markers[0].qbeat, 0.);
        assert!(r.gaps.is_empty());
    }

    #[test]
    fn merging_keeps_referenced_songs_even_with_replacement_enabled() {
        let mut p: Project =
            serde_json::from_str(include_str!("../../../examples/demo_multisong.luma")).unwrap();
        let mut replacement = p.songs[0].clone();
        replacement.id = "new".into();
        assert!(merge(&p, vec![replacement.clone()], true).is_err());
        p.tracks.clear();
        assert!(merge(&p, vec![replacement.clone()], false).is_err());
        let songs = merge(&p, vec![replacement], true).unwrap();
        assert_eq!(songs[0].id, "new");
        assert_eq!(songs[1].id, p.songs[1].id);
    }
}
