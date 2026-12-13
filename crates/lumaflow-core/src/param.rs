use serde::{de, Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;
use std::f64::consts::{E, PI, TAU};

use crate::model::{Interpolation, Project, Rgb};
use crate::modulation::AudioEnergy;
use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioMode {
    Direct,
    #[default]
    Adsr,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CurvePoint {
    /// Normalized position within the clip's visible range (0.0..=1.0).
    pub t: f64,
    /// Parameter value at `t`.
    pub v: f64,
    #[serde(default)]
    pub interp: Interpolation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum ModParam {
    Audio {
        #[serde(default)]
        mode: AudioMode,
        min: f64,
        max: f64,
    },
    Curve {
        points: Vec<CurvePoint>,
    },
    Expr {
        formula: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<f64>,
    },
}

/// Numeric effect parameter: either a plain constant number (backward-compatible JSON)
/// or a modulated source (audio energy/ADSR, hand-drawn curve, or math expression).
#[derive(Debug, Clone, PartialEq)]
pub enum Param {
    Const(f64),
    Mod(ModParam),
}

impl Param {
    pub const fn constant(v: f64) -> Self {
        Self::Const(v)
    }

    pub fn as_const(&self) -> Option<f64> {
        match self {
            Self::Const(v) => Some(*v),
            Self::Mod(_) => None,
        }
    }

    pub fn is_dynamic(&self) -> bool {
        matches!(self, Self::Mod(_))
    }

    pub fn hold_points(&self) -> Option<&[CurvePoint]> {
        let Self::Mod(ModParam::Curve { points }) = self else {
            return None;
        };
        let (_, segments) = points.split_last()?;
        segments
            .iter()
            .all(|p| p.interp == Interpolation::Hold)
            .then_some(points)
    }

    pub fn uses_audio(&self) -> bool {
        match self {
            Self::Const(_) => false,
            Self::Mod(ModParam::Audio { .. }) => true,
            Self::Mod(ModParam::Curve { .. }) => false,
            Self::Mod(ModParam::Expr { formula, .. }) => expr_uses_audio(formula),
        }
    }

    /// Scale parameter values by `factor` (used when time-stretching period/rate params).
    pub fn scale(&mut self, factor: f64) {
        match self {
            Self::Const(v) => *v *= factor,
            Self::Mod(ModParam::Audio { min, max, .. }) => {
                *min *= factor;
                *max *= factor;
            }
            Self::Mod(ModParam::Curve { points }) => {
                for p in points {
                    p.v *= factor;
                }
            }
            Self::Mod(ModParam::Expr { min, max, .. }) => {
                if let Some(lo) = min {
                    *lo *= factor;
                }
                if let Some(hi) = max {
                    *hi *= factor;
                }
            }
        }
    }

    pub fn eval(&self, ctx: &EvalCtx) -> Result<f64, CoreError> {
        match self {
            Self::Const(v) => Ok(*v),
            Self::Mod(ModParam::Audio { mode, min, max }) => {
                let level = match mode {
                    AudioMode::Direct => ctx.bass,
                    AudioMode::Adsr => ctx.adsr,
                };
                Ok(min + (max - min) * level)
            }
            Self::Mod(ModParam::Curve { points }) => Ok(eval_curve(points, ctx.u)),
            Self::Mod(ModParam::Expr { formula, .. }) => {
                let ast = parse_expr(formula).map_err(CoreError::InvalidArgument)?;
                Ok(self.eval_prepared(Some(&ast), ctx))
            }
        }
    }

    /// Evaluate using a pre-parsed AST when `self` is an `Expr` (avoids re-parsing in loops).
    pub fn eval_prepared(&self, prepared: Option<&Expr>, ctx: &EvalCtx) -> f64 {
        match self {
            Self::Const(v) => *v,
            Self::Mod(ModParam::Audio { mode, min, max }) => {
                let level = match mode {
                    AudioMode::Direct => ctx.bass,
                    AudioMode::Adsr => ctx.adsr,
                };
                min + (max - min) * level
            }
            Self::Mod(ModParam::Curve { points }) => eval_curve(points, ctx.u),
            Self::Mod(ModParam::Expr { min, max, .. }) => {
                let mut val = prepared.map_or(0.0, |ast| ast.eval(ctx));
                if !val.is_finite() {
                    val = 0.0;
                }
                if let Some(lo) = min {
                    val = val.max(*lo);
                }
                if let Some(hi) = max {
                    val = val.min(*hi);
                }
                val
            }
        }
    }

    pub fn prepare(&self) -> Result<Option<Expr>, CoreError> {
        match self {
            Self::Mod(ModParam::Expr { formula, .. }) => {
                parse_expr(formula).map(Some).map_err(CoreError::InvalidArgument)
            }
            _ => Ok(None),
        }
    }

    pub fn validate(&self, require_positive: bool, has_energy: bool) -> Result<(), String> {
        match self {
            Self::Const(v) => {
                if !v.is_finite() {
                    return Err("参数必须是有限数值".into());
                }
                if require_positive && *v <= 0.0 {
                    return Err("参数必须大于 0".into());
                }
                Ok(())
            }
            Self::Mod(ModParam::Audio { min, max, .. }) => {
                if !has_energy {
                    return Err("音频调制需要先提取媒体低频能量".into());
                }
                if !min.is_finite() || !max.is_finite() {
                    return Err("音频调制区间必须是有限数值".into());
                }
                if require_positive && (*min <= 0.0 || *max <= 0.0) {
                    return Err("速度/周期调制区间必须大于 0".into());
                }
                Ok(())
            }
            Self::Mod(ModParam::Curve { points }) => {
                if points.is_empty() {
                    return Err("曲线至少需要 1 个控制点".into());
                }
                if points.windows(2).any(|w| w[0].t >= w[1].t) {
                    return Err("曲线控制点时间必须严格递增".into());
                }
                for p in points {
                    if !p.t.is_finite() || !(0.0..=1.0).contains(&p.t) || !p.v.is_finite() {
                        return Err("曲线控制点时间须在 0..1 内且值为有限数".into());
                    }
                    if require_positive && p.v <= 0.0 {
                        return Err("速度/周期曲线值必须大于 0".into());
                    }
                }
                Ok(())
            }
            Self::Mod(ModParam::Expr { formula, min, max, .. }) => {
                let trimmed = formula.trim();
                if trimmed.is_empty() {
                    return Err("表达式不能为空".into());
                }
                parse_expr(trimmed)?;
                if let (Some(lo), Some(hi)) = (min, max) {
                    if !lo.is_finite() || !hi.is_finite() || lo > hi {
                        return Err("表达式上下限无效".into());
                    }
                    if require_positive && *lo <= 0.0 {
                        return Err("速度/周期表达式下限必须大于 0".into());
                    }
                }
                Ok(())
            }
        }
    }
}

impl From<f64> for Param {
    fn from(v: f64) -> Self {
        Self::Const(v)
    }
}

impl From<f32> for Param {
    fn from(v: f32) -> Self {
        Self::Const(v as f64)
    }
}

impl Serialize for Param {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Const(v) => serializer.serialize_f64(*v),
            Self::Mod(m) => m.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for Param {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        match value {
            serde_json::Value::Number(n) => n
                .as_f64()
                .map(Self::Const)
                .ok_or_else(|| de::Error::custom("invalid numeric param")),
            serde_json::Value::Object(_) => {
                serde_json::from_value(value).map(Self::Mod).map_err(de::Error::custom)
            }
            _ => Err(de::Error::custom("expected number or modulation object")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorStop {
    pub at: f64,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorGradient {
    pub stops: Vec<ColorStop>,
    pub position: Param,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ColorHsv {
    /// Hue in degrees (wraps modulo 360).
    pub h: Param,
    /// Saturation in 0.0..=1.0.
    pub s: Param,
    /// Value / brightness in 0.0..=1.0.
    pub v: Param,
}

/// Color parameter: either a fixed `#RRGGBB` / `preset:<id>` string (backward-compatible JSON),
/// a multi-stop gradient driven by any `Param` evaluating to `0.0..=1.0`,
/// or independent HSV channels each driven by any `Param`.
#[derive(Debug, Clone, PartialEq)]
pub enum ColorParam {
    Fixed(String),
    Gradient(ColorGradient),
    Hsv(ColorHsv),
}

impl ColorParam {
    pub fn fixed(s: impl Into<String>) -> Self {
        Self::Fixed(s.into())
    }

    pub fn as_fixed(&self) -> Option<&str> {
        match self {
            Self::Fixed(s) => Some(s.as_str()),
            Self::Gradient(_) | Self::Hsv(_) => None,
        }
    }

    pub fn is_dynamic(&self) -> bool {
        match self {
            Self::Fixed(_) => false,
            Self::Gradient(_) => true,
            Self::Hsv(hsv) => hsv.h.is_dynamic() || hsv.s.is_dynamic() || hsv.v.is_dynamic(),
        }
    }

    pub fn eval_rgb(&self, project: &Project, ctx: &EvalCtx) -> Result<[f32; 3], CoreError> {
        match self {
            Self::Fixed(c) => Ok(project.resolve_color(c)?.to_f32()),
            Self::Gradient(g) => {
                let pos = g.position.eval(ctx)?.clamp(0.0, 1.0);
                eval_gradient(project, &g.stops, pos)
            }
            Self::Hsv(hsv) => {
                let h = hsv.h.eval(ctx)?;
                let s = hsv.s.eval(ctx)?;
                let v = hsv.v.eval(ctx)?;
                Ok(hsv_to_rgb(h, s, v))
            }
        }
    }

    pub fn eval_rgb_prepared(
        &self,
        project: &Project,
        prepared: Option<&Expr>,
        ctx: &EvalCtx,
    ) -> Result<[f32; 3], CoreError> {
        match self {
            Self::Fixed(c) => Ok(project.resolve_color(c)?.to_f32()),
            Self::Gradient(g) => {
                let pos = g.position.eval_prepared(prepared, ctx).clamp(0.0, 1.0);
                eval_gradient(project, &g.stops, pos)
            }
            Self::Hsv(hsv) => {
                let h = hsv.h.eval(ctx)?;
                let s = hsv.s.eval(ctx)?;
                let v = hsv.v.eval(ctx)?;
                Ok(hsv_to_rgb(h, s, v))
            }
        }
    }

    pub fn validate(&self, project: &Project, has_energy: bool) -> Result<(), String> {
        match self {
            Self::Fixed(c) => project.resolve_color(c).map(|_| ()).map_err(|e| e.to_string()),
            Self::Gradient(g) => {
                if g.stops.len() < 2 {
                    return Err("渐变色至少需要 2 个色标".into());
                }
                if g.stops.windows(2).any(|w| w[0].at > w[1].at) {
                    return Err("渐变色标位置必须按递增排列".into());
                }
                for s in &g.stops {
                    if !s.at.is_finite() || !(0.0..=1.0).contains(&s.at) {
                        return Err("渐变色标位置须在 0..1 之间".into());
                    }
                    project
                        .resolve_color(&s.color)
                        .map_err(|e| e.to_string())?;
                }
                g.position.validate(false, has_energy)
            }
            Self::Hsv(hsv) => {
                hsv.h.validate(false, has_energy).map_err(|e| format!("H 色相: {e}"))?;
                hsv.s.validate(false, has_energy).map_err(|e| format!("S 饱和度: {e}"))?;
                hsv.v.validate(false, has_energy).map_err(|e| format!("V 明度: {e}"))?;
                Ok(())
            }
        }
    }
}

pub fn hsv_to_rgb(h_deg: f64, s: f64, v: f64) -> [f32; 3] {
    let h = h_deg.rem_euclid(360.0);
    let s = s.clamp(0.0, 1.0);
    let v = v.clamp(0.0, 1.0);
    let c = v * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = v - c;
    let (r, g, b) = if h < 60.0 {
        (c, x, 0.0)
    } else if h < 120.0 {
        (x, c, 0.0)
    } else if h < 180.0 {
        (0.0, c, x)
    } else if h < 240.0 {
        (0.0, x, c)
    } else if h < 300.0 {
        (x, 0.0, c)
    } else {
        (c, 0.0, x)
    };
    [(r + m) as f32, (g + m) as f32, (b + m) as f32]
}

impl From<String> for ColorParam {
    fn from(s: String) -> Self {
        Self::Fixed(s)
    }
}

impl From<&str> for ColorParam {
    fn from(s: &str) -> Self {
        Self::Fixed(s.to_string())
    }
}

impl Serialize for ColorParam {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Fixed(s) => serializer.serialize_str(s),
            Self::Gradient(g) => g.serialize(serializer),
            Self::Hsv(hsv) => hsv.serialize(serializer),
        }
    }
}

impl<'de> Deserialize<'de> for ColorParam {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = serde_json::Value::deserialize(deserializer)?;
        match value {
            serde_json::Value::String(s) => Ok(Self::Fixed(s)),
            serde_json::Value::Object(ref map) if map.contains_key("h") => {
                serde_json::from_value(value).map(Self::Hsv).map_err(de::Error::custom)
            }
            serde_json::Value::Object(_) => serde_json::from_value(value)
                .map(Self::Gradient)
                .map_err(de::Error::custom),
            _ => Err(de::Error::custom(
                "expected color string, gradient object, or hsv object",
            )),
        }
    }
}

pub fn eval_gradient(
    project: &Project,
    stops: &[ColorStop],
    pos: f64,
) -> Result<[f32; 3], CoreError> {
    if stops.is_empty() {
        return Ok([0.0, 0.0, 0.0]);
    }
    let pos = pos.clamp(0.0, 1.0);
    if pos <= stops[0].at || stops.len() == 1 {
        return Ok(project.resolve_color(&stops[0].color)?.to_f32());
    }
    let last = &stops[stops.len() - 1];
    if pos >= last.at {
        return Ok(project.resolve_color(&last.color)?.to_f32());
    }
    for pair in stops.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        if pos >= a.at && pos <= b.at {
            let ca = project.resolve_color(&a.color)?.to_f32();
            let cb = project.resolve_color(&b.color)?.to_f32();
            let span = b.at - a.at;
            let t = if span <= 1e-9 {
                0.0
            } else {
                ((pos - a.at) / span).clamp(0.0, 1.0) as f32
            };
            return Ok([
                ca[0] + (cb[0] - ca[0]) * t,
                ca[1] + (cb[1] - ca[1]) * t,
                ca[2] + (cb[2] - ca[2]) * t,
            ]);
        }
    }
    Ok(project.resolve_color(&last.color)?.to_f32())
}

pub fn eval_curve(points: &[CurvePoint], u: f64) -> f64 {
    if points.is_empty() {
        return 0.0;
    }
    if u <= points[0].t {
        return points[0].v;
    }
    let last = &points[points.len() - 1];
    if u >= last.t {
        return last.v;
    }
    for pair in points.windows(2) {
        let (k0, k1) = (&pair[0], &pair[1]);
        if u >= k0.t && u < k1.t {
            let span = k1.t - k0.t;
            if span <= 1e-9 || k0.interp == Interpolation::Hold {
                return k0.v;
            }
            let mut frac = ((u - k0.t) / span).clamp(0.0, 1.0);
            if k0.interp == Interpolation::EaseInOut {
                frac = 0.5 - 0.5 * (PI * frac).cos();
            }
            return k0.v + (k1.v - k0.v) * frac;
        }
    }
    last.v
}

#[derive(Debug, Clone, Copy)]
pub struct EvalCtx {
    pub u: f64,
    pub t: f64,
    pub beat: f64,
    pub bar: f64,
    pub bass: f64,
    pub adsr: f64,
}

impl EvalCtx {
    pub fn from_energy(
        u: f64,
        t_sec: f64,
        beat: f64,
        bar: f64,
        time_ms: f64,
        energy: Option<&AudioEnergy>,
    ) -> Self {
        let (bass, adsr) = match energy {
            Some(e) => (e.level(time_ms, false) as f64, e.level(time_ms, true) as f64),
            None => (0.0, 0.0),
        };
        Self {
            u: u.clamp(0.0, 1.0),
            t: t_sec,
            beat,
            bar,
            bass,
            adsr,
        }
    }
}

/// Ramer-Douglas-Peucker simplification for hand-drawn curves / baking formulas to CurvePoint[].
pub fn simplify_curve(samples: &[(f64, f64)], epsilon: f64, max_points: usize) -> Vec<CurvePoint> {
    if samples.is_empty() {
        return Vec::new();
    }
    if samples.len() <= 2 {
        return samples
            .iter()
            .map(|&(t, v)| CurvePoint {
                t: t.clamp(0.0, 1.0),
                v,
                interp: Interpolation::Linear,
            })
            .collect();
    }
    let y_min = samples.iter().map(|s| s.1).fold(f64::INFINITY, f64::min);
    let y_max = samples.iter().map(|s| s.1).fold(f64::NEG_INFINITY, f64::max);
    let y_span = (y_max - y_min).max(1e-6);

    let mut eps = epsilon.max(1e-4);
    let mut kept = rdp_indices(samples, eps, y_span);
    while kept.len() > max_points && eps < 1.0 {
        eps *= 1.45;
        kept = rdp_indices(samples, eps, y_span);
    }
    kept.into_iter()
        .map(|idx| CurvePoint {
            t: samples[idx].0.clamp(0.0, 1.0),
            v: samples[idx].1,
            interp: Interpolation::Linear,
        })
        .collect()
}

fn rdp_indices(pts: &[(f64, f64)], eps: f64, y_span: f64) -> Vec<usize> {
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        if b <= a + 1 {
            continue;
        }
        let (x1, y1) = (pts[a].0, pts[a].1 / y_span);
        let (x2, y2) = (pts[b].0, pts[b].1 / y_span);
        let dx = x2 - x1;
        let dy = y2 - y1;
        let len = (dx * dx + dy * dy).sqrt().max(1e-12);
        let mut best_i = 0;
        let mut best_d = -1.0;
        for (i, &(px, py_raw)) in pts.iter().enumerate().take(b).skip(a + 1) {
            let py = py_raw / y_span;
            let d = ((px - x1) * dy - (py - y1) * dx).abs() / len;
            if d > best_d {
                best_d = d;
                best_i = i;
            }
        }
        if best_d > eps {
            keep[best_i] = true;
            stack.push((a, best_i));
            stack.push((best_i, b));
        }
    }
    keep.into_iter()
        .enumerate()
        .filter_map(|(i, k)| k.then_some(i))
        .collect()
}

// ============================================================================
// Pure-Rust deterministic math expression parser & evaluator
// ============================================================================

#[derive(Debug, Clone)]
pub enum Expr {
    Num(f64),
    Var(Var),
    Neg(Box<Expr>),
    Bin(BinOp, Box<Expr>, Box<Expr>),
    Call(Func, Vec<Expr>),
}

#[derive(Debug, Clone, Copy)]
pub enum Var {
    U,
    T,
    Beat,
    Bar,
    Bass,
    Adsr,
}

#[derive(Debug, Clone, Copy)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Rem,
    Pow,
}

#[derive(Debug, Clone, Copy)]
pub enum Func {
    Sin,
    Cos,
    Tan,
    Abs,
    Sqrt,
    Floor,
    Ceil,
    Round,
    Fract,
    Exp,
    Ln,
    Min,
    Max,
    Clamp,
    Lerp,
    Step,
    Smoothstep,
    Pow,
    Mod,
}

impl Expr {
    pub fn eval(&self, ctx: &EvalCtx) -> f64 {
        match self {
            Expr::Num(n) => *n,
            Expr::Var(v) => match v {
                Var::U => ctx.u,
                Var::T => ctx.t,
                Var::Beat => ctx.beat,
                Var::Bar => ctx.bar,
                Var::Bass => ctx.bass,
                Var::Adsr => ctx.adsr,
            },
            Expr::Neg(a) => -a.eval(ctx),
            Expr::Bin(op, a, b) => {
                let x = a.eval(ctx);
                let y = b.eval(ctx);
                match op {
                    BinOp::Add => x + y,
                    BinOp::Sub => x - y,
                    BinOp::Mul => x * y,
                    BinOp::Div => {
                        if y.abs() < 1e-12 {
                            0.0
                        } else {
                            x / y
                        }
                    }
                    BinOp::Rem => {
                        if y.abs() < 1e-12 {
                            0.0
                        } else {
                            x.rem_euclid(y)
                        }
                    }
                    BinOp::Pow => x.powf(y),
                }
            }
            Expr::Call(f, args) => {
                let a0 = || args[0].eval(ctx);
                let a1 = || args[1].eval(ctx);
                let a2 = || args[2].eval(ctx);
                match f {
                    Func::Sin => a0().sin(),
                    Func::Cos => a0().cos(),
                    Func::Tan => a0().tan(),
                    Func::Abs => a0().abs(),
                    Func::Sqrt => a0().max(0.0).sqrt(),
                    Func::Floor => a0().floor(),
                    Func::Ceil => a0().ceil(),
                    Func::Round => a0().round(),
                    Func::Fract => a0().rem_euclid(1.0),
                    Func::Exp => a0().exp(),
                    Func::Ln => a0().max(1e-12).ln(),
                    Func::Min => a0().min(a1()),
                    Func::Max => a0().max(a1()),
                    Func::Clamp => {
                        let (x, lo, hi) = (a0(), a1(), a2());
                        if lo <= hi {
                            x.clamp(lo, hi)
                        } else {
                            x.clamp(hi, lo)
                        }
                    }
                    Func::Lerp => {
                        let (a, b, t) = (a0(), a1(), a2());
                        a + (b - a) * t
                    }
                    Func::Step => {
                        let (edge, x) = (a0(), a1());
                        if x < edge {
                            0.0
                        } else {
                            1.0
                        }
                    }
                    Func::Smoothstep => {
                        let (e0, e1, x) = (a0(), a1(), a2());
                        let span = e1 - e0;
                        if span.abs() < 1e-12 {
                            if x < e0 {
                                0.0
                            } else {
                                1.0
                            }
                        } else {
                            let t = ((x - e0) / span).clamp(0.0, 1.0);
                            t * t * (3.0 - 2.0 * t)
                        }
                    }
                    Func::Pow => a0().powf(a1()),
                    Func::Mod => {
                        let (x, y) = (a0(), a1());
                        if y.abs() < 1e-12 {
                            0.0
                        } else {
                            x.rem_euclid(y)
                        }
                    }
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Num(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Percent,
    Caret,
    LParen,
    RParen,
    Comma,
}

fn tokenize(input: &str) -> Result<Vec<Token>, String> {
    let bytes = input.as_bytes();
    let mut i = 0;
    let mut out = Vec::new();
    while i < bytes.len() {
        let c = bytes[i] as char;
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if c.is_ascii_digit() || (c == '.' && i + 1 < bytes.len() && (bytes[i + 1] as char).is_ascii_digit()) {
            let start = i;
            let mut dot = false;
            while i < bytes.len() {
                let ch = bytes[i] as char;
                if ch.is_ascii_digit() {
                    i += 1;
                } else if ch == '.' && !dot {
                    dot = true;
                    i += 1;
                } else {
                    break;
                }
            }
            if i < bytes.len() && matches!(bytes[i] as char, 'e' | 'E') {
                i += 1;
                if i < bytes.len() && matches!(bytes[i] as char, '+' | '-') {
                    i += 1;
                }
                while i < bytes.len() && (bytes[i] as char).is_ascii_digit() {
                    i += 1;
                }
            }
            let n: f64 = input[start..i]
                .parse()
                .map_err(|_| format!("无效数字: {}", &input[start..i]))?;
            out.push(Token::Num(n));
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < bytes.len()
                && ((bytes[i] as char).is_ascii_alphanumeric() || bytes[i] == b'_')
            {
                i += 1;
            }
            out.push(Token::Ident(input[start..i].to_ascii_lowercase()));
            continue;
        }
        out.push(match c {
            '+' => Token::Plus,
            '-' => Token::Minus,
            '*' => Token::Star,
            '/' => Token::Slash,
            '%' => Token::Percent,
            '^' => Token::Caret,
            '(' => Token::LParen,
            ')' => Token::RParen,
            ',' => Token::Comma,
            _ => return Err(format!("不支持的字符: '{c}'")),
        });
        i += 1;
    }
    Ok(out)
}

pub fn expr_uses_audio(formula: &str) -> bool {
    tokenize(formula).is_ok_and(|toks| {
        toks.iter()
            .any(|t| matches!(t, Token::Ident(s) if s == "bass" || s == "adsr"))
    })
}

pub fn parse_expr(input: &str) -> Result<Expr, String> {
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err("表达式不能为空".into());
    }
    let mut parser = Parser { tokens, pos: 0 };
    let expr = parser.parse_add()?;
    if parser.pos < parser.tokens.len() {
        return Err(format!("多余的符号: {:?}", parser.tokens[parser.pos]));
    }
    Ok(expr)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        let t = self.tokens.get(self.pos).cloned();
        if t.is_some() {
            self.pos += 1;
        }
        t
    }

    fn parse_add(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_mul()?;
        while let Some(op) = match self.peek() {
            Some(Token::Plus) => Some(BinOp::Add),
            Some(Token::Minus) => Some(BinOp::Sub),
            _ => None,
        } {
            self.next();
            let rhs = self.parse_mul()?;
            lhs = Expr::Bin(op, Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_unary()?;
        while let Some(op) = match self.peek() {
            Some(Token::Star) => Some(BinOp::Mul),
            Some(Token::Slash) => Some(BinOp::Div),
            Some(Token::Percent) => Some(BinOp::Rem),
            _ => None,
        } {
            self.next();
            let rhs = self.parse_unary()?;
            lhs = Expr::Bin(op, Box::new(lhs), Box::new(rhs));
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        match self.peek() {
            Some(Token::Plus) => {
                self.next();
                self.parse_unary()
            }
            Some(Token::Minus) => {
                self.next();
                Ok(Expr::Neg(Box::new(self.parse_unary()?)))
            }
            _ => self.parse_pow(),
        }
    }

    fn parse_pow(&mut self) -> Result<Expr, String> {
        let lhs = self.parse_primary()?;
        if matches!(self.peek(), Some(Token::Caret)) {
            self.next();
            let rhs = self.parse_unary()?;
            Ok(Expr::Bin(BinOp::Pow, Box::new(lhs), Box::new(rhs)))
        } else {
            Ok(lhs)
        }
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        match self.next() {
            Some(Token::Num(n)) => Ok(Expr::Num(n)),
            Some(Token::LParen) => {
                let inner = self.parse_add()?;
                if !matches!(self.next(), Some(Token::RParen)) {
                    return Err("缺少右括号 ')'".into());
                }
                Ok(inner)
            }
            Some(Token::Ident(name)) => {
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next();
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Token::RParen)) {
                        loop {
                            args.push(self.parse_add()?);
                            if matches!(self.peek(), Some(Token::Comma)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if !matches!(self.next(), Some(Token::RParen)) {
                        return Err(format!("函数 {name} 缺少右括号 ')'"));
                    }
                    let (func, arity) = match name.as_str() {
                        "sin" => (Func::Sin, 1),
                        "cos" => (Func::Cos, 1),
                        "tan" => (Func::Tan, 1),
                        "abs" => (Func::Abs, 1),
                        "sqrt" => (Func::Sqrt, 1),
                        "floor" => (Func::Floor, 1),
                        "ceil" => (Func::Ceil, 1),
                        "round" => (Func::Round, 1),
                        "fract" => (Func::Fract, 1),
                        "exp" => (Func::Exp, 1),
                        "ln" => (Func::Ln, 1),
                        "min" => (Func::Min, 2),
                        "max" => (Func::Max, 2),
                        "pow" => (Func::Pow, 2),
                        "mod" => (Func::Mod, 2),
                        "step" => (Func::Step, 2),
                        "clamp" => (Func::Clamp, 3),
                        "lerp" | "mix" => (Func::Lerp, 3),
                        "smoothstep" => (Func::Smoothstep, 3),
                        _ => return Err(format!("未知函数: {name}")),
                    };
                    if args.len() != arity {
                        return Err(format!(
                            "函数 {name} 需要 {arity} 个参数，当前提供了 {} 个",
                            args.len()
                        ));
                    }
                    Ok(Expr::Call(func, args))
                } else {
                    match name.as_str() {
                        "u" => Ok(Expr::Var(Var::U)),
                        "t" => Ok(Expr::Var(Var::T)),
                        "beat" => Ok(Expr::Var(Var::Beat)),
                        "bar" => Ok(Expr::Var(Var::Bar)),
                        "bass" => Ok(Expr::Var(Var::Bass)),
                        "adsr" => Ok(Expr::Var(Var::Adsr)),
                        "pi" => Ok(Expr::Num(PI)),
                        "tau" => Ok(Expr::Num(TAU)),
                        "e" => Ok(Expr::Num(E)),
                        _ => Err(format!(
                            "未知变量 '{name}'（可用: u, t, beat, bar, bass, adsr, pi）"
                        )),
                    }
                }
            }
            Some(tok) => Err(format!("意外符号: {tok:?}")),
            None => Err("表达式不完整".into()),
        }
    }
}

/// Live evaluated values for a clip's parameters at the current playhead time.
#[derive(Debug, Clone, Default, Serialize)]
pub struct ClipParamValues {
    pub numbers: BTreeMap<String, f64>,
    pub colors: BTreeMap<String, String>,
    pub bass: f64,
    pub adsr: f64,
    pub u: f64,
    pub beat: f64,
    pub in_range: bool,
}

/// Sampled preview across a clip's visible range for the visual parameter editor.
#[derive(Debug, Clone, Serialize)]
pub struct ParamPreview {
    pub values: Vec<f64>,
    /// Normalized start, held value and optional color for discrete formulas.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<(f64, f64, String)>,
    pub colors: Vec<String>,
    pub bass: Vec<f64>,
    pub adsr: Vec<f64>,
    pub beats: Vec<(f64, String)>,
    pub start_ms: f64,
    pub end_ms: f64,
    pub error: Option<String>,
}

pub fn rgb_to_hex(rgb: [f32; 3]) -> String {
    Rgb::from_f32(rgb).to_hex()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn param_serde_backward_compatible() {
        let num: Param = serde_json::from_str("0.75").unwrap();
        assert_eq!(num, Param::Const(0.75));
        assert_eq!(serde_json::to_string(&num).unwrap(), "0.75");

        let audio: Param =
            serde_json::from_str(r#"{"source":"audio","mode":"adsr","min":0.2,"max":1.0}"#)
                .unwrap();
        assert!(audio.is_dynamic());
        assert!(audio.uses_audio());

        let expr: Param =
            serde_json::from_str(r#"{"source":"expr","formula":"0.2 + 0.8 * u"}"#).unwrap();
        let ctx = EvalCtx {
            u: 0.5,
            t: 1.0,
            beat: 2.0,
            bar: 0.5,
            bass: 0.4,
            adsr: 0.8,
        };
        assert!((expr.eval(&ctx).unwrap() - 0.6).abs() < 1e-9);
    }

    #[test]
    fn color_param_serde_and_gradient() {
        let fixed: ColorParam = serde_json::from_str("\"#66CCFF\"").unwrap();
        assert_eq!(fixed, ColorParam::Fixed("#66CCFF".into()));
        assert_eq!(serde_json::to_string(&fixed).unwrap(), "\"#66CCFF\"");

        let p = Project::empty("test");
        let grad: ColorParam = serde_json::from_str(
            r##"{"stops":[{"at":0,"color":"#000000"},{"at":1,"color":"#FFFFFF"}],"position":{"source":"expr","formula":"u"}}"##,
        )
        .unwrap();
        let ctx = EvalCtx {
            u: 0.5,
            t: 0.0,
            beat: 0.0,
            bar: 0.0,
            bass: 0.0,
            adsr: 0.0,
        };
        let rgb = grad.eval_rgb(&p, &ctx).unwrap();
        assert!((rgb[0] - 0.5).abs() < 1e-3);
    }

    #[test]
    fn expr_precedence_and_functions() {
        let ctx = EvalCtx {
            u: 0.5,
            t: 2.0,
            beat: 4.0,
            bar: 1.0,
            bass: 0.6,
            adsr: 0.9,
        };
        let e = parse_expr("lerp(0.2, 1.0, adsr) * sin(pi / 2) + 2 ^ 3").unwrap();
        let expected = 0.2 + 0.8 * 0.9 + 8.0;
        assert!((e.eval(&ctx) - expected).abs() < 1e-9);

        assert!(parse_expr("unknown_var + 1").is_err());
        assert!(parse_expr("sin(1, 2)").is_err());
    }

    #[test]
    fn simplify_curve_reduces_linear_ramp() {
        let pts: Vec<(f64, f64)> = (0..=100).map(|i| (i as f64 / 100.0, i as f64 / 100.0)).collect();
        let simplified = simplify_curve(&pts, 0.01, 48);
        assert_eq!(simplified.len(), 2);
    }
}
