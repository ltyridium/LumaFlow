export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface MediaRef {
  path: string;
  energy?: EnergySource;
  sha256?: string;
  duration_ms?: number | null;
}

export interface Adsr {
  threshold: number;
  attack_ms: number;
  decay_ms: number;
  sustain: number;
  release_ms: number;
}

export interface EnergySource {
  cutoff_hz: number;
  levels: number[];
  adsr: Adsr;
}

export interface Modulation {
  am: number;
  fm: number;
  use_adsr: boolean;
}

export interface TimeSignature {
  numerator: number;
  denominator: number;
}

export interface TempoNode {
  qbeat: number;
  bpm: number;
}

export interface Marker {
  id: string;
  name: string;
  qbeat: number;
}

export interface MarkerSpan extends Marker {
  song_id: string;
  start_ms: number;
  end_ms: number;
}

export interface SongRegion {
  id: string;
  name: string;
  start_ms: number;
  end_ms: number;
  anchor_ms: number;
  meter: TimeSignature;
  tempo_nodes: TempoNode[];
  markers?: Marker[];
}

export interface Fixture {
  id: string;
  name: string;
  x: number;
  y: number;
  dmx_channel?: number | null;
  legacy_channel?: number | null;
}

export interface Group {
  id: string;
  name: string;
  fixture_ids: string[];
}

export interface Preset {
  id: string;
  name: string;
  color: string;
}

export type TimeRange =
  | {
      base: "music";
      song_id: string;
      start_qbeat: number;
      duration_qbeats: number;
    }
  | {
      base: "media";
      start_ms: number;
      duration_ms: number;
    };

export type Interpolation = "hold" | "linear" | "ease_in_out";

export interface Keyframe {
  time: number;
  value: number;
  interpolation: Interpolation;
}

export type ChaseDirection = "forward" | "reverse" | "bounce";

export type AudioMode = "direct" | "adsr";

export interface CurvePoint {
  t: number;
  v: number;
  interp?: Interpolation;
}

export type ModParam =
  | {
      source: "audio";
      mode: AudioMode;
      min: number;
      max: number;
    }
  | {
      source: "curve";
      points: CurvePoint[];
    }
  | {
      source: "expr";
      formula: string;
      min?: number | null;
      max?: number | null;
    };

export type Param = number | ModParam;

export interface ColorStop {
  at: number;
  color: string;
}

export interface ColorGradient {
  stops: ColorStop[];
  position: Param;
}

export interface ColorHsv {
  h: Param;
  s: Param;
  v: Param;
}

export type ColorParam = string | ColorGradient | ColorHsv;
export type LegacyBlinkMode = 1 | 2 | 3;

export interface ClipParamValues {
  numbers: Record<string, number>;
  colors: Record<string, string>;
  bass: number;
  adsr: number;
  u: number;
  beat: number;
  in_range: boolean;
}

export interface ParamPreview {
  values: number[];
  steps?: [number, number, string][];
  colors: string[];
  bass: number[];
  adsr: number[];
  beats: [number, string][];
  start_ms: number;
  end_ms: number;
  error: string | null;
}

export type Effect =
  | {
      type: "solid";
      color: ColorParam;
      dimmer: Param;
    }
  | {
      type: "breathe";
      color: ColorParam;
      min_dimmer: Param;
      max_dimmer: Param;
      period_beats: Param;
      phase: Param;
    }
  | {
      type: "alternate";
      group_a: string;
      group_b: string;
      color_a: ColorParam;
      color_b: ColorParam;
      switch_every_beats: Param;
    }
  | {
      type: "chase";
      color: ColorParam;
      bg_color: ColorParam;
      period_beats: Param;
      width: Param;
      direction: ChaseDirection;
    }
  | {
      type: "strobe";
      color: ColorParam;
      rate_hz: Param;
      duty: Param;
    }
  | {
      type: "legacy_blink";
      color: ColorParam;
      mode: LegacyBlinkMode;
    };

export interface Clip {
  id: string;
  modulation?: Modulation;
  locked?: boolean;
  name: string;
  target: string;
  range: TimeRange;
  source_offset: number;
  fade_in_ms: number;
  /** Normalized opacity during fade_in_ms. Missing or empty means linear. */
  fade_in_curve?: CurvePoint[];
  fade_out_ms: number;
  dimmer_envelope: Keyframe[];
  effect: Effect;
}

export interface Track {
  id: string;
  legacy?: { time_ms: number; channels: number[][] }[];
  name: string;
  muted: boolean;
  clips: Clip[];
}

export interface Project {
  version: number;
  name: string;
  description?: string;
  media?: MediaRef | null;
  songs: SongRegion[];
  fixtures: Fixture[];
  groups: Group[];
  presets: Preset[];
  tracks: Track[];
}

export interface GroupOverride {
  target: string;
  color: Rgb;
  dimmer: number;
  alpha: number;
}

export interface LiveState {
  master_dimmer: number;
  blackout: boolean;
  clip_overrides: Record<string, Effect>;
  group_overrides: GroupOverride[];
}

export interface Frame {
  time_ms: number;
  fixtures: Record<string, Rgb>;
  legacy_functions?: Record<string, number>;
  legacy_blink_dark?: Record<string, boolean>;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

export type WireFormat = "dmx128" | "dmx240" | "tlv-d8" | "rf433" | "ble-state";
export interface Output {
  target: WireFormat;
  source: string | null;
}
export interface Snapshot {
  sample_ms?: number;
  work_area?: { in_ms: number | null; out_ms: number | null; enabled: boolean };
  media_seek_ms?: number | null;
  song_id?: string | null;
  bpm?: number | null;
  frame: Frame;
  position: number;
  playing: boolean;
  connected: boolean;
  blackout: boolean;
  sent: number;
  fps: number;
  issues: string[];
  error: string | null;
  wire?: { bytes: number[]; uuid: string | null };
}
export interface EnvelopeShape {
  points: [number, number][];
  handles: [number, number][];
}
export interface Band {
  id: string;
  start: number;
  end: number;
  rows: string[][];
  color_steps?: [number, string][];
  envelope?: EnvelopeShape;
}
export interface Timeline {
  bands: Band[];
  ticks: [number, string][];
  markers?: MarkerSpan[];
  duration: number;
}
