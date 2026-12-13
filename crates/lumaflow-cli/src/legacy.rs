use super::{commit_project, load_project, write_atomic};
use clap::Args;
use lumaflow_core::legacy;
use serde_json::json;
use std::{fs::File, path::PathBuf};

#[derive(Args)]
pub struct Import {
    file: PathBuf,
    csv: PathBuf,
    /// Track name, defaults to the CSV filename
    #[arg(long)]
    name: Option<String>,
}

#[derive(Args)]
pub struct Export {
    file: PathBuf,
    #[command(flatten)]
    target: CsvTarget,
}

#[derive(Args)]
pub struct CsvTarget {
    destination: PathBuf,
    /// Preview channel sources and uncovered fixture IDs without writing a file
    #[arg(long)]
    dry_run: bool,
    #[arg(long, default_value_t = 20.)]
    hz: f64,
    /// Override a prefilled slot with 0=left or 1=group:front. Use 2= to clear it.
    #[arg(long, value_name = "CHANNEL=SOURCE")]
    map: Vec<String>,
}

pub fn import(args: Import) -> Result<(), String> {
    let before = load_project(&args.file)?;
    let mut after = before.clone();
    let input = File::open(&args.csv).map_err(|e| format!("{}: {e}", args.csv.display()))?;
    let name = args
        .name
        .as_deref()
        .or_else(|| args.csv.file_stem()?.to_str())
        .unwrap_or("Legacy 10CH");
    let id = legacy::import_csv(&mut after, input, name)?;
    commit_project(&args.file, Some(&before), &after, false)?;
    println!(
        "{}",
        json!({"track":id,"duration_ms":legacy::duration_ms(&after)})
    );
    Ok(())
}

pub fn export(args: Export) -> Result<(), String> {
    let project = load_project(&args.file)?;
    export_project(&project, args.target)
}

pub fn export_project(
    project: &lumaflow_core::model::Project,
    args: CsvTarget,
) -> Result<(), String> {
    if !args
        .destination
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("csv"))
    {
        return Err("destination must end in .csv".into());
    }
    let mut sources = legacy::default_sources(project);
    for pair in args.map {
        let (slot, id) = pair
            .split_once('=')
            .ok_or("expected --map CHANNEL=SOURCE")?;
        let source = slot
            .parse::<usize>()
            .ok()
            .and_then(|i| sources.get_mut(i))
            .ok_or("channel must be 0..9")?;
        *source = (!id.is_empty()).then(|| id.to_owned());
    }
    let missing = legacy::uncovered(project, &sources)?;
    if args.dry_run {
        println!(
            "{}",
            json!({"hz":args.hz,"sources":sources,"uncovered":missing})
        );
        return Ok(());
    }
    if !missing.is_empty() {
        eprintln!("Uncovered fixtures: {}", missing.join(", "));
    }
    let mut rows = 0;
    write_atomic(&args.destination, |out| {
        rows = legacy::export_csv(project, out, args.hz, &sources)?;
        Ok(())
    })?;
    println!(
        "{}",
        json!({"rows":rows,"hz":args.hz,"sources":sources,"uncovered":missing})
    );
    Ok(())
}
