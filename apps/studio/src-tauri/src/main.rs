#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

fn main() {
    // Keep embedded Vite files out of the command library's dependencies.
    lumaflow_studio_lib::run(tauri::generate_context!())
}
