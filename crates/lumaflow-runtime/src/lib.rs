#[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
pub mod analysis;
#[cfg(feature = "console")]
pub mod api;
#[cfg(feature = "console")]
mod frb_generated;
use lumaflow_core::{
    color::{Calibration, Lut},
    eval::{evaluate, Frame, LiveState},
    model::{Project, Rgb},
    output::{Output, OutputTarget, Wire},
    validate::validate_project,
};
use serde::{Deserialize, Serialize};
use std::{
    io::{self, Write},
    net::UdpSocket,
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Command {
    Play,
    Pause,
    Seek {
        ms: f64,
    },
    Stop {
        off: bool,
    },
    Blackout {
        on: bool,
    },
    ReleaseOverrides,
    Live {
        state: LiveState,
    },
    Offset {
        ms: f64,
    },
    WorkArea {
        area: WorkArea,
    },
    Media {
        ms: f64,
        running: bool,
    },
    Output {
        output: Output,
    },
    Calibration {
        profile: Option<Calibration>,
    },
    Disconnect,
    Off,
    #[cfg(all(
        feature = "console",
        any(target_os = "windows", target_os = "macos", target_os = "linux")
    ))]
    Serial {
        port: String,
        baud: u32,
    },
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct WorkArea {
    pub in_ms: Option<f64>,
    pub out_ms: Option<f64>,
    pub enabled: bool,
}

impl WorkArea {
    fn range(self) -> Option<std::ops::Range<f64>> {
        if !self.enabled {
            return None;
        }
        self.in_ms.zip(self.out_ms).map(|(start, end)| start..end)
    }
}

#[derive(Clone, Serialize)]
pub struct Snapshot {
    pub song_id: Option<String>,
    pub bpm: Option<f64>,
    pub position: f64,
    /// Exact evaluation time for timeline lookups. Frame::time_ms is rounded.
    pub sample_ms: f64,
    pub playing: bool,
    pub work_area: WorkArea,
    pub media_seek_ms: Option<f64>,
    pub frame: Frame,
    pub blackout: bool,
    pub connected: bool,
    pub sent: u64,
    pub fps: f64,
    pub error: Option<String>,
    pub issues: Vec<String>,
    pub wire: Option<Wire>,
}

pub struct PlaybackSession {
    pub project: Arc<Project>,
    pub live: LiveState,
    position: f64,
    anchor: Instant,
    playing: bool,
    media_clock: bool,
    offset: f64,
    output: Output,
    lut: Option<Lut>,
    sink: Option<Box<dyn Write + Send>>,
    session: u16,
    seq: u16,
    rate_start: Instant,
    baseline: u64,
    snapshot: Snapshot,
}

impl PlaybackSession {
    pub fn new(project: Project) -> Self {
        let now = Instant::now();
        let output = Output::default();
        let issues = output.issues(&project);
        let snapshot = Snapshot {
            song_id: None,
            bpm: None,
            position: 0.,
            sample_ms: 0.,
            playing: false,
            work_area: WorkArea::default(),
            media_seek_ms: None,
            frame: Frame {
                time_ms: 0,
                fixtures: Default::default(),
                legacy_functions: Default::default(),
                legacy_blink_dark: Default::default(),
            },
            blackout: false,
            connected: false,
            sent: 0,
            fps: 0.,
            error: None,
            issues,
            wire: None,
        };
        let mut s = Self {
            project: Arc::new(project),
            live: LiveState::default(),
            position: 0.,
            anchor: now,
            playing: false,
            media_clock: false,
            offset: 0.,
            output,
            lut: None,
            sink: None,
            session: 0,
            seq: 0,
            rate_start: now,
            baseline: 0,
            snapshot,
        };
        s.check();
        s.tick(false);
        s
    }
    fn position(&self) -> f64 {
        self.position
            + if self.playing && self.snapshot.media_seek_ms.is_none() {
                self.anchor.elapsed().as_secs_f64() * 1000.
            } else {
                0.
            }
    }
    fn locate(&mut self, ms: f64, running: bool) {
        self.snapshot.media_seek_ms = None;
        self.position = ms.max(0.);
        self.anchor = Instant::now();
        self.playing = running;
    }
    fn playback_position(&mut self) -> f64 {
        let pos = self.position();
        let Some(range) = self.snapshot.work_area.range() else {
            return pos;
        };
        if !self.playing || range.contains(&pos) {
            return pos;
        }
        if self.media_clock {
            // Hold the last in-range light state until the player reports the seek.
            let last = pos.clamp(range.start, (range.end - 0.001).max(range.start));
            self.locate(last, true);
            self.snapshot.media_seek_ms = Some(range.start);
            return last;
        }
        let wrapped = range.start + (pos - range.start).max(0.) % (range.end - range.start);
        self.locate(wrapped, true);
        wrapped
    }
    fn disconnect(&mut self) {
        self.sink = None;
        self.snapshot.connected = false;
        self.snapshot.fps = 0.;
    }
    fn check(&mut self) {
        self.snapshot.issues = self.output.issues(&self.project);
        self.snapshot.issues.extend(
            validate_project(&self.project)
                .into_iter()
                .map(|i| i.message),
        );
        if !self.snapshot.issues.is_empty() {
            self.disconnect()
        }
    }
    fn connect(&mut self, sink: Box<dyn Write + Send>) -> Result<(), String> {
        self.check();
        if !self.snapshot.issues.is_empty() {
            return Err(self.snapshot.issues.join(" / "));
        }
        self.sink = Some(sink);
        self.session = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .subsec_nanos() as u16;
        self.seq = 0;
        self.snapshot.sent = 0;
        self.snapshot.error = None;
        self.snapshot.connected = true;
        self.rate_start = Instant::now();
        self.baseline = 0;
        self.tick(false);
        self.snapshot.error.clone().map_or(Ok(()), Err)
    }
    fn apply(&mut self, c: Command) -> Result<(), String> {
        use Command::*;
        match c {
            Play => {
                self.media_clock = false;
                let mut pos = self.position();
                if let Some(range) = self.snapshot.work_area.range() {
                    if !range.contains(&pos) {
                        pos = range.start;
                    }
                }
                self.locate(pos, true);
            }
            Pause => {
                let pos = self.playback_position();
                self.locate(pos, false);
            }
            Seek { ms } => self.locate(ms, self.playing),
            Media { ms, running } => {
                self.media_clock = true;
                self.locate(ms, running);
            }
            WorkArea { area } => {
                if area.in_ms.is_some_and(|v| v < 0.)
                    || area.out_ms.is_some_and(|v| v <= area.in_ms.unwrap_or(0.))
                    || (area.enabled && area.range().is_none())
                {
                    return Err("请设置有效的入点和出点，出点应晚于入点".into());
                }
                if let Some(duration) = self.project.media.as_ref().and_then(|m| m.duration_ms) {
                    if area.in_ms.is_some_and(|ms| ms >= duration)
                        || area.out_ms.is_some_and(|ms| ms > duration)
                    {
                        return Err("工作区超出了媒体时长".into());
                    }
                }
                self.locate(self.position(), self.playing);
                self.snapshot.work_area = area;
            }
            Offset { ms } => self.offset = ms,
            Stop { off } => {
                self.locate(0., false);
                if off {
                    self.tick(true);
                    self.disconnect();
                    return self.output_result();
                }
                self.disconnect();
                self.tick(false);
                return Ok(());
            }
            Off => {
                self.tick(true);
                self.disconnect();
                return self.output_result();
            }
            Blackout { on } => self.live.blackout = on,
            ReleaseOverrides => {
                self.live.clip_overrides.clear();
                self.live.group_overrides.clear();
            }
            Live { state } => self.live = state,
            Output { output } => {
                self.disconnect();
                self.output = output;
                self.lut = None;
                self.check();
            }
            Calibration { profile } => {
                self.lut = profile
                    .filter(|p| p != &Default::default())
                    .map(|p| p.lut())
                    .transpose()
                    .map_err(|e| e.to_string())?;
            }
            Disconnect => self.disconnect(),
            #[cfg(all(
                feature = "console",
                any(target_os = "windows", target_os = "macos", target_os = "linux")
            ))]
            Serial { port, baud } => {
                let device = serialport::new(port, baud)
                    .timeout(Duration::from_millis(50))
                    .open()
                    .map_err(|e| e.to_string())?;
                return self.connect(Box::new(device));
            }
        }
        self.tick(false);
        Ok(())
    }
    fn output_result(&self) -> Result<(), String> {
        self.snapshot.error.clone().map_or(Ok(()), Err)
    }
    fn tick(&mut self, off: bool) {
        let pos = self.playback_position();
        let ms = (pos + self.offset).max(0.);
        let snap = &mut self.snapshot;
        let song = self
            .project
            .songs
            .iter()
            .find(|song| song.start_ms <= pos && pos < song.end_ms);
        snap.song_id = song.map(|s| s.id.clone());
        snap.bpm = song.and_then(|s| {
            let q = s.media_ms_to_qbeat(pos);
            s.tempo_nodes
                .iter()
                .rev()
                .find(|n| n.qbeat <= q)
                .or_else(|| s.tempo_nodes.first())
                .map(|n| n.bpm)
        });
        snap.position = pos;
        snap.sample_ms = ms;
        snap.playing = self.playing;
        snap.blackout = self.live.blackout;
        snap.frame = if off || self.live.blackout {
            Frame {
                time_ms: ms.round() as u64,
                legacy_functions: Default::default(),
                legacy_blink_dark: Default::default(),
                fixtures: self
                    .project
                    .fixtures
                    .iter()
                    .map(|f| (f.id.clone(), Rgb::BLACK))
                    .collect(),
            }
        } else {
            match evaluate(&self.project, ms, &self.live) {
                Ok(f) => f,
                Err(e) => {
                    snap.error = Some(e.to_string());
                    self.disconnect();
                    return;
                }
            }
        };
        if !snap.issues.is_empty() {
            snap.wire = None;
            if off {
                snap.error = Some("输出配置无效，熄灯帧未送达".into())
            }
            return;
        }
        let mut mapped;
        let frame = if let Some(lut) = &self.lut {
            mapped = snap.frame.clone();
            lut.apply(&mut mapped);
            &mapped
        } else {
            &snap.frame
        };
        let Ok(wire) = self
            .output
            .encode(&self.project, frame, self.session, self.seq)
        else {
            return;
        };
        snap.wire = Some(wire);
        let Some(sink) = &mut self.sink else {
            if off {
                snap.error = Some("输出未连接，熄灯帧未送达".into())
            }
            return;
        };
        if let Err(e) = sink.write_all(&snap.wire.as_ref().unwrap().bytes) {
            snap.error = Some(format!("输出中断，灯态可能未送达: {e}"));
            self.disconnect();
            return;
        }
        self.seq = self.seq.wrapping_add(1);
        snap.sent += 1;
        let elapsed = self.rate_start.elapsed().as_secs_f64();
        if elapsed >= 1. {
            snap.fps = (snap.sent - self.baseline) as f64 / elapsed;
            self.baseline = snap.sent;
            self.rate_start = Instant::now();
        }
    }
}

struct Datagram(UdpSocket);
impl Write for Datagram {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.send(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub struct Runtime {
    state: Arc<Mutex<PlaybackSession>>,
    wake: Sender<()>,
}

// Commands render synchronously and wake the worker to reschedule. Sleep outside
// the session lock. On Windows a 50 ms channel timeout can take ~62 ms, so use
// the interruptible wait for the long part and sleep only the final timer tick.
fn wait_for_frame(rx: &Receiver<()>, deadline: Option<Instant>) -> Option<bool> {
    let Some(deadline) = deadline else {
        return rx.recv().ok().map(|()| false);
    };
    let delay = deadline.saturating_duration_since(Instant::now());
    #[cfg(windows)]
    let delay = delay.saturating_sub(Duration::from_millis(16));
    match rx.recv_timeout(delay) {
        Ok(()) => return Some(false),
        Err(RecvTimeoutError::Disconnected) => return None,
        Err(RecvTimeoutError::Timeout) => {}
    }
    #[cfg(windows)]
    {
        let tail = deadline.saturating_duration_since(Instant::now());
        if !tail.is_zero() {
            thread::sleep(tail);
        }
    }
    match rx.try_recv() {
        Ok(()) => Some(false),
        Err(TryRecvError::Disconnected) => None,
        Err(TryRecvError::Empty) => Some(true),
    }
}

// Keep the nominal cadence despite small wake-up delays. After a stall render
// current media time once and start a fresh interval, never replay stale ticks.
fn next_frame(deadline: Option<Instant>, started: Instant, period: Duration) -> Instant {
    let anchor = deadline
        .filter(|due| started.saturating_duration_since(*due) < period / 2)
        .unwrap_or(started);
    anchor + period
}

impl Runtime {
    pub fn new(project: Project) -> Self {
        let state = Arc::new(Mutex::new(PlaybackSession::new(project)));
        let worker = state.clone();
        let (wake, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut deadline = None;
            while let Some(tick) = wait_for_frame(&rx, deadline) {
                let mut s = worker.lock().unwrap();
                let now = Instant::now();
                if tick && (s.playing || s.sink.is_some()) {
                    s.tick(false)
                }
                let hz = match s.output.target {
                    OutputTarget::BleState if s.sink.is_some() => 5.,
                    OutputTarget::Rf433 | OutputTarget::TlvD8 if s.sink.is_some() => 20.,
                    _ => 60.,
                };
                deadline = if s.playing || s.sink.is_some() {
                    let period = Duration::from_secs_f64(1. / hz);
                    let due = next_frame(if tick { deadline } else { None }, now, period);
                    let finished = Instant::now();
                    Some(if due <= finished {
                        finished + period
                    } else {
                        due
                    })
                } else {
                    None
                };
            }
        });
        Self { state, wake }
    }
    pub fn project(&self) -> Arc<Project> {
        self.state.lock().unwrap().project.clone()
    }
    pub fn snapshot(&self) -> Snapshot {
        self.state.lock().unwrap().snapshot.clone()
    }
    pub fn calibrated_snapshot(&self, target: OutputTarget) -> Snapshot {
        let s = self.state.lock().unwrap();
        let mut snap = s.snapshot.clone();
        if s.output.target == target {
            if let Some(lut) = &s.lut {
                lut.apply(&mut snap.frame);
            }
        }
        snap
    }
    pub fn replace(&self, p: Project, reset: bool) -> Result<(), String> {
        let mut s = self.state.lock().unwrap();
        if reset {
            if s.playing {
                return Err("播放中禁止替换工程".into());
            }
            if s.sink.is_some() {
                return Err("请先断开输出再切换工程".into());
            }
            *s = PlaybackSession::new(p);
        } else {
            lumaflow_core::validate::check_locked(&s.project, &p, true)?;
            if s.project.media.as_ref().map(|m| &m.path) != p.media.as_ref().map(|m| &m.path) {
                s.snapshot.work_area = WorkArea::default();
                s.snapshot.media_seek_ms = None;
            }
            s.project = Arc::new(p);
            s.check();
            s.tick(false);
        }
        Ok(())
    }
    pub fn command(&self, c: Command) -> Result<(), String> {
        if let Command::Media { ms, running: true } = c {
            let mut state = self.state.lock().unwrap();
            let area = state.snapshot.work_area;
            if state.playing && area.range().is_none_or(|r| r.contains(&ms)) {
                state.media_clock = true;
                state.locate(ms, true);
                return Ok(());
            }
        }
        let r = self.state.lock().unwrap().apply(c);
        let _ = self.wake.send(());
        r
    }
    pub fn connect(&self, sink: impl Write + Send + 'static) -> Result<(), String> {
        self.state.lock().unwrap().connect(Box::new(sink))?;
        let _ = self.wake.send(());
        Ok(())
    }
    pub fn udp(&self, address: &str) -> Result<(), String> {
        let socket = UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?;
        socket.connect(address).map_err(|e| e.to_string())?;
        socket
            .set_write_timeout(Some(Duration::from_millis(50)))
            .map_err(|e| e.to_string())?;
        self.connect(Datagram(socket))
    }
}

#[cfg(test)]
mod cadence_tests {
    use super::*;

    #[test]
    fn keeps_the_due_time_after_small_delays_and_restarts_after_stalls() {
        let start = Instant::now();
        let frame = Duration::from_millis(50);
        let mut due = next_frame(None, start, frame);
        for n in 1..=20 {
            assert_eq!(due, start + frame * n);
            due = next_frame(Some(due), due + Duration::from_millis(12), frame);
        }
        let late = due + Duration::from_millis(137);
        assert_eq!(next_frame(Some(due), late, frame), late + frame);
    }

    #[test]
    fn commands_cancel_scheduled_ticks_and_idle_worker_exits_on_drop() {
        let (tx, rx) = mpsc::channel();
        tx.send(()).unwrap();
        assert_eq!(wait_for_frame(&rx, None), Some(false));
        tx.send(()).unwrap();
        assert_eq!(wait_for_frame(&rx, Some(Instant::now())), Some(false));
        assert_eq!(wait_for_frame(&rx, Some(Instant::now())), Some(true));
        drop(tx);
        assert_eq!(wait_for_frame(&rx, None), None);
    }
}
