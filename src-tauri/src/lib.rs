pub mod browser_panel;
pub mod compositor;
pub mod flow_bridge;
pub mod fs_watcher;
pub mod git_ops;
pub mod kanban;
pub mod local_llm;
pub mod preview;
pub mod pty;
pub mod sidecar;
pub mod types;
pub mod updater;
pub mod workspace;

use base64::Engine as _;
use compositor::{CompositorAdapter, HyprlandCompositorAdapter};
use fs_watcher::{
    list_loop_runs, read_loop_report, reconcile_offline_completed_runs, EchoSuppressionCache,
    LoopStateCache, WorkspaceWatcher,
};
use kanban::KanbanBoardCache;
use preview::PreviewManager;
use pty::{detect_nvim_availability, NvimAvailability, PtyManager};
use sidecar::{
    create_pi_adapter_with_cancel,
    discover_provider_models_with_workspace as sidecar_discover_provider_models, list_lenses,
    publish_lens, read_lens_html, reset_pi_session, ControlSocket, DefaultTchelvisAdapter,
    PiCancellationHandle, PiSidecarAdapter, TchelvisAdapter,
};
use std::collections::HashMap;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use types::{
    AmbientEnvelope, BrowserBounds, BrowserPanelState, BrowserSnapshotResult, CaptureResult,
    CaptureSaved, CreateKanbanCardRequest, DispatchLoopOptions, FileTreeNode,
    FlowBridgeCallbackPayload, FlowGenerationResult, GitBranchDiffResult, GitBranchListResult,
    GitCommitResult, GitDeleteBranchResult, GitSwitchBranchResult, GlobalConfig, KanbanBoard,
    KanbanCard, LensInfo, LoopCheckResult, LoopInspectResult, LoopRunState, LoopWorkflowDetails,
    LoopWorkflowInfo, MarkdownFilePayload, MergeCheckResult, MergeResult, NativeRunLogLine,
    NativeRunResult, PiAuthCheckResult, PiConfigureProviderRequest, PiSetupStatus, PiTurnAck,
    PreviewStatus, ProjectConfig, ProviderModelsDiscovery, RecentWorkspace, ResumeLoopOptions,
    TchelvisLoopSyncStatus, UpdateApplyResult, UpdateCheckResult, UpdateKanbanCardRequest,
    WorkspaceInfo, WriteMarkdownResult,
};
#[cfg(feature = "desktop")]
use types::{LocalLlmChatRequest, LocalLlmChatResponse, LocalLlmProviderStatus};

const MAX_BINARY_ASSET_CACHE_BYTES: usize = 8 * 1024 * 1024; // 8 MiB
const MAX_BINARY_ASSET_ENTRY_BYTES: usize = 3 * 1024 * 1024; // 3 MiB
const MAX_BINARY_READ_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB

#[derive(Debug, Clone)]
struct BinaryAssetEntry {
    modified: Option<SystemTime>,
    len: u64,
    base64: String,
    last_used: u64,
}

/// Bounded LRU cache (max 8 MiB total, 3 MiB per entry) for base64-encoded binary workspace assets.
#[derive(Debug, Default)]
pub struct BinaryAssetCache {
    entries: HashMap<(PathBuf, String), BinaryAssetEntry>,
    total_bytes: usize,
    access_seq: u64,
}

impl BinaryAssetCache {
    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }

    pub fn get(
        &mut self,
        root: &Path,
        rel_path: &str,
        modified: Option<SystemTime>,
        len: u64,
    ) -> Option<String> {
        modified?;
        let key = (root.to_path_buf(), rel_path.to_string());
        if let Some(entry) = self.entries.get_mut(&key) {
            if entry.modified == modified && entry.len == len {
                self.access_seq += 1;
                entry.last_used = self.access_seq;
                return Some(entry.base64.clone());
            }
        }
        None
    }

    pub fn insert(
        &mut self,
        root: PathBuf,
        rel_path: String,
        modified: Option<SystemTime>,
        len: u64,
        base64: String,
    ) {
        let entry_bytes = base64.len();
        if entry_bytes > MAX_BINARY_ASSET_ENTRY_BYTES {
            return;
        }
        let key = (root, rel_path);
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.base64.len());
        }
        while self.total_bytes + entry_bytes > MAX_BINARY_ASSET_CACHE_BYTES {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.base64.len());
            }
        }
        self.access_seq += 1;
        self.total_bytes += entry_bytes;
        self.entries.insert(
            key,
            BinaryAssetEntry {
                modified,
                len,
                base64,
                last_used: self.access_seq,
            },
        );
    }
}

/// Inner shared state so `desktop_ipc` can clone `Arc<AppStateInner>` into `spawn_blocking`
/// without triggering `Drop for AppState` when blocking tasks complete.
pub struct AppStateInner {
    pub workspace_root: Mutex<Option<PathBuf>>,
    pub project_config: Mutex<Option<ProjectConfig>>,
    pub global_config: Mutex<GlobalConfig>,
    pub echo_cache: Arc<Mutex<EchoSuppressionCache>>,
    pub loop_state_cache: Mutex<LoopStateCache>,
    pub pty_manager: PtyManager,
    pub pi_adapter: Arc<Mutex<Box<dyn PiSidecarAdapter>>>,
    pub pi_cancel: PiCancellationHandle,
    pub local_llm_cancel_notify: Arc<tokio::sync::Notify>,
    pub tchelvis: Box<dyn TchelvisAdapter>,
    pub preview_manager: Arc<Mutex<PreviewManager>>,
    pub compositor: Arc<dyn CompositorAdapter>,
    pub watcher: Mutex<Option<WorkspaceWatcher>>,
    pub control_socket: Mutex<Option<ControlSocket>>,
    pub flow_bridge: Arc<flow_bridge::FlowBridgeManager>,
    pub browser_panel: Arc<browser_panel::BrowserPanelManager>,
    pub binary_asset_cache: Mutex<BinaryAssetCache>,
    pub kanban_cache: Mutex<KanbanBoardCache>,
}

/// Shared microkernel state used by both headless tests and Tauri desktop IPC.
pub struct AppState {
    inner: Arc<AppStateInner>,
}

impl Deref for AppState {
    type Target = AppStateInner;

    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

impl AppState {
    pub fn new(global_config: GlobalConfig) -> Self {
        let pi_cancel = PiCancellationHandle::default();
        let pi_adapter = create_pi_adapter_with_cancel(
            &global_config.sidecar.dpi_backend_bin,
            pi_cancel.clone(),
        );
        let tchelvis = Box::new(DefaultTchelvisAdapter {
            bin_name: global_config.sidecar.tchelvis_bin.clone(),
        });
        let compositor: Arc<dyn CompositorAdapter> = Arc::from(HyprlandCompositorAdapter::detect());
        let control_socket = ControlSocket::bind().ok();
        let echo_cache = Arc::new(Mutex::new(EchoSuppressionCache::default()));
        let flow_bridge = Arc::new(flow_bridge::FlowBridgeManager::new(Arc::clone(&echo_cache)));
        let browser_panel = Arc::new(browser_panel::BrowserPanelManager::new());

        Self {
            inner: Arc::new(AppStateInner {
                workspace_root: Mutex::new(None),
                project_config: Mutex::new(None),
                global_config: Mutex::new(global_config),
                echo_cache,
                loop_state_cache: Mutex::new(LoopStateCache::default()),
                pty_manager: PtyManager::new(),
                pi_adapter: Arc::new(Mutex::new(pi_adapter)),
                pi_cancel,
                local_llm_cancel_notify: Arc::new(tokio::sync::Notify::new()),
                tchelvis,
                preview_manager: Arc::new(Mutex::new(PreviewManager::new())),
                compositor,
                watcher: Mutex::new(None),
                control_socket: Mutex::new(control_socket),
                flow_bridge,
                browser_panel,
                binary_asset_cache: Mutex::new(BinaryAssetCache::default()),
                kanban_cache: Mutex::new(KanbanBoardCache::default()),
            }),
        }
    }
}

impl AppStateInner {
    pub fn active_root(&self) -> Result<PathBuf, String> {
        self.workspace_root
            .lock()
            .map_err(|_| "workspace_root mutex poisoned".to_string())?
            .clone()
            .ok_or_else(|| "no workspace is currently open".to_string())
    }

    pub fn default_branch(&self) -> String {
        self.project_config
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.default_branch.clone()))
            .unwrap_or_else(|| "main".to_string())
    }

    pub fn game_dir(&self) -> String {
        self.project_config
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|c| c.game_dir.clone()))
            .unwrap_or_else(|| "game".to_string())
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        if let Ok(mut pm) = self.preview_manager.lock() {
            pm.stop();
        }
        self.pty_manager.kill_all();
        if let Ok(mut pi) = self.pi_adapter.lock() {
            pi.shutdown();
        }
        if let Ok(root_guard) = self.workspace_root.lock() {
            if let Some(root) = root_guard.as_ref() {
                workspace::release_workspace_lock(root);
            }
        }
    }
}

pub fn cmd_open_workspace(state: &AppStateInner, path: String) -> Result<WorkspaceInfo, String> {
    let target = PathBuf::from(&path);
    if !target.is_dir() {
        return Err(format!("workspace path is not a directory: {path}"));
    }
    let canonical = std::fs::canonicalize(&target)
        .map_err(|e| format!("failed to canonicalize workspace path: {e}"))?;

    // Release previous workspace resources if switching.
    if let Ok(mut pm) = state.preview_manager.lock() {
        pm.stop();
    }
    state.pty_manager.kill_all();
    if let Ok(mut pi) = state.pi_adapter.lock() {
        pi.shutdown();
    }
    if let Ok(mut w) = state.watcher.lock() {
        *w = None;
    }
    if let Ok(mut cache) = state.binary_asset_cache.lock() {
        cache.clear();
    }
    if let Ok(mut cache) = state.kanban_cache.lock() {
        cache.clear();
    }
    if let Ok(prev) = state.workspace_root.lock() {
        if let Some(prev_root) = prev.as_ref() {
            workspace::release_workspace_lock(prev_root);
        }
    }

    let is_uninitialized = workspace::is_workspace_uninitialized(&canonical)?;

    let sock_path = state
        .control_socket
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.socket_path.clone()))
        .unwrap_or_else(|| PathBuf::from("headless.sock"));

    workspace::acquire_workspace_lock(&canonical, &sock_path)?;
    let project_config = workspace::resolve_project_config(&canonical)?;
    let orphan_worktrees = git_ops::list_orphan_worktrees(&canonical).unwrap_or_default();
    let offline_completed_runs = {
        let mut cache = state
            .loop_state_cache
            .lock()
            .map_err(|_| "loop_state_cache poisoned".to_string())?;
        reconcile_offline_completed_runs(&canonical, &mut cache).unwrap_or_default()
    };

    if let Ok(cfg_dir) = workspace::config_dir() {
        let _ = workspace::record_recent_workspace_in(&cfg_dir, &canonical);
    }

    *state
        .workspace_root
        .lock()
        .map_err(|_| "workspace_root poisoned".to_string())? = Some(canonical.clone());
    *state
        .project_config
        .lock()
        .map_err(|_| "project_config poisoned".to_string())? = project_config.clone();

    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workspace")
        .to_string();

    Ok(WorkspaceInfo {
        root_path: canonical.to_string_lossy().to_string(),
        name,
        is_uninitialized,
        project_config,
        orphan_worktrees,
        offline_completed_runs,
    })
}

pub fn cmd_detect_project_stack(
    state: &AppStateInner,
    persist: bool,
) -> Result<Option<ProjectConfig>, String> {
    let root = state.active_root()?;
    let detected = workspace::detect_project_stack(&root);
    if let Some(ref cfg) = detected {
        if persist {
            workspace::write_project_config(&root, cfg)?;
        }
        *state
            .project_config
            .lock()
            .map_err(|_| "project_config poisoned".to_string())? = Some(cfg.clone());
    }
    Ok(detected)
}

pub fn cmd_run_project_command(
    state: &AppStateInner,
    command: String,
    branch_name: Option<String>,
) -> Result<NativeRunResult, String> {
    let root = state.active_root()?;
    let clean = command.trim().to_string();
    if clean.is_empty() {
        return Ok(NativeRunResult {
            ok: false,
            command: clean,
            exit_code: 1,
            duration_ms: 0,
            logs: vec![NativeRunLogLine {
                level: "error".to_string(),
                line: "Command must not be empty.".to_string(),
            }],
        });
    }

    let trimmed_branch = branch_name
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
        .map(String::from);

    let run_dir = if let Some(ref br) = trimmed_branch {
        let (dir, _) = git_ops::prepare_branch_preview_worktree(&root, br)?;
        dir
    } else {
        root.clone()
    };

    let started = std::time::Instant::now();
    let output = std::process::Command::new("sh")
        .arg("-c")
        .arg(&clean)
        .current_dir(&run_dir)
        .output()
        .map_err(|e| format!("failed to execute `{clean}`: {e}"))?;

    let duration_ms = started.elapsed().as_millis() as u64;
    let exit_code = output.status.code().unwrap_or(1);
    let mut logs = Vec::new();
    if let Some(ref br) = trimmed_branch {
        logs.push(NativeRunLogLine {
            level: "info".to_string(),
            line: format!("[branch: {br}] cwd: {}", run_dir.display()),
        });
    }
    logs.push(NativeRunLogLine {
        level: "info".to_string(),
        line: format!("$ {clean}"),
    });
    for line in String::from_utf8_lossy(&output.stdout).lines().take(200) {
        if !line.trim().is_empty() {
            logs.push(NativeRunLogLine {
                level: "info".to_string(),
                line: line.to_string(),
            });
        }
    }
    for line in String::from_utf8_lossy(&output.stderr).lines().take(200) {
        if !line.trim().is_empty() {
            logs.push(NativeRunLogLine {
                level: if output.status.success() {
                    "warn".to_string()
                } else {
                    "error".to_string()
                },
                line: line.to_string(),
            });
        }
    }

    Ok(NativeRunResult {
        ok: output.status.success(),
        command: clean,
        exit_code,
        duration_ms,
        logs,
    })
}

pub fn cmd_list_recent_workspaces() -> Result<Vec<RecentWorkspace>, String> {
    let cfg_dir = workspace::config_dir()?;
    workspace::list_recent_workspaces_in(&cfg_dir)
}

pub fn cmd_get_workspace_tree(state: &AppStateInner) -> Result<Vec<FileTreeNode>, String> {
    let root = state.active_root()?;
    workspace::build_workspace_tree(&root)
}

pub fn cmd_read_markdown_file(
    state: &AppStateInner,
    rel_path: String,
) -> Result<MarkdownFilePayload, String> {
    let root = state.active_root()?;
    workspace::read_markdown_file(&root, &rel_path)
}

pub fn cmd_read_binary_file(state: &AppStateInner, rel_path: String) -> Result<String, String> {
    let root = state.active_root()?;
    let abs = workspace::canonicalize_in_workspace(&root, &rel_path)?;
    let meta = std::fs::metadata(&abs).map_err(|e| format!("failed to stat {rel_path}: {e}"))?;
    if meta.len() > MAX_BINARY_READ_BYTES {
        return Err(format!(
            "file {rel_path} exceeds maximum preview size ({} > {MAX_BINARY_READ_BYTES} bytes)",
            meta.len()
        ));
    }
    let modified = meta.modified().ok();
    let len = meta.len();
    if let Ok(mut cache) = state.binary_asset_cache.lock() {
        if let Some(cached) = cache.get(&root, &rel_path, modified, len) {
            return Ok(cached);
        }
    }
    let bytes = std::fs::read(&abs).map_err(|e| format!("failed to read {rel_path}: {e}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    if let Ok(mut cache) = state.binary_asset_cache.lock() {
        cache.insert(root, rel_path, modified, len, encoded.clone());
    }
    Ok(encoded)
}

pub fn cmd_write_markdown_file(
    state: &AppStateInner,
    rel_path: String,
    content: String,
) -> Result<WriteMarkdownResult, String> {
    let root = state.active_root()?;
    let res = workspace::write_markdown_file(&root, &rel_path, &content)?;
    if let Ok(mut cache) = state.echo_cache.lock() {
        cache.record_write(&res.rel_path, res.sha256.clone());
    }
    Ok(res)
}

pub fn cmd_save_layout(state: &AppStateInner, layout_json: String) -> Result<(), String> {
    let root = state.active_root()?;
    workspace::save_layout(&root, &layout_json)
}

pub fn cmd_load_layout(state: &AppStateInner) -> Result<Option<String>, String> {
    let root = state.active_root()?;
    workspace::load_layout(&root)
}

pub fn cmd_list_presets(state: &AppStateInner) -> Result<Vec<String>, String> {
    let root = state.active_root()?;
    workspace::list_presets(&root)
}

pub fn cmd_load_preset(state: &AppStateInner, name: String) -> Result<String, String> {
    let root = state.active_root()?;
    workspace::load_preset(&root, &name)
}

pub fn cmd_pty_spawn_with_cb<F>(
    state: &AppStateInner,
    cols: u16,
    rows: u16,
    on_output: F,
) -> Result<String, String>
where
    F: FnMut(String, String) + Send + 'static,
{
    let root = state.active_root()?;
    state.pty_manager.spawn(&root, cols, rows, on_output)
}

pub fn cmd_check_nvim_available() -> NvimAvailability {
    detect_nvim_availability()
}

pub fn cmd_pty_spawn_editor_with_cb<F, E>(
    state: &AppStateInner,
    rel_path: String,
    cols: u16,
    rows: u16,
    on_output: F,
    on_exit: E,
) -> Result<String, String>
where
    F: FnMut(String, String) + Send + 'static,
    E: FnMut(String) + Send + 'static,
{
    let root = state.active_root()?;
    let availability = detect_nvim_availability();
    let bin_path = availability.bin_path.ok_or_else(|| {
        "Neovim (nvim) não encontrado no PATH. Instale o Neovim ou use o editor integrado."
            .to_string()
    })?;

    let trimmed = rel_path.trim();
    let args = if trimmed.is_empty() {
        vec![".".to_string()]
    } else {
        let abs = workspace::canonicalize_in_workspace(&root, trimmed)?;
        vec!["--".to_string(), abs.to_string_lossy().to_string()]
    };

    state
        .pty_manager
        .spawn_program(&root, &bin_path, &args, cols, rows, on_output, on_exit)
}

pub fn cmd_pty_write(state: &AppStateInner, session_id: String, data: String) -> Result<(), String> {
    state.pty_manager.write(&session_id, &data)
}

pub fn cmd_pty_resize(
    state: &AppStateInner,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    state.pty_manager.resize(&session_id, cols, rows)
}

pub fn cmd_pty_kill(state: &AppStateInner, session_id: String) -> Result<(), String> {
    state.pty_manager.kill(&session_id)
}

pub fn cmd_pi_send_message(
    state: &AppStateInner,
    envelope: AmbientEnvelope,
) -> Result<PiTurnAck, String> {
    let root = state.active_root()?;
    state.pi_cancel.reset_for_new_turn();
    let mut pi = state
        .pi_adapter
        .lock()
        .map_err(|_| "pi_adapter mutex poisoned".to_string())?;
    pi.send_message(&root, &envelope)
}

pub fn cmd_pi_cancel_turn(state: &AppStateInner) {
    state.pi_cancel.cancel();
    state.local_llm_cancel_notify.notify_waiters();
}

pub fn cmd_pi_reset_session(state: &AppStateInner) -> Result<usize, String> {
    cmd_pi_cancel_turn(state);
    let root = state.active_root()?;
    reset_pi_session(&root)
}

fn configured_pi_bin_name(state: &AppStateInner) -> String {
    state
        .global_config
        .lock()
        .map(|c| c.sidecar.dpi_backend_bin.clone())
        .unwrap_or_else(|_| "pi".to_string())
}

pub fn cmd_pi_get_setup_status(state: &AppStateInner) -> Result<PiSetupStatus, String> {
    let bin_name = configured_pi_bin_name(state);
    sidecar::get_pi_setup_status(&bin_name)
}

pub fn cmd_pi_check_provider(state: &AppStateInner, provider: String) -> Result<PiAuthCheckResult, String> {
    let bin_name = configured_pi_bin_name(state);
    sidecar::check_pi_provider(&bin_name, &provider)
}

pub fn cmd_pi_configure_provider(
    state: &AppStateInner,
    req: PiConfigureProviderRequest,
) -> Result<PiSetupStatus, String> {
    let bin_name = configured_pi_bin_name(state);
    let status = sidecar::configure_pi_provider(&bin_name, &req)?;
    if status.pi_available {
        if let Ok(mut pi) = state.pi_adapter.lock() {
            if pi.mode() == "offline" {
                *pi = create_pi_adapter_with_cancel(&bin_name, state.pi_cancel.clone());
            }
        }
    }
    Ok(status)
}

pub fn cmd_pi_logout_provider(state: &AppStateInner, provider: String) -> Result<PiSetupStatus, String> {
    let bin_name = configured_pi_bin_name(state);
    sidecar::logout_pi_provider(&bin_name, &provider)
}

pub fn cmd_save_capture(
    state: &AppStateInner,
    filename: String,
    bytes_base64: String,
) -> Result<CaptureSaved, String> {
    let root = state.active_root()?;
    let quota = state
        .global_config
        .lock()
        .map(|c| c.general.capture_quota_bytes)
        .unwrap_or(workspace::DEFAULT_CAPTURE_QUOTA_BYTES);
    workspace::save_capture(&root, &filename, &bytes_base64, quota)
}

pub fn cmd_list_lenses(state: &AppStateInner) -> Result<Vec<LensInfo>, String> {
    let root = state.active_root()?;
    list_lenses(&root)
}

pub fn cmd_read_lens_html(state: &AppStateInner, lens_id: String) -> Result<String, String> {
    let root = state.active_root()?;
    read_lens_html(&root, &lens_id)
}

pub fn cmd_publish_lens(
    state: &AppStateInner,
    lens_id: String,
    title: String,
    html_content: String,
) -> Result<LensInfo, String> {
    let root = state.active_root()?;
    publish_lens(&root, &lens_id, &title, &html_content)
}

pub fn cmd_list_loop_workflows(state: &AppStateInner) -> Result<Vec<LoopWorkflowInfo>, String> {
    let root = state.active_root()?;
    state.tchelvis.list_workflows(&root)
}

pub fn cmd_inspect_loop_workflow(
    state: &AppStateInner,
    workflow: String,
) -> Result<LoopWorkflowDetails, String> {
    let root = state.active_root()?;
    state.tchelvis.inspect_workflow(&root, &workflow)
}

pub fn cmd_confirm_loop_models(state: &AppStateInner, workflow: String) -> Result<String, String> {
    let root = state.active_root()?;
    state.tchelvis.confirm_workflow_models(&root, &workflow)
}

pub fn cmd_discover_provider_models(
    state: &AppStateInner,
    provider: String,
) -> Result<ProviderModelsDiscovery, String> {
    let root = state
        .workspace_root
        .lock()
        .ok()
        .and_then(|g| g.clone());
    sidecar_discover_provider_models(&provider, root.as_deref())
}

pub fn cmd_sync_tchelvis_loops(
    state: &AppStateInner,
    auto_update: bool,
) -> Result<TchelvisLoopSyncStatus, String> {
    let root = state
        .workspace_root
        .lock()
        .map_err(|_| "workspace_root mutex poisoned".to_string())?
        .clone();
    let has_running_loops = if let Some(ref ws_root) = root {
        let mut cache = state
            .loop_state_cache
            .lock()
            .map_err(|_| "loop_state_cache poisoned".to_string())?;
        list_loop_runs(ws_root, &mut cache)
            .map(|runs| runs.iter().any(|r| r.status == "running"))
            .unwrap_or(false)
    } else {
        false
    };
    state
        .tchelvis
        .sync_tchelvis_loops(root.as_deref(), auto_update, has_running_loops)
}

pub fn cmd_create_loop_workflow(
    state: &AppStateInner,
    name: String,
    stages: Vec<String>,
    description: Option<String>,
) -> Result<LoopWorkflowInfo, String> {
    let root = state.active_root()?;
    state
        .tchelvis
        .create_workflow(&root, &name, &stages, description.as_deref())
}

pub fn cmd_kanban_get_board(state: &AppStateInner) -> Result<KanbanBoard, String> {
    let root = state.active_root()?;
    kanban::load_kanban_board_cached(&root, &state.kanban_cache)
}

pub fn cmd_kanban_create_card(
    state: &AppStateInner,
    req: CreateKanbanCardRequest,
) -> Result<KanbanCard, String> {
    let root = state.active_root()?;
    kanban::create_kanban_card_cached(&root, req, &state.echo_cache, &state.kanban_cache)
}

pub fn cmd_kanban_update_card(
    state: &AppStateInner,
    req: UpdateKanbanCardRequest,
) -> Result<KanbanCard, String> {
    let root = state.active_root()?;
    kanban::update_kanban_card_cached(&root, req, &state.echo_cache, &state.kanban_cache)
}

pub fn cmd_kanban_move_card(
    state: &AppStateInner,
    card_id: String,
    target_column_id: String,
    target_index: Option<usize>,
) -> Result<KanbanBoard, String> {
    let root = state.active_root()?;
    kanban::move_kanban_card_cached(
        &root,
        &card_id,
        &target_column_id,
        target_index,
        &state.echo_cache,
        &state.kanban_cache,
    )
}

pub fn cmd_kanban_delete_card(
    state: &AppStateInner,
    card_id: String,
) -> Result<KanbanBoard, String> {
    let root = state.active_root()?;
    kanban::delete_kanban_card_cached(&root, &card_id, &state.echo_cache, &state.kanban_cache)
}

pub fn cmd_kanban_create_column(
    state: &AppStateInner,
    title: String,
) -> Result<KanbanBoard, String> {
    let root = state.active_root()?;
    kanban::create_kanban_column_cached(&root, &title, &state.echo_cache, &state.kanban_cache)
}

pub fn cmd_kanban_delete_column(
    state: &AppStateInner,
    column_id: String,
) -> Result<KanbanBoard, String> {
    let root = state.active_root()?;
    kanban::delete_kanban_column_cached(&root, &column_id, &state.echo_cache, &state.kanban_cache)
}

pub fn cmd_check_loop(
    state: &AppStateInner,
    workflow: String,
    use_overrides: Option<Vec<String>>,
    live: Option<bool>,
) -> Result<LoopCheckResult, String> {
    let root = state.active_root()?;
    state.tchelvis.check_loop(
        &root,
        &workflow,
        &use_overrides.unwrap_or_default(),
        live.unwrap_or(false),
    )
}

pub fn cmd_list_loop_runs(state: &AppStateInner) -> Result<Vec<LoopRunState>, String> {
    let root = state.active_root()?;
    let mut cache = state
        .loop_state_cache
        .lock()
        .map_err(|_| "loop_state_cache poisoned".to_string())?;
    list_loop_runs(&root, &mut cache)
}

pub fn cmd_read_loop_report(state: &AppStateInner, run_id: String) -> Result<String, String> {
    let root = state.active_root()?;
    match read_loop_report(&root, &run_id) {
        Ok(html) => Ok(html),
        Err(_) => {
            let md = state.tchelvis.read_loop_report_markdown(&root, &run_id)?;
            Ok(crate::fs_watcher::render_markdown_report_html(&md))
        }
    }
}

pub fn cmd_read_loop_logs(
    state: &AppStateInner,
    run_id: String,
    stage: Option<String>,
) -> Result<String, String> {
    let root = state.active_root()?;
    state
        .tchelvis
        .read_loop_logs(&root, &run_id, stage.as_deref())
}

pub fn cmd_read_loop_diff(state: &AppStateInner, run_id: String) -> Result<String, String> {
    let root = state.active_root()?;
    state.tchelvis.read_loop_diff(&root, &run_id)
}

pub fn cmd_dispatch_loop(
    state: &AppStateInner,
    workflow: String,
    title: String,
    spec_markdown: String,
    options: Option<DispatchLoopOptions>,
) -> Result<LoopRunState, String> {
    let root = state.active_root()?;
    state.tchelvis.dispatch_loop(
        &root,
        &workflow,
        &title,
        &spec_markdown,
        &options.unwrap_or_default(),
    )
}

pub fn cmd_read_loop_spec(state: &AppStateInner, run_id: String) -> Result<String, String> {
    let root = state.active_root()?;
    state.tchelvis.read_loop_spec(&root, &run_id)
}

pub fn cmd_inspect_loop(
    state: &AppStateInner,
    run_id: String,
) -> Result<LoopInspectResult, String> {
    let root = state.active_root()?;
    state.tchelvis.inspect_loop(&root, &run_id)
}

pub fn cmd_read_loop_artifact(
    state: &AppStateInner,
    run_id: String,
    artifact_name: String,
) -> Result<String, String> {
    let root = state.active_root()?;
    state
        .tchelvis
        .read_loop_artifact(&root, &run_id, &artifact_name)
}

pub fn cmd_resume_loop(
    state: &AppStateInner,
    run_id: String,
    extra_instruction: Option<String>,
    options: Option<DispatchLoopOptions>,
    resume_options: Option<ResumeLoopOptions>,
) -> Result<LoopRunState, String> {
    let root = state.active_root()?;
    state.tchelvis.resume_loop(
        &root,
        &run_id,
        extra_instruction.as_deref(),
        &options.unwrap_or_default(),
        resume_options.as_ref(),
    )
}

pub fn cmd_stop_loop(state: &AppStateInner, run_id: String) -> Result<(), String> {
    let root = state.active_root()?;
    state.tchelvis.stop_loop(&root, &run_id)
}

struct PreviewStartParams {
    root: PathBuf,
    game_dir: String,
    preferred_engine: Option<String>,
    timeout_ms: u64,
    width: u32,
    height: u32,
    pm: Arc<Mutex<PreviewManager>>,
    compositor: Arc<dyn CompositorAdapter>,
}

fn collect_preview_start_params(state: &AppStateInner) -> Result<PreviewStartParams, String> {
    let root = state.active_root()?;
    let game_dir = state.game_dir();
    let preferred_engine = state
        .project_config
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|c| c.engine.clone()));
    let (timeout_ms, width, height) = state
        .global_config
        .lock()
        .map(|c| {
            (
                c.preview.healthcheck_timeout_ms,
                c.compositor.preview_width,
                c.compositor.preview_height,
            )
        })
        .unwrap_or((10_000, 1280, 720));
    Ok(PreviewStartParams {
        root,
        game_dir,
        preferred_engine,
        timeout_ms,
        width,
        height,
        pm: Arc::clone(&state.preview_manager),
        compositor: Arc::clone(&state.compositor),
    })
}

fn run_preview_start(
    params: PreviewStartParams,
    mode: String,
    worktree_path: Option<String>,
) -> Result<PreviewStatus, String> {
    let wt_path = worktree_path.as_deref().map(Path::new);
    let base = wt_path.unwrap_or(params.root.as_path());
    let mut pm = params
        .pm
        .lock()
        .map_err(|_| "preview_manager mutex poisoned".to_string())?;

    match mode.as_str() {
        "main" | "staging" => {
            let has_godot =
                preview::resolve_godot_project_dir(base, &params.game_dir).is_some();
            let has_web = preview::resolve_web_project_dir(base, &params.game_dir).is_some();
            let pref = params.preferred_engine.as_deref();
            let engine = if matches!(pref, Some("web" | "vite")) && has_web {
                "web"
            } else if has_godot {
                "godot"
            } else if has_web {
                "web"
            } else {
                return Err(format!(
                    "No Godot (project.godot) or Web (package.json with \"dev\" script) project found in {}",
                    base.display()
                ));
            };
            if engine == "web" {
                pm.start_web(
                    &mode,
                    &params.root,
                    wt_path,
                    &params.game_dir,
                    Duration::from_millis(params.timeout_ms),
                    params.compositor.as_ref(),
                )
            } else {
                pm.start_godot(
                    &mode,
                    &params.root,
                    wt_path,
                    &params.game_dir,
                    params.width,
                    params.height,
                    params.compositor.as_ref(),
                )
            }
        }
        "web" | "vite" => {
            let logical_mode = if wt_path.is_some() { "staging" } else { "main" };
            pm.start_web(
                logical_mode,
                &params.root,
                wt_path,
                &params.game_dir,
                Duration::from_millis(params.timeout_ms),
                params.compositor.as_ref(),
            )
        }
        "godot" => {
            let logical_mode = if wt_path.is_some() { "staging" } else { "main" };
            pm.start_godot(
                logical_mode,
                &params.root,
                wt_path,
                &params.game_dir,
                params.width,
                params.height,
                params.compositor.as_ref(),
            )
        }
        _ => Err(format!("unsupported preview mode: {mode}")),
    }
}

pub fn cmd_preview_start(
    state: &AppStateInner,
    mode: String,
    worktree_path: Option<String>,
) -> Result<PreviewStatus, String> {
    let params = collect_preview_start_params(state)?;
    run_preview_start(params, mode, worktree_path)
}

pub fn cmd_preview_start_branch(
    state: &AppStateInner,
    branch_name: String,
) -> Result<PreviewStatus, String> {
    let params = collect_preview_start_params(state)?;
    let (target_dir, is_worktree) =
        git_ops::prepare_branch_preview_worktree(&params.root, &branch_name)?;
    if is_worktree {
        run_preview_start(
            params,
            "staging".to_string(),
            Some(target_dir.to_string_lossy().to_string()),
        )
    } else {
        run_preview_start(params, "main".to_string(), None)
    }
}

pub fn cmd_preview_stop(state: &AppStateInner) -> Result<(), String> {
    let mut pm = state
        .preview_manager
        .lock()
        .map_err(|_| "preview_manager mutex poisoned".to_string())?;
    pm.stop();
    Ok(())
}

pub fn cmd_preview_capture(state: &AppStateInner) -> Result<CaptureResult, String> {
    let root = state.active_root()?;
    let pm = state
        .preview_manager
        .lock()
        .map_err(|_| "preview_manager mutex poisoned".to_string())?;
    pm.capture(&root, state.compositor.as_ref())
}

pub fn cmd_git_check_worktree_merge(
    state: &AppStateInner,
    run_id: String,
) -> Result<MergeCheckResult, String> {
    let root = state.active_root()?;
    let target_branch = git_ops::current_branch(&root)
        .ok()
        .flatten()
        .unwrap_or_else(|| state.default_branch());
    git_ops::check_worktree_merge(&root, &run_id, &target_branch)
}

pub fn cmd_git_merge_worktree(
    state: &AppStateInner,
    run_id: String,
    stash_dirty: bool,
) -> Result<MergeResult, String> {
    let root = state.active_root()?;
    if let Ok(mut pm) = state.preview_manager.lock() {
        pm.stop();
    }
    let target_branch = git_ops::current_branch(&root)
        .ok()
        .flatten()
        .unwrap_or_else(|| state.default_branch());
    git_ops::merge_worktree(&root, &run_id, &target_branch, stash_dirty)
}

pub fn cmd_git_list_branches(state: &AppStateInner) -> Result<GitBranchListResult, String> {
    let root = state.active_root()?;
    git_ops::list_branches(&root)
}

pub fn cmd_git_switch_branch(
    state: &AppStateInner,
    branch_name: String,
) -> Result<GitSwitchBranchResult, String> {
    let root = state.active_root()?;
    if let Ok(mut pm) = state.preview_manager.lock() {
        pm.stop();
    }
    git_ops::switch_branch(&root, &branch_name)
}

pub fn cmd_git_create_branch(
    state: &AppStateInner,
    branch_name: String,
    from_ref: Option<String>,
) -> Result<GitSwitchBranchResult, String> {
    let root = state.active_root()?;
    if let Ok(mut pm) = state.preview_manager.lock() {
        pm.stop();
    }
    git_ops::create_branch(&root, &branch_name, from_ref.as_deref())
}

pub fn cmd_git_diff_branch(
    state: &AppStateInner,
    branch_name: String,
) -> Result<GitBranchDiffResult, String> {
    let root = state.active_root()?;
    git_ops::diff_branch(&root, &branch_name, &state.default_branch())
}

pub fn cmd_git_check_branch_merge(
    state: &AppStateInner,
    branch_name: String,
) -> Result<MergeCheckResult, String> {
    let root = state.active_root()?;
    git_ops::check_branch_merge(&root, &branch_name, &state.default_branch())
}

pub fn cmd_git_merge_branch(
    state: &AppStateInner,
    branch_name: String,
    stash_dirty: bool,
) -> Result<MergeResult, String> {
    let root = state.active_root()?;
    if let Ok(mut pm) = state.preview_manager.lock() {
        pm.stop();
    }
    let _ = git_ops::cleanup_branch_preview_worktree(&root);
    git_ops::merge_branch(&root, &branch_name, &state.default_branch(), stash_dirty)
}

pub fn cmd_git_commit(
    state: &AppStateInner,
    message: String,
    stage_all: bool,
) -> Result<GitCommitResult, String> {
    let root = state.active_root()?;
    git_ops::commit_changes(&root, &message, stage_all)
}

pub fn cmd_git_delete_branch(
    state: &AppStateInner,
    branch_name: String,
) -> Result<GitDeleteBranchResult, String> {
    let root = state.active_root()?;
    git_ops::delete_clean_branch(&root, &branch_name, &state.default_branch())
}

pub fn cmd_git_read_file_at_ref(
    state: &AppStateInner,
    git_ref: String,
    rel_path: String,
) -> Result<Option<String>, String> {
    let root = state.active_root()?;
    git_ops::read_file_at_ref(&root, &git_ref, &rel_path)
}

pub fn cmd_git_discard_changes(
    state: &AppStateInner,
    rel_path: Option<String>,
) -> Result<usize, String> {
    let root = state.active_root()?;
    git_ops::discard_changes(&root, rel_path.as_deref())
}

pub fn cmd_git_list_orphan_worktrees(state: &AppStateInner) -> Result<Vec<String>, String> {
    let root = state.active_root()?;
    git_ops::list_orphan_worktrees(&root)
}

pub fn cmd_git_cleanup_worktree(state: &AppStateInner, run_id: String) -> Result<(), String> {
    let root = state.active_root()?;
    git_ops::cleanup_worktree(&root, &run_id)
}

pub fn cmd_check_for_updates(channel: Option<String>) -> Result<UpdateCheckResult, String> {
    updater::check_for_updates(channel.as_deref())
}

pub fn cmd_cancel_update_check() {
    updater::cancel_update_check();
}

pub fn cmd_apply_update(channel: Option<String>) -> Result<UpdateApplyResult, String> {
    updater::apply_update(channel.as_deref())
}

pub fn cmd_flow_bridge_result(
    state: &AppStateInner,
    job_id: String,
    status: String,
    image_bytes: Option<Vec<u8>>,
    image_base64: Option<String>,
    token: Option<String>,
    error: Option<String>,
) -> Result<FlowGenerationResult, String> {
    state.flow_bridge.resolve_job(
        FlowBridgeCallbackPayload {
            job_id,
            token,
            status,
            image_base64,
            image_bytes,
            mime_type: None,
            error,
        },
        false,
    )
}

pub async fn cmd_dispatch_flow_generation<D: flow_bridge::FlowBrowserDriver>(
    state: &AppStateInner,
    driver: &D,
    prompt: String,
    save_path: String,
    aspect_ratio: Option<String>,
    timeout_secs: Option<u64>,
) -> Result<FlowGenerationResult, String> {
    let root = state.active_root()?;
    let img_cfg = state
        .global_config
        .lock()
        .map(|g| g.image_generation.clone())
        .unwrap_or_default();
    flow_bridge::dispatch_flow_generation_with_driver(
        Arc::clone(&state.flow_bridge),
        driver,
        &root,
        &img_cfg,
        prompt,
        save_path,
        aspect_ratio,
        timeout_secs,
    )
    .await
}

pub fn cmd_browser_navigate<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
    url: String,
    bounds: Option<BrowserBounds>,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.navigate(driver, &url, bounds)
}

pub fn cmd_browser_sync_bounds<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
    bounds: BrowserBounds,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.sync_bounds(driver, bounds)
}

pub fn cmd_browser_set_visible<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
    visible: bool,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.set_visible(driver, visible)
}

pub fn cmd_browser_go_back<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.go_back(driver)
}

pub fn cmd_browser_go_forward<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.go_forward(driver)
}

pub fn cmd_browser_reload<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.reload(driver)
}

pub fn cmd_browser_close<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
) -> Result<BrowserPanelState, String> {
    state.browser_panel.close(driver)
}

pub fn cmd_browser_get_state(state: &AppStateInner) -> Result<BrowserPanelState, String> {
    state.browser_panel.get_state()
}

pub fn cmd_browser_capture_snapshot<D: browser_panel::BrowserChildDriver>(
    state: &AppStateInner,
    driver: &D,
    bounds: Option<BrowserBounds>,
) -> Result<BrowserSnapshotResult, String> {
    state.browser_panel.capture_snapshot(driver, bounds)
}

#[cfg(feature = "desktop")]
mod desktop_ipc {
    use super::*;
    use tauri::{Emitter, Manager, State};
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_fs::FsExt;

    async fn run_blocking<F, T>(state: &State<'_, AppState>, f: F) -> Result<T, String>
    where
        F: FnOnce(&AppStateInner) -> Result<T, String> + Send + 'static,
        T: Send + 'static,
    {
        let inner = Arc::clone(&state.inner);
        tokio::task::spawn_blocking(move || f(&inner))
            .await
            .map_err(|e| format!("blocking task failed: {e}"))?
    }

    #[tauri::command]
    pub async fn open_workspace(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        path: String,
    ) -> Result<WorkspaceInfo, String> {
        let info = run_blocking(&state, move |s| cmd_open_workspace(s, path)).await?;
        let root = PathBuf::from(&info.root_path);
        let _ = app.fs_scope().allow_directory(&root, true);
        let _ = app.asset_protocol_scope().allow_directory(&root, true);

        let root_for_emit = root.clone();
        let app_handle = app.clone();
        run_blocking(&state, move |s| {
            let watcher =
                WorkspaceWatcher::start(root, Arc::clone(&s.echo_cache), move |paths| {
                    let mut seen = std::collections::HashSet::with_capacity(paths.len());
                    let mut loops_updated = false;
                    let mut kanban_updated = false;
                    for rel_path in paths {
                        if !seen.insert(rel_path.clone()) {
                            continue;
                        }
                        if rel_path.starts_with(".loops/") {
                            loops_updated = true;
                        }
                        if rel_path == ".hub/kanban.json" {
                            kanban_updated = true;
                        }
                        let kind = if root_for_emit.join(&rel_path).exists() {
                            "modify"
                        } else {
                            "remove"
                        };
                        let _ = app_handle.emit(
                            "fs://changed",
                            serde_json::json!({
                                "rel_path": rel_path,
                                "kind": kind,
                            }),
                        );
                    }
                    if loops_updated {
                        let _ = app_handle.emit("loops://updated", ());
                    }
                    if kanban_updated {
                        let _ = app_handle.emit("kanban://updated", ());
                    }
                })?;
            if let Ok(mut w) = s.watcher.lock() {
                *w = Some(watcher);
            }
            Ok(())
        })
        .await?;
        Ok(info)
    }

    #[tauri::command]
    pub fn list_recent_workspaces() -> Result<Vec<RecentWorkspace>, String> {
        cmd_list_recent_workspaces()
    }

    #[tauri::command]
    pub async fn get_workspace_tree(state: State<'_, AppState>) -> Result<Vec<FileTreeNode>, String> {
        run_blocking(&state, cmd_get_workspace_tree).await
    }

    #[tauri::command]
    pub async fn read_markdown_file(
        state: State<'_, AppState>,
        rel_path: String,
    ) -> Result<MarkdownFilePayload, String> {
        run_blocking(&state, move |s| cmd_read_markdown_file(s, rel_path)).await
    }

    #[tauri::command]
    pub async fn read_binary_file(
        state: State<'_, AppState>,
        rel_path: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_binary_file(s, rel_path)).await
    }

    #[tauri::command]
    pub async fn write_markdown_file(
        state: State<'_, AppState>,
        rel_path: String,
        content: String,
    ) -> Result<WriteMarkdownResult, String> {
        run_blocking(&state, move |s| cmd_write_markdown_file(s, rel_path, content)).await
    }

    #[tauri::command]
    pub fn save_layout(state: State<'_, AppState>, layout_json: String) -> Result<(), String> {
        cmd_save_layout(&state, layout_json)
    }

    #[tauri::command]
    pub fn load_layout(state: State<'_, AppState>) -> Result<Option<String>, String> {
        cmd_load_layout(&state)
    }

    #[tauri::command]
    pub fn list_presets(state: State<'_, AppState>) -> Result<Vec<String>, String> {
        cmd_list_presets(&state)
    }

    #[tauri::command]
    pub fn load_preset(state: State<'_, AppState>, name: String) -> Result<String, String> {
        cmd_load_preset(&state, name)
    }

    #[tauri::command]
    pub fn pty_spawn(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        cols: u16,
        rows: u16,
    ) -> Result<String, String> {
        cmd_pty_spawn_with_cb(&state, cols, rows, move |session_id, data| {
            let _ = app.emit(
                "pty://output",
                serde_json::json!({ "session_id": session_id, "data": data }),
            );
        })
    }

    #[tauri::command]
    pub fn check_nvim_available() -> NvimAvailability {
        cmd_check_nvim_available()
    }

    #[tauri::command]
    pub fn pty_spawn_editor(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        rel_path: String,
        cols: u16,
        rows: u16,
    ) -> Result<String, String> {
        let app_for_out = app.clone();
        let app_for_exit = app;
        cmd_pty_spawn_editor_with_cb(
            &state,
            rel_path,
            cols,
            rows,
            move |session_id, data| {
                let _ = app_for_out.emit(
                    "pty://output",
                    serde_json::json!({ "session_id": session_id, "data": data }),
                );
            },
            move |session_id| {
                let _ = app_for_exit.emit(
                    "pty://exit",
                    serde_json::json!({ "session_id": session_id }),
                );
            },
        )
    }

    #[tauri::command]
    pub fn pty_write(
        state: State<'_, AppState>,
        session_id: String,
        data: String,
    ) -> Result<(), String> {
        cmd_pty_write(&state, session_id, data)
    }

    #[tauri::command]
    pub fn pty_resize(
        state: State<'_, AppState>,
        session_id: String,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        cmd_pty_resize(&state, session_id, cols, rows)
    }

    #[tauri::command]
    pub fn pty_kill(state: State<'_, AppState>, session_id: String) -> Result<(), String> {
        cmd_pty_kill(&state, session_id)
    }

    #[tauri::command]
    pub async fn pi_send_message(
        state: State<'_, AppState>,
        envelope: AmbientEnvelope,
    ) -> Result<PiTurnAck, String> {
        let root = state.active_root()?;
        state.pi_cancel.reset_for_new_turn();
        let pi_adapter = Arc::clone(&state.pi_adapter);
        tokio::task::spawn_blocking(move || {
            let mut pi = pi_adapter
                .lock()
                .map_err(|_| "pi_adapter mutex poisoned".to_string())?;
            pi.send_message(&root, &envelope)
        })
        .await
        .map_err(|e| format!("pi_send_message task failed: {e}"))?
    }

    #[tauri::command]
    pub fn pi_cancel_turn(state: State<'_, AppState>) {
        cmd_pi_cancel_turn(&state);
    }

    #[tauri::command]
    pub async fn pi_reset_session(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
        let archived = run_blocking(&state, cmd_pi_reset_session).await?;
        Ok(serde_json::json!({ "archived_files": archived }))
    }

    #[tauri::command]
    pub async fn pi_get_setup_status(state: State<'_, AppState>) -> Result<PiSetupStatus, String> {
        let bin_name = configured_pi_bin_name(&state);
        tokio::task::spawn_blocking(move || sidecar::get_pi_setup_status(&bin_name))
            .await
            .map_err(|e| format!("pi_get_setup_status task failed: {e}"))?
    }

    #[tauri::command]
    pub async fn pi_check_provider(
        state: State<'_, AppState>,
        provider: String,
    ) -> Result<PiAuthCheckResult, String> {
        let bin_name = configured_pi_bin_name(&state);
        tokio::task::spawn_blocking(move || sidecar::check_pi_provider(&bin_name, &provider))
            .await
            .map_err(|e| format!("pi_check_provider task failed: {e}"))?
    }

    #[tauri::command]
    pub fn pi_configure_provider(
        state: State<'_, AppState>,
        req: PiConfigureProviderRequest,
    ) -> Result<PiSetupStatus, String> {
        cmd_pi_configure_provider(&state, req)
    }

    #[tauri::command]
    pub fn pi_logout_provider(
        state: State<'_, AppState>,
        provider: String,
    ) -> Result<PiSetupStatus, String> {
        cmd_pi_logout_provider(&state, provider)
    }

    #[tauri::command]
    pub async fn save_capture(
        state: State<'_, AppState>,
        filename: String,
        bytes_base64: String,
    ) -> Result<CaptureSaved, String> {
        run_blocking(&state, move |s| cmd_save_capture(s, filename, bytes_base64)).await
    }

    #[tauri::command]
    pub async fn list_lenses(state: State<'_, AppState>) -> Result<Vec<LensInfo>, String> {
        run_blocking(&state, cmd_list_lenses).await
    }

    #[tauri::command]
    pub async fn read_lens_html(
        state: State<'_, AppState>,
        lens_id: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_lens_html(s, lens_id)).await
    }

    #[tauri::command]
    pub async fn publish_lens(
        state: State<'_, AppState>,
        lens_id: String,
        title: String,
        html_content: String,
    ) -> Result<LensInfo, String> {
        run_blocking(&state, move |s| cmd_publish_lens(s, lens_id, title, html_content)).await
    }

    #[tauri::command]
    pub async fn list_loop_workflows(
        state: State<'_, AppState>,
    ) -> Result<Vec<LoopWorkflowInfo>, String> {
        run_blocking(&state, cmd_list_loop_workflows).await
    }

    #[tauri::command]
    pub async fn inspect_loop_workflow(
        state: State<'_, AppState>,
        workflow: String,
    ) -> Result<LoopWorkflowDetails, String> {
        run_blocking(&state, move |s| cmd_inspect_loop_workflow(s, workflow)).await
    }

    #[tauri::command]
    pub async fn confirm_loop_models(
        state: State<'_, AppState>,
        workflow: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_confirm_loop_models(s, workflow)).await
    }

    #[tauri::command]
    pub async fn discover_provider_models(
        state: State<'_, AppState>,
        provider: String,
    ) -> Result<ProviderModelsDiscovery, String> {
        run_blocking(&state, move |s| cmd_discover_provider_models(s, provider)).await
    }

    #[tauri::command]
    pub async fn sync_tchelvis_loops(
        state: State<'_, AppState>,
        auto_update: Option<bool>,
    ) -> Result<TchelvisLoopSyncStatus, String> {
        run_blocking(&state, move |s| {
            cmd_sync_tchelvis_loops(s, auto_update.unwrap_or(true))
        })
        .await
    }

    #[tauri::command]
    pub async fn check_loop(
        state: State<'_, AppState>,
        workflow: String,
        use_overrides: Option<Vec<String>>,
        live: Option<bool>,
    ) -> Result<LoopCheckResult, String> {
        run_blocking(&state, move |s| cmd_check_loop(s, workflow, use_overrides, live)).await
    }

    #[tauri::command]
    pub async fn list_loop_runs(state: State<'_, AppState>) -> Result<Vec<LoopRunState>, String> {
        run_blocking(&state, cmd_list_loop_runs).await
    }

    #[tauri::command]
    pub async fn read_loop_report(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_loop_report(s, run_id)).await
    }

    #[tauri::command]
    pub async fn dispatch_loop(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        workflow: String,
        title: String,
        spec_markdown: String,
        options: Option<DispatchLoopOptions>,
    ) -> Result<LoopRunState, String> {
        let had_from_ref = options
            .as_ref()
            .and_then(|o| o.from_ref.as_deref())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        let res = run_blocking(&state, move |s| {
            cmd_dispatch_loop(s, workflow, title, spec_markdown, options)
        })
        .await?;
        let _ = app.emit("loops://updated", ());
        if had_from_ref {
            let _ = app.emit("git://branch-changed", ());
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn read_loop_spec(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_loop_spec(s, run_id)).await
    }

    #[tauri::command]
    pub async fn read_loop_logs(
        state: State<'_, AppState>,
        run_id: String,
        stage: Option<String>,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_loop_logs(s, run_id, stage)).await
    }

    #[tauri::command]
    pub async fn read_loop_diff(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| cmd_read_loop_diff(s, run_id)).await
    }

    #[tauri::command]
    pub async fn inspect_loop(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<LoopInspectResult, String> {
        run_blocking(&state, move |s| cmd_inspect_loop(s, run_id)).await
    }

    #[tauri::command]
    pub async fn read_loop_artifact(
        state: State<'_, AppState>,
        run_id: String,
        artifact_name: String,
    ) -> Result<String, String> {
        run_blocking(&state, move |s| {
            cmd_read_loop_artifact(s, run_id, artifact_name)
        })
        .await
    }

    #[tauri::command]
    pub async fn resume_loop(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        run_id: String,
        extra_instruction: Option<String>,
        options: Option<DispatchLoopOptions>,
        resume_options: Option<ResumeLoopOptions>,
    ) -> Result<LoopRunState, String> {
        let res = run_blocking(&state, move |s| {
            cmd_resume_loop(s, run_id, extra_instruction, options, resume_options)
        })
        .await?;
        let _ = app.emit("loops://updated", ());
        Ok(res)
    }

    #[tauri::command]
    pub async fn stop_loop(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<(), String> {
        run_blocking(&state, move |s| cmd_stop_loop(s, run_id)).await?;
        let _ = app.emit("loops://updated", ());
        Ok(())
    }

    #[tauri::command]
    pub async fn preview_start(
        state: State<'_, AppState>,
        mode: String,
        worktree_path: Option<String>,
    ) -> Result<PreviewStatus, String> {
        let params = collect_preview_start_params(&state)?;
        tokio::task::spawn_blocking(move || run_preview_start(params, mode, worktree_path))
            .await
            .map_err(|e| format!("preview_start task failed: {e}"))?
    }

    #[tauri::command]
    pub async fn preview_start_branch(
        state: State<'_, AppState>,
        branch_name: String,
    ) -> Result<PreviewStatus, String> {
        let params = collect_preview_start_params(&state)?;
        tokio::task::spawn_blocking(move || {
            let (target_dir, is_worktree) =
                git_ops::prepare_branch_preview_worktree(&params.root, &branch_name)?;
            if is_worktree {
                run_preview_start(
                    params,
                    "staging".to_string(),
                    Some(target_dir.to_string_lossy().to_string()),
                )
            } else {
                run_preview_start(params, "main".to_string(), None)
            }
        })
        .await
        .map_err(|e| format!("preview_start_branch task failed: {e}"))?
    }

    #[tauri::command]
    pub async fn preview_stop(state: State<'_, AppState>) -> Result<(), String> {
        let pm = Arc::clone(&state.preview_manager);
        tokio::task::spawn_blocking(move || {
            let mut guard = pm
                .lock()
                .map_err(|_| "preview_manager mutex poisoned".to_string())?;
            guard.stop();
            Ok(())
        })
        .await
        .map_err(|e| format!("preview_stop task failed: {e}"))?
    }

    #[tauri::command]
    pub fn preview_capture(state: State<'_, AppState>) -> Result<CaptureResult, String> {
        cmd_preview_capture(&state)
    }

    #[tauri::command]
    pub async fn git_check_worktree_merge(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<MergeCheckResult, String> {
        run_blocking(&state, move |s| cmd_git_check_worktree_merge(s, run_id)).await
    }

    #[tauri::command]
    pub async fn git_merge_worktree(
        state: State<'_, AppState>,
        run_id: String,
        stash_dirty: bool,
    ) -> Result<MergeResult, String> {
        run_blocking(&state, move |s| cmd_git_merge_worktree(s, run_id, stash_dirty)).await
    }

    #[tauri::command]
    pub async fn git_list_orphan_worktrees(
        state: State<'_, AppState>,
    ) -> Result<Vec<String>, String> {
        run_blocking(&state, cmd_git_list_orphan_worktrees).await
    }

    #[tauri::command]
    pub async fn git_cleanup_worktree(
        state: State<'_, AppState>,
        run_id: String,
    ) -> Result<(), String> {
        run_blocking(&state, move |s| cmd_git_cleanup_worktree(s, run_id)).await
    }

    #[tauri::command]
    pub async fn pick_workspace_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
        tokio::task::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title("Selecionar Pasta do Projeto")
                .blocking_pick_folder()
                .map(|p| p.to_string())
        })
        .await
        .map_err(|e| format!("Falha ao abrir seletor de pastas: {e}"))
    }

    #[tauri::command]
    pub async fn check_for_updates(channel: Option<String>) -> Result<UpdateCheckResult, String> {
        tokio::task::spawn_blocking(move || cmd_check_for_updates(channel))
            .await
            .map_err(|e| format!("Falha ao verificar atualizações: {e}"))?
    }

    #[tauri::command]
    pub fn cancel_update_check() {
        cmd_cancel_update_check();
    }

    #[tauri::command]
    pub async fn apply_update(channel: Option<String>) -> Result<UpdateApplyResult, String> {
        tokio::task::spawn_blocking(move || cmd_apply_update(channel))
            .await
            .map_err(|e| format!("Falha ao aplicar atualização: {e}"))?
    }

    #[tauri::command]
    pub fn restart_app(app: tauri::AppHandle, state: State<'_, AppState>) {
        state.pty_manager.kill_all();
        if let Ok(mut pm) = state.preview_manager.lock() {
            pm.stop();
        }
        if let Ok(mut pi) = state.pi_adapter.lock() {
            pi.shutdown();
        }
        if let Ok(mut w) = state.watcher.lock() {
            *w = None;
        }
        if let Ok(guard) = state.workspace_root.lock() {
            if let Some(root) = guard.as_ref() {
                workspace::release_workspace_lock(root);
            }
        }
        app.restart();
    }

    #[tauri::command]
    pub async fn dispatch_flow_generation(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        prompt: String,
        save_path: String,
        aspect_ratio: Option<String>,
        timeout_secs: Option<u64>,
    ) -> Result<FlowGenerationResult, String> {
        let driver = flow_bridge::desktop_driver::TauriWebviewFlowDriver { app: app.clone() };
        let res = cmd_dispatch_flow_generation(
            &state,
            &driver,
            prompt,
            save_path,
            aspect_ratio,
            timeout_secs,
        )
        .await?;
        let _ = app.emit(
            "fs://changed",
            serde_json::json!({
                "rel_path": res.saved_path,
                "kind": "create",
                "sha256": res.sha256,
            }),
        );
        let _ = app.emit("flow://status", &res);
        Ok(res)
    }

    #[tauri::command]
    #[allow(clippy::too_many_arguments)]
    pub fn flow_bridge_result(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        job_id: String,
        status: String,
        image_bytes: Option<Vec<u8>>,
        image_base64: Option<String>,
        token: Option<String>,
        error: Option<String>,
    ) -> Result<FlowGenerationResult, String> {
        let res = cmd_flow_bridge_result(
            &state,
            job_id,
            status,
            image_bytes,
            image_base64,
            token,
            error,
        )?;
        let _ = app.emit(
            "fs://changed",
            serde_json::json!({
                "rel_path": res.saved_path,
                "kind": "create",
                "sha256": res.sha256,
            }),
        );
        let _ = app.emit("flow://status", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn open_flow_browser(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
    ) -> Result<String, String> {
        let global_img = state
            .global_config
            .lock()
            .map(|g| g.image_generation.clone())
            .unwrap_or_default();
        let cfg = match state.active_root() {
            Ok(root) => flow_bridge::resolve_image_generation_config(&root, &global_img),
            Err(_) => global_img,
        };
        let profile_dir = flow_bridge::resolve_webview_profile_dir(&cfg)?;
        flow_bridge::desktop_driver::open_or_focus_flow_window(
            &app,
            &cfg.flow_url,
            &profile_dir,
            Some(Arc::clone(&state.flow_bridge)),
        )?;
        Ok(cfg.flow_url)
    }

    #[tauri::command]
    pub fn browser_navigate(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        url: String,
        bounds: Option<BrowserBounds>,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_navigate(&state, &driver, url, bounds)?;
        let _ = app.emit("browser://state", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn browser_sync_bounds(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        bounds: BrowserBounds,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        cmd_browser_sync_bounds(&state, &driver, bounds)
    }

    #[tauri::command]
    pub fn browser_set_visible(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        visible: bool,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        cmd_browser_set_visible(&state, &driver, visible)
    }

    #[tauri::command]
    pub fn browser_go_back(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_go_back(&state, &driver)?;
        let _ = app.emit("browser://state", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn browser_go_forward(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_go_forward(&state, &driver)?;
        let _ = app.emit("browser://state", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn browser_reload(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_reload(&state, &driver)?;
        let _ = app.emit("browser://state", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn browser_close(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
    ) -> Result<BrowserPanelState, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_close(&state, &driver)?;
        let _ = app.emit("browser://state", &res);
        Ok(res)
    }

    #[tauri::command]
    pub fn browser_get_state(state: State<'_, AppState>) -> Result<BrowserPanelState, String> {
        cmd_browser_get_state(&state)
    }

    #[tauri::command]
    pub fn browser_capture_snapshot(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        bounds: Option<BrowserBounds>,
    ) -> Result<BrowserSnapshotResult, String> {
        let driver = browser_panel::desktop_driver::TauriChildWebviewDriver {
            app: app.clone(),
            manager: Arc::clone(&state.browser_panel),
        };
        let res = cmd_browser_capture_snapshot(&state, &driver, bounds)?;
        if let Ok(st) = cmd_browser_get_state(&state) {
            let _ = app.emit("browser://state", &st);
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn kanban_get_board(state: State<'_, AppState>) -> Result<KanbanBoard, String> {
        run_blocking(&state, cmd_kanban_get_board).await
    }

    #[tauri::command]
    pub async fn kanban_create_card(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        req: CreateKanbanCardRequest,
    ) -> Result<KanbanCard, String> {
        let card = run_blocking(&state, move |s| cmd_kanban_create_card(s, req)).await?;
        let _ = app.emit("kanban://updated", ());
        Ok(card)
    }

    #[tauri::command]
    pub async fn kanban_update_card(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        req: UpdateKanbanCardRequest,
    ) -> Result<KanbanCard, String> {
        let card = run_blocking(&state, move |s| cmd_kanban_update_card(s, req)).await?;
        let _ = app.emit("kanban://updated", ());
        Ok(card)
    }

    #[tauri::command]
    pub async fn kanban_move_card(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        card_id: String,
        target_column_id: String,
        target_index: Option<usize>,
    ) -> Result<KanbanBoard, String> {
        let board = run_blocking(&state, move |s| {
            cmd_kanban_move_card(s, card_id, target_column_id, target_index)
        })
        .await?;
        let _ = app.emit("kanban://updated", ());
        Ok(board)
    }

    #[tauri::command]
    pub async fn kanban_delete_card(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        card_id: String,
    ) -> Result<KanbanBoard, String> {
        let board = run_blocking(&state, move |s| cmd_kanban_delete_card(s, card_id)).await?;
        let _ = app.emit("kanban://updated", ());
        Ok(board)
    }

    #[tauri::command]
    pub async fn kanban_create_column(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        title: String,
    ) -> Result<KanbanBoard, String> {
        let board = run_blocking(&state, move |s| cmd_kanban_create_column(s, title)).await?;
        let _ = app.emit("kanban://updated", ());
        Ok(board)
    }

    #[tauri::command]
    pub async fn kanban_delete_column(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        column_id: String,
    ) -> Result<KanbanBoard, String> {
        let board = run_blocking(&state, move |s| cmd_kanban_delete_column(s, column_id)).await?;
        let _ = app.emit("kanban://updated", ());
        Ok(board)
    }

    #[tauri::command]
    pub async fn local_llm_discover(
        url_overrides: Option<HashMap<String, String>>,
    ) -> Result<Vec<LocalLlmProviderStatus>, String> {
        Ok(local_llm::discover_local_llm_providers(url_overrides).await)
    }

    #[tauri::command]
    pub async fn local_llm_chat(
        state: State<'_, AppState>,
        req: LocalLlmChatRequest,
    ) -> Result<LocalLlmChatResponse, String> {
        state.pi_cancel.reset_for_new_turn();
        let cancel_flag = state.pi_cancel.cancel_flag_arc();
        let cancel_notify = Arc::clone(&state.local_llm_cancel_notify);
        local_llm::send_local_llm_chat_cancellable(req, cancel_flag, cancel_notify).await
    }

    #[tauri::command]
    pub async fn create_loop_workflow(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        name: String,
        stages: Vec<String>,
        description: Option<String>,
    ) -> Result<LoopWorkflowInfo, String> {
        let wf = run_blocking(&state, move |s| {
            cmd_create_loop_workflow(s, name, stages, description)
        })
        .await?;
        let _ = app.emit("loops://updated", ());
        Ok(wf)
    }

    #[tauri::command]
    pub async fn git_list_branches(
        state: State<'_, AppState>,
    ) -> Result<GitBranchListResult, String> {
        run_blocking(&state, cmd_git_list_branches).await
    }

    #[tauri::command]
    pub async fn git_switch_branch(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        branch_name: String,
    ) -> Result<GitSwitchBranchResult, String> {
        let res = run_blocking(&state, move |s| cmd_git_switch_branch(s, branch_name)).await?;
        let _ = app.emit("git://branch-changed", &res.current_branch);
        Ok(res)
    }

    #[tauri::command]
    pub async fn git_create_branch(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        branch_name: String,
        from_ref: Option<String>,
    ) -> Result<GitSwitchBranchResult, String> {
        let res =
            run_blocking(&state, move |s| cmd_git_create_branch(s, branch_name, from_ref)).await?;
        let _ = app.emit("git://branch-changed", &res.current_branch);
        Ok(res)
    }

    #[tauri::command]
    pub async fn git_diff_branch(
        state: State<'_, AppState>,
        branch_name: String,
    ) -> Result<GitBranchDiffResult, String> {
        run_blocking(&state, move |s| cmd_git_diff_branch(s, branch_name)).await
    }

    #[tauri::command]
    pub async fn git_check_branch_merge(
        state: State<'_, AppState>,
        branch_name: String,
    ) -> Result<MergeCheckResult, String> {
        run_blocking(&state, move |s| cmd_git_check_branch_merge(s, branch_name)).await
    }

    #[tauri::command]
    pub async fn git_merge_branch(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        branch_name: String,
        stash_dirty: bool,
    ) -> Result<MergeResult, String> {
        let res = run_blocking(&state, move |s| {
            cmd_git_merge_branch(s, branch_name, stash_dirty)
        })
        .await?;
        if res.merged {
            let _ = app.emit("git://branch-changed", "main");
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn git_commit(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        message: String,
        stage_all: Option<bool>,
    ) -> Result<GitCommitResult, String> {
        let should_stage_all = stage_all.unwrap_or(true);
        let res = run_blocking(&state, move |s| {
            cmd_git_commit(s, message, should_stage_all)
        })
        .await?;
        if res.committed {
            let _ = app.emit("git://branch-changed", &res.branch);
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn git_delete_branch(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        branch_name: String,
    ) -> Result<GitDeleteBranchResult, String> {
        let res = run_blocking(&state, move |s| cmd_git_delete_branch(s, branch_name)).await?;
        if res.deleted {
            let _ = app.emit("git://branch-changed", &res.branch);
        }
        Ok(res)
    }

    #[tauri::command]
    pub async fn git_read_file_at_ref(
        state: State<'_, AppState>,
        git_ref: String,
        rel_path: String,
    ) -> Result<Option<String>, String> {
        run_blocking(&state, move |s| cmd_git_read_file_at_ref(s, git_ref, rel_path)).await
    }

    #[tauri::command]
    pub async fn git_discard_changes(
        app: tauri::AppHandle,
        state: State<'_, AppState>,
        rel_path: Option<String>,
    ) -> Result<usize, String> {
        let count = run_blocking(&state, move |s| cmd_git_discard_changes(s, rel_path)).await?;
        let _ = app.emit("git://branch-changed", "discard");
        Ok(count)
    }

    #[tauri::command]
    pub async fn detect_project_stack(
        state: State<'_, AppState>,
        persist: Option<bool>,
    ) -> Result<Option<ProjectConfig>, String> {
        let should_persist = persist.unwrap_or(false);
        run_blocking(&state, move |s| cmd_detect_project_stack(s, should_persist)).await
    }

    #[tauri::command]
    pub async fn run_project_command(
        state: State<'_, AppState>,
        command: String,
        branch_name: Option<String>,
    ) -> Result<NativeRunResult, String> {
        run_blocking(&state, move |s| {
            cmd_run_project_command(s, command, branch_name)
        })
        .await
    }

    pub fn run_desktop(global_config: GlobalConfig) {
        tauri::Builder::default()
            .plugin(tauri_plugin_fs::init())
            .plugin(tauri_plugin_dialog::init())
            .manage(AppState::new(global_config))
            .setup(|app| {
                const INITIAL_WIDTH: f64 = 1440.0;
                const INITIAL_HEIGHT: f64 = 900.0;

                let main_window = tauri::window::WindowBuilder::new(app, "main")
                    .title("Tchelvis Game Studio")
                    .inner_size(INITIAL_WIDTH, INITIAL_HEIGHT)
                    .min_inner_size(960.0, 600.0)
                    .build()?;

                main_window.add_child(
                    tauri::webview::WebviewBuilder::new(
                        "main",
                        tauri::WebviewUrl::App("index.html".into()),
                    )
                    .auto_resize(),
                    tauri::LogicalPosition::new(0.0, 0.0),
                    tauri::LogicalSize::new(INITIAL_WIDTH, INITIAL_HEIGHT),
                )?;

                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                open_workspace,
                detect_project_stack,
                run_project_command,
                list_recent_workspaces,
                get_workspace_tree,
                read_markdown_file,
                read_binary_file,
                write_markdown_file,
                save_layout,
                load_layout,
                list_presets,
                load_preset,
                pty_spawn,
                check_nvim_available,
                pty_spawn_editor,
                pty_write,
                pty_resize,
                pty_kill,
                pi_send_message,
                pi_cancel_turn,
                pi_reset_session,
                pi_get_setup_status,
                pi_check_provider,
                pi_configure_provider,
                pi_logout_provider,
                save_capture,
                list_lenses,
                read_lens_html,
                publish_lens,
                list_loop_workflows,
                inspect_loop_workflow,
                confirm_loop_models,
                discover_provider_models,
                sync_tchelvis_loops,
                check_loop,
                list_loop_runs,
                read_loop_report,
                read_loop_spec,
                read_loop_logs,
                read_loop_diff,
                inspect_loop,
                read_loop_artifact,
                dispatch_loop,
                resume_loop,
                stop_loop,
                preview_start,
                preview_start_branch,
                preview_stop,
                preview_capture,
                git_check_worktree_merge,
                git_merge_worktree,
                git_list_orphan_worktrees,
                git_cleanup_worktree,
                pick_workspace_directory,
                check_for_updates,
                cancel_update_check,
                apply_update,
                restart_app,
                dispatch_flow_generation,
                flow_bridge_result,
                open_flow_browser,
                browser_navigate,
                browser_sync_bounds,
                browser_set_visible,
                browser_go_back,
                browser_go_forward,
                browser_reload,
                browser_close,
                browser_get_state,
                browser_capture_snapshot,
                kanban_get_board,
                kanban_create_card,
                kanban_update_card,
                kanban_move_card,
                kanban_delete_card,
                kanban_create_column,
                kanban_delete_column,
                local_llm_discover,
                local_llm_chat,
                create_loop_workflow,
                git_list_branches,
                git_switch_branch,
                git_create_branch,
                git_diff_branch,
                git_check_branch_merge,
                git_merge_branch,
                git_commit,
                git_delete_branch,
                git_read_file_at_ref,
                git_discard_changes,
            ])
            .run(tauri::generate_context!())
            .expect("error while running Game Dev Hub");
    }
}

#[cfg(feature = "desktop")]
pub use desktop_ipc::run_desktop;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ActiveContext;
    use tempfile::TempDir;

    #[test]
    fn end_to_end_ipc_flow_without_desktop_feature() {
        let dir = TempDir::new().unwrap();
        let state = AppState::new(GlobalConfig {
            sidecar: types::SidecarConfig {
                dpi_backend_bin: "__nonexistent_dpi__".to_string(),
                tchelvis_bin: "__nonexistent_tchelvis__".to_string(),
            },
            ..GlobalConfig::default()
        });

        let info = cmd_open_workspace(&state, dir.path().to_string_lossy().to_string()).unwrap();
        assert!(info.is_uninitialized);

        let write_res =
            cmd_write_markdown_file(&state, "gdd/01-visao-geral.md".into(), "# Game\n".into())
                .unwrap();
        let read_res =
            cmd_read_markdown_file(&state, "gdd/01-visao-geral.md".into()).unwrap();
        assert_eq!(write_res.sha256, read_res.sha256);

        let tree = cmd_get_workspace_tree(&state).unwrap();
        assert!(!tree.is_empty());

        let ack = cmd_pi_send_message(
            &state,
            AmbientEnvelope {
                user_message: "Brainstorm core loop".into(),
                active_context: ActiveContext {
                    focused_panel: Some("markdown".into()),
                    open_tabs: vec!["gdd/01-visao-geral.md".into()],
                    dirty_files: vec![],
                    latest_loop: None,
                    current_branch: None,
                    available_workflows: vec![],
                    ..Default::default()
                },
                one_shot_attachments: vec![],
            },
        )
        .unwrap();
        assert!(!ack.turn_id.is_empty());

        let lens = cmd_publish_lens(
            &state,
            "stats-table".into(),
            "Stats Table".into(),
            "<table></table>".into(),
        )
        .unwrap();
        assert_eq!(lens.lens_id, "stats-table");
        assert_eq!(cmd_list_lenses(&state).unwrap().len(), 1);

        let workflows = cmd_list_loop_workflows(&state).unwrap();
        assert!(workflows.iter().any(|w| w.name == "worker-reviewer"));

        let mut custom_state = AppState::new(GlobalConfig {
            sidecar: types::SidecarConfig {
                dpi_backend_bin: "__nonexistent_dpi__".to_string(),
                tchelvis_bin: "__nonexistent_tchelvis__".to_string(),
            },
            ..GlobalConfig::default()
        });
        let _ = cmd_open_workspace(&custom_state, dir.path().to_string_lossy().to_string()).unwrap();
        let check = cmd_check_loop(&custom_state, "worker-reviewer".into(), None, None).unwrap();
        assert!(!check.tchelvis_available);

        let dispatched = cmd_dispatch_loop(
            &custom_state,
            "worker-reviewer".into(),
            "Dash".into(),
            "Implement dash".into(),
            Some(DispatchLoopOptions {
                use_overrides: vec!["implement=pi:opencode-go/deepseek-v4.1-flash".into()],
                max_cycles: Some(2),
                from_head: true,
                from_ref: None,
                commit_on_pass: false,
            }),
        )
        .unwrap();
        assert_eq!(dispatched.status, "queued-offline");
        let runs = cmd_list_loop_runs(&custom_state).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].run_id, dispatched.run_id);
        assert!(cmd_stop_loop(&custom_state, dispatched.run_id).is_err());

        // Preview "main" mode should be accepted and report missing project rather than unsupported mode
        let preview_err = cmd_preview_start(&custom_state, "main".into(), None).unwrap_err();
        assert!(
            preview_err.contains("No Godot") || preview_err.contains("project.godot"),
            "unexpected error for preview_start('main'): {preview_err}"
        );

        let _ = &mut custom_state;
    }

    #[test]
    fn open_workspace_auto_detects_existing_godot_project() {
        let dir = TempDir::new().unwrap();
        std::fs::write(
            dir.path().join("project.godot"),
            "config_version=5\n[application]\nconfig/name=\"ExistingGodot\"\n",
        )
        .unwrap();

        let state = AppState::new(GlobalConfig::default());
        let info = cmd_open_workspace(&state, dir.path().to_string_lossy().to_string()).unwrap();
        assert!(!info.is_uninitialized);
        let cfg = info
            .project_config
            .expect("should auto-detect godot project_config");
        assert_eq!(cfg.engine, "godot");
        assert_eq!(cfg.game_dir, ".");
        assert!(cfg.run_command.as_deref().unwrap_or("").contains("--path ."));

        let persisted = cmd_detect_project_stack(&state, true).unwrap().unwrap();
        assert_eq!(persisted.engine, "godot");
        assert!(dir.path().join(".hub/project.json").is_file());
    }
}
