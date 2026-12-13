use crate::{eval::Frame, model::Rgb, CoreError};
use serde::{Deserialize, Serialize};

pub const LEVELS: [u8; 9] = [0, 32, 64, 96, 128, 160, 192, 224, 255];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Calibration {
    pub gamma: f32,
    pub gain: [f32; 3],
    pub curves: [[u8; 9]; 3],
}

impl Default for Calibration {
    fn default() -> Self {
        Self {
            gamma: 1.,
            gain: [1.; 3],
            curves: [LEVELS; 3],
        }
    }
}

pub struct Lut(pub [[u8; 256]; 3]);

impl Calibration {
    pub fn lut(&self) -> Result<Lut, CoreError> {
        if !(0.1..=4.).contains(&self.gamma) || self.gain.iter().any(|v| !(0.0..=2.).contains(v)) {
            return Err(CoreError::InvalidArgument(
                "Gamma 应在 0.1 到 4 之间，通道增益应在 0 到 2 之间".into(),
            ));
        }
        if self.curves.iter().any(|curve| curve[0] != 0) {
            return Err(CoreError::InvalidArgument("校准曲线的黑点必须为 0".into()));
        }
        Ok(Lut(std::array::from_fn(|channel| {
            let curve = self.curves[channel].map(f32::from);
            std::array::from_fn(|input| {
                let i = input / 32;
                let t = (input as f32 - LEVELS[i] as f32) / (LEVELS[i + 1] - LEVELS[i]) as f32;
                let value = (curve[i] + t * (curve[i + 1] - curve[i])) / 255.;
                let scaled = value.powf(self.gamma) * self.gain[channel];
                (255. * scaled.clamp(0., 1.)).round() as u8
            })
        })))
    }
}

impl Lut {
    pub fn map(&self, rgb: Rgb) -> Rgb {
        Rgb::new(
            self.0[0][rgb.r as usize],
            self.0[1][rgb.g as usize],
            self.0[2][rgb.b as usize],
        )
    }

    pub fn apply(&self, frame: &mut Frame) {
        for rgb in frame.fixtures.values_mut() {
            *rgb = self.map(*rgb);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_preserves_every_input_level() {
        let lut = Calibration::default().lut().unwrap();
        for level in 0..=255 {
            let c = Rgb::new(level, level, level);
            assert_eq!(lut.map(c), c);
        }
    }

    #[test]
    fn curves_interpolate_before_gamma_and_gain_and_preserve_black() {
        let mut profile = Calibration {
            gamma: 2.,
            gain: [1., 0.5, 2.],
            ..Default::default()
        };
        profile.curves[0][1] = 128;
        let lut = profile.lut().unwrap();
        assert_eq!(lut.map(Rgb::new(16, 255, 224)), Rgb::new(16, 128, 255));
        assert_eq!(lut.map(Rgb::BLACK), Rgb::BLACK);
        let json = serde_json::to_string(&profile).unwrap();
        assert_eq!(serde_json::from_str::<Calibration>(&json).unwrap(), profile);
        profile.curves[2][0] = 10;
        assert!(profile.lut().is_err());
        profile.curves[2][0] = 0;
        profile.gamma = 0.;
        assert!(profile.lut().is_err());
    }
}
