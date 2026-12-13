use super::Result;
use lumaflow_core::{
    model::Project,
    modulation::{Adsr, AudioEnergy},
    validate::{validate_project, ValidationIssue},
};
use lumaflow_runtime::Runtime;
use serde::Deserialize;
use tauri::State;

#[derive(Clone, Copy, Deserialize)]
pub struct ClipSplice {
    track: usize,
    count: usize,
    prefix: usize,
    suffix: usize,
}

// The editor serializes writes and computes each splice against the last
// successful update. Unlisted tracks already contain their complete clip list.
#[tauri::command]
pub async fn project_edit(
    project: Project,
    reuse: Option<Vec<String>>,
    reuse_energy: Option<Adsr>,
    splices: Vec<ClipSplice>,
    rt: State<'_, Runtime>,
) -> Result<Vec<ValidationIssue>> {
    apply(&rt, project, false, reuse, reuse_energy, &splices)
}

pub(super) fn apply(
    rt: &Runtime,
    mut project: Project,
    reset: bool,
    reuse: Option<Vec<String>>,
    reuse_energy: Option<Adsr>,
    splices: &[ClipSplice],
) -> Result<Vec<ValidationIssue>> {
    let before = rt.project();
    let mut seen = vec![false; project.tracks.len()];
    for &ClipSplice {
        track,
        count,
        prefix,
        suffix,
    } in splices
    {
        let old = before.tracks.get(track).ok_or("原轨道不存在")?;
        let new = project.tracks.get_mut(track).ok_or("编辑轨道不存在")?;
        if seen[track]
            || old.id != new.id
            || old.clips.len() != count
            || prefix > count
            || suffix > count - prefix
        {
            return Err("轨道或片段范围与上次更新不一致".into());
        }
        seen[track] = true;
        let mut clips = Vec::with_capacity(prefix + new.clips.len() + suffix);
        clips.extend_from_slice(&old.clips[..prefix]);
        clips.append(&mut new.clips);
        clips.extend_from_slice(&old.clips[count - suffix..]);
        new.clips = clips;
    }
    if let Some(adsr) = reuse_energy {
        let media = project.media.as_mut().ok_or("工程未关联媒体")?;
        let energy = before
            .media
            .as_ref()
            .filter(|m| m.path == media.path)
            .and_then(|m| m.energy.as_ref())
            .ok_or("请重新提取低频能量")?;
        media.energy = Some(if energy.input().adsr == adsr {
            energy.clone()
        } else {
            let mut input = energy.input().clone();
            input.adsr = adsr;
            AudioEnergy::try_from(input)?.into()
        });
    }
    if let Some(ids) = reuse {
        for t in project.tracks.iter_mut().filter(|t| ids.contains(&t.id)) {
            let frames = before
                .tracks
                .iter()
                .find(|v| v.id == t.id)
                .and_then(|v| v.legacy.clone());
            t.legacy = Some(frames.ok_or("Legacy 轨道不存在")?);
        }
    }
    let issues = validate_project(&project);
    rt.replace(project, reset)?;
    Ok(issues)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::sync::Arc;

    const MIDDLE: ClipSplice = ClipSplice {
        track: 0,
        count: 3,
        prefix: 1,
        suffix: 1,
    };

    fn demo() -> Project {
        serde_json::from_str(include_str!("../../../../examples/demo_multisong.luma")).unwrap()
    }

    #[test]
    fn splice_keeps_outer_clips_and_reuses_assets() {
        let mut p = demo();
        p.media = Some(
            serde_json::from_value(json!({
                "path": "concert.mp4", "energy": {"cutoff_hz":100, "levels":[0,127,255]}
            }))
            .unwrap(),
        );
        p.tracks[0].legacy = Some(Arc::new(vec![lumaflow_core::legacy::LegacyFrame {
            time_ms: 500.,
            channels: [[0; 4]; 10],
        }]));
        let rt = Runtime::new(p.clone());
        let mut edit = p.clone();
        let energy = edit.media.as_mut().unwrap().energy.take().unwrap();
        let legacy = edit.tracks[0].legacy.take().unwrap();
        let mut moved = edit.tracks[0].clips.remove(1);
        edit.tracks[0].clips.clear();
        let mut output = Project::empty("output").tracks.remove(0);
        output.id = "output".into();
        moved.name = "moved".into();
        output.clips.push(moved);
        edit.tracks.push(output.clone());
        let issues = apply(
            &rt,
            edit,
            false,
            Some(vec!["main".into()]),
            Some(Adsr::default()),
            &[MIDDLE],
        )
        .unwrap();
        p.tracks[0].clips.remove(1);
        p.tracks.push(output);
        assert_eq!(issues, validate_project(&p));
        let current = rt.project();
        assert_eq!(*current, p);
        assert!(Arc::ptr_eq(
            &legacy,
            current.tracks[0].legacy.as_ref().unwrap()
        ));
        assert!(Arc::ptr_eq(
            &energy,
            current.media.as_ref().unwrap().energy.as_ref().unwrap()
        ));
    }

    #[test]
    fn invalid_splices_and_locked_changes_do_not_mutate_runtime() {
        let mut p = demo();
        p.tracks[0].clips[1].locked = true;
        let rt = Runtime::new(p.clone());
        let before = rt.project();
        let mut edit = p;
        edit.tracks[0].clips.clear();
        let reject = |project: &Project, splices: &[ClipSplice]| {
            let error = apply(&rt, project.clone(), false, None, None, splices).unwrap_err();
            assert!(Arc::ptr_eq(&before, &rt.project()));
            error
        };
        assert!(reject(&edit, &[MIDDLE]).contains("locked"));
        let all = ClipSplice {
            prefix: 3,
            suffix: 0,
            ..MIDDLE
        };
        reject(&edit, &[all, all]);
        reject(&edit, &[ClipSplice { track: 1, ..all }]);
        reject(&edit, &[ClipSplice { count: 4, ..all }]);
        reject(&edit, &[ClipSplice { suffix: 1, ..all }]);
        reject(
            &edit,
            &[ClipSplice {
                prefix: usize::MAX,
                ..all
            }],
        );
        edit.tracks[0].id = "different".into();
        reject(&edit, &[all]);
    }

    #[test]
    #[ignore = "manual full-show IPC JSON, validation and runtime comparison"]
    fn project_edit_liuguang_single_move() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../examples/2025-liuguang-official-replay.luma");
        let mut project: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let before = Project::deserialize(&project).unwrap();
        let start = &mut project["tracks"][0]["clips"][0]["range"]["start_ms"];
        *start = json!(start.as_f64().unwrap() + 100.);
        let expected = Project::deserialize(&project).unwrap();
        let full = json!({ "project":project, "reset":false });
        let mut splices = Vec::new();
        for (track, t) in project["tracks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            let clips = t["clips"].as_array_mut().unwrap();
            let count = clips.len();
            clips.truncate(usize::from(track == 0));
            splices.push(json!({
                "track":track, "count":count, "prefix":0, "suffix":count - clips.len()
            }));
        }
        let delta = json!({ "project":project, "splices":splices });
        for (label, args) in [("full", full), ("delta", delta)] {
            let rt = Runtime::new(before.clone());
            let payload = serde_json::to_vec(&args).unwrap();
            let started = std::time::Instant::now();
            // Tauri parses JSON into Value before command argument extraction.
            let body: Value = serde_json::from_slice(&payload).unwrap();
            let project = Project::deserialize(&body["project"]).unwrap();
            let edits = Option::<Vec<ClipSplice>>::deserialize(&body["splices"]).unwrap();
            let decode = started.elapsed();
            let issues =
                apply(&rt, project, false, None, None, &edits.unwrap_or_default()).unwrap();
            let total = started.elapsed();
            println!(
                "{label}: {} bytes, decode {decode:?}, total {total:?}",
                payload.len()
            );
            assert_eq!(issues, validate_project(&expected));
            assert_eq!(*rt.project(), expected);
        }
    }
}
