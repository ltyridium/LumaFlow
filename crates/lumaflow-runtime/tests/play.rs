use std::{thread,time::Duration,net::UdpSocket};
use lumaflow_runtime::{Runtime,Command::*};
use lumaflow_core::{model::{Project,Rgb},eval::{GroupOverride,LiveState}};

fn runtime()->Runtime{
    Runtime::new(serde_json::from_str::<Project>(include_str!("../../../examples/demo_multisong.luma")).unwrap())
}

fn work_area(start: f64, end: f64) -> lumaflow_runtime::Command {
    WorkArea {
        area: lumaflow_runtime::WorkArea {
            in_ms: Some(start),
            out_ms: Some(end),
            enabled: true,
        },
    }
}

#[test]
fn monotonic_loop_stays_in_range_and_stop_resets_the_playhead() {
    let rt = Runtime::new(Project::empty("loop"));
    assert!(rt.command(work_area(100., 100.)).is_err());
    rt.command(work_area(800., 840.)).unwrap();
    rt.command(Play).unwrap();
    thread::sleep(Duration::from_millis(95));
    rt.command(Pause).unwrap();
    let held = rt.snapshot();
    assert!((800.0..840.0).contains(&held.position));
    assert!(held.media_seek_ms.is_none());
    rt.command(Stop { off: false }).unwrap();
    assert_eq!(rt.snapshot().position, 0.);
    assert!(rt.snapshot().work_area.enabled);
    rt.replace(Project::empty("other"), true).unwrap();
    assert!(rt.snapshot().work_area.in_ms.is_none());
}

#[test]
fn legacy_preview_gets_the_exact_time_even_if_the_frame_clock_rounds_down() {
    use lumaflow_core::{legacy::LegacyFrame, model::Track};
    let mut p = Project::empty("sample");
    p.tracks.push(Track {
        id: "legacy".into(),
        name: "CSV".into(),
        muted: false,
        legacy: Some(vec![LegacyFrame {
            time_ms: 4291128.346419036,
            channels: [[3, 15, 15, 15]; 10],
        }].into()),
        clips: vec![],
    });
    let rt = Runtime::new(p);
    rt.command(Offset { ms: 244. }).unwrap();
    rt.command(Media { ms: 4290884.375, running: false }).unwrap();
    let snap = rt.snapshot();
    assert_eq!(snap.sample_ms, 4291128.375);
    assert_eq!(snap.frame.time_ms, 4291128);
    assert_eq!(snap.frame.fixtures["left"], Rgb::new(255, 255, 255));
    rt.command(Offset { ms: -244. }).unwrap();
    rt.command(Media { ms: 100., running: false }).unwrap();
    assert_eq!(rt.snapshot().sample_ms, 0.);
}

#[test]
fn media_loop_waits_for_the_player_and_does_not_move_the_out_point_with_offset() {
    let rt = runtime();
    rt.command(work_area(64_000., 66_000.)).unwrap();
    rt.command(Offset { ms: 500. }).unwrap();
    rt.command(Media { ms: 65_700., running: true }).unwrap();
    assert_eq!(rt.snapshot().media_seek_ms, None);
    rt.command(Media { ms: 66_000., running: true }).unwrap();
    assert_eq!(rt.snapshot().media_seek_ms, Some(64_000.));
    rt.command(Blackout { on: true }).unwrap();
    let held = rt.snapshot();
    assert!(held.frame.fixtures.values().all(|c| *c == Rgb::BLACK));
    assert_eq!(held.media_seek_ms, Some(64_000.));
    rt.command(Media { ms: 64_000., running: false }).unwrap();
    assert_eq!(rt.snapshot().media_seek_ms, None);
    assert_eq!(rt.snapshot().frame.time_ms, 64_500);
    rt.command(Media { ms: 66_000., running: true }).unwrap();
    rt.command(Stop { off: false }).unwrap();
    assert_eq!(rt.snapshot().media_seek_ms, None);
    assert_eq!(rt.snapshot().position, 0.);
    assert!(rt.snapshot().blackout);
}

#[test]
fn transport_and_live(){
    let rt=runtime();
    rt.command(Media{ms:63980.,running:false}).unwrap();
    rt.command(Offset{ms:20.}).unwrap();
    let auto=rt.snapshot().frame;
    assert_eq!(auto.time_ms,64000);
    let live=LiveState{group_overrides:vec![GroupOverride{target:"all".into(),color:Rgb::new(255,0,0),dimmer:1.,alpha:1.}],..Default::default()};
    rt.command(Live{state:live}).unwrap();
    assert_eq!(rt.snapshot().frame.fixtures["right"].r,255);
    rt.command(ReleaseOverrides).unwrap();
    assert_eq!(rt.snapshot().frame,auto);
    rt.command(Play).unwrap();
    rt.command(Blackout{on:true}).unwrap();
    assert!(rt.snapshot().playing);
    assert!(rt.snapshot().frame.fixtures.values().all(|c|*c==Rgb::BLACK));
    assert!(rt.replace(Project::empty("other"),true).is_err());
    rt.command(Blackout{on:false}).unwrap();
    rt.command(Pause).unwrap();
    let held=rt.snapshot().position;
    thread::sleep(Duration::from_millis(30));
    assert_eq!(rt.snapshot().position,held);
    rt.command(Stop{off:false}).unwrap();
    assert_eq!(rt.snapshot().position,0.);
}

#[cfg(all(feature = "console", target_os = "linux"))]
#[test]
fn console_serial_writes_the_preview_frame_to_a_linux_pty() {
    use serialport::{SerialPort, TTYPort};
    use std::io::Read;

    let (mut receiver, device) = TTYPort::pair().unwrap();
    receiver.set_timeout(Duration::from_secs(2)).unwrap();
    let command = serde_json::from_value(serde_json::json!({
        "op": "serial", "port": device.name().unwrap(), "baud": 115200
    }))
    .unwrap();
    drop(device); // Let the runtime open the slave by name, just like a USB port.

    let rt = runtime();
    rt.command(Seek { ms: 64_000. }).unwrap();
    let expected = rt.snapshot().wire.unwrap().bytes;
    rt.command(command).unwrap();
    let mut packet = [0; 134];
    receiver.read_exact(&mut packet).unwrap();
    assert_eq!(packet.as_slice(), expected);
    rt.command(Disconnect).unwrap();
    assert!(!rt.snapshot().connected);
}

#[test]
fn paused_udp_keeps_sending_until_explicit_off(){
    let rt=runtime();
    let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
    rx.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    rt.command(Seek{ms:64000.}).unwrap();
    rt.udp(&rx.local_addr().unwrap().to_string()).unwrap();
    assert!(rt.replace(Project::empty("other"), true).is_err());
    assert!(rt.snapshot().connected);
    assert_eq!(rt.snapshot().position, 64000.);
    let mut packet=[0;134];
    for _ in 0..3{
        assert_eq!(rx.recv(&mut packet).unwrap(),134);
        assert_ne!(packet[4],0);
    }
    rt.command(Stop{off:true}).unwrap();
    for _ in 3..rt.snapshot().sent {rx.recv(&mut packet).unwrap();}
    assert!(packet[4..132].iter().all(|&v|v==0));
    assert!(!rt.snapshot().connected);
    rt.replace(Project::empty("other"), true).unwrap();
}
