use serde_json::Value;
use std::io::Read;
use std::path::Path;

pub fn read(changes: &Path) -> Result<Vec<Value>, String> {
    let mut input = String::new();
    if changes == Path::new("-") {
        std::io::stdin()
            .read_to_string(&mut input)
            .map_err(|e| e.to_string())?;
    } else {
        input = std::fs::read_to_string(changes)
            .map_err(|e| format!("failed to read {}: {e}", changes.display()))?;
    }
    serde_json::from_str(input.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("invalid changes JSON: {e}"))
}
