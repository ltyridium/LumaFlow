//! Offline playback diagnostic. Arguments: project.luma reference.csv [start_ms] [--verify-all]
//! Uses Studio's Cargo profile and an in-memory writer. No device is opened.
use lumaflow_core::{
    eval::{evaluate, LiveState},
    legacy::import_csv,
    model::Project,
    music::clip_media_range,
    output::{Output, OutputTarget},
};
use lumaflow_runtime::{Command, Runtime};
use std::{
    fs::File,
    io::{self, Write},
    sync::mpsc,
    time::{Duration, Instant},
};

struct Probe(mpsc::Sender<Instant>);
impl Write for Probe {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let _ = self.0.send(Instant::now());
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn stats(name: &str, times: &mut [f64]) {
    times.sort_by(f64::total_cmp);
    println!(
        "  {name}: median {:.4}, p95 {:.4}, max {:.4} ms",
        times[times.len() / 2],
        times[times.len() * 95 / 100],
        times.last().unwrap()
    );
}

fn elapsed(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

fn run(label: &str, p: Project, start: f64) -> Vec<Vec<u8>> {
    const N: usize = 1200;
    let out = Output {
        target: OutputTarget::TlvD8,
        source: None,
    };
    assert!(out.issues(&p).is_empty());
    let live = LiveState::default();
    let mut ranges = Vec::new();
    let mut eval = Vec::new();
    let mut encode = Vec::new();
    let mut packets = Vec::new();
    let mut changes = 0;
    let mut peak = 0;
    let clips: Vec<_> = p
        .tracks
        .iter()
        .filter(|t| !t.muted)
        .flat_map(|t| &t.clips)
        .collect();
    println!("{label}: {} enabled clips", clips.len());
    for i in 0..N {
        let ms = start + i as f64 * 50.;
        let t = Instant::now();
        let active = clips
            .iter()
            .filter(|c| {
                let (a, b) = clip_media_range(&p, c).unwrap();
                a <= ms && ms < b
            })
            .count();
        ranges.push(elapsed(t));
        peak = peak.max(active);
        let t = Instant::now();
        let frame = evaluate(&p, ms, &live).unwrap();
        eval.push(elapsed(t));
        let t = Instant::now();
        let bytes = out.encode(&p, &frame, 0, 0).unwrap().bytes;
        encode.push(elapsed(t));
        if packets.last().is_some_and(|b| b != &bytes) {
            changes += 1;
        }
        packets.push(bytes);
    }
    println!(
        "  peak active {peak}, changed D8 packets {changes}/{} over 60 s",
        N - 1
    );
    stats("range scan only", &mut ranges);
    stats("full evaluate (includes scan)", &mut eval);
    stats("encode", &mut encode);

    let rt = Runtime::new(p);
    rt.command(Command::Output { output: out }).unwrap();
    let mut ticks = Vec::new();
    for (i, expected) in packets.iter().enumerate() {
        let t = Instant::now();
        rt.command(Command::Seek {
            ms: start + i as f64 * 50.,
        })
        .unwrap();
        ticks.push(elapsed(t));
        assert_eq!(&rt.snapshot().wire.unwrap().bytes, expected);
    }
    stats("runtime seek + evaluate + encode", &mut ticks);
    rt.command(Command::Seek { ms: start }).unwrap();
    let (tx, rx) = mpsc::channel();
    rt.connect(Probe(tx)).unwrap();
    rx.recv().unwrap(); // initial connect
    rt.command(Command::Play).unwrap();
    let first = rx.recv().unwrap();
    let base = rt.snapshot().sample_ms;
    let mut prev = first;
    let mut gaps = Vec::new();
    let mut lag = Vec::new();
    for _ in 0..80 {
        let now = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let snap = rt.snapshot();
        let wall = now.duration_since(first).as_secs_f64() * 1000.;
        gaps.push(now.duration_since(prev).as_secs_f64() * 1000.);
        lag.push(wall - (snap.sample_ms - base));
        prev = now;
    }
    rt.command(Command::Disconnect).unwrap();
    rt.command(Command::Pause).unwrap();
    println!(
        "  measured {:.2} Hz, media advance / wall {:.6}",
        80. / prev.duration_since(first).as_secs_f64(),
        1. - lag.last().unwrap() / (prev.duration_since(first).as_secs_f64() * 1000.)
    );
    stats("TX interval", &mut gaps);
    stats("relative clock lag at write", &mut lag);
    packets
}

fn main() {
    let mut args = std::env::args().skip(1);
    let p: Project =
        serde_json::from_reader(File::open(args.next().expect(".luma")).unwrap()).unwrap();
    let csv = args.next().expect("Legacy CSV");
    let start = args.next().map(|n| n.parse().unwrap()).unwrap_or(0.);
    let mut legacy = p.clone();
    legacy.tracks.iter_mut().for_each(|t| t.muted = true);
    let id = import_csv(&mut legacy, File::open(csv).unwrap(), "CSV").unwrap();
    if args.next().as_deref() == Some("--verify-all") {
        let frames = legacy
            .tracks
            .iter()
            .find(|t| t.id == id)
            .unwrap()
            .legacy
            .as_ref()
            .unwrap();
        let live = LiveState::default();
        let out = Output {
            target: OutputTarget::TlvD8,
            source: None,
        };
        let mut mismatches = 0;
        for entry in frames.iter() {
            let packet = |show| {
                let frame = evaluate(show, entry.time_ms, &live).unwrap();
                out.encode(show, &frame, 0, 0).unwrap().bytes
            };
            if packet(&p) != packet(&legacy) {
                mismatches += 1;
            }
        }
        println!(
            "full CSV: {mismatches} mismatches in {} timestamps",
            frames.len()
        );
        assert_eq!(mismatches, 0);
    }
    let multi = run("multitrack", p, start);
    let csv = run("Legacy only", legacy, start);
    println!(
        "identical D8 packets: {}/{}",
        multi.iter().zip(&csv).filter(|(a, b)| a == b).count(),
        multi.len()
    );
}
