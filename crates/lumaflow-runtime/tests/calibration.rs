use lumaflow_core::{
    color::Calibration,
    eval::{quantize_rgb565, GroupOverride, LiveState},
    model::{Project, Rgb},
    output::{Output, OutputTarget},
};
use lumaflow_runtime::{Command, Runtime};

#[test]
fn calibration_changes_wire_and_target_preview_only() {
    let rt = Runtime::new(Project::empty("calibration"));
    let original = Rgb::new(127, 205, 32);
    let state = LiveState {
        group_overrides: vec![GroupOverride {
            target: "all".into(),
            color: original,
            dimmer: 1.,
            alpha: 1.,
        }],
        ..Default::default()
    };
    rt.command(Command::Live { state }).unwrap();
    let profile = Calibration {
        gain: [1., 0.5, 1.],
        ..Default::default()
    };
    rt.command(Command::Calibration {
        profile: Some(profile),
    })
    .unwrap();
    let adjusted = Rgb::new(127, 103, 32);
    assert_eq!(rt.snapshot().frame.fixtures["left"], original);
    assert_eq!(
        rt.calibrated_snapshot(OutputTarget::Dmx128).frame.fixtures["left"],
        adjusted
    );
    assert_eq!(
        rt.calibrated_snapshot(OutputTarget::Dmx240).frame.fixtures["left"],
        original
    );
    let bytes = rt.snapshot().wire.unwrap().bytes;
    assert_eq!(&bytes[4..6], &quantize_rgb565(adjusted).to_le_bytes());
    rt.command(Command::Blackout { on: true }).unwrap();
    assert_eq!(&rt.snapshot().wire.unwrap().bytes[4..8], &[0; 4]);
    rt.command(Command::Blackout { on: false }).unwrap();
    rt.command(Command::Output {
        output: Output::default(),
    })
    .unwrap();
    assert_eq!(
        &rt.snapshot().wire.unwrap().bytes[4..6],
        &quantize_rgb565(original).to_le_bytes()
    );
}
