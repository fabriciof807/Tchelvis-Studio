use serde::{Deserialize, Serialize};

/// Global application configuration loaded from `~/.config/game-hub/config.toml`.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GlobalConfig {
    pub general: GeneralConfig,
    pub webkitgtk: WebkitGtkConfig,
    pub compositor: CompositorConfig,
    pub preview: PreviewConfig,
    pub sidecar: SidecarConfig,
    #[serde(default)]
    pub image_generation: ImageGenerationConfig,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(default)]
pub struct ImageGenerationConfig {
    /// Primary backend: "flow_browser" (default) | "gemini_api"
    pub backend: String,
    /// Target URL for Google Flow
    pub flow_url: String,
    /// Optional fallback backend when primary fails or desktop webview is unavailable
    pub fallback_backend: Option<String>,
    /// Gemini image generation model used when backend/fallback is "gemini_api"
    pub gemini_model: String,
    /// Default timeout in seconds for Flow generation jobs
    pub timeout_secs: u64,
    /// Optional custom path for persistent WebView profile directory
    pub webview_data_dir: Option<String>,
}

impl Default for ImageGenerationConfig {
    fn default() -> Self {
        Self {
            backend: "flow_browser".to_string(),
            flow_url: "https://labs.google/fx/tools/flow".to_string(),
            fallback_backend: Some("gemini_api".to_string()),
            gemini_model: "gemini-2.5-flash-image-preview".to_string(),
            timeout_secs: 90,
            webview_data_dir: None,
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct GeneralConfig {
    pub external_browser: String,
    pub capture_quota_bytes: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct WebkitGtkConfig {
    pub disable_dmabuf_renderer: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CompositorConfig {
    pub backend: String,
    pub preview_width: u32,
    pub preview_height: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PreviewConfig {
    pub vite_port_start: u16,
    pub vite_port_end: u16,
    pub healthcheck_timeout_ms: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SidecarConfig {
    pub dpi_backend_bin: String,
    pub tchelvis_bin: String,
}

impl Default for GlobalConfig {
    fn default() -> Self {
        Self {
            general: GeneralConfig {
                external_browser: "xdg-open".to_string(),
                capture_quota_bytes: 200 * 1024 * 1024,
            },
            webkitgtk: WebkitGtkConfig {
                disable_dmabuf_renderer: true,
            },
            compositor: CompositorConfig {
                backend: "auto".to_string(),
                preview_width: 1280,
                preview_height: 720,
            },
            preview: PreviewConfig {
                vite_port_start: 4173,
                vite_port_end: 4199,
                healthcheck_timeout_ms: 10_000,
            },
            sidecar: SidecarConfig {
                dpi_backend_bin: "pi".to_string(),
                tchelvis_bin: "tchelvis".to_string(),
            },
            image_generation: ImageGenerationConfig::default(),
        }
    }
}

/// Metadata stored in `.hub/project.json` or auto-detected from workspace files.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ProjectConfig {
    pub schema_version: u32,
    pub engine: String,
    pub game_dir: String,
    pub default_branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub build_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_from: Option<String>,
}

impl Default for ProjectConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            engine: "godot".to_string(),
            game_dir: "game".to_string(),
            default_branch: "main".to_string(),
            run_command: None,
            build_command: None,
            detected_from: None,
        }
    }
}

/// Single output log line returned by `run_project_command`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct NativeRunLogLine {
    pub level: String,
    pub line: String,
}

/// Result returned by `run_project_command`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct NativeRunResult {
    pub ok: bool,
    pub command: String,
    pub exit_code: i32,
    pub duration_ms: u64,
    pub logs: Vec<NativeRunLogLine>,
}

/// Information returned when opening a workspace.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct WorkspaceInfo {
    pub root_path: String,
    pub name: String,
    pub is_uninitialized: bool,
    pub project_config: Option<ProjectConfig>,
    pub orphan_worktrees: Vec<String>,
    pub offline_completed_runs: Vec<LoopRunState>,
}

/// Entry stored in `~/.config/game-hub/recent.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RecentWorkspace {
    pub path: String,
    pub name: String,
    pub last_opened: String,
}

/// Recursive file tree node for the workspace explorer.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FileTreeNode {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub children: Vec<FileTreeNode>,
}

/// Payload returned when reading a Markdown file.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct MarkdownFilePayload {
    pub rel_path: String,
    pub content: String,
    pub sha256: String,
}

/// Result returned after writing a Markdown file.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct WriteMarkdownResult {
    pub rel_path: String,
    pub sha256: String,
}

/// Reference to the latest loop run for ambient context.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LatestLoopRef {
    pub run_id: String,
    #[serde(default)]
    pub workflow: String,
    pub status: String,
    #[serde(default)]
    pub title: Option<String>,
}

/// Active UI context injected into each Pi Durable turn.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct ActiveContext {
    pub focused_panel: Option<String>,
    pub open_tabs: Vec<String>,
    pub dirty_files: Vec<String>,
    pub latest_loop: Option<LatestLoopRef>,
    pub current_branch: Option<String>,
    pub available_workflows: Vec<String>,
    pub kanban_columns: Vec<KanbanColumn>,
    pub studio_manual_hint: Option<String>,
}

/// One-shot attachment consumed when sending a Pi Durable message.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct OneShotAttachment {
    pub r#type: String,
    pub source_url: Option<String>,
    pub image_path: String,
    pub user_note: Option<String>,
}

/// Ambient envelope sent to `pi_send_message`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct AmbientEnvelope {
    pub user_message: String,
    pub active_context: ActiveContext,
    pub one_shot_attachments: Vec<OneShotAttachment>,
}

/// Tool call entry emitted during a Pi Durable turn.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiToolCall {
    pub id: String,
    pub name: String,
    pub arguments_json: String,
    #[serde(default)]
    pub result_json: Option<String>,
    pub status: String,
}

/// Acknowledgement returned by `pi_send_message`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiTurnAck {
    pub turn_id: String,
    pub mode: String,
    pub reply_text: String,
    pub tool_calls: Vec<PiToolCall>,
}

/// Result returned by `save_capture`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CaptureSaved {
    pub rel_path: String,
    pub total_captures_bytes: u64,
    pub quota_exceeded: bool,
}

/// Metadata for a read-only custom lens in `.hub/views/`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LensInfo {
    pub lens_id: String,
    pub title: String,
    pub rel_path: String,
}

/// Execution stage inside a Tchelvis loop run.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct LoopStage {
    pub name: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub cycle: Option<u32>,
    pub status: String,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub verdict: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub log_file: Option<String>,
    #[serde(default)]
    pub stop_hint: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
}

/// State of a Tchelvis loop run read from `.loops/runs/*/state.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LoopRunState {
    pub run_id: String,
    pub workflow: String,
    pub title: String,
    pub status: String,
    #[serde(default)]
    pub raw_status: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub current_stage: Option<String>,
    #[serde(default)]
    pub current_cycle: Option<u32>,
    #[serde(default)]
    pub max_cycles: Option<u32>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub stages: Vec<LoopStage>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub engine_pid: Option<u32>,
    #[serde(default)]
    pub resumed_from: Option<String>,
}

/// Stage metadata inside a Tchelvis workflow definition.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
pub struct LoopWorkflowStageInfo {
    pub id: String,
    pub role: String,
    #[serde(default)]
    pub edits: bool,
    #[serde(default)]
    pub verdict_gate: bool,
    #[serde(default)]
    pub default_model: Option<String>,
    #[serde(default)]
    pub model_source: Option<String>,
}

/// Workflow preset or local/global `.loops/workflows/*.toml` entry returned by `tchelvis loop list`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LoopWorkflowInfo {
    pub name: String,
    pub source: String,
    pub description: String,
    #[serde(default)]
    pub stages: Vec<LoopWorkflowStageInfo>,
}

/// Detailed workflow inspection including resolved stage models and confirmation status.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LoopWorkflowDetails {
    pub workflow: LoopWorkflowInfo,
    pub models_configured: bool,
    pub pending_confirmation: bool,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub raw_models_output: String,
}

/// Result of discovering available models for a loop stage CLI provider (`pi`, `claude`, `agy`, `opencode`).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct ProviderModelsDiscovery {
    pub provider: String,
    #[serde(default)]
    pub models: Vec<String>,
    pub source: String,
    pub cli_available: bool,
    #[serde(default)]
    pub note: Option<String>,
}

/// Result returned by `tchelvis loop check`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LoopCheckResult {
    pub ok: bool,
    pub tchelvis_available: bool,
    pub auto_approve_enabled: Option<bool>,
    pub workflow: String,
    pub output: String,
}

/// Optional flags passed when dispatching a `tchelvis loop run`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct DispatchLoopOptions {
    pub use_overrides: Vec<String>,
    pub max_cycles: Option<u32>,
    pub from_head: bool,
    pub from_ref: Option<String>,
    pub commit_on_pass: bool,
}

/// Optional flags passed when resuming a loop via `tchelvis loop resume <run_id>`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct ResumeLoopOptions {
    pub extra_cycles: Option<u32>,
    pub max_cycles: Option<u32>,
    pub from_stage: Option<String>,
    pub use_overrides: Vec<String>,
    pub note: Option<String>,
}

/// Artifact entry returned by `tchelvis loop inspect --json` and `tchelvis loop logs --json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopArtifactEntry {
    pub name: String,
    pub path: String,
    pub bytes: u64,
}

/// Structured log entry returned by `tchelvis loop inspect --json` and `tchelvis loop logs --json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopLogEntry {
    pub name: String,
    pub path: String,
    pub stage_id: Option<String>,
    pub cycle: Option<u32>,
    pub bytes: u64,
}

/// Child process detail captured in `StopDiagnostic`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopStopProcess {
    pub name: String,
    pub age_ms: Option<u64>,
    pub cpu_ms: Option<u64>,
    pub after_last_output: Option<bool>,
}

/// Active tool signal captured in `StopDiagnostic`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopStopToolSignal {
    pub source: Option<String>,
    pub names: Vec<String>,
}

/// Structured stop diagnostic returned by `tchelvis loop inspect --json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopStopDiagnostic {
    pub last_event: Option<String>,
    pub last_output_at_ms: Option<u64>,
    pub silent_ms: Option<u64>,
    pub cli_alive: Option<bool>,
    pub running_tools: Option<Vec<String>>,
    pub processes: Vec<LoopStopProcess>,
    pub processes_total: Option<usize>,
    pub limit: Option<String>,
    pub limit_secs: Option<u64>,
    pub tool_signal: Option<LoopStopToolSignal>,
}

/// Structured loop diagnostic payload returned by `tchelvis loop inspect <run_id> --json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct LoopInspectResult {
    pub run_id: String,
    pub workflow: String,
    pub status: String,
    pub current_cycle: Option<u32>,
    pub max_cycles: Option<u32>,
    pub sandbox: Option<String>,
    pub branch: Option<String>,
    pub base_commit: Option<String>,
    pub resumed_from: Option<String>,
    pub run_dir: Option<String>,
    pub reason: Option<String>,
    pub summary: String,
    pub last_stage: Option<String>,
    pub last_outcome: Option<String>,
    pub stop: Option<LoopStopDiagnostic>,
    pub stop_hint: Option<String>,
    pub files: Vec<String>,
    pub artifacts: Vec<LoopArtifactEntry>,
    pub logs: Vec<LoopLogEntry>,
    pub report_path: Option<String>,
    pub executions_count: usize,
    pub resumable: bool,
    pub source: String,
}

/// Discovery status for a local LLM server (Ollama, LM Studio, llama.cpp).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LocalLlmProviderStatus {
    pub provider: String,
    pub label: String,
    pub base_url: String,
    pub online: bool,
    pub models: Vec<String>,
    pub error: Option<String>,
}

/// Chat message passed to a local OpenAI-compatible or Ollama server.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LocalLlmChatMessage {
    pub role: String,
    pub content: String,
}

/// Request payload for `local_llm_chat`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LocalLlmChatRequest {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub system_prompt: String,
    pub messages: Vec<LocalLlmChatMessage>,
}

/// Response returned by `local_llm_chat`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct LocalLlmChatResponse {
    pub reply_text: String,
    pub model: String,
    pub provider: String,
}

/// Status of the active game/web preview process.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PreviewStatus {
    pub running: bool,
    pub mode: String,
    pub engine: String,
    pub port: Option<u16>,
    pub url: Option<String>,
    pub pid: Option<u32>,
    pub worktree_path: Option<String>,
    pub project_dir: Option<String>,
    pub compositor_available: bool,
    pub can_capture: bool,
    pub degraded_reason: Option<String>,
    pub logs: Vec<String>,
}

/// Result of capturing a preview frame + log tail.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CaptureResult {
    pub image_path: Option<String>,
    pub log_tail: Vec<String>,
    pub error: Option<String>,
}

/// Result of checking whether a loop branch/worktree can be cleanly merged.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct MergeCheckResult {
    pub can_merge: bool,
    pub can_merge_cleanly: bool,
    pub dirty_files: Vec<String>,
    pub colliding_files: Vec<String>,
    pub conflicting_dirty_files: Vec<String>,
    pub requires_stash: bool,
    pub worktree_path: Option<String>,
    pub branch: String,
}

/// Result of merging a loop worktree into `default_branch`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct MergeResult {
    pub merged: bool,
    pub stashed: bool,
    pub cleaned_worktree: bool,
    pub message: String,
}

/// Event payload emitted on `pi://event`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiStreamEvent {
    pub event_type: String,
    pub turn_id: String,
    pub payload: serde_json::Value,
}

/// Result of checking the update channel (`stable` or `nightly`) against GitHub.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct UpdateCheckResult {
    pub channel: String,
    pub source: String,
    pub repo_dir: String,
    pub branch: String,
    pub release_tag: Option<String>,
    pub current_commit: String,
    pub remote_commit: String,
    pub commits_behind: u32,
    pub update_available: bool,
    pub has_prebuilt_asset: bool,
    pub changelog: Vec<String>,
}

/// Result of downloading a CI/CD release or pulling and rebuilding locally.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct UpdateApplyResult {
    pub channel: String,
    pub source: String,
    pub updated: bool,
    pub new_commit: String,
    pub release_tag: Option<String>,
    pub message: String,
    pub changelog: Vec<String>,
    pub output_log: String,
}

/// Request payload for `dispatch_flow_generation`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FlowGenerationRequest {
    pub prompt: String,
    pub save_path: String,
    pub aspect_ratio: Option<String>,
    pub timeout_secs: Option<u64>,
}

/// Metadata returned when `dispatch_flow_generation` succeeds.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FlowGenerationResult {
    pub job_id: String,
    pub status: String,
    pub saved_path: String,
    pub byte_size: u64,
    pub sha256: String,
    pub markdown_embed: String,
    pub obsidian_embed: String,
    pub backend_used: String,
}

/// Callback payload delivered by the WebView bridge or headless test runner to `flow_bridge_result`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct FlowBridgeCallbackPayload {
    pub job_id: String,
    pub token: Option<String>,
    pub status: String,
    pub image_base64: Option<String>,
    pub image_bytes: Option<Vec<u8>>,
    pub mime_type: Option<String>,
    pub error: Option<String>,
}

/// Logical viewport bounds of the embedded BrowserPanel relative to the main window client area.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct BrowserBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for BrowserBounds {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        }
    }
}

/// Current state of the embedded BrowserPanel child WebView.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BrowserPanelState {
    pub initialized: bool,
    pub url: String,
    pub title: String,
    pub visible: bool,
    pub loading: bool,
    pub bounds: BrowserBounds,
    pub can_go_back: bool,
    pub can_go_forward: bool,
}

/// Result returned by `browser_capture_snapshot`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct BrowserSnapshotResult {
    pub data_url: Option<String>,
    pub width: u32,
    pub height: u32,
    pub backend: String,
    pub fallback_reason: Option<String>,
}

/// Catalog entry for a Pi Durable LLM provider.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiProviderCatalogEntry {
    pub id: String,
    pub label: String,
    pub supports_api_key: bool,
    pub supports_oauth: bool,
    pub configured: bool,
    pub auth_type: Option<String>,
    pub env_var_hint: Option<String>,
    pub suggested_models: Vec<String>,
}

/// Current first-run and provider readiness status for Pi Durable.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiSetupStatus {
    pub pi_available: bool,
    pub pi_bin: Option<String>,
    pub first_run_completed: bool,
    pub needs_setup: bool,
    pub active_provider: Option<String>,
    pub active_model: Option<String>,
    pub provider_ready: bool,
    pub configured_providers: Vec<String>,
    pub providers: Vec<PiProviderCatalogEntry>,
    pub available_models: Vec<String>,
}

/// Request payload for `pi_configure_provider`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct PiConfigureProviderRequest {
    pub provider: String,
    pub model: Option<String>,
    pub api_key: Option<String>,
    pub mark_completed: bool,
}

/// Result returned by `pi_check_provider` (`pi auth check --provider <p> --no-refresh --json`).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PiAuthCheckResult {
    pub status: String,
    pub provider: String,
    pub auth_type: Option<String>,
    pub reason: Option<String>,
}

/// Column definition on the workspace Kanban board (`.hub/kanban.json`).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct KanbanColumn {
    pub id: String,
    pub title: String,
}

/// Card item on the workspace Kanban board.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct KanbanCard {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub column_id: String,
    pub priority: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub linked_files: Vec<String>,
    #[serde(default)]
    pub loop_run_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Persisted Kanban board stored at `<workspace_root>/.hub/kanban.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct KanbanBoard {
    pub schema_version: u32,
    pub columns: Vec<KanbanColumn>,
    #[serde(default)]
    pub cards: Vec<KanbanCard>,
}

/// Request payload for `kanban_create_card`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct CreateKanbanCardRequest {
    pub title: String,
    pub description: Option<String>,
    pub column_id: Option<String>,
    pub priority: Option<String>,
    pub labels: Vec<String>,
    pub linked_files: Vec<String>,
}

/// Request payload for `kanban_update_card`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default)]
#[serde(default)]
pub struct UpdateKanbanCardRequest {
    pub id: String,
    pub title: Option<String>,
    pub description: Option<String>,
    pub column_id: Option<String>,
    pub priority: Option<String>,
    pub labels: Option<Vec<String>>,
    pub linked_files: Option<Vec<String>>,
    pub loop_run_id: Option<String>,
}

/// Metadata for a Git branch in the workspace repository.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    #[serde(default)]
    pub is_merged: bool,
    pub last_commit_short: Option<String>,
}

/// Result returned by `git_list_branches`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitBranchListResult {
    pub is_git_repo: bool,
    pub current_branch: Option<String>,
    pub is_detached: bool,
    pub dirty_files_count: usize,
    pub branches: Vec<GitBranchInfo>,
}

/// Result returned by `git_switch_branch` and `git_create_branch`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitSwitchBranchResult {
    pub previous_branch: Option<String>,
    pub current_branch: String,
    pub created: bool,
    pub message: String,
}

/// File entry changed on a branch compared to its base branch.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitBranchFileChange {
    pub status: String,
    pub path: String,
}

/// Result returned by `git_diff_branch`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitBranchDiffResult {
    pub branch: String,
    pub base_branch: String,
    pub is_current: bool,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub uncommitted_count: usize,
    pub commits: Vec<String>,
    pub files: Vec<GitBranchFileChange>,
    pub diff: String,
    pub truncated: bool,
}

/// Result returned by `git_commit`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitCommitResult {
    pub committed: bool,
    pub branch: String,
    pub commit_short: Option<String>,
    pub files_count: usize,
    pub message: String,
}

/// Result returned by `git_delete_branch` (safe clean/merged local branch removal).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct GitDeleteBranchResult {
    pub deleted: bool,
    pub branch: String,
    pub message: String,
}

/// Status returned by `sync_tchelvis_loops` describing CLI version, update check,
/// and internal loop workflow sync state.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct TchelvisLoopSyncStatus {
    pub tchelvis_available: bool,
    pub tchelvis_bin: Option<String>,
    pub installed_version: Option<String>,
    pub installed_commit: Option<String>,
    pub channel: Option<String>,
    pub internal_synced_version: Option<String>,
    pub internal_synced_commit: Option<String>,
    pub latest_version: Option<String>,
    pub latest_commit: Option<String>,
    pub update_available: bool,
    pub auto_updated: bool,
    pub internal_loop_synced: bool,
    pub workflows_count: usize,
    pub synced_at: Option<String>,
    pub message: String,
}
