pub mod control;
pub mod updater;

use control::FolioError;
use serde::Serialize;
use tauri::Manager;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupInfo {
    version: String,
    initial_home: Option<String>,
    default_home: String,
}

#[tauri::command]
fn startup_info(state: tauri::State<'_, StartupInfo>) -> StartupInfo {
    state.inner().clone()
}

#[tauri::command(rename_all = "camelCase")]
fn list_missions(home: String) -> Result<serde_json::Value, FolioError> {
    control::list_missions(&home)
}

#[tauri::command(rename_all = "camelCase")]
fn get_mission(home: String, mission_id: String) -> Result<serde_json::Value, FolioError> {
    control::get_mission(&home, &mission_id)
}

#[tauri::command(rename_all = "camelCase")]
fn create_mission(
    home: String,
    title: String,
    brief: String,
    workspace: String,
    criteria: Vec<String>,
) -> Result<serde_json::Value, FolioError> {
    control::create_mission(&home, &title, &brief, &workspace, &criteria)
}

#[tauri::command(rename_all = "camelCase")]
fn add_criterion(home: String, mission_id: String, text: String) -> Result<serde_json::Value, FolioError> {
    control::add_criterion(&home, &mission_id, &text)
}

#[tauri::command(rename_all = "camelCase")]
fn add_hypothesis(home: String, mission_id: String, text: String) -> Result<serde_json::Value, FolioError> {
    control::add_hypothesis(&home, &mission_id, &text)
}

#[tauri::command(rename_all = "camelCase")]
fn add_file_evidence(
    home: String,
    mission_id: String,
    title: String,
    path: String,
    note: Option<String>,
) -> Result<serde_json::Value, FolioError> {
    control::add_file_evidence(&home, &mission_id, &title, &path, note.as_deref())
}

#[tauri::command(rename_all = "camelCase")]
fn add_human_evidence(
    home: String,
    mission_id: String,
    title: String,
    statement: String,
    note: Option<String>,
) -> Result<serde_json::Value, FolioError> {
    control::add_human_evidence(&home, &mission_id, &title, &statement, note.as_deref())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "camelCase")]
fn link_evidence(
    home: String,
    mission_id: String,
    evidence_id: String,
    target_type: String,
    target_id: String,
    stance: String,
    rationale: String,
) -> Result<serde_json::Value, FolioError> {
    control::link_evidence(
        &home, &mission_id, &evidence_id, &target_type, &target_id, &stance, &rationale,
    )
}

#[tauri::command(rename_all = "camelCase")]
fn retract_link(
    home: String,
    mission_id: String,
    link_id: String,
    rationale: String,
) -> Result<serde_json::Value, FolioError> {
    control::retract_link(&home, &mission_id, &link_id, &rationale)
}

#[tauri::command(rename_all = "camelCase")]
fn retract_evidence(
    home: String,
    mission_id: String,
    evidence_id: String,
    rationale: String,
) -> Result<serde_json::Value, FolioError> {
    control::retract_evidence(&home, &mission_id, &evidence_id, &rationale)
}

#[tauri::command(rename_all = "camelCase")]
fn record_judgment(
    home: String,
    mission_id: String,
    outcome: String,
    rationale: String,
    acknowledge_open_items: bool,
) -> Result<serde_json::Value, FolioError> {
    control::record_judgment(
        &home, &mission_id, &outcome, &rationale, acknowledge_open_items,
    )
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "camelCase")]
fn plan_assignment(
    home: String,
    mission_id: String,
    role: String,
    brief: String,
    depends_on: Vec<String>,
    target_refs: Vec<String>,
) -> Result<serde_json::Value, FolioError> {
    control::plan_assignment(&home, &mission_id, &role, &brief, &depends_on, &target_refs)
}

#[tauri::command(rename_all = "camelCase")]
fn attach_run(
    home: String,
    mission_id: String,
    assignment_id: String,
    run_id: String,
) -> Result<serde_json::Value, FolioError> {
    control::attach_run(&home, &mission_id, &assignment_id, &run_id)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let package_version = env!("CARGO_PKG_VERSION").to_string();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let default_home = app
                .path()
                .document_dir()
                .or_else(|_| app.path().home_dir())
                .map(|dir| dir.join("Folio"))
                .unwrap_or_else(|_| std::path::PathBuf::from("Folio"))
                .to_string_lossy()
                .to_string();
            let initial_home = std::env::args()
                .skip(1)
                .collect::<Vec<_>>()
                .windows(2)
                .find(|pair| pair[0] == "--home")
                .map(|pair| pair[1].clone())
                .or_else(|| std::env::var("FOLIO_HOME").ok().filter(|v| !v.trim().is_empty()));
            app.manage(updater::UpdateManager::new(package_version.clone()));
            app.manage(StartupInfo {
                version: package_version.clone(),
                initial_home,
                default_home,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup_info,
            list_missions,
            get_mission,
            create_mission,
            add_criterion,
            add_hypothesis,
            add_file_evidence,
            add_human_evidence,
            link_evidence,
            retract_link,
            retract_evidence,
            record_judgment,
            plan_assignment,
            attach_run,
            updater::update_status,
            updater::update_check,
            updater::update_download,
            updater::update_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running Folio");
}
