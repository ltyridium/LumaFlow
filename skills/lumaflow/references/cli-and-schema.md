# LumaFlow V2 CLI & `.luma` Schema Reference

Use the same absolute executable path on each call. The CLI includes the workflow (`guide`) and this reference (`guide --schema`). Neither command needs an installed Skill or an active session.

```powershell
& 'C:\LumaFlow Studio\lumaflow.exe' guide
& 'C:\LumaFlow Studio\lumaflow.exe' guide --schema
```

**File mode** works directly on a named `.luma` project. Use `inspect` to start, preview changes with `apply <file> <patch> --dry-run` and apply requested edits to the same unchanged file. **Studio mode** includes unsaved changes in the open window. Use the absolute session directory with each `studio` action. The table lists arguments to the executable. Use `--json` only where indicated.

## 1. CLI Commands (`lumaflow <subcommand>`)

| Command | Key Arguments & Flags | Purpose |
| --- | --- | --- |
| `guide` | `--schema` | Print the built-in workflow or the command and schema reference |
| `init <file>` | `--name <str>` `--ch0` | Create a starter `.luma` (`--ch0` creates a single centered CH0 glow stick) |
| `catalog` | `--json` | List built-in effects, contributions, and parameter descriptions |
| `inspect <file>` | `--json` | Project summary (description, songs, markers, fixture count, groups, presets, track clip IDs). The media field can include large energy arrays |
| `read <file>` | — | Print full editable `.luma` JSON |
| `validate <file>` | `--json` | Check schema version, unique IDs, references, ranges, channels, and modulation validity |
| `eval <file>` | `--time-ms <f64>` `--master <f32>` `--blackout` `--json` | Evaluate lighting state at a media timestamp |
| `encode <file>` | `--time-ms <f64>` `--format <dmx128\|dmx240\|tlv-d8\|rf433\|ble-state>` `--ble-source <id\|group:id>` `--calibration <path>` `--session <u16>` `--seq <u16>` `--json` | Encode evaluated frame into hardware wire bytes (and BLE UUID) |
| `apply <file> <changes\|->` | `--dry-run` | Apply ordered JSON array of patch ops, check locked clips, validate, and atomically save |
| `lock-clip <file>` | `--clip <id>` `[--unlock]` | Protect a clip from editing, or explicitly unlock it |
| `add-clip <file>` | `--track <id>` `--clip-json <json>` | Append one clip, validate, and atomically save |
| `update-clip <file>` | `--clip <id>` `--clip-json <json>` | Replace one clip by ID (refuses if locked), validate, and save |
| `remove-clip <file>` | `--clip <id>` | Delete one clip by ID (refuses if locked) and save |
| `analyze <media>` | `--allin1` `--folds <1\|3\|8>` `--import <model.json>` `--output <out.json>` `--json` | Analyze boundaries, BPM, downbeats and sections. Use `--folds` only with `--allin1`, which conflicts with `--import`. Bundled models support 1 or 3 folds. 8 requires a separate environment. |
| `energy <file>` | `--cutoff-hz <26..7900>` `--threshold <f32>` `--attack-ms <u32>` `--decay-ms <u32>` `--sustain <f32>` `--release-ms <u32>` `--refresh` | Extract low-frequency audio energy + ADSR envelope into `media.energy` |
| `import-csv <file> <csv>` | `--name <str>` | Import 1.x 10CH CSV as a Legacy base track |
| `export-csv <file> <dest>` | `--hz <f64>` `--map <CH=SOURCE>` `--dry-run` | Sample timeline into 10-channel RGB444 CSV (default 20 Hz) |
| `export-show <file> <dest.lumashow>` | `--mode <full\|lite>` `--format <fmt>` `--ble-source <src>` | Package project into a standalone `.lumashow` archive |
| `studio --session <dir> <action>` | Absolute path copied from **文件 → AI 协作与脚本** | Talk to the open window, including unsaved edits |

### Studio actions

Use the handoff's absolute paths for each invocation. `LUMAFLOW_STUDIO` is a fallback for configured shells. Pass `--session` explicitly for agents. The numeric `encode --session` option is unrelated.

```powershell
& 'C:\LumaFlow Studio\lumaflow.exe' studio --session 'C:\Users\Me\AppData\Local\com.lumaflow.studio\studio-123' status
```

| Scope | Actions | Behavior |
| --- | --- | --- |
| Both | `status` | Start here. If no task was given, report the project name, playback and hardware connection and stop. Otherwise continue immediately. Fields include `mode` (`ai` or `script`), `name`, `path`, `dirty`, `playing` and `connected`. |
| Both | `read`, `analysis` | Current live project or existing analysis candidates. A missing analysis report does not indicate a failed connection. |
| Both | `apply <changes.json\|-> --dry-run` | Validate and return a draft without changing the project. |
| Both | `apply <changes.json\|->` | Apply immediately to the open project as an undoable edit while paused. AI mode also requires disconnected output. Saving is separate. |
| Script only | `lock-clip --clip <id> [--unlock]`, `energy [options]`, `import-csv <csv>`, `undo`, `redo` | Direct, undoable edits while paused. CSV import also requires disconnected output. |
| Script only | `save`, `save-as <file.luma>`, `export-csv <dest> [options]`, `export-show <dest.lumashow> [options]` | Explicit save or export. Export options match the file commands above. |
| Script only | `seek <ms>`, `loop <start_ms> <end_ms>`, `clear-loop`, `play`, `pause`, `blackout <on\|off>`, `master <0..1>`, `release-overrides`, `stop [--off]` | Control the current window and potentially connected hardware. |

In AI mode, a clear edit request authorizes the full sequence. Preview with `apply <patch> --dry-run`, compare the draft with the request, recheck the target and state with `status` and `read`, apply the same patch once and verify with `read`. Rebuild and preview again if the project changed. Keep advice and preview requests read-only. Ask in chat only when the scope is unclear. Never edit the `.luma` file directly during live collaboration. Switching projects ends AI sessions. Script sessions remain active across project switches.

## 2. Patch operations

Use a UTF-8 JSON array for both disk and Studio `apply`. Supply a path or `-` for stdin. Operations run in order on a draft. Studio resolves a new `media.path` relative to the CLI working directory, so use an absolute path. This example adds a separate track with a fixed-time cue. Use fresh IDs.

```json
[
  { "op": "put", "kind": "track", "value": { "id": "demo_fx", "name": "FX", "clips": [] } },
  {
    "op": "put",
    "kind": "clip",
    "track": "demo_fx",
    "value": {
      "id": "demo_intro",
      "name": "Blue intro",
      "target": "all",
      "range": { "base": "media", "start_ms": 1000, "duration_ms": 2000 },
      "effect": { "type": "solid", "color": "#66CCFF", "dimmer": 0.4 }
    }
  },
  { "op": "stretch", "id": "demo_intro", "factor": 2.0 }
]
```

- `put` inserts or replaces the **entire** object by `value.id` for `song | fixture | group | preset | track | clip`. A clip requires `track`. Reusing a clip ID on another track moves it. Replacing a track also replaces its clip list.
- `{"op":"remove","kind":"clip","id":"demo_intro"}` deletes an existing ID. The same kinds as `put` are supported.
- `stretch` scales duration, source offset, fades, envelope key times and beat periods by a positive factor. Strobe frequency scales inversely.
- `{"op":"set","description":"Rehearsal"}` changes project metadata. Allowed fields are `name`, `description` and `media`. An empty description clears notes. `"media": null` detaches media and removes its associated energy data.

## 3. `.luma` v2 Schema Quick Reference

The top-level keys are `version` (`2`), `name`, optional `description` (multiline notes or reference links), optional `media` (`{ path, duration_ms?, sha256?, energy? }`), `songs`, `fixtures`, `groups`, `presets` and `tracks`.

- **Song** uses `id`, `name`, `start_ms`, `end_ms`, `anchor_ms` and `tempo_nodes` such as `[{"qbeat":0,"bpm":128}]`. The anchor is the media time of bar 1 beat 1. Optional `meter` defaults to 4/4. Optional `markers` use `{"id":"m1","name":"Chorus","qbeat":64}` with increasing beat positions inside the song.
- **Fixture** uses `id`, `name` and normalized `x`, `y` in `0..=1`. Optional `dmx_channel` is zero-based and even. Optional `legacy_channel` is `0..=9`. Groups list `fixture_ids`. Presets hold a hex `color`.

### `TimeRange`

- Musical timing uses `{ "base": "music", "song_id": "<id>", "start_qbeat": 0, "duration_qbeats": 32 }`.
- Fixed timing uses `{ "base": "media", "start_ms": 10000, "duration_ms": 5000 }`.

### `Clip`

Required fields are `id`, `target` (`"all"`, group ID or fixture ID), `range` and `effect`. Optional fields include `name`, `locked` (default `false`), `source_offset`, `fade_in_ms` and `fade_out_ms` (default `0`).

- `fade_in_curve` takes normalized `t`/`v` points from `(0,0)` to `(1,1)`.
- `dimmer_envelope` takes keyframes such as `{"time":0,"value":1,"interpolation":"linear"}`. Times increase strictly in local quarter beats or milliseconds, matching the clip range. Values range from 0 to 1. Interpolation can be `hold`, `linear` or `ease_in_out`.
- `modulation` requires `media.energy`. An example is `{"am":0.6,"fm":0,"use_adsr":true}`. AM ranges from 0 to 1, FM from −1 to 2. Keep FM at zero for `solid` and `legacy_blink`.

### Effect variants by `type`

| Type | Parameters |
| --- | --- |
| `solid` | `color`, `dimmer` (default 1) |
| `breathe` | `color`, `min_dimmer` (0), `max_dimmer` (1), positive `period_beats`, `phase` (0) |
| `alternate` | `group_a`, optional disjoint `group_b`, `color_a`, `color_b`, positive `switch_every_beats`. Omit `group_b` to cycle colors on `group_a`. |
| `chase` | `color`, `bg_color` (`"#000000"`), positive `period_beats`, `width` (0.25), `direction` (`forward`, `reverse` or `bounce`) |
| `strobe` | `color`, positive `rate_hz`, `duty` (0.5). Software varies the RGB output. |
| `legacy_blink` | `color`, `mode` (1, 2 or 3 for 550, 160 or 80 ms half-cycles respectively). The receiver blinks using a fixed code. |

### Dynamic parameters and colors

A numeric parameter accepts a constant number or a source object.

- Audio requires `media.energy`. Use `{"source":"audio","mode":"adsr","min":0.2,"max":1}` or select `"mode":"direct"` for unshaped energy.
- Curve point times increase strictly in `0..=1`, e.g. `{"source":"curve","points":[{"t":0,"v":0.2,"interp":"linear"},{"t":1,"v":1}]}`.
- Expressions such as `{"source":"expr","formula":"0.5 + 0.5 * sin(2 * pi * beat / 4)","min":0,"max":1}` can use `u` (normalized clip progress), `t` (local seconds), `beat` (quarter beats), `bar` (bars), `bass` (direct energy) and `adsr` (shaped energy).

A color accepts a fixed string (`"#66CCFF"` or `"preset:<id>"`), a gradient or an HSV object.

- Gradients use at least two sorted stops in `0..=1` and a numeric position parameter, e.g. `{"stops":[{"at":0,"color":"#66CCFF"},{"at":1,"color":"#FF66AA"}],"position":0.5}`.
- HSV uses numeric parameters for each channel, e.g. `{"h":210,"s":1,"v":1}`. Hue wraps at 360 degrees. Saturation and value range from 0 to 1.
