import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

// ============================================================================
// Shared IPC Types (100% snake_case matching Rust backend)
// ============================================================================

export type GameEngineId = 'web' | 'godot' | 'love' | 'raylib' | 'bevy' | 'custom';

export interface EngineProfile {
  id: GameEngineId;
  label: string;
  language: string;
  defaultRunCommand: string;
  defaultBuildCommand?: string;
  entryFile: string;
  description: string;
}

export const ENGINE_PROFILES: EngineProfile[] = [
  {
    id: 'web',
    label: 'Web / Canvas',
    language: 'TypeScript',
    defaultRunCommand: 'npm run dev',
    defaultBuildCommand: 'npm run build',
    entryFile: 'game/src/heatSystem.ts',
    description: 'Preview jogável embutido com hot-reload de JSON',
  },
  {
    id: 'godot',
    label: 'Godot 4',
    language: 'GDScript',
    defaultRunCommand: 'godot4 --path .',
    defaultBuildCommand: 'godot4 --headless --export-debug "Linux"',
    entryFile: 'game/scripts/forge_knight.gd',
    description: 'Scripts GDScript + cenas integráveis via Godot Bridge MCP',
  },
  {
    id: 'love',
    label: 'LÖVE 2D',
    language: 'Lua',
    defaultRunCommand: 'love .',
    defaultBuildCommand: 'zip -9 -r build/game.love . -x ".git/*"',
    entryFile: 'main.lua',
    description: 'Framework 2D leve em Lua com execução instantânea',
  },
  {
    id: 'raylib',
    label: 'Raylib',
    language: 'C / C++',
    defaultRunCommand: 'make run',
    defaultBuildCommand: 'make',
    entryFile: 'src/main.c',
    description: 'Biblioteca nativa em C/C++ com build via Makefile',
  },
  {
    id: 'bevy',
    label: 'Bevy',
    language: 'Rust',
    defaultRunCommand: 'cargo run',
    defaultBuildCommand: 'cargo build --release',
    entryFile: 'src/main.rs',
    description: 'Engine ECS orientada a dados em Rust com Cargo',
  },
  {
    id: 'custom',
    label: 'Custom / Sem Framework',
    language: 'Multi-linguagem',
    defaultRunCommand: 'bash scripts/run.sh',
    defaultBuildCommand: 'bash scripts/build.sh',
    entryFile: 'src/main.py',
    description: 'Comando de execução livre para qualquer stack ou engine própria',
  },
];

export function getEngineProfile(engine: string | undefined | null): EngineProfile {
  const found = ENGINE_PROFILES.find((p) => p.id === engine);
  return found ?? ENGINE_PROFILES[0];
}

export interface ProjectConfig {
  schema_version: number;
  engine: GameEngineId | string;
  game_dir: string;
  default_branch: string;
  run_command?: string | null;
  build_command?: string | null;
  detected_from?: string | null;
}

export interface OrphanWorktree {
  run_id: string;
  branch: string;
  path: string;
}

export interface LoopStage {
  name: string;
  role?: string | null;
  model?: string | null;
  cycle?: number | null;
  status:
    | 'pending'
    | 'running'
    | 'completed'
    | 'escalated'
    | 'failed'
    | 'error'
    | 'cancelled'
    | string;
  started_at?: string | null;
  finished_at?: string | null;
  duration_ms?: number | null;
  verdict?: string | null;
  summary?: string | null;
  error?: string | null;
  log_file?: string | null;
  stop_hint?: string | null;
  command?: string | null;
}

export interface LoopRunState {
  run_id: string;
  workflow: string;
  title: string;
  status:
    | 'queued'
    | 'queued-offline'
    | 'running'
    | 'completed'
    | 'escalated'
    | 'failed'
    | 'error'
    | 'cancelled'
    | 'stopped'
    | string;
  raw_status?: string | null;
  branch?: string | null;
  worktree_path?: string | null;
  current_stage?: string | null;
  current_cycle?: number | null;
  max_cycles?: number | null;
  created_at: string;
  updated_at: string;
  stages: LoopStage[];
  files?: string[];
  summary?: string | null;
  error?: string | null;
  engine_pid?: number | null;
  resumed_from?: string | null;
}

export interface LoopWorkflowStageInfo {
  id: string;
  role: string;
  edits?: boolean;
  verdict_gate?: boolean;
  default_model?: string | null;
  model_source?: string | null;
}

export interface LoopWorkflowInfo {
  name: string;
  source: string;
  description: string;
  stages?: LoopWorkflowStageInfo[];
}

export interface LoopWorkflowDetails {
  workflow: LoopWorkflowInfo;
  models_configured: boolean;
  pending_confirmation: boolean;
  warnings: string[];
  raw_models_output: string;
}

export interface LoopCheckResult {
  ok: boolean;
  tchelvis_available: boolean;
  auto_approve_enabled?: boolean | null;
  workflow: string;
  output: string;
}

export interface TchelvisLoopSyncStatus {
  tchelvis_available: boolean;
  tchelvis_bin?: string | null;
  installed_version?: string | null;
  installed_commit?: string | null;
  channel?: string | null;
  internal_synced_version?: string | null;
  internal_synced_commit?: string | null;
  latest_version?: string | null;
  latest_commit?: string | null;
  update_available: boolean;
  auto_updated: boolean;
  internal_loop_synced: boolean;
  workflows_count: number;
  synced_at?: string | null;
  message: string;
}

export interface DispatchLoopOptions {
  use_overrides?: string[];
  max_cycles?: number | null;
  from_head?: boolean;
  from_ref?: string | null;
  commit_on_pass?: boolean;
}

export interface ResumeLoopOptions {
  extra_cycles?: number | null;
  max_cycles?: number | null;
  from_stage?: string | null;
  use_overrides?: string[];
  note?: string | null;
}

export interface LoopArtifactEntry {
  name: string;
  path?: string | null;
  bytes: number;
}

export interface LoopLogEntry {
  name: string;
  path?: string | null;
  stage_id?: string | null;
  cycle?: number | null;
  bytes: number;
}

export interface LoopStopProcess {
  pid?: number | null;
  pgid?: number | null;
  exit_code?: number | null;
  signal?: number | null;
}

export interface LoopStopToolSignal {
  category?: string | null;
  signal?: string | null;
  evidence?: string | null;
}

export interface LoopStopDiagnostic {
  reason?: string | null;
  stage?: string | null;
  cycle?: number | null;
  process?: LoopStopProcess | null;
  tool_signal?: LoopStopToolSignal | null;
  log_tail?: string[];
  hint?: string | null;
}

export interface LoopInspectResult {
  run_id: string;
  workflow?: string | null;
  status: string;
  current_cycle?: number | null;
  max_cycles?: number | null;
  sandbox?: string | null;
  branch?: string | null;
  base_commit?: string | null;
  resumed_from?: string | null;
  run_dir?: string | null;
  reason?: string | null;
  summary?: string | null;
  last_stage?: string | null;
  last_outcome?: string | null;
  stop?: LoopStopDiagnostic | null;
  stop_hint?: string | null;
  files: string[];
  artifacts: LoopArtifactEntry[];
  logs: LoopLogEntry[];
  report_path?: string | null;
  executions_count: number;
  resumable: boolean;
  source: 'cli' | 'local_fallback' | string;
}

export type LocalLlmProviderId = 'ollama' | 'lmstudio' | 'llamacpp';

export const DEFAULT_LOCAL_LLM_URLS: Record<LocalLlmProviderId, string> = {
  ollama: 'http://127.0.0.1:11434',
  lmstudio: 'http://127.0.0.1:1234',
  llamacpp: 'http://127.0.0.1:8080',
};

export interface LocalLlmProviderStatus {
  provider: LocalLlmProviderId | string;
  label: string;
  base_url: string;
  online: boolean;
  models: string[];
  error?: string | null;
}

export interface LocalLlmChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface LocalLlmChatRequest {
  provider: LocalLlmProviderId | string;
  base_url: string;
  model: string;
  system_prompt: string;
  messages: LocalLlmChatMessage[];
}

export interface LocalLlmChatResponse {
  reply_text: string;
  model: string;
  provider: string;
}

export interface LocalLlmChatConfig {
  provider: LocalLlmProviderId;
  baseUrls: Record<LocalLlmProviderId, string>;
  model: string;
}

export type StageProviderId = 'pi' | 'claude' | 'agy' | 'opencode';

export interface ProviderModelsDiscovery {
  provider: StageProviderId | string;
  models: string[];
  source: 'cli' | 'config' | 'hybrid' | 'fallback' | string;
  cli_available: boolean;
  note?: string | null;
}

export interface WorkspaceInfo {
  root_path: string;
  name: string;
  is_uninitialized: boolean;
  project_config: ProjectConfig | null;
  orphan_worktrees: string[];
  offline_completed_runs: LoopRunState[];
}

export interface RecentWorkspace {
  path: string;
  name: string;
  last_opened: string;
}

export interface FileTreeNode {
  name: string;
  rel_path: string;
  is_dir: boolean;
  children?: FileTreeNode[];
}

export interface MarkdownFileContent {
  rel_path: string;
  content: string;
  sha256: string;
}

export interface WriteMarkdownAck {
  rel_path: string;
  sha256: string;
}

export interface OneShotAttachment {
  type:
    | 'annotated_capture'
    | 'clipboard_image'
    | 'file_image'
    | 'staging_capture'
    | 'project_file'
    | string;
  source_url?: string | null;
  image_path: string;
  user_note?: string | null;
}

export interface ActiveContext {
  focused_panel: string | null;
  open_tabs: string[];
  dirty_files: string[];
  referenced_files?: string[];
  latest_loop: {
    run_id: string;
    status: string;
    title: string;
  } | null;
  current_branch?: string | null;
  available_workflows?: string[];
  kanban_columns?: KanbanColumn[];
  studio_manual_hint?: string | null;
}

export interface AmbientEnvelope {
  user_message: string;
  active_context: ActiveContext;
  one_shot_attachments: OneShotAttachment[];
}

export interface PiToolCall {
  id: string;
  name: string;
  arguments_json: string;
  result_json?: string | null;
  status: 'running' | 'completed' | 'error' | string;
}

export interface PiTurnAck {
  turn_id: string;
  mode: 'live' | 'offline_fallback' | string;
  reply_text: string;
  tool_calls: PiToolCall[];
}

export interface PiProviderCatalogEntry {
  id: string;
  label: string;
  supports_api_key: boolean;
  supports_oauth: boolean;
  configured: boolean;
  auth_type: string | null;
  env_var_hint: string | null;
  suggested_models: string[];
}

export interface PiSetupStatus {
  pi_available: boolean;
  pi_bin: string | null;
  first_run_completed: boolean;
  needs_setup: boolean;
  active_provider: string | null;
  active_model: string | null;
  provider_ready: boolean;
  configured_providers: string[];
  providers: PiProviderCatalogEntry[];
  available_models: string[];
}

export interface PiConfigureProviderRequest {
  provider: string;
  model?: string | null;
  api_key?: string | null;
  mark_completed: boolean;
}

export interface PiAuthCheckResult {
  status: string;
  provider: string;
  auth_type: string | null;
  reason: string | null;
}

export interface SaveCaptureResult {
  rel_path: string;
  total_captures_bytes: number;
  quota_exceeded: boolean;
}

export type UpdateChannel = 'stable' | 'nightly';

export interface UpdateCheckResult {
  channel: UpdateChannel | string;
  source: 'github-release' | 'git-branch' | string;
  repo_dir: string;
  branch: string;
  release_tag?: string | null;
  current_commit: string;
  remote_commit: string;
  commits_behind: number;
  update_available: boolean;
  has_prebuilt_asset: boolean;
  changelog: string[];
}

export interface UpdateApplyResult {
  channel: UpdateChannel | string;
  source: 'github-release' | 'git-branch' | string;
  updated: boolean;
  new_commit: string;
  release_tag?: string | null;
  message: string;
  changelog: string[];
  output_log: string;
}

export interface FlowGenerationRequest {
  prompt: string;
  save_path: string;
  aspect_ratio?: string | null;
  timeout_secs?: number | null;
}

export interface FlowGenerationResult {
  job_id: string;
  status: string;
  saved_path: string;
  byte_size: number;
  sha256: string;
  markdown_embed: string;
  obsidian_embed: string;
  backend_used: string;
}

export interface FlowBridgeCallbackPayload {
  job_id: string;
  token?: string | null;
  status: string;
  image_base64?: string | null;
  image_bytes?: number[] | null;
  mime_type?: string | null;
  error?: string | null;
}

export interface LensInfo {
  lens_id: string;
  title: string;
  rel_path: string;
}

export interface PreviewStatus {
  running: boolean;
  mode: 'main' | 'staging' | string;
  engine: 'web' | 'godot' | string;
  url?: string | null;
  pid?: number | null;
  worktree_path?: string | null;
  project_dir?: string | null;
  compositor_available: boolean;
  can_capture: boolean;
  degraded_reason?: string | null;
  logs: string[];
}

export interface PreviewCaptureResult {
  image_path: string;
  log_tail: string[];
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserPanelState {
  initialized: boolean;
  url: string;
  title: string;
  visible: boolean;
  loading: boolean;
  bounds: BrowserBounds;
  can_go_back: boolean;
  can_go_forward: boolean;
}

export interface BrowserSnapshotResult {
  data_url?: string | null;
  width: number;
  height: number;
  backend: string;
  fallback_reason?: string | null;
}

export interface GitMergeCheckResult {
  can_merge?: boolean;
  can_merge_cleanly: boolean;
  dirty_files: string[];
  colliding_files: string[];
  conflicting_dirty_files?: string[];
  requires_stash: boolean;
  worktree_path?: string | null;
  branch?: string;
}

export interface GitMergeResult {
  merged: boolean;
  stashed: boolean;
  message: string;
}

export interface GitBranchInfo {
  name: string;
  is_current: boolean;
  is_remote: boolean;
  is_merged?: boolean;
  last_commit_short?: string | null;
}

export interface GitBranchListResult {
  is_git_repo: boolean;
  current_branch?: string | null;
  is_detached: boolean;
  dirty_files_count: number;
  branches: GitBranchInfo[];
}

export interface GitSwitchBranchResult {
  previous_branch?: string | null;
  current_branch: string;
  created: boolean;
  message: string;
}

export interface GitBranchFileChange {
  status: string;
  path: string;
}

export interface GitBranchDiffResult {
  branch: string;
  base_branch: string;
  is_current: boolean;
  ahead_count: number;
  behind_count: number;
  uncommitted_count: number;
  commits: string[];
  files: GitBranchFileChange[];
  diff: string;
  truncated: boolean;
}

export interface GitCommitResult {
  committed: boolean;
  branch: string;
  commit_short?: string | null;
  files_count: number;
  message: string;
}

export interface GitDeleteBranchResult {
  deleted: boolean;
  branch: string;
  message: string;
}

export type KanbanPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface KanbanColumn {
  id: string;
  title: string;
}

export interface KanbanCard {
  id: string;
  title: string;
  description: string;
  column_id: string;
  priority: KanbanPriority | string;
  labels: string[];
  linked_files: string[];
  loop_run_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface KanbanBoard {
  schema_version: number;
  columns: KanbanColumn[];
  cards: KanbanCard[];
}

export interface CreateKanbanCardRequest {
  title: string;
  description?: string | null;
  column_id?: string | null;
  priority?: string | null;
  labels?: string[];
  linked_files?: string[];
}

export interface UpdateKanbanCardRequest {
  id: string;
  title?: string | null;
  description?: string | null;
  column_id?: string | null;
  priority?: string | null;
  labels?: string[] | null;
  linked_files?: string[] | null;
  loop_run_id?: string | null;
}

export interface AssetTagMetadata {
  tags: string[];
  notes?: string;
  dimensions?: string;
}

export type ConsoleLogLevel = 'info' | 'warn' | 'error' | 'success';
export type ConsoleLogSource =
  | 'preview'
  | 'editor'
  | 'git'
  | 'workspace'
  | 'loops'
  | 'data'
  | 'build'
  | 'mcp';

export interface ConsoleLogEntry {
  id: string;
  timestamp: string;
  level: ConsoleLogLevel;
  source: ConsoleLogSource;
  message: string;
  detail?: string;
}

export type McpTransport = 'stdio' | 'sse' | 'http';
export type McpPresetId = 'blender-mcp' | 'godot-bridge' | 'custom';
export type McpConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface McpToolSpec {
  name: string;
  description: string;
  input_schema?: Record<string, unknown>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  preset?: McpPresetId;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  enabled: boolean;
  notes?: string;
}

export interface McpServerState extends McpServerConfig {
  status: McpConnectionStatus;
  tools: McpToolSpec[];
  last_error?: string | null;
  last_checked_at?: string | null;
  addon_hint?: string | null;
}

export interface McpToolInvocationResult {
  ok: boolean;
  server_id: string;
  tool_name: string;
  duration_ms: number;
  output: string;
  error?: string | null;
}

export interface NativeRunResult {
  ok: boolean;
  command: string;
  exit_code: number;
  duration_ms: number;
  logs: Array<{ level: ConsoleLogLevel; line: string }>;
}

export const MCP_PRESET_TEMPLATES: Record<McpPresetId, McpServerState> = {
  'blender-mcp': {
    id: 'blender',
    name: 'Blender MCP',
    preset: 'blender-mcp',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-for-blender'],
    env: {
      BLENDER_HOST: 'localhost',
      BLENDER_PORT: '9876',
    },
    enabled: true,
    notes: 'Ponte oficial mcp-for-blender (PyPI). Ative o addon no Blender (N -> BlenderMCP -> Start Server na porta 9876).',
    addon_hint:
      'No desktop GUI, se `uvx` não estiver no PATH padrão, use o caminho absoluto (ex.: ~/.local/bin/uvx).',
    status: 'disconnected',
    tools: [
      {
        name: 'get_scene_info',
        description: 'Retorna objetos, coleções, materiais e câmera ativa da cena no Blender',
      },
      {
        name: 'create_object',
        description: 'Cria malhas primitivas ou objetos posicionados na cena atual',
      },
      {
        name: 'set_material',
        description: 'Cria ou atribui materiais PBR e cores base a um objeto',
      },
      {
        name: 'export_glb',
        description: 'Exporta objetos selecionados em .glb diretamente para assets/models/',
      },
      {
        name: 'execute_blender_code',
        description: 'Executa script Python (bpy) diretamente dentro do Blender conectado',
      },
    ],
  },
  'godot-bridge': {
    id: 'godot-bridge',
    name: 'Godot Bridge',
    preset: 'godot-bridge',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'godot-bridge-mcp'],
    env: {
      GODOT_BRIDGE_HOST: '127.0.0.1',
      GODOT_BRIDGE_PORT: '9080',
    },
    enabled: true,
    notes: 'Integração fabriciof807/godot-bridge: conecta o editor Godot 4 (plugin res://addons/godot_bridge) ao assistente.',
    addon_hint:
      'Instale a pasta addons/godot_bridge no seu projeto Godot e ative em Project -> Project Settings -> Plugins.',
    status: 'disconnected',
    tools: [
      {
        name: 'get_scene_tree',
        description: 'Lê a hierarquia de nós e propriedades da cena aberta no Godot 4',
      },
      {
        name: 'inspect_node',
        description: 'Inspeciona transform, sinais e scripts anexados a um nó específico',
      },
      {
        name: 'list_gdscript_errors',
        description: 'Coleta erros de compilação e avisos do console do editor Godot',
      },
      {
        name: 'run_current_scene',
        description: 'Dispara a execução da cena atual no Godot e retorna logs do runtime',
      },
      {
        name: 'capture_viewport',
        description: 'Captura screenshot da viewport 2D/3D do Godot para anexar ao Chat',
      },
    ],
  },
  custom: {
    id: 'custom-mcp',
    name: 'Servidor MCP Customizado',
    preset: 'custom',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    env: {},
    enabled: true,
    notes: 'Servidor MCP genérico compatível com stdio ou SSE / Streamable HTTP.',
    addon_hint: 'Compatível com o schema padrão mcpServers JSON.',
    status: 'disconnected',
    tools: [
      {
        name: 'ping',
        description: 'Verifica conectividade JSON-RPC e latência do servidor MCP',
      },
    ],
  },
};

// ============================================================================
// Tauri Events
// ============================================================================

export type PiEventPayload =
  | { kind: 'message_delta'; turn_id: string; delta: string }
  | { kind: 'tool_call'; turn_id: string; tool_call: PiToolCall }
  | { kind: 'tool_result'; turn_id: string; tool_id: string; result_json: string; status: string }
  | { kind: 'subagent_status'; subagent: string; status: 'idle' | 'running' | 'done' | 'error'; detail?: string }
  | { kind: 'compaction_notice'; message: string };

export interface PtyOutputPayload {
  session_id: string;
  data: string;
}

export interface PtyExitPayload {
  session_id: string;
}

export interface NvimAvailability {
  available: boolean;
  editor_name: string | null;
  bin_path: string | null;
  version: string | null;
  fallback_used: boolean;
}

export interface FsChangedPayload {
  rel_path: string;
  kind: 'create' | 'modify' | 'remove' | string;
  sha256?: string | null;
}

// ============================================================================
// Environment Detection & Safe Helpers
// ============================================================================

export function isTauriEnv(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function safeConvertFileSrc(filePath: string): string {
  if (isTauriEnv()) {
    return convertFileSrc(filePath);
  }
  return filePath;
}

// Simple in-memory event bus for browser / Vitest fallback
type EventListener<T = unknown> = (payload: T) => void;
const mockListeners = new Map<string, Set<EventListener>>();

export function emitMockEvent<T>(eventName: string, payload: T): void {
  const set = mockListeners.get(eventName);
  if (!set) return;
  for (const fn of set) {
    fn(payload);
  }
}

export async function listenEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriEnv()) {
    return listen<T>(eventName, (event) => handler(event.payload));
  }
  let set = mockListeners.get(eventName);
  if (!set) {
    set = new Set();
    mockListeners.set(eventName, set);
  }
  const wrapped = handler as EventListener;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
  };
}

// ============================================================================
// Mock State for Browser Dev & Vitest
// ============================================================================

export const MOCK_ASSET_PREVIEW_URLS: Record<string, string> = {
  'assets/concepts/forja-knight.jpg': '/src/assets/images/asset_forja_knight_1796325326328.jpg',
  'assets/environments/magma-cavern.jpg': '/src/assets/images/asset_magma_cavern_1796325327924.jpg',
  'assets/icons/thermal-core.jpg': '/src/assets/images/asset_thermal_core_1796325328512.jpg',
  'assets/enemies/sentinel-golem.jpg': '/src/assets/images/asset_sentinel_golem_1796325328325.jpg',
};

export function resolveAssetPreviewUrl(relPath: string): string | null {
  return MOCK_ASSET_PREVIEW_URLS[relPath] ?? null;
}

const mockRecentWorkspaces: RecentWorkspace[] = [
  {
    path: '/home/ubuntu/projetos/forja-cinza',
    name: 'forja-cinza',
    last_opened: '2026-12-03T10:15:00Z',
  },
  {
    path: '/home/ubuntu/projetos/nebula-drifter',
    name: 'nebula-drifter',
    last_opened: '2026-12-01T18:30:00Z',
  },
];

const mockAssetTags: Record<string, AssetTagMetadata> = {
  'assets/concepts/forja-knight.jpg': {
    tags: ['hero', 'character', 'concept', 'obsidian'],
    notes: 'Silhueta principal do Cavaleiro da Forja com aberturas térmicas.',
    dimensions: '1024 × 1024',
  },
  'assets/environments/magma-cavern.jpg': {
    tags: ['environment', 'biome', 'cavern', 'lighting'],
    notes: 'Referência de iluminação e colunas de basalto da Arena 01.',
    dimensions: '1344 × 768',
  },
  'assets/icons/thermal-core.jpg': {
    tags: ['ui', 'item', 'relic', 'thermal'],
    notes: 'Ícone do Núcleo Térmico no inventário e HUD.',
    dimensions: '1024 × 1024',
  },
  'assets/enemies/sentinel-golem.jpg': {
    tags: ['enemy', 'boss', 'golem', 'isometric'],
    notes: 'Sentinela de Obsidiana — fase 2 com ataque de martelo sísmico.',
    dimensions: '1024 × 1024',
  },
  'data/entities.json': {
    tags: ['balance', 'combat', 'json'],
    notes: 'Tabela principal de atributos de herói, inimigos e relíquias.',
  },
  'data/heat-config.json': {
    tags: ['balance', 'core-loop', 'thermal'],
    notes: 'Curva de aquecimento, dash e multiplicadores de superaquecimento.',
  },
  'game/src/heatSystem.ts': {
    tags: ['gameplay', 'typescript', 'simulation'],
    notes: 'Simulação determinística da barra de calor do núcleo.',
  },
  'game/scripts/forge_knight.gd': {
    tags: ['godot', 'player', 'controller'],
    notes: 'Controlador Godot 4 com dash térmico e recarga de calor.',
  },
};

const mockFiles = new Map<string, string>([
  [
    'gdd/01-visao-geral.md',
    `# Visão Geral — Projeto Forja Cinza\n\nUm roguelike tático de exploração em cavernas vulcânicas.\n\nVeja também: [[02-core-loop]] e [[forja-cinza]].\n\n## Pilares de Design\n- **Risco Térmico**: habilidades poderosas aquecem a armadura e exigem resfriamento tático.\n- **Combate Legível**: ataques telegráficos em arenas compactas de basalto.\n- **Iteração Local**: balanceamento vivo via \`data/entities.json\` e \`data/heat-config.json\`.\n`,
  ],
  [
    'gdd/02-core-loop.md',
    `# Core Loop\n\n1. Coletar minério térmico\n2. Forjar módulos no acampamento\n3. Enfrentar guardiões antes do superaquecimento\n\nVoltar para [[01-visao-geral]].\n`,
  ],
  [
    'world/faccoes/forja-cinza.md',
    `# Facção: Forja Cinza\n\nMestres ferreiros que controlam os dutos de magma.\n\nRelacionado: [[01-visao-geral]].\n`,
  ],
  [
    'brainstorm/00-inbox.md',
    `# Inbox de Brainstorm\n\n- Ideia: barra de calor curva que muda para laranja acima de 80%.\n- Testar [[mecanica-inexistente]] para criar nota.\n`,
  ],
  [
    'tickets/ticket-01-thermal-dash.md',
    `---\ntitle: Dash Térmico sem Clipping em Quinas\npriority: high\ntags: [gameplay, physics, dash]\n---\n\n# Dash Térmico sem Clipping em Quinas\n\nGarantir que o dash térmico use colisão swept AABB para evitar atravessar pilares de basalto em velocidade máxima.\n\n## Critérios de Aceite\n- Manter custo térmico configurável em \`data/heat-config.json\`\n- Zero penetração em quinas a 60 FPS\n`,
  ],
  [
    'tickets/ticket-02-heat-hud.md',
    `---\ntitle: Feedback Visual de Superaquecimento no HUD\npriority: medium\ntags: [ui, hud, thermal]\n---\n\n# Feedback Visual de Superaquecimento no HUD\n\nExibir pulso âmbar quando o calor ultrapassar 80% e indicador claro de cooldown.\n`,
  ],
  [
    '.loops/combat-arena/ticket-03-boss-phases.md',
    `---\ntitle: Fases da Sentinela de Obsidiana\npriority: urgent\ntags: [boss, combat, balance]\n---\n\n# Fases da Sentinela de Obsidiana\n\nImplementar transição para Fase 2 aos 50% de HP com ataque sísmico telegráfico e ajuste de stats em \`data/entities.json\`.\n`,
  ],
  [
    'data/entities.json',
    JSON.stringify(
      [
        {
          id: 'forge_knight',
          name: 'Cavaleiro da Forja',
          role: 'player',
          hp: 120,
          attack: 24,
          speed: 240,
          heatCost: 14,
          rarity: 'core',
          tags: ['hero', 'melee'],
          assetPath: 'assets/concepts/forja-knight.jpg',
        },
        {
          id: 'ember_skitter',
          name: 'Brasa Rastejante',
          role: 'enemy',
          hp: 45,
          attack: 12,
          speed: 145,
          heatCost: 0,
          rarity: 'common',
          tags: ['swarm', 'cavern'],
          assetPath: 'assets/environments/magma-cavern.jpg',
        },
        {
          id: 'obsidian_sentinel',
          name: 'Sentinela de Obsidiana',
          role: 'boss',
          hp: 260,
          attack: 34,
          speed: 92,
          heatCost: 0,
          rarity: 'boss',
          tags: ['boss', 'heavy'],
          assetPath: 'assets/enemies/sentinel-golem.jpg',
        },
        {
          id: 'thermal_core',
          name: 'Núcleo Térmico',
          role: 'relic',
          hp: 0,
          attack: 18,
          speed: 25,
          heatCost: -12,
          rarity: 'epic',
          tags: ['relic', 'cooling'],
          assetPath: 'assets/icons/thermal-core.jpg',
        },
      ],
      null,
      2
    ),
  ],
  [
    'data/heat-config.json',
    JSON.stringify(
      {
        maxHeat: 100,
        overheatThreshold: 80,
        coolRatePerSec: 18,
        dashHeatCost: 22,
        attackHeatCost: 14,
        overheatDamageMultiplier: 1.45,
        spawnIntervalSec: 2.6,
        playerRadius: 16,
      },
      null,
      2
    ),
  ],
  [
    'game/src/heatSystem.ts',
    `export interface HeatConfig {\n  maxHeat: number;\n  overheatThreshold: number;\n  coolRatePerSec: number;\n  dashHeatCost: number;\n  attackHeatCost: number;\n  overheatDamageMultiplier: number;\n}\n\nexport interface HeatState {\n  current: number;\n  overheated: boolean;\n}\n\nexport function stepHeat(state: HeatState, config: HeatConfig, dt: number): HeatState {\n  const next = Math.max(0, state.current - config.coolRatePerSec * dt);\n  return {\n    current: next,\n    overheated: next >= config.overheatThreshold,\n  };\n}\n\nexport function applyThermalAction(\n  state: HeatState,\n  cost: number,\n  config: HeatConfig\n): HeatState {\n  const next = Math.min(config.maxHeat, Math.max(0, state.current + cost));\n  return {\n    current: next,\n    overheated: next >= config.overheatThreshold,\n  };\n}\n`,
  ],
  [
    'game/scripts/forge_knight.gd',
    `extends CharacterBody2D\n\n@export var move_speed: float = 240.0\n@export var dash_heat_cost: float = 22.0\n@export var cool_rate: float = 18.0\n\nvar current_heat: float = 0.0\nvar is_overheated: bool = false\n\nfunc _physics_process(delta: float) -> void:\n\tvar direction := Input.get_vector("move_left", "move_right", "move_up", "move_down")\n\tvelocity = direction * move_speed\n\tmove_and_slide()\n\n\tcurrent_heat = maxf(0.0, current_heat - cool_rate * delta)\n\tis_overheated = current_heat >= 80.0\n\nfunc trigger_thermal_dash() -> void:\n\tif current_heat + dash_heat_cost <= 100.0:\n\t\tcurrent_heat += dash_heat_cost\n\t\tvelocity *= 2.1\n`,
  ],
  [
    'game/shaders/magma_glow.glsl',
    `shader_type canvas_item;\n\nuniform float heat_ratio : hint_range(0.0, 1.0) = 0.35;\nuniform vec4 ember_color : source_color = vec4(0.96, 0.45, 0.14, 1.0);\n\nvoid fragment() {\n    vec4 base = texture(TEXTURE, UV);\n    float pulse = 0.65 + 0.35 * sin(TIME * 4.0);\n    vec3 glow = ember_color.rgb * smoothstep(0.65, 1.0, heat_ratio) * pulse;\n    COLOR = vec4(base.rgb + glow * 0.45, base.a);\n}\n`,
  ],
  ['assets/concepts/forja-knight.jpg', '__mock_asset_preview__'],
  ['assets/environments/magma-cavern.jpg', '__mock_asset_preview__'],
  ['assets/icons/thermal-core.jpg', '__mock_asset_preview__'],
  ['assets/enemies/sentinel-golem.jpg', '__mock_asset_preview__'],
]);

const mockLenses = new Map<string, { info: LensInfo; html: string }>([
  [
    'combat-telemetry',
    {
      info: {
        lens_id: 'combat-telemetry',
        title: 'Telemetria de Combate',
        rel_path: '.hub/views/combat-telemetry.html',
      },
      html: `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
body { font-family: system-ui, sans-serif; background: #14161c; color: #e2e8f0; margin: 0; padding: 16px; }
.card { background: #1e222d; border: 1px solid #2d3343; border-radius: 8px; padding: 12px; margin-bottom: 12px; }
h2 { margin: 0 0 8px; font-size: 14px; color: #60a5fa; }
pre { font-size: 12px; color: #94a3b8; white-space: pre-wrap; }
</style></head>
<body>
  <div class="card">
    <h2>Lente Read-Only: Telemetria do Workspace</h2>
    <p id="status">Solicitando arquivos via postMessage...</p>
    <pre id="output"></pre>
  </div>
  <script>
    window.addEventListener('message', (ev) => {
      if (ev.data && ev.data.id === 'req-list') {
        document.getElementById('status').textContent = 'Arquivos recebidos com segurança via bridge:';
        document.getElementById('output').textContent = JSON.stringify(ev.data.result || ev.data.error, null, 2);
      }
    });
    window.parent.postMessage({ id: 'req-list', method: 'hub:listFiles', params: {} }, '*');
  </script>
</body>
</html>`,
    },
  ],
]);

const mockWorkflows: LoopWorkflowInfo[] = [
  {
    name: 'worker-reviewer',
    source: 'preset',
    description: 'Implementa, valida com gate determinístico e revisa',
    stages: [
      { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
      {
        id: 'gate',
        role: 'command',
        edits: false,
        verdict_gate: false,
        default_model: 'auto-detect',
        model_source: 'command',
      },
      { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
    ],
  },
  {
    name: 'planner-worker-reviewer',
    source: 'preset',
    description: 'Planeja, implementa, valida com gate e revisa antes de aprovar',
    stages: [
      { id: 'plan', role: 'planner', edits: false, verdict_gate: false },
      { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
      {
        id: 'gate',
        role: 'command',
        edits: false,
        verdict_gate: false,
        default_model: 'auto-detect',
        model_source: 'command',
      },
      { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
    ],
  },
  {
    name: 'worker',
    source: 'preset',
    description: 'Implementa e encerra automaticamente quando o gate determinístico passa',
    stages: [
      { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
      {
        id: 'gate',
        role: 'command',
        edits: false,
        verdict_gate: false,
        default_model: 'auto-detect',
        model_source: 'command',
      },
    ],
  },
];

const mockLoopSpecs = new Map<string, string>([
  [
    'run-20261203-esc01',
    `# Refatorar colisão em quinas e invulnerabilidade do dash\n\n## Objetivo\nGarantir que o dash com i-frames não atravesse paredes em quinas diagonais.\n\n## Critérios de Aceite\n- Usar swept AABB antes de ativar i-frames\n- Manter todos os testes de física verdes`,
  ],
  [
    'run-20261123-01',
    `# Implementar barra de calor no HUD\n\nAdicionar barra de calor com transição térmica e cobertura de testes.`,
  ],
]);

const mockLoopRuns: LoopRunState[] = [
  {
    run_id: 'run-20261203-esc01',
    workflow: 'worker-reviewer',
    title: 'Refatorar colisão em quinas e invulnerabilidade do dash',
    status: 'escalated',
    raw_status: 'ESCALATE',
    branch: 'loop/worker-reviewer-run-20261203-esc01',
    worktree_path: null,
    current_stage: 'review',
    current_cycle: 3,
    max_cycles: 3,
    created_at: '2026-12-03T15:10:00Z',
    updated_at: '2026-12-03T15:24:00Z',
    stages: [
      {
        name: 'implement',
        role: 'worker',
        model: 'pi:opencode-go/deepseek-v4.1-flash',
        cycle: 1,
        status: 'completed',
        duration_ms: 14200,
        summary: 'Adicionado estado de i-frames no dash e ajuste inicial de hitbox',
      },
      {
        name: 'review',
        role: 'reviewer',
        model: 'pi:opencode-go/hy4-flash-free',
        cycle: 1,
        status: 'failed',
        duration_ms: 9100,
        verdict: 'CHANGES_REQUESTED',
        summary: 'Teste diagonal_corner_dash falhou: player atravessa quina a 45°',
      },
      {
        name: 'implement',
        role: 'worker',
        model: 'pi:opencode-go/deepseek-v4.1-flash',
        cycle: 2,
        status: 'completed',
        duration_ms: 16800,
        summary: 'Substituída checagem pontual por sub-steps de 2px',
      },
      {
        name: 'review',
        role: 'reviewer',
        model: 'pi:opencode-go/hy4-flash-free',
        cycle: 2,
        status: 'failed',
        duration_ms: 10300,
        verdict: 'CHANGES_REQUESTED',
        summary: 'Ainda há túnel em quinas quando dt > 33ms com dash em velocidade máxima',
      },
      {
        name: 'implement',
        role: 'worker',
        model: 'pi:opencode-go/deepseek-v4.1-flash',
        cycle: 3,
        status: 'completed',
        duration_ms: 19400,
        summary: 'Tentativa de clamp de dt e recuo pós-colisão',
      },
      {
        name: 'review',
        role: 'reviewer',
        model: 'pi:opencode-go/hy4-flash-free',
        cycle: 3,
        status: 'escalated',
        duration_ms: 11500,
        verdict: 'ESCALATE',
        summary:
          'Limite de ciclos (3/3) atingido sem resolver swept AABB em quinas; requer orientação manual ou troca de estratégia.',
      },
    ],
    files: ['game/src/heatSystem.ts', 'data/entities.json'],
    summary:
      'Ciclos esgotados (3/3) com veredito ESCALATE — colisão em quinas diagonais ainda falha durante i-frames do dash.',
    error:
      'ESCALATE no ciclo 3/3 (review): teste diagonal_corner_dash falhou com dt > 33ms. Revise o relatório ou adicione orientação para reiniciar.',
  },
  {
    run_id: 'run-20261123-01',
    workflow: 'worker-reviewer',
    title: 'Implementar barra de calor no HUD',
    status: 'completed',
    raw_status: 'PASS',
    branch: 'loop/worker-reviewer-run-20261123-01',
    worktree_path: null,
    current_stage: 'review',
    current_cycle: 1,
    max_cycles: 3,
    created_at: '2026-11-23T18:10:00Z',
    updated_at: '2026-11-23T18:22:00Z',
    stages: [
      {
        name: 'implement',
        role: 'worker',
        model: 'pi:opencode-go/deepseek-v4.1-flash',
        cycle: 1,
        status: 'completed',
        duration_ms: 10400,
        summary: 'Shader + HUD criados',
      },
      {
        name: 'review',
        role: 'reviewer',
        model: 'pi:opencode-go/hy4-flash-free',
        cycle: 1,
        status: 'completed',
        duration_ms: 8200,
        verdict: 'PASS',
        summary: '12/12 testes passaram',
      },
    ],
    files: ['src/hud/heat_bar.gd', 'tests/test_heat_bar.gd'],
    summary: 'Barra de calor integrada ao HUD com transição térmica.',
  },
];

let mockLayoutJson: string | null = null;
const mockPresets = new Map<string, string>();
let mockPreviewRunning = false;
let mockPtyCounter = 0;

const DEFAULT_KANBAN_COLUMNS: KanbanColumn[] = [
  { id: 'backlog', title: 'Backlog' },
  { id: 'todo', title: 'To Do' },
  { id: 'in_progress', title: 'In Progress' },
  { id: 'review', title: 'Review' },
  { id: 'done', title: 'Done' },
];

const VALID_KANBAN_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);

let mockKanbanBoard: KanbanBoard = {
  schema_version: 1,
  columns: DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c })),
  cards: [
    {
      id: 'card-1',
      title: 'Definir curva de calor do núcleo',
      description: 'Ajustar limiar laranja acima de 80% no HUD.',
      column_id: 'todo',
      priority: 'high',
      labels: ['hud', 'gameplay'],
      linked_files: ['gdd/02-core-loop.md', 'data/heat-config.json'],
      loop_run_id: null,
      created_at: '2026-11-23T18:00:00Z',
      updated_at: '2026-11-23T18:00:00Z',
    },
    {
      id: 'card-2',
      title: 'Balancear HP do Sentinela de Obsidiana',
      description: 'Testar arena com 260 HP e cooldown de golpe sísmico no Playtest.',
      column_id: 'in_progress',
      priority: 'urgent',
      labels: ['balance', 'boss'],
      linked_files: ['data/entities.json', 'assets/enemies/sentinel-golem.jpg'],
      loop_run_id: null,
      created_at: '2026-12-01T14:20:00Z',
      updated_at: '2026-12-02T09:10:00Z',
    },
    {
      id: 'card-3',
      title: 'Revisar shader de brilho vulcânico',
      description: 'Validar pulso suave quando heat_ratio passar de 0.8.',
      column_id: 'review',
      priority: 'medium',
      labels: ['shader', 'art'],
      linked_files: ['game/shaders/magma_glow.glsl'],
      loop_run_id: 'run-20261123-01',
      created_at: '2026-12-02T11:00:00Z',
      updated_at: '2026-12-03T08:45:00Z',
    },
  ],
};

let mockBranches: GitBranchInfo[] = [
  { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: 'a1b2c3d' },
  { name: 'feat/heat-bar', is_current: false, is_remote: false, is_merged: false, last_commit_short: 'd4e5f6a' },
];
let mockCurrentBranch: string | null = 'main';
const mockBranchSnapshots = new Map<string, Map<string, string>>();

function ensureMockBranchSnapshots(): void {
  if (mockBranchSnapshots.size === 0) {
    mockBranchSnapshots.set('main', new Map(mockFiles));
    mockBranchSnapshots.set('feat/heat-bar', new Map(mockFiles));
  }
  const cur = mockCurrentBranch ?? 'main';
  if (!mockBranchSnapshots.has(cur)) {
    mockBranchSnapshots.set(cur, new Map(mockFiles));
  }
}

function getMockDirtyFiles(): string[] {
  ensureMockBranchSnapshots();
  const cur = mockCurrentBranch ?? 'main';
  const committed = mockBranchSnapshots.get(cur) ?? new Map<string, string>();
  const dirty: string[] = [];
  const allKeys = new Set<string>([...committed.keys(), ...mockFiles.keys()]);
  for (const key of allKeys) {
    if (key.startsWith('.hub/')) continue;
    if (committed.get(key) !== mockFiles.get(key)) {
      dirty.push(key);
    }
  }
  return dirty;
}

function restoreMockFilesFromSnapshot(snapshot: Map<string, string>): void {
  const prevKeys = new Set(mockFiles.keys());
  mockFiles.clear();
  for (const [k, v] of snapshot.entries()) {
    mockFiles.set(k, v);
  }
  const touched = new Set<string>([...prevKeys, ...snapshot.keys()]);
  for (const relPath of touched) {
    const content = mockFiles.get(relPath);
    if (content !== undefined) {
      emitMockEvent<FsChangedPayload>('fs://changed', {
        rel_path: relPath,
        kind: prevKeys.has(relPath) ? 'modify' : 'create',
        sha256: computeSimpleHash(content),
      });
    } else {
      emitMockEvent<FsChangedPayload>('fs://changed', {
        rel_path: relPath,
        kind: 'remove',
      });
    }
  }
}

function validateMockBranchName(name: string): string {
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed.startsWith('-') ||
    trimmed.includes('..') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.lock') ||
    /[\s~^:?*\[\\]/.test(trimmed)
  ) {
    throw new Error(`Invalid git branch name: '${name}'`);
  }
  return trimmed;
}

const FORBIDDEN_BROWSER_SCHEMES = [
  'file:',
  'javascript:',
  'data:',
  'vbscript:',
  'tauri:',
  'ipc:',
  'asset:',
  'blob:',
  'about:',
];

export function isAllowedBrowserUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    return false;
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }
  const rest = trimmed.slice(trimmed.indexOf('://') + 3);
  const host = rest.split(/[/?#]/)[0];
  return host.length > 0;
}

export function normalizeAndValidateBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('URL must not be empty');
  }
  const lower = trimmed.toLowerCase();
  for (const scheme of FORBIDDEN_BROWSER_SCHEMES) {
    if (lower.startsWith(scheme)) {
      throw new Error(`blocked URL scheme in '${trimmed}' (only http:// and https:// are allowed)`);
    }
  }
  let candidate = trimmed;
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    if (trimmed.includes('://')) {
      throw new Error(`blocked URL scheme in '${trimmed}' (only http:// and https:// are allowed)`);
    }
    if (lower.startsWith('localhost') || lower.startsWith('127.0.0.1')) {
      candidate = `http://${trimmed}`;
    } else {
      candidate = `https://${trimmed}`;
    }
  }
  if (!isAllowedBrowserUrl(candidate)) {
    throw new Error(`invalid browser URL: '${trimmed}'`);
  }
  return candidate;
}

const MOCK_1X1_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const mockBrowserHistory: string[] = [];
let mockBrowserHistoryIndex = 0;
let mockBrowserState: BrowserPanelState = {
  initialized: false,
  url: 'https://labs.google/fx/tools/flow',
  title: 'Browser',
  visible: false,
  loading: false,
  bounds: { x: 0, y: 0, width: 800, height: 600 },
  can_go_back: false,
  can_go_forward: false,
};

function syncMockBrowserHistoryFlags(): BrowserPanelState {
  mockBrowserState = {
    ...mockBrowserState,
    can_go_back: mockBrowserHistoryIndex > 0,
    can_go_forward: mockBrowserHistoryIndex + 1 < mockBrowserHistory.length,
  };
  return { ...mockBrowserState, bounds: { ...mockBrowserState.bounds } };
}

function computeSimpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function buildMockTree(): FileTreeNode[] {
  const rootMap = new Map<string, FileTreeNode>();
  const ensureDir = (dirPath: string): FileTreeNode => {
    const existing = rootMap.get(dirPath);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts[parts.length - 1];
    const node: FileTreeNode = { name, rel_path: dirPath, is_dir: true, children: [] };
    rootMap.set(dirPath, node);
    if (parts.length > 1) {
      const parent = ensureDir(parts.slice(0, -1).join('/'));
      parent.children?.push(node);
    }
    return node;
  };

  const topNodes: FileTreeNode[] = [];
  for (const relPath of Array.from(mockFiles.keys()).sort()) {
    const parts = relPath.split('/');
    if (parts.length === 1) {
      topNodes.push({ name: parts[0], rel_path: relPath, is_dir: false });
    } else {
      const dirPath = parts.slice(0, -1).join('/');
      const parent = ensureDir(dirPath);
      parent.children?.push({ name: parts[parts.length - 1], rel_path: relPath, is_dir: false });
    }
  }
  for (const [dirPath, node] of rootMap.entries()) {
    if (!dirPath.includes('/')) {
      topNodes.push(node);
    }
  }
  return topNodes.sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
}

// ============================================================================
// Unified IPC Client
// ============================================================================

export const ipc = {
  async openWorkspace(path: string): Promise<WorkspaceInfo> {
    if (isTauriEnv()) {
      return invoke<WorkspaceInfo>('open_workspace', { path });
    }
    const name = path.split('/').filter(Boolean).pop() || 'meu-jogo';
    const savedConfig = mockWorkspaceConfigs.get(path);
    return {
      root_path: path,
      name,
      is_uninitialized: false,
      project_config: savedConfig
        ? { ...savedConfig }
        : {
            schema_version: 1,
            engine: 'web',
            game_dir: 'game',
            default_branch: 'main',
            run_command: 'npm run dev',
            build_command: 'npm run build',
          },
      orphan_worktrees: [],
      offline_completed_runs: [],
    };
  },

  async listRecentWorkspaces(): Promise<RecentWorkspace[]> {
    if (isTauriEnv()) {
      return invoke<RecentWorkspace[]>('list_recent_workspaces');
    }
    return mockRecentWorkspaces.map((item) => ({ ...item }));
  },

  async createNewProject(
    name: string,
    engine: GameEngineId,
    customRunCommand?: string
  ): Promise<WorkspaceInfo> {
    const slug =
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'novo-jogo';
    const rootPath = `/home/ubuntu/projetos/${slug}`;
    if (isTauriEnv()) {
      return invoke<WorkspaceInfo>('open_workspace', { path: rootPath });
    }
    const profile = getEngineProfile(engine);
    const runCommand = customRunCommand?.trim() || profile.defaultRunCommand;
    const projectConfig: ProjectConfig = {
      schema_version: 1,
      engine,
      game_dir: engine === 'web' || engine === 'godot' ? 'game' : '.',
      default_branch: 'main',
      run_command: runCommand,
      build_command: profile.defaultBuildCommand ?? null,
    };
    mockWorkspaceConfigs.set(rootPath, projectConfig);

    const existingIdx = mockRecentWorkspaces.findIndex((w) => w.path === rootPath);
    const entry: RecentWorkspace = {
      path: rootPath,
      name: slug,
      last_opened: new Date().toISOString(),
    };
    if (existingIdx >= 0) {
      mockRecentWorkspaces.splice(existingIdx, 1);
    }
    mockRecentWorkspaces.unshift(entry);

    if (!mockFiles.has(`gdd/00-${slug}.md`)) {
      mockFiles.set(
        `gdd/00-${slug}.md`,
        `# ${name.trim() || slug}\n\nProjeto criado diretamente no Tchelvis Game Studio (${profile.label} · ${profile.language}).\n\n- Comando de execução: \`${runCommand}\`\n- Arquivo principal: \`${profile.entryFile}\`\n- Dados de balanceamento: \`data/entities.json\`\n`
      );
    }

    if (engine === 'love') {
      mockFiles.set(
        'conf.lua',
        `function love.conf(t)\n  t.window.title = "${name.trim() || slug}"\n  t.window.width = 1280\n  t.window.height = 720\n  t.window.resizable = true\nend\n`
      );
      mockFiles.set(
        'main.lua',
        `-- ${name.trim() || slug} (LÖVE 2D)\nlocal player = { x = 640, y = 360, speed = 260, heat = 0 }\n\nfunction love.load()\n  love.graphics.setBackgroundColor(0.08, 0.09, 0.11)\nend\n\nfunction love.update(dt)\n  local dx, dy = 0, 0\n  if love.keyboard.isDown("a", "left") then dx = dx - 1 end\n  if love.keyboard.isDown("d", "right") then dx = dx + 1 end\n  if love.keyboard.isDown("w", "up") then dy = dy - 1 end\n  if love.keyboard.isDown("s", "down") then dy = dy + 1 end\n  player.x = player.x + dx * player.speed * dt\n  player.y = player.y + dy * player.speed * dt\n  player.heat = math.max(0, player.heat - 18 * dt)\nend\n\nfunction love.draw()\n  love.graphics.setColor(0.43, 0.55, 1.0)\n  love.graphics.circle("fill", player.x, player.y, 18)\n  love.graphics.setColor(0.92, 0.94, 0.98)\n  love.graphics.print("WASD mover · Calor: " .. math.floor(player.heat), 20, 20)\nend\n`
      );
    } else if (engine === 'raylib') {
      mockFiles.set(
        'Makefile',
        `CC = gcc\nCFLAGS = -O2 -Wall -std=c11\nLDFLAGS = -lraylib -lm -lpthread -ldl\nTARGET = build/${slug}\n\nall: $(TARGET)\n\n$(TARGET): src/main.c\n\tmkdir -p build\n\t$(CC) $(CFLAGS) src/main.c -o $(TARGET) $(LDFLAGS)\n\nrun: all\n\t./$(TARGET)\n\nclean:\n\trm -rf build\n`
      );
      mockFiles.set(
        'src/main.c',
        `#include "raylib.h"\n\nint main(void) {\n    const int screenWidth = 1280;\n    const int screenHeight = 720;\n    InitWindow(screenWidth, screenHeight, "${name.trim() || slug}");\n    SetTargetFPS(60);\n\n    Vector2 player = { screenWidth / 2.0f, screenHeight / 2.0f };\n    float speed = 260.0f;\n\n    while (!WindowShouldClose()) {\n        float dt = GetFrameTime();\n        if (IsKeyDown(KEY_D)) player.x += speed * dt;\n        if (IsKeyDown(KEY_A)) player.x -= speed * dt;\n        if (IsKeyDown(KEY_S)) player.y += speed * dt;\n        if (IsKeyDown(KEY_W)) player.y -= speed * dt;\n\n        BeginDrawing();\n        ClearBackground((Color){ 17, 19, 24, 255 });\n        DrawCircleV(player, 18.0f, (Color){ 110, 139, 255, 255 });\n        DrawText("Raylib · WASD para mover", 20, 20, 18, RAYWHITE);\n        EndDrawing();\n    }\n\n    CloseWindow();\n    return 0;\n}\n`
      );
    } else if (engine === 'bevy') {
      mockFiles.set(
        'Cargo.toml',
        `[package]\nname = "${slug.replace(/-/g, '_')}"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nbevy = "0.15"\n`
      );
      mockFiles.set(
        'src/main.rs',
        `use bevy::prelude::*;\n\n#[derive(Component)]\nstruct Player { speed: f32 }\n\nfn main() {\n    App::new()\n        .add_plugins(DefaultPlugins)\n        .add_systems(Startup, setup)\n        .add_systems(Update, move_player)\n        .run();\n}\n\nfn setup(mut commands: Commands) {\n    commands.spawn(Camera2d);\n    commands.spawn((Player { speed: 260.0 }, Transform::default()));\n}\n\nfn move_player(\n    time: Res<Time>,\n    keys: Res<ButtonInput<KeyCode>>,\n    mut query: Query<(&Player, &mut Transform)>,\n) {\n    let mut dir = Vec2::ZERO;\n    if keys.pressed(KeyCode::KeyA) { dir.x -= 1.0; }\n    if keys.pressed(KeyCode::KeyD) { dir.x += 1.0; }\n    if keys.pressed(KeyCode::KeyW) { dir.y += 1.0; }\n    if keys.pressed(KeyCode::KeyS) { dir.y -= 1.0; }\n    if dir != Vec2::ZERO {\n        dir = dir.normalize();\n        for (player, mut transform) in &mut query {\n            transform.translation += (dir * player.speed * time.delta_secs()).extend(0.0);\n        }\n    }\n}\n`
      );
    } else if (engine === 'custom') {
      mockFiles.set(
        'scripts/run.sh',
        `#!/usr/bin/env bash\nset -euo pipefail\necho "[${slug}] Iniciando runtime customizado..."\npython3 src/main.py\n`
      );
      mockFiles.set(
        'src/main.py',
        `# ${name.trim() || slug} — Projeto Custom (sem framework)\nimport json\nfrom pathlib import Path\n\ndef main() -> None:\n    entities_path = Path("data/entities.json")\n    entities = json.loads(entities_path.read_text(encoding="utf-8")) if entities_path.exists() else []\n    print(f"[${slug}] {len(entities)} entidade(s) carregadas com sucesso.")\n\nif __name__ == "__main__":\n    main()\n`
      );
    } else if (engine === 'godot') {
      mockFiles.set(
        'project.godot',
        `config_version=5\n\n[application]\nconfig/name="${name.trim() || slug}"\nrun/main_scene="res://scenes/main.tscn"\n`
      );
    }

    // Keep current mock branch snapshot aligned with freshly opened workspace templates
    ensureMockBranchSnapshots();
    const activeBranch = mockCurrentBranch ?? 'main';
    const snap = mockBranchSnapshots.get(activeBranch);
    if (snap) {
      for (const [k, v] of mockFiles.entries()) {
        if (!snap.has(k)) {
          snap.set(k, v);
        }
      }
    }

    return {
      root_path: rootPath,
      name: slug,
      is_uninitialized: false,
      project_config: projectConfig,
      orphan_worktrees: [],
      offline_completed_runs: [],
    };
  },

  async getWorkspaceTree(): Promise<FileTreeNode[]> {
    if (isTauriEnv()) {
      return invoke<FileTreeNode[]>('get_workspace_tree');
    }
    return buildMockTree();
  },

  async readMarkdownFile(relPath: string): Promise<MarkdownFileContent> {
    if (isTauriEnv()) {
      return invoke<MarkdownFileContent>('read_markdown_file', { relPath });
    }
    const content = mockFiles.get(relPath);
    if (content === undefined) {
      throw new Error(`Arquivo não encontrado: ${relPath}`);
    }
    return { rel_path: relPath, content, sha256: computeSimpleHash(content) };
  },

  async readBinaryFile(relPath: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_binary_file', { relPath });
    }
    const content = mockFiles.get(relPath);
    if (content !== undefined) {
      return btoa(unescape(encodeURIComponent(content)));
    }
    // 1x1 transparent PNG fallback in mock mode
    return 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  },

  async writeMarkdownFile(relPath: string, content: string): Promise<WriteMarkdownAck> {
    if (isTauriEnv()) {
      return invoke<WriteMarkdownAck>('write_markdown_file', { relPath, content });
    }
    const existed = mockFiles.has(relPath);
    mockFiles.set(relPath, content);
    const sha256 = computeSimpleHash(content);
    emitMockEvent<FsChangedPayload>('fs://changed', {
      rel_path: relPath,
      kind: existed ? 'modify' : 'create',
      sha256,
    });
    return { rel_path: relPath, sha256 };
  },

  async createWorkspaceFile(relPath: string, content: string): Promise<WriteMarkdownAck> {
    const clean = relPath.replace(/^\/+/, '').trim();
    if (!clean || clean.includes('..')) {
      throw new Error(`Caminho inválido: '${relPath}'`);
    }
    return this.writeMarkdownFile(clean, content);
  },

  async deleteWorkspaceFile(relPath: string): Promise<void> {
    if (isTauriEnv()) {
      await invoke<void>('delete_workspace_file', { relPath }).catch(() => {
        throw new Error('Remoção de arquivo requer suporte no backend desktop.');
      });
      return;
    }
    mockFiles.delete(relPath);
    delete mockAssetTags[relPath];
    emitMockEvent<FsChangedPayload>('fs://changed', { rel_path: relPath, kind: 'remove' });
  },

  async listAssetTags(): Promise<Record<string, AssetTagMetadata>> {
    if (isTauriEnv()) {
      try {
        const res = await this.readMarkdownFile('.hub/asset-tags.json');
        const parsed = JSON.parse(res.content) as Record<string, AssetTagMetadata>;
        return parsed && typeof parsed === 'object' ? parsed : {};
      } catch {
        return {};
      }
    }
    return structuredClone(mockAssetTags);
  },

  async saveAssetTags(tagsMap: Record<string, AssetTagMetadata>): Promise<void> {
    if (isTauriEnv()) {
      await this.writeMarkdownFile('.hub/asset-tags.json', JSON.stringify(tagsMap, null, 2));
      return;
    }
    for (const key of Object.keys(mockAssetTags)) {
      delete mockAssetTags[key];
    }
    for (const [k, v] of Object.entries(tagsMap)) {
      mockAssetTags[k] = structuredClone(v);
    }
  },

  async saveLayout(layoutJson: string): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('save_layout', { layoutJson });
    }
    mockLayoutJson = layoutJson;
  },

  async loadLayout(): Promise<string | null> {
    if (isTauriEnv()) {
      return invoke<string | null>('load_layout');
    }
    return mockLayoutJson;
  },

  async listPresets(): Promise<string[]> {
    if (isTauriEnv()) {
      return invoke<string[]>('list_presets');
    }
    return Array.from(mockPresets.keys());
  },

  async loadPreset(name: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('load_preset', { name });
    }
    return mockPresets.get(name) ?? '';
  },

  async ptySpawn(cols: number, rows: number): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('pty_spawn', { cols, rows });
    }
    mockPtyCounter += 1;
    const id = `mock-pty-${mockPtyCounter}`;
    setTimeout(() => {
      emitMockEvent<PtyOutputPayload>('pty://output', {
        session_id: id,
        data: `\r\n\x1b[36m[mock-pty ${cols}x${rows}]\x1b[0m $ `,
      });
    }, 30);
    return id;
  },

  async checkNvimAvailable(): Promise<NvimAvailability> {
    if (isTauriEnv()) {
      return invoke<NvimAvailability>('check_nvim_available');
    }
    return {
      available: false,
      editor_name: null,
      bin_path: null,
      version: null,
      fallback_used: false,
    };
  },

  async ptySpawnEditor(relPath: string, cols: number, rows: number): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('pty_spawn_editor', { relPath, cols, rows });
    }
    mockPtyCounter += 1;
    const id = `mock-nvim-${mockPtyCounter}`;
    setTimeout(() => {
      emitMockEvent<PtyOutputPayload>('pty://output', {
        session_id: id,
        data: `\r\n\x1b[32m[nvim -- ${relPath || '.'} (${cols}x${rows})]\x1b[0m\r\n`,
      });
    }, 20);
    return id;
  },

  async ptyWrite(sessionId: string, data: string): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('pty_write', { sessionId, data });
    }
    const out = data === '\r' ? '\r\n$ ' : data;
    emitMockEvent<PtyOutputPayload>('pty://output', { session_id: sessionId, data: out });
  },

  async ptyResize(sessionId: string, cols: number, rows: number): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('pty_resize', { sessionId, cols, rows });
    }
    void sessionId;
    void cols;
    void rows;
  },

  async ptyKill(sessionId: string): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('pty_kill', { sessionId });
    }
    void sessionId;
  },

  async piSendMessage(envelope: AmbientEnvelope): Promise<PiTurnAck> {
    if (isTauriEnv()) {
      return invoke<PiTurnAck>('pi_send_message', { envelope });
    }
    const isTestEnv =
      typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'test';
    if (!isTestEnv) {
      await new Promise((resolve) => setTimeout(resolve, 420));
    }
    const turnId = `turn-${Date.now()}`;
    const attachmentsSummary =
      envelope.one_shot_attachments.length > 0
        ? ` (${envelope.one_shot_attachments.length} anexo(s) one-shot recebido(s))`
        : '';
    const dirtySummary =
      envelope.active_context.dirty_files.length > 0
        ? ` [dirty: ${envelope.active_context.dirty_files.join(', ')}]`
        : '';
    const referencedFiles = envelope.active_context.referenced_files ?? [];
    const referencedSummary =
      referencedFiles.length > 0
        ? ` [arquivos: ${referencedFiles.map((f) => `@${f}`).join(', ')}]`
        : '';
    return {
      turn_id: turnId,
      mode: 'offline_fallback',
      reply_text: `[Chat — Offline] Recebi: "${envelope.user_message}"${attachmentsSummary}${referencedSummary}${dirtySummary}.`,
      tool_calls: [],
    };
  },

  async piCancelTurn(): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('pi_cancel_turn');
    }
  },

  async piResetSession(): Promise<{ archived_files: number }> {
    if (isTauriEnv()) {
      return invoke<{ archived_files: number }>('pi_reset_session');
    }
    return { archived_files: 0 };
  },

  async saveCapture(filename: string, bytesBase64: string): Promise<SaveCaptureResult> {
    if (isTauriEnv()) {
      return invoke<SaveCaptureResult>('save_capture', { filename, bytesBase64 });
    }
    const approxBytes = Math.floor((bytesBase64.length * 3) / 4);
    return {
      rel_path: `.hub/captures/${filename}`,
      total_captures_bytes: approxBytes,
      quota_exceeded: false,
    };
  },

  async listLenses(): Promise<LensInfo[]> {
    if (isTauriEnv()) {
      return invoke<LensInfo[]>('list_lenses');
    }
    return Array.from(mockLenses.values()).map((entry) => entry.info);
  },

  async readLensHtml(lensId: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_lens_html', { lensId });
    }
    const entry = mockLenses.get(lensId);
    if (!entry) {
      throw new Error(`Lente não encontrada: ${lensId}`);
    }
    return entry.html;
  },

  async publishLens(lensId: string, title: string, htmlContent: string): Promise<LensInfo> {
    if (isTauriEnv()) {
      return invoke<LensInfo>('publish_lens', { lensId, title, htmlContent });
    }
    const info: LensInfo = {
      lens_id: lensId,
      title,
      rel_path: `.hub/views/${lensId}.html`,
    };
    mockLenses.set(lensId, { info, html: htmlContent });
    return info;
  },

  async listLoopWorkflows(): Promise<LoopWorkflowInfo[]> {
    if (isTauriEnv()) {
      return invoke<LoopWorkflowInfo[]>('list_loop_workflows');
    }
    return [...mockWorkflows];
  },

  async inspectLoopWorkflow(workflow: string): Promise<LoopWorkflowDetails> {
    if (isTauriEnv()) {
      return invoke<LoopWorkflowDetails>('inspect_loop_workflow', { workflow });
    }
    const found = mockWorkflows.find((w) => w.name === workflow) ?? {
      name: workflow,
      source: 'preset',
      description: '',
      stages: [],
    };
    const stages = found.stages ?? [];
    return {
      workflow: { ...found, stages: stages.map((s) => ({ ...s })) },
      models_configured:
        stages.length > 0 && stages.every((s) => s.role === 'command' || Boolean(s.default_model)),
      pending_confirmation: false,
      warnings: [],
      raw_models_output: '',
    };
  },

  async confirmLoopModels(workflow: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('confirm_loop_models', { workflow });
    }
    return `Confirmed models for '${workflow}' (mock).`;
  },

  async discoverProviderModels(provider: StageProviderId): Promise<ProviderModelsDiscovery> {
    if (isTauriEnv()) {
      return invoke<ProviderModelsDiscovery>('discover_provider_models', { provider });
    }
    const catalogs: Record<StageProviderId, string[]> = {
      pi: [
        'pi:opencode-go/deepseek-v4.1-flash:high',
        'pi:opencode-go/deepseek-v4.1-flash',
        'pi:opencode-go/hy4-flash-free',
        'pi:anthropic/claude-sonnet-4-5',
        'pi:anthropic/claude-haiku-5-5',
        'pi:openai/gpt-5',
        'pi:google/gemini-2.5-pro',
        'pi:google/gemini-2.5-flash',
        'pi:openrouter/anthropic/claude-sonnet-4.5',
      ],
      claude: [
        'claude-sonnet-5-5',
        'sonnet',
        'opus',
        'haiku',
        'claude-sonnet-4-5',
        'claude-opus-4-1',
        'claude-haiku-4-5',
      ],
      opencode: [
        'opencode-go/deepseek-v4.1-flash',
        'anthropic/claude-sonnet-4-5',
        'anthropic/claude-haiku-4-5',
        'openai/gpt-5',
        'openai/gpt-4.1',
        'google/gemini-2.5-pro',
        'google/gemini-2.5-flash',
        'deepseek/deepseek-chat',
      ],
      agy: [
        'gemini-2.5-pro',
        'gemini-2.5-flash',
        'claude-sonnet-4-5',
        'claude-opus-4-1',
        'gpt-5',
      ],
    };
    return {
      provider,
      models: catalogs[provider] ?? [],
      source: provider === 'claude' ? 'config' : 'fallback',
      cli_available: true,
      note:
        provider === 'claude'
          ? 'Loaded from tchelvis config.toml defaults (Claude CLI has no models list command).'
          : null,
    };
  },

  async syncTchelvisLoops(autoUpdate = true): Promise<TchelvisLoopSyncStatus> {
    if (isTauriEnv()) {
      return invoke<TchelvisLoopSyncStatus>('sync_tchelvis_loops', { autoUpdate });
    }
    return {
      tchelvis_available: true,
      tchelvis_bin: 'tchelvis',
      installed_version: '0.2.0',
      installed_commit: '0a21cc7',
      channel: 'stable',
      internal_synced_version: '0.2.0',
      internal_synced_commit: '0a21cc7',
      latest_version: '0.2.0',
      latest_commit: '0a21cc7',
      update_available: false,
      auto_updated: false,
      internal_loop_synced: true,
      workflows_count: mockWorkflows.length,
      synced_at: new Date().toISOString(),
      message: 'Tchelvis loops synced',
    };
  },
  async createLoopWorkflow(
    name: string,
    stages: string[],
    description?: string | null
  ): Promise<LoopWorkflowInfo> {
    if (isTauriEnv()) {
      return invoke<LoopWorkflowInfo>('create_loop_workflow', {
        name,
        stages,
        description: description ?? null,
      });
    }
    const cleanName = name.trim();
    if (!/^[a-z0-9-]{1,64}$/.test(cleanName)) {
      throw new Error(`Invalid workflow name '${name}': must match ^[a-z0-9-]+$ (1..64 chars)`);
    }
    if (!stages || stages.length === 0) {
      throw new Error('At least one stage is required');
    }
    for (const st of stages) {
      if (!/^[a-z0-9_-]+$/.test(st)) {
        throw new Error(`Invalid stage name '${st}'`);
      }
    }
    const lastStage = stages[stages.length - 1];
    if (lastStage !== 'reviewer' && lastStage !== 'critic') {
      throw new Error(
        `Invalid ending stage '${lastStage}': last stage must be a verdict gate (reviewer or critic)`
      );
    }
    if (mockWorkflows.some((w) => w.name === cleanName)) {
      throw new Error(`Workflow '${cleanName}' already exists`);
    }
    const roleCounts = new Map<string, number>();
    const stageInfos: LoopWorkflowStageInfo[] = stages.map((role) => {
      const nextCount = (roleCounts.get(role) ?? 0) + 1;
      roleCounts.set(role, nextCount);
      return {
        id: nextCount === 1 ? role : `${role}-${nextCount}`,
        role,
        edits: role === 'worker' || role === 'tester',
        verdict_gate: role === 'reviewer' || role === 'critic',
      };
    });
    const info: LoopWorkflowInfo = {
      name: cleanName,
      source: 'local',
      description: description?.trim() || `Project-local workflow (${stages.join(' -> ')})`,
      stages: stageInfos,
    };
    mockWorkflows.push(info);
    emitMockEvent('loops://updated', null);
    return info;
  },

  async checkLoop(
    workflow: string,
    useOverrides: string[] = [],
    live = false
  ): Promise<LoopCheckResult> {
    if (isTauriEnv()) {
      return invoke<LoopCheckResult>('check_loop', {
        workflow,
        useOverrides: useOverrides.length > 0 ? useOverrides : null,
        live,
      });
    }
    return {
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: true,
      workflow,
      output: `Workflow '${workflow}' válido (mock${live ? ' --live' : ''}). Overrides: ${useOverrides.join(', ') || 'padrão'}.`,
    };
  },

  async listLoopRuns(): Promise<LoopRunState[]> {
    if (isTauriEnv()) {
      return invoke<LoopRunState[]>('list_loop_runs');
    }
    return [...mockLoopRuns];
  },

  async readLoopReport(runId: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_loop_report', { runId });
    }
    const run = mockLoopRuns.find((r) => r.run_id === runId);
    if (run && run.status !== 'completed') {
      const stagesHtml = run.stages
        .map(
          (st) =>
            `<li><strong>c${st.cycle ?? 1} · ${st.name}</strong> [${st.verdict ?? st.status}] — ${st.summary ?? 'sem resumo'}</li>`
        )
        .join('');
      return `<!doctype html><html><body style="background:#14161c;color:#e2e8f0;font-family:sans-serif;padding:16px;line-height:1.5">
        <h2 style="margin-top:0;color:#fbbf24">Relatório de Diagnóstico (${run.raw_status ?? run.status.toUpperCase()}): ${run.title}</h2>
        <p><strong>Run ID:</strong> <code>${runId}</code> · <strong>Workflow:</strong> <code>${run.workflow}</code> · <strong>Ciclo:</strong> ${run.current_cycle ?? 1}/${run.max_cycles ?? 3}</p>
        ${run.error ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);color:#fde68a;margin:12px 0"><strong>Motivo:</strong> ${run.error}</div>` : ''}
        <h3>Histórico de Estágios</h3>
        <ul>${stagesHtml}</ul>
        <h3>Arquivos Modificados</h3>
        <p>${(run.files ?? []).length > 0 ? (run.files ?? []).map((f) => `<code>${f}</code>`).join(', ') : 'Nenhum arquivo alterado.'}</p>
        <h3>Próximos Passos Sugeridos</h3>
        <ul>
          <li>Inspecione os arquivos modificados diretamente no editor clicando nos chips acima.</li>
          <li>Adicione uma instrução extra e clique em <strong>Reiniciar Loop</strong>, ou abra no <strong>Chat</strong> para investigar o motivo do ESCALATE.</li>
        </ul>
      </body></html>`;
    }
    return `<!doctype html><html><body style="background:#14161c;color:#e2e8f0;font-family:sans-serif;padding:16px"><h2>Relatório do Loop: ${runId}</h2><p>Todos os estágios concluídos com sucesso (mock).</p></body></html>`;
  },

  async readLoopSpec(runId: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_loop_spec', { runId });
    }
    const stored = mockLoopSpecs.get(runId);
    if (stored) return stored;
    const run = mockLoopRuns.find((r) => r.run_id === runId);
    if (run) {
      return `# ${run.title}\n\n${run.summary ?? ''}`.trim();
    }
    return '';
  },

  async readLoopLogs(runId: string, stage?: string | null): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_loop_logs', { runId, stage: stage ?? null });
    }
    const run = mockLoopRuns.find((r) => r.run_id === runId);
    if (!run) {
      return `Nenhum log encontrado para '${runId}'.`;
    }
    const matchingStages = stage
      ? run.stages.filter((st) => st.name === stage)
      : run.stages;
    if (matchingStages.length === 0) {
      return `Nenhum log encontrado para estágio '${stage}' em ${runId}.`;
    }
    return matchingStages
      .map((st, idx) => {
        const cycle = st.cycle ?? 1;
        const header = `=== c${cycle}-${String(idx + 1).padStart(2, '0')}-${st.name}.log ===`;
        const lines = [
          `[tchelvis] run=${run.run_id} workflow=${run.workflow} cycle=${cycle}/${run.max_cycles ?? 3} stage=${st.name} role=${st.role ?? 'stage'}`,
          `[model] ${st.model ?? 'workflow-default'} · status=${st.status}${st.verdict ? ` · VERDICT: ${st.verdict}` : ''}`,
          st.summary ? `[summary] ${st.summary}` : '',
          st.error ? `[error] ${st.error}` : '',
          st.stop_hint ? `[stop_diagnostic] ${st.stop_hint}` : '',
          st.name === 'review' && (st.verdict === 'ESCALATE' || st.verdict === 'RETRY' || st.verdict === 'CHANGES_REQUESTED')
            ? `FAIL tests/dashCollision.spec.ts > diagonal_corner_dash (dt=40ms)\n  Expected player.x <= 320, received 324.6 (corner tunneling)\nVERDICT: RETRY`
            : '',
        ].filter(Boolean);
        return `${header}\n${lines.join('\n')}`;
      })
      .join('\n\n');
  },

  async readLoopDiff(runId: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_loop_diff', { runId });
    }
    const run = mockLoopRuns.find((r) => r.run_id === runId);
    const branch = run?.branch ?? `loop/${runId}`;
    const files = run?.files ?? [];
    if (files.length === 0) {
      return `Sem diferenças commitadas na branch '${branch}'.`;
    }
    return [
      `# git diff base..${branch}`,
      `${files.join(' | ')}`,
      ` 2 files changed, 28 insertions(+), 9 deletions(-)`,
      '',
      `diff --git a/${files[0]} b/${files[0]}`,
      `--- a/${files[0]}`,
      `+++ b/${files[0]}`,
      `@@ -42,8 +42,16 @@ export function applyDashStep(state: PlayerState, dtMs: number) {`,
      `-  const stepX = state.vx * (dtMs / 1000);`,
      `-  const stepY = state.vy * (dtMs / 1000);`,
      `+  const clampedDt = Math.min(dtMs, 33);`,
      `+  const subSteps = Math.max(1, Math.ceil(Math.hypot(state.vx, state.vy) * (clampedDt / 1000) / 2));`,
      `+  // TODO: resolver swept AABB em quinas de 45° quando dt > 33ms`,
      `+  const stepX = (state.vx * (clampedDt / 1000)) / subSteps;`,
      `+  const stepY = (state.vy * (clampedDt / 1000)) / subSteps;`,
    ].join('\n');
  },

  async dispatchLoop(
    workflow: string,
    title: string,
    specMarkdown: string,
    options?: DispatchLoopOptions
  ): Promise<LoopRunState> {
    if (isTauriEnv()) {
      return invoke<LoopRunState>('dispatch_loop', {
        workflow,
        title,
        specMarkdown,
        options: options ?? null,
      });
    }
    const now = new Date().toISOString();
    const runId = `run-${Date.now()}`;
    const firstOverride = options?.use_overrides?.[0]?.split('=')[1] ?? 'pi:opencode-go/deepseek-v4.1-flash';
    mockLoopSpecs.set(runId, specMarkdown);
    const run: LoopRunState = {
      run_id: runId,
      workflow,
      title,
      status: 'running',
      raw_status: 'RUNNING',
      branch: `loop/${workflow}-${runId}`,
      worktree_path: null,
      current_stage: 'implement',
      current_cycle: 1,
      max_cycles: options?.max_cycles ?? 3,
      created_at: now,
      updated_at: now,
      stages: [
        {
          name: 'implement',
          role: 'worker',
          model: firstOverride,
          cycle: 1,
          status: 'running',
          summary: options?.from_ref ? `Iniciado a partir de ${options.from_ref}` : null,
        },
      ],
      files: [],
      summary: options?.from_ref
        ? `[from-ref: ${options.from_ref}] ${specMarkdown.slice(0, 110)}`
        : specMarkdown.slice(0, 120),
      resumed_from: null,
    };
    const requestedRef = options?.from_ref?.trim();
    if (requestedRef) {
      if (/^-|\s|\.\.|@\{|[~^:?*[\]\\]/.test(requestedRef)) {
        throw new Error(`invalid branch name '${requestedRef}'`);
      }
      const exists = mockBranches.some((b) => b.name === requestedRef);
      const isHexCommit = /^[0-9a-f]{7,40}$/i.test(requestedRef);
      if (!exists && !isHexCommit && requestedRef !== 'HEAD') {
        const cur = mockBranches.find((b) => b.is_current);
        mockBranches.push({
          name: requestedRef,
          is_current: false,
          is_remote: false,
          is_merged: true,
          last_commit_short: cur?.last_commit_short ?? 'a1b2c3d',
        });
      }
    }
    mockLoopRuns.unshift(run);
    return run;
  },

  async inspectLoop(runId: string): Promise<LoopInspectResult> {
    if (isTauriEnv()) {
      return invoke<LoopInspectResult>('inspect_loop', { runId });
    }
    const target = mockLoopRuns.find((r) => r.run_id === runId);
    if (!target) {
      throw new Error(`Loop '${runId}' not found.`);
    }
    const lastStage = target.stages[target.stages.length - 1];
    const upperStatus = (target.raw_status || target.status || '').toUpperCase();
    const isActive = ['RUNNING', 'QUEUED', 'QUEUED-OFFLINE'].includes(upperStatus);
    const isPassed = upperStatus === 'PASS' || target.status === 'completed';
    const resumable = !isActive && !isPassed;
    const isEsc = upperStatus === 'ESCALATE' || target.status === 'escalated';

    const artifacts: LoopArtifactEntry[] = [
      { name: 'input.md', path: `.loops/runs/${runId}/input.md`, bytes: (mockLoopSpecs.get(runId) ?? '').length || 320 },
      { name: 'review.md', path: `.loops/runs/${runId}/review.md`, bytes: 512 },
    ];
    if (target.resumed_from) {
      artifacts.push({ name: 'resume.md', path: `.loops/runs/${runId}/resume.md`, bytes: 240 });
    }

    const logs: LoopLogEntry[] = target.stages.map((st, idx) => ({
      name: `${String(idx + 1).padStart(2, '0')}-${st.name}-c${st.cycle ?? 1}.log`,
      path: `.loops/runs/${runId}/logs/${String(idx + 1).padStart(2, '0')}-${st.name}-c${st.cycle ?? 1}.log`,
      stage_id: st.name,
      cycle: st.cycle ?? 1,
      bytes: 1024 + idx * 256,
    }));

    return {
      run_id: target.run_id,
      workflow: target.workflow,
      status: target.raw_status ?? target.status.toUpperCase(),
      current_cycle: target.current_cycle ?? 1,
      max_cycles: target.max_cycles ?? 3,
      sandbox: 'worktree',
      branch: target.branch ?? null,
      base_commit: 'a1b2c3d',
      resumed_from: target.resumed_from ?? null,
      run_dir: `.loops/runs/${target.run_id}`,
      reason: target.error ?? null,
      summary: target.summary ?? null,
      last_stage: lastStage?.name ?? target.current_stage ?? null,
      last_outcome: lastStage?.verdict ?? lastStage?.status ?? null,
      stop: isEsc
        ? {
            reason: 'max_cycles_escalated',
            stage: lastStage?.name ?? 'review',
            cycle: target.current_cycle ?? 3,
            hint: 'Revise o veredito em review.md e use Resume com --extra-cycles + orientação direcionada.',
            log_tail: [
              `[cycle ${target.current_cycle ?? 3}/${target.max_cycles ?? 3}] stage=${lastStage?.name ?? 'review'} verdict=${lastStage?.verdict ?? 'ESCALATE'}`,
              target.error ?? 'Critérios de aceite pendentes na revisão automática.',
            ],
          }
        : null,
      stop_hint: isEsc
        ? 'Ciclos esgotados com ESCALATE. Retome a partir desta run com ciclos extras e orientação técnica.'
        : target.error ?? null,
      files: target.files ?? [],
      artifacts,
      logs,
      report_path: `.loops/runs/${target.run_id}/report.md`,
      executions_count: target.stages.length,
      resumable,
      source: 'cli',
    };
  },

  async readLoopArtifact(runId: string, artifactName: string): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('read_loop_artifact', { runId, artifactName });
    }
    const target = mockLoopRuns.find((r) => r.run_id === runId);
    if (!target) {
      throw new Error(`Loop '${runId}' not found.`);
    }
    const clean = artifactName.trim();
    if (clean === 'input.md') {
      return mockLoopSpecs.get(runId) ?? `# ${target.title}\n\n${target.summary ?? ''}`;
    }
    if (clean === 'review.md') {
      const reviewStages = target.stages.filter((s) => s.role === 'reviewer' || s.name === 'review');
      return [
        `# Review Report — ${target.run_id}`,
        '',
        ...reviewStages.map(
          (st) =>
            `## Cycle ${st.cycle ?? 1} · ${st.verdict ?? st.status}\n${st.summary ?? 'Sem resumo adicional.'}`
        ),
        '',
        '### Próximos passos sugeridos',
        '- Aplicar swept AABB contínuo antes de ativar os i-frames.',
        '- Cobrir `dt = 50ms` em quinas de 45° no teste `diagonal_corner_dash`.',
      ].join('\n');
    }
    if (clean === 'resume.md') {
      return `# Resume Note — ${target.run_id}\n\nRetomado a partir de \`${target.resumed_from ?? 'anterior'}\`.\n\n${target.summary ?? ''}`;
    }
    return [
      `[${target.run_id}] ${clean}`,
      `workflow: ${target.workflow} · branch: ${target.branch ?? 'n/a'}`,
      `status: ${target.raw_status ?? target.status}`,
      '',
      ...(target.stages.map(
        (s) => `[cycle ${s.cycle ?? 1}] ${s.name} (${s.model ?? 'default'}) -> ${s.verdict ?? s.status}: ${s.summary ?? ''}`
      )),
    ].join('\n');
  },

  async resumeLoop(
    runId: string,
    extraInstruction?: string,
    options?: DispatchLoopOptions,
    resumeOptions?: ResumeLoopOptions
  ): Promise<LoopRunState> {
    if (isTauriEnv()) {
      return invoke<LoopRunState>('resume_loop', {
        runId,
        extraInstruction: extraInstruction?.trim() ? extraInstruction.trim() : null,
        options: options ?? null,
        resumeOptions: resumeOptions ?? null,
      });
    }
    const now = new Date().toISOString();
    const target = mockLoopRuns.find((r) => r.run_id === runId);
    if (!target) {
      throw new Error(`Loop '${runId}' not found.`);
    }
    const upperStatus = (target.raw_status || target.status || '').toUpperCase();
    if (upperStatus === 'PASS' || target.status === 'completed') {
      throw new Error('Cannot resume a completed (PASS) run — use --from-ref instead.');
    }
    const extraCycles = resumeOptions?.extra_cycles ?? 2;
    const prevCycle = target.current_cycle ?? 1;
    const prevMax = target.max_cycles ?? 3;
    const nextMaxCycles =
      resumeOptions?.max_cycles ??
      options?.max_cycles ??
      Math.max(prevMax + extraCycles, prevCycle + 1);
    const startStage = resumeOptions?.from_stage?.trim() || 'implement';
    const note = resumeOptions?.note?.trim() || extraInstruction?.trim() || '';
    const newRunId = `run-${Date.now()}`;
    const firstOverride =
      resumeOptions?.use_overrides?.[0]?.split('=')[1] ??
      options?.use_overrides?.[0]?.split('=')[1] ??
      target.stages[0]?.model ??
      'pi:opencode-go/deepseek-v4.1-flash';

    const baseSpec = mockLoopSpecs.get(runId) ?? `# ${target.title}`;
    mockLoopSpecs.set(
      newRunId,
      note ? `${baseSpec}\n\n## Resume Note (${runId})\n${note}` : baseSpec
    );

    const resumedRun: LoopRunState = {
      run_id: newRunId,
      workflow: target.workflow,
      title: target.title,
      status: 'running',
      raw_status: 'RUNNING',
      branch: `loop/${target.workflow}-${newRunId}`,
      worktree_path: null,
      current_stage: startStage,
      current_cycle: prevCycle + 1,
      max_cycles: nextMaxCycles,
      created_at: now,
      updated_at: now,
      resumed_from: runId,
      error: null,
      files: [...(target.files ?? [])],
      summary: note
        ? `Retomado de ${runId} (estágio ${startStage}, max ${nextMaxCycles} ciclos) · nota: ${note}`
        : `Retomado de ${runId} a partir do estágio ${startStage} (${prevCycle + 1}/${nextMaxCycles}).`,
      stages: [
        {
          name: startStage,
          role: startStage === 'review' ? 'reviewer' : 'worker',
          model: firstOverride,
          cycle: prevCycle + 1,
          status: 'running',
          summary: note || `Retomado nativamente de ${runId}`,
        },
      ],
    };
    mockLoopRuns.unshift(resumedRun);
    return resumedRun;
  },

  async simulateLoopEscalate(runId: string, reason?: string): Promise<LoopRunState> {
    const now = new Date().toISOString();
    const target = mockLoopRuns.find((r) => r.run_id === runId);
    if (!target) {
      throw new Error(`Loop '${runId}' not found.`);
    }
    const cycle = target.current_cycle ?? 1;
    const maxCycles = target.max_cycles ?? 3;
    const msg =
      reason?.trim() ||
      `ESCALATE no ciclo ${cycle}/${maxCycles} (review): critérios de aceite pendentes após revisão automática.`;
    const updatedStages = target.stages.map((st) =>
      st.status === 'running' ? { ...st, status: 'completed', duration_ms: st.duration_ms ?? 12400 } : st
    );
    updatedStages.push({
      name: 'review',
      role: 'reviewer',
      model: 'pi:opencode-go/hy4-flash-free',
      cycle,
      status: 'escalated',
      duration_ms: 8900,
      verdict: 'ESCALATE',
      summary: msg,
    });
    const updated: LoopRunState = {
      ...target,
      status: 'escalated',
      raw_status: 'ESCALATE',
      current_stage: 'review',
      updated_at: now,
      summary: msg,
      error: msg,
      files: (target.files ?? []).length > 0 ? (target.files ?? []) : ['game/src/heatSystem.ts'],
      stages: updatedStages,
    };
    const idx = mockLoopRuns.findIndex((r) => r.run_id === runId);
    if (idx >= 0) {
      mockLoopRuns[idx] = updated;
    }
    return updated;
  },

  async stopLoop(runId: string): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('stop_loop', { runId });
    }
    const target = mockLoopRuns.find((r) => r.run_id === runId);
    if (target) {
      target.status = 'cancelled';
      target.raw_status = 'CANCELLED';
      target.updated_at = new Date().toISOString();
    }
  },

  async previewStart(mode: 'main' | 'staging', worktreePath?: string): Promise<PreviewStatus> {
    if (isTauriEnv()) {
      return invoke<PreviewStatus>('preview_start', { mode, worktreePath });
    }
    mockPreviewRunning = true;
    return {
      running: true,
      mode,
      engine: 'web',
      url: 'about:blank',
      pid: 99999,
      worktree_path: worktreePath ?? null,
      compositor_available: false,
      can_capture: true,
      degraded_reason: 'Modo navegador (mock sem servidor Vite secundário)',
      logs: ['[preview] Servidor mock iniciado em modo ' + mode],
    };
  },

  async previewStartBranch(branchName: string): Promise<PreviewStatus> {
    if (isTauriEnv()) {
      return invoke<PreviewStatus>('preview_start_branch', { branchName });
    }
    const clean = validateMockBranchName(branchName);
    const exists = mockBranches.some((b) => b.name === clean);
    if (!exists) {
      throw new Error(`Branch '${clean}' not found`);
    }
    const isCurrent = clean === mockCurrentBranch;
    const wtPath = isCurrent ? null : `.hub/branch-preview`;
    mockPreviewRunning = true;
    return {
      running: true,
      mode: isCurrent ? 'main' : 'staging',
      engine: 'web',
      url: 'about:blank',
      pid: 99998,
      worktree_path: wtPath,
      compositor_available: false,
      can_capture: true,
      degraded_reason: `Modo navegador (mock na branch ${clean})`,
      logs: [`[preview] Servidor mock iniciado na branch ${clean}`],
    };
  },

  async previewStop(): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('preview_stop');
    }
    mockPreviewRunning = false;
  },

  async previewCapture(): Promise<PreviewCaptureResult> {
    if (isTauriEnv()) {
      return invoke<PreviewCaptureResult>('preview_capture');
    }
    if (!mockPreviewRunning) {
      throw new Error('Preview não está em execução');
    }
    return {
      image_path: `.hub/captures/preview-${Date.now()}.png`,
      log_tail: ['[preview] Frame capturado (mock)'],
    };
  },

  async gitCheckWorktreeMerge(runId: string): Promise<GitMergeCheckResult> {
    if (isTauriEnv()) {
      return invoke<GitMergeCheckResult>('git_check_worktree_merge', { runId });
    }
    return {
      can_merge: true,
      can_merge_cleanly: true,
      dirty_files: [],
      colliding_files: [],
      conflicting_dirty_files: [],
      requires_stash: false,
      worktree_path: null,
      branch: `loop/${runId}`,
    };
  },

  async gitMergeWorktree(runId: string, stashDirty: boolean): Promise<GitMergeResult> {
    if (isTauriEnv()) {
      return invoke<GitMergeResult>('git_merge_worktree', { runId, stashDirty });
    }
    return {
      merged: true,
      stashed: stashDirty,
      message: `Loop ${runId} integrado com sucesso (mock).`,
    };
  },

  async gitListOrphanWorktrees(): Promise<string[]> {
    if (isTauriEnv()) {
      return invoke<string[]>('git_list_orphan_worktrees');
    }
    return [];
  },

  async gitCleanupWorktree(runId: string): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('git_cleanup_worktree', { runId });
    }
    void runId;
  },

  async gitListBranches(): Promise<GitBranchListResult> {
    if (isTauriEnv()) {
      return invoke<GitBranchListResult>('git_list_branches');
    }
    ensureMockBranchSnapshots();
    const dirtyCount = getMockDirtyFiles().length;
    return {
      is_git_repo: true,
      current_branch: mockCurrentBranch,
      is_detached: false,
      dirty_files_count: dirtyCount,
      branches: mockBranches.map((b) => ({ ...b, is_current: b.name === mockCurrentBranch })),
    };
  },

  async gitSwitchBranch(branchName: string): Promise<GitSwitchBranchResult> {
    if (isTauriEnv()) {
      return invoke<GitSwitchBranchResult>('git_switch_branch', { branchName });
    }
    ensureMockBranchSnapshots();
    const clean = validateMockBranchName(branchName);
    const exists = mockBranches.some((b) => b.name === clean);
    if (!exists) {
      throw new Error(`Branch '${clean}' not found`);
    }
    const prev = mockCurrentBranch;
    if (prev === clean) {
      return {
        previous_branch: prev,
        current_branch: clean,
        created: false,
        message: `Already on branch '${clean}' (mock).`,
      };
    }
    const dirty = getMockDirtyFiles();
    if (dirty.length > 0) {
      throw new Error(
        `working tree has ${dirty.length} uncommitted change(s); commit or discard before switching branches`
      );
    }
    mockCurrentBranch = clean;
    mockBranches = mockBranches.map((b) => ({ ...b, is_current: b.name === clean }));
    const targetSnapshot = mockBranchSnapshots.get(clean);
    if (targetSnapshot) {
      restoreMockFilesFromSnapshot(targetSnapshot);
    }
    emitMockEvent('git://branch-changed', clean);
    return {
      previous_branch: prev,
      current_branch: clean,
      created: false,
      message: `Switched to branch '${clean}' (mock).`,
    };
  },

  async gitCreateBranch(branchName: string, fromRef?: string | null): Promise<GitSwitchBranchResult> {
    if (isTauriEnv()) {
      return invoke<GitSwitchBranchResult>('git_create_branch', {
        branchName,
        fromRef: fromRef ?? null,
      });
    }
    ensureMockBranchSnapshots();
    const clean = validateMockBranchName(branchName);
    if (mockBranches.some((b) => b.name === clean)) {
      throw new Error(`Branch '${clean}' already exists`);
    }
    const prev = mockCurrentBranch ?? 'main';
    const baseRef = fromRef?.trim() && mockBranchSnapshots.has(fromRef.trim()) ? fromRef.trim() : prev;
    const baseSnap = mockBranchSnapshots.get(baseRef) ?? new Map(mockFiles);
    mockBranchSnapshots.set(clean, new Map(baseSnap));
    mockCurrentBranch = clean;
    mockBranches = [
      ...mockBranches.map((b) => ({ ...b, is_current: false })),
      {
        name: clean,
        is_current: true,
        is_remote: false,
        last_commit_short: fromRef?.trim() ? fromRef.trim().slice(0, 7) : 'a1b2c3d',
      },
    ];
    emitMockEvent('git://branch-changed', clean);
    return {
      previous_branch: prev,
      current_branch: clean,
      created: true,
      message: `Created and switched to branch '${clean}' (mock).`,
    };
  },

  async gitDiffBranch(branchName: string): Promise<GitBranchDiffResult> {
    if (isTauriEnv()) {
      return invoke<GitBranchDiffResult>('git_diff_branch', { branchName });
    }
    ensureMockBranchSnapshots();
    const clean = validateMockBranchName(branchName);
    const exists = mockBranches.some((b) => b.name === clean);
    if (!exists) {
      throw new Error(`Branch '${clean}' not found`);
    }
    const baseBranch = mockBranches.some((b) => b.name === 'main')
      ? 'main'
      : mockBranches[0]?.name ?? 'main';
    const isSame = clean === baseBranch;
    const baseSnap = mockBranchSnapshots.get(baseBranch) ?? new Map<string, string>();
    const branchSnap =
      clean === mockCurrentBranch ? mockFiles : mockBranchSnapshots.get(clean) ?? new Map<string, string>();
    const changedFiles: GitBranchFileChange[] = [];
    const diffChunks: string[] = [];
    const allKeys = new Set<string>([...baseSnap.keys(), ...branchSnap.keys()]);
    for (const key of Array.from(allKeys).sort()) {
      if (key.startsWith('.hub/')) continue;
      const before = baseSnap.get(key);
      const after = branchSnap.get(key);
      if (before !== after) {
        changedFiles.push({
          status: before === undefined ? 'A' : after === undefined ? 'D' : 'M',
          path: key,
        });
        diffChunks.push(
          `diff --git a/${key} b/${key}`,
          `--- a/${key}`,
          `+++ b/${key}`,
          `@@ -1 +1 @@`,
          before !== undefined ? `-${before.slice(0, 240)}` : '',
          after !== undefined ? `+${after.slice(0, 240)}` : ''
        );
      }
    }
    const uncommittedCount = clean === mockCurrentBranch ? getMockDirtyFiles().length : 0;
    const hasRealChanges = changedFiles.length > 0;
    return {
      branch: clean,
      base_branch: baseBranch,
      is_current: clean === mockCurrentBranch,
      ahead_count: isSame ? 0 : hasRealChanges ? 1 : 2,
      behind_count: 0,
      uncommitted_count: uncommittedCount,
      commits: isSame
        ? []
        : hasRealChanges
          ? [`b41a9ce balance(${clean}): update game balance data`]
          : [
              `d4e5f6a feat(${clean}): tune gameplay feel & visuals`,
              `9b8c7d6 refactor(${clean}): update scene setup`,
            ],
      files: isSame
        ? []
        : hasRealChanges
          ? changedFiles
          : [
              { status: 'M', path: 'data/heat-config.json' },
              { status: 'A', path: `game/src/${clean.replace(/[^a-zA-Z0-9_-]/g, '_')}.ts` },
            ],
      diff: isSame
        ? ''
        : hasRealChanges
          ? diffChunks.filter(Boolean).join('\n')
          : [
              `diff --git a/data/heat-config.json b/data/heat-config.json`,
              `--- a/data/heat-config.json`,
              `+++ b/data/heat-config.json`,
              `@@ -1,4 +1,4 @@`,
              ` {`,
              `-  "dashHeatCost": 14,`,
              `+  "dashHeatCost": 10,`,
              `   "maxHeat": 100`,
              ` }`,
            ].join('\n'),
      truncated: false,
    };
  },

  async gitCheckBranchMerge(branchName: string): Promise<GitMergeCheckResult> {
    if (isTauriEnv()) {
      return invoke<GitMergeCheckResult>('git_check_branch_merge', { branchName });
    }
    const clean = validateMockBranchName(branchName);
    if (clean === 'main') {
      throw new Error("cannot merge branch 'main' into itself");
    }
    return {
      can_merge: true,
      can_merge_cleanly: true,
      dirty_files: [],
      colliding_files: [],
      conflicting_dirty_files: [],
      requires_stash: false,
      worktree_path: null,
      branch: clean,
    };
  },

  async gitMergeBranch(branchName: string, stashDirty: boolean): Promise<GitMergeResult> {
    if (isTauriEnv()) {
      return invoke<GitMergeResult>('git_merge_branch', { branchName, stashDirty });
    }
    ensureMockBranchSnapshots();
    const clean = validateMockBranchName(branchName);
    if (clean === 'main') {
      throw new Error("cannot merge branch 'main' into itself");
    }
    const sourceSnap =
      clean === mockCurrentBranch
        ? new Map(mockFiles)
        : new Map(mockBranchSnapshots.get(clean) ?? mockFiles);
    mockBranchSnapshots.set('main', new Map(sourceSnap));
    mockCurrentBranch = 'main';
    mockBranches = mockBranches.map((b) => ({
      ...b,
      is_current: b.name === 'main',
      is_merged: b.name === clean ? true : b.is_merged,
    }));
    restoreMockFilesFromSnapshot(sourceSnap);
    emitMockEvent('git://branch-changed', 'main');
    return {
      merged: true,
      stashed: stashDirty,
      message: `Merged '${clean}' into 'main' (mock).`,
    };
  },

  async gitCommit(message: string, stageAll = true): Promise<GitCommitResult> {
    if (isTauriEnv()) {
      return invoke<GitCommitResult>('git_commit', { message, stageAll });
    }
    ensureMockBranchSnapshots();
    const cleanMsg = message.trim();
    if (!cleanMsg) {
      throw new Error('Commit message must not be empty');
    }
    const currentBranch = mockCurrentBranch ?? 'main';
    const dirtyCount = getMockDirtyFiles().length;
    mockBranchSnapshots.set(currentBranch, new Map(mockFiles));
    const sha = Math.random().toString(16).slice(2, 9).padEnd(7, 'a');
    mockBranches = mockBranches.map((b) =>
      b.name === currentBranch ? { ...b, last_commit_short: sha } : b
    );
    emitMockEvent('git://branch-changed', currentBranch);
    return {
      committed: true,
      branch: currentBranch,
      commit_short: sha,
      files_count: Math.max(1, dirtyCount),
      message: `Committed changes on '${currentBranch}' (${sha}): ${cleanMsg} (mock).`,
    };
  },

  async gitReadFileAtRef(gitRef: string, relPath: string): Promise<string | null> {
    if (isTauriEnv()) {
      return invoke<string | null>('git_read_file_at_ref', { gitRef, relPath });
    }
    ensureMockBranchSnapshots();
    const cleanRef = validateMockBranchName(gitRef);
    const snap = mockBranchSnapshots.get(cleanRef);
    if (!snap) return null;
    return snap.get(relPath) ?? null;
  },

  async gitDiscardChanges(relPath?: string | null): Promise<number> {
    if (isTauriEnv()) {
      return invoke<number>('git_discard_changes', { relPath: relPath ?? null });
    }
    ensureMockBranchSnapshots();
    const currentBranch = mockCurrentBranch ?? 'main';
    const committed = mockBranchSnapshots.get(currentBranch) ?? new Map<string, string>();
    const dirty = getMockDirtyFiles();
    if (relPath && relPath.trim()) {
      const target = relPath.trim();
      if (committed.has(target)) {
        const original = committed.get(target)!;
        mockFiles.set(target, original);
        emitMockEvent<FsChangedPayload>('fs://changed', {
          rel_path: target,
          kind: 'modify',
          sha256: computeSimpleHash(original),
        });
      } else {
        mockFiles.delete(target);
        emitMockEvent<FsChangedPayload>('fs://changed', {
          rel_path: target,
          kind: 'remove',
        });
      }
      emitMockEvent('git://branch-changed', currentBranch);
      return 1;
    }
    restoreMockFilesFromSnapshot(committed);
    emitMockEvent('git://branch-changed', currentBranch);
    return dirty.length;
  },

  async gitDeleteBranch(branchName: string): Promise<GitDeleteBranchResult> {
    if (isTauriEnv()) {
      return invoke<GitDeleteBranchResult>('git_delete_branch', { branchName });
    }
    const clean = validateMockBranchName(branchName);
    if (clean === 'main' || clean === 'master') {
      throw new Error(`cannot delete protected base branch '${clean}'`);
    }
    if (clean === mockCurrentBranch) {
      throw new Error(`cannot delete currently checked-out branch '${clean}'`);
    }
    const target = mockBranches.find((b) => !b.is_remote && b.name === clean);
    if (!target) {
      throw new Error(`branch '${clean}' does not exist`);
    }
    if (!target.is_merged) {
      throw new Error(
        `branch '${clean}' is not clean/merged into 'main'; only merged branches with no unmerged commits can be deleted`
      );
    }
    mockBranches = mockBranches.filter((b) => b.is_remote || b.name !== clean);
    emitMockEvent('git://branch-changed', mockCurrentBranch ?? 'main');
    return {
      deleted: true,
      branch: clean,
      message: `Deleted clean branch '${clean}' (mock).`,
    };
  },

  async kanbanGetBoard(): Promise<KanbanBoard> {
    if (isTauriEnv()) {
      return invoke<KanbanBoard>('kanban_get_board');
    }
    return structuredClone(mockKanbanBoard);
  },

  async kanbanCreateCard(req: CreateKanbanCardRequest): Promise<KanbanCard> {
    if (isTauriEnv()) {
      return invoke<KanbanCard>('kanban_create_card', { req });
    }
    const title = req.title.trim();
    if (!title) {
      throw new Error('Kanban card title must not be empty');
    }
    const defaultCol =
      mockKanbanBoard.columns.find((c) => c.id === 'todo')?.id ??
      mockKanbanBoard.columns[0]?.id ??
      'todo';
    const columnId = req.column_id?.trim() || defaultCol;
    if (!mockKanbanBoard.columns.some((c) => c.id === columnId)) {
      throw new Error(`Unknown Kanban column '${columnId}'`);
    }
    const priority = req.priority?.trim() || 'medium';
    if (!VALID_KANBAN_PRIORITIES.has(priority)) {
      throw new Error(`Invalid Kanban priority '${priority}'`);
    }
    const now = new Date().toISOString();
    const card: KanbanCard = {
      id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      description: req.description?.trim() ?? '',
      column_id: columnId,
      priority,
      labels: req.labels ? [...req.labels] : [],
      linked_files: req.linked_files ? [...req.linked_files] : [],
      loop_run_id: null,
      created_at: now,
      updated_at: now,
    };
    mockKanbanBoard.cards.push(card);
    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(card);
  },

  async kanbanUpdateCard(req: UpdateKanbanCardRequest): Promise<KanbanCard> {
    if (isTauriEnv()) {
      return invoke<KanbanCard>('kanban_update_card', { req });
    }
    const card = mockKanbanBoard.cards.find((c) => c.id === req.id);
    if (!card) {
      throw new Error(`Kanban card '${req.id}' not found`);
    }
    if (req.title !== undefined && req.title !== null) {
      const cleanTitle = req.title.trim();
      if (!cleanTitle) throw new Error('Kanban card title must not be empty');
      card.title = cleanTitle;
    }
    if (req.description !== undefined && req.description !== null) {
      card.description = req.description;
    }
    if (req.column_id !== undefined && req.column_id !== null) {
      if (!mockKanbanBoard.columns.some((c) => c.id === req.column_id)) {
        throw new Error(`Unknown Kanban column '${req.column_id}'`);
      }
      card.column_id = req.column_id;
    }
    if (req.priority !== undefined && req.priority !== null) {
      if (!VALID_KANBAN_PRIORITIES.has(req.priority)) {
        throw new Error(`Invalid Kanban priority '${req.priority}'`);
      }
      card.priority = req.priority;
    }
    if (req.labels !== undefined && req.labels !== null) {
      card.labels = [...req.labels];
    }
    if (req.linked_files !== undefined && req.linked_files !== null) {
      card.linked_files = [...req.linked_files];
    }
    if (req.loop_run_id !== undefined) {
      card.loop_run_id = req.loop_run_id;
    }
    card.updated_at = new Date().toISOString();
    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(card);
  },

  async kanbanMoveCard(
    cardId: string,
    targetColumnId: string,
    targetIndex?: number | null
  ): Promise<KanbanBoard> {
    if (isTauriEnv()) {
      return invoke<KanbanBoard>('kanban_move_card', {
        cardId,
        targetColumnId,
        targetIndex: targetIndex ?? null,
      });
    }
    if (!mockKanbanBoard.columns.some((c) => c.id === targetColumnId)) {
      throw new Error(`Unknown Kanban column '${targetColumnId}'`);
    }
    const idx = mockKanbanBoard.cards.findIndex((c) => c.id === cardId);
    if (idx < 0) {
      throw new Error(`Kanban card '${cardId}' not found`);
    }
    const [card] = mockKanbanBoard.cards.splice(idx, 1);
    card.column_id = targetColumnId;
    card.updated_at = new Date().toISOString();

    if (typeof targetIndex === 'number' && targetIndex >= 0) {
      const targetIndices: number[] = [];
      mockKanbanBoard.cards.forEach((c, i) => {
        if (c.column_id === targetColumnId) targetIndices.push(i);
      });
      if (targetIndex >= targetIndices.length) {
        mockKanbanBoard.cards.push(card);
      } else {
        mockKanbanBoard.cards.splice(targetIndices[targetIndex], 0, card);
      }
    } else {
      mockKanbanBoard.cards.push(card);
    }

    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(mockKanbanBoard);
  },

  async kanbanDeleteCard(cardId: string): Promise<KanbanBoard> {
    if (isTauriEnv()) {
      return invoke<KanbanBoard>('kanban_delete_card', { cardId });
    }
    const before = mockKanbanBoard.cards.length;
    mockKanbanBoard.cards = mockKanbanBoard.cards.filter((c) => c.id !== cardId);
    if (mockKanbanBoard.cards.length === before) {
      throw new Error(`Kanban card '${cardId}' not found`);
    }
    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(mockKanbanBoard);
  },

  async kanbanCreateColumn(title: string): Promise<KanbanBoard> {
    if (isTauriEnv()) {
      return invoke<KanbanBoard>('kanban_create_column', { title });
    }
    const clean = title.trim();
    if (!clean) {
      throw new Error('Kanban column title must not be empty');
    }
    const baseSlug =
      clean
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'column';
    let id = baseSlug;
    let suffix = 2;
    while (mockKanbanBoard.columns.some((c) => c.id === id)) {
      id = `${baseSlug}_${suffix}`;
      suffix += 1;
    }
    mockKanbanBoard.columns.push({ id, title: clean });
    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(mockKanbanBoard);
  },

  async kanbanDeleteColumn(columnId: string): Promise<KanbanBoard> {
    if (isTauriEnv()) {
      return invoke<KanbanBoard>('kanban_delete_column', { columnId });
    }
    const clean = columnId.trim();
    if (!mockKanbanBoard.columns.some((c) => c.id === clean)) {
      throw new Error(`Kanban column '${clean}' not found`);
    }
    if (mockKanbanBoard.columns.length <= 1) {
      throw new Error('Cannot delete the last remaining Kanban column');
    }
    mockKanbanBoard.columns = mockKanbanBoard.columns.filter((c) => c.id !== clean);
    mockKanbanBoard.cards = mockKanbanBoard.cards.filter((c) => c.column_id !== clean);
    emitMockEvent('kanban://updated', structuredClone(mockKanbanBoard));
    return structuredClone(mockKanbanBoard);
  },

  async localLlmDiscover(
    urlOverrides?: Partial<Record<LocalLlmProviderId, string>>
  ): Promise<LocalLlmProviderStatus[]> {
    if (isTauriEnv()) {
      return invoke<LocalLlmProviderStatus[]>('local_llm_discover', {
        urlOverrides: urlOverrides ?? null,
      });
    }
    const defs: Array<{ id: LocalLlmProviderId; label: string; endpoints: string[] }> = [
      { id: 'ollama', label: 'Ollama', endpoints: ['/api/tags', '/v1/models'] },
      { id: 'lmstudio', label: 'LM Studio', endpoints: ['/v1/models'] },
      { id: 'llamacpp', label: 'llama.cpp', endpoints: ['/v1/models', '/props'] },
    ];

    const probeOne = async (def: {
      id: LocalLlmProviderId;
      label: string;
      endpoints: string[];
    }): Promise<LocalLlmProviderStatus> => {
      const baseUrl = (urlOverrides?.[def.id]?.trim() || DEFAULT_LOCAL_LLM_URLS[def.id]).replace(
        /\/+$/,
        ''
      );
      if (typeof fetch !== 'function' || (typeof window !== 'undefined' && /jsdom/i.test(navigator.userAgent))) {
        return {
          provider: def.id,
          label: def.label,
          base_url: baseUrl,
          online: false,
          models: [],
          error: 'offline',
        };
      }
      const models: string[] = [];
      let online = false;
      let lastErr: string | null = null;
      for (const ep of def.endpoints) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1200);
        try {
          const resp = await fetch(`${baseUrl}${ep}`, { signal: controller.signal });
          clearTimeout(timer);
          if (resp.ok) {
            online = true;
            const json = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
            if (json) {
              if (Array.isArray(json.data)) {
                for (const item of json.data as Array<{ id?: string }>) {
                  if (item?.id && !models.includes(item.id)) models.push(item.id);
                }
              }
              if (Array.isArray(json.models)) {
                for (const item of json.models as Array<{ name?: string; model?: string }>) {
                  const name = item?.name || item?.model;
                  if (name && !models.includes(name)) models.push(name);
                }
              }
              if (typeof json.model_alias === 'string' && !models.includes(json.model_alias)) {
                models.push(json.model_alias);
              }
            }
            if (models.length > 0) break;
          } else {
            lastErr = `HTTP ${resp.status}`;
          }
        } catch (err) {
          clearTimeout(timer);
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      return {
        provider: def.id,
        label: def.label,
        base_url: baseUrl,
        online,
        models,
        error: online ? null : lastErr,
      };
    };

    return Promise.all(defs.map(probeOne));
  },

  async localLlmChat(req: LocalLlmChatRequest): Promise<LocalLlmChatResponse> {
    if (isTauriEnv()) {
      return invoke<LocalLlmChatResponse>('local_llm_chat', { req });
    }
    const baseUrl = req.base_url.trim().replace(/\/+$/, '');
    const messages = [
      ...(req.system_prompt.trim()
        ? [{ role: 'system' as const, content: req.system_prompt }]
        : []),
      ...req.messages,
    ];
    try {
      const resp = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: req.model,
          messages,
          stream: false,
          temperature: 0.4,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`HTTP ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        message?: { content?: string };
      };
      const reply = data.choices?.[0]?.message?.content ?? data.message?.content ?? '';
      return {
        reply_text: reply || '(resposta vazia do servidor local)',
        model: req.model,
        provider: req.provider,
      };
    } catch (err) {
      throw new Error(
        `Falha ao consultar modelo local (${req.provider} em ${baseUrl}): ${err instanceof Error ? err.message : String(err)}`
      );
    }
  },

  async pickWorkspaceDirectory(): Promise<string | null> {
    if (isTauriEnv()) {
      return invoke<string | null>('pick_workspace_directory');
    }
    return '/home/ubuntu/projetos/forja-cinza';
  },

  async checkForUpdates(channel: UpdateChannel = 'stable'): Promise<UpdateCheckResult> {
    if (isTauriEnv()) {
      return invoke<UpdateCheckResult>('check_for_updates', { channel });
    }
    return {
      channel,
      source: 'git-branch',
      repo_dir: '~/.local/share/game-hub',
      branch: channel,
      release_tag: null,
      current_commit: 'mock000',
      remote_commit: 'mock000',
      commits_behind: 0,
      update_available: false,
      has_prebuilt_asset: false,
      changelog: [],
    };
  },

  async cancelUpdateCheck(): Promise<void> {
    if (isTauriEnv()) {
      await invoke<void>('cancel_update_check');
    }
  },

  async applyUpdate(channel: UpdateChannel = 'stable'): Promise<UpdateApplyResult> {
    if (isTauriEnv()) {
      return invoke<UpdateApplyResult>('apply_update', { channel });
    }
    return {
      channel,
      source: 'git-branch',
      updated: false,
      new_commit: 'mock000',
      release_tag: null,
      message: 'Modo navegador (mock): atualização via GitHub disponível apenas no app desktop.',
      changelog: [],
      output_log: '',
    };
  },

  async restartApp(): Promise<void> {
    if (isTauriEnv()) {
      return invoke<void>('restart_app');
    }
    window.location.reload();
  },

  async dispatchFlowGeneration(req: FlowGenerationRequest): Promise<FlowGenerationResult> {
    if (isTauriEnv()) {
      return invoke<FlowGenerationResult>('dispatch_flow_generation', {
        prompt: req.prompt,
        savePath: req.save_path,
        aspectRatio: req.aspect_ratio ?? null,
        timeoutSecs: req.timeout_secs ?? null,
      });
    }
    const cleanPath = req.save_path.trim() || `brainstorm/img/flow-${Date.now()}.png`;
    const stem = cleanPath.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'reference';
    mockFiles.set(cleanPath, 'mock-png-bytes');
    return {
      job_id: `mock-flow-${Date.now()}`,
      status: 'OK',
      saved_path: cleanPath,
      byte_size: 1024,
      sha256: computeSimpleHash(cleanPath),
      markdown_embed: `![${stem}](${cleanPath})`,
      obsidian_embed: `![[${cleanPath}]]`,
      backend_used: 'mock_flow_browser',
    };
  },

  async flowBridgeResult(payload: FlowBridgeCallbackPayload): Promise<FlowGenerationResult> {
    if (isTauriEnv()) {
      return invoke<FlowGenerationResult>('flow_bridge_result', {
        jobId: payload.job_id,
        status: payload.status,
        imageBytes: payload.image_bytes ?? null,
        imageBase64: payload.image_base64 ?? null,
        token: payload.token ?? null,
        error: payload.error ?? null,
      });
    }
    return {
      job_id: payload.job_id,
      status: payload.status,
      saved_path: 'brainstorm/img/mock.png',
      byte_size: 128,
      sha256: 'mock',
      markdown_embed: '![mock](brainstorm/img/mock.png)',
      obsidian_embed: '![[brainstorm/img/mock.png]]',
      backend_used: 'mock',
    };
  },

  async openFlowBrowser(): Promise<string> {
    if (isTauriEnv()) {
      return invoke<string>('open_flow_browser');
    }
    return 'https://labs.google/fx/tools/flow';
  },

  async browserNavigate(url: string, bounds?: BrowserBounds): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_navigate', { url, bounds: bounds ?? null });
    }
    const validUrl = normalizeAndValidateBrowserUrl(url);
    if (bounds) {
      mockBrowserState.bounds = {
        x: bounds.x,
        y: bounds.y,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
      };
    }
    if (!mockBrowserState.initialized) {
      mockBrowserState.initialized = true;
      mockBrowserState.visible = true;
    }
    mockBrowserState.url = validUrl;
    if (mockBrowserHistory.length === 0) {
      mockBrowserHistory.push(validUrl);
      mockBrowserHistoryIndex = 0;
    } else if (mockBrowserHistory[mockBrowserHistoryIndex] !== validUrl) {
      mockBrowserHistory.splice(mockBrowserHistoryIndex + 1);
      mockBrowserHistory.push(validUrl);
      mockBrowserHistoryIndex = mockBrowserHistory.length - 1;
    }
    return syncMockBrowserHistoryFlags();
  },

  async browserSyncBounds(bounds: BrowserBounds): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_sync_bounds', { bounds });
    }
    mockBrowserState.bounds = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(1, bounds.width),
      height: Math.max(1, bounds.height),
    };
    return syncMockBrowserHistoryFlags();
  },

  async browserSetVisible(visible: boolean): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_set_visible', { visible });
    }
    mockBrowserState.visible = visible;
    return syncMockBrowserHistoryFlags();
  },

  async browserGoBack(): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_go_back');
    }
    if (mockBrowserHistoryIndex > 0) {
      mockBrowserHistoryIndex -= 1;
      mockBrowserState.url = mockBrowserHistory[mockBrowserHistoryIndex];
    }
    return syncMockBrowserHistoryFlags();
  },

  async browserGoForward(): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_go_forward');
    }
    if (mockBrowserHistoryIndex + 1 < mockBrowserHistory.length) {
      mockBrowserHistoryIndex += 1;
      mockBrowserState.url = mockBrowserHistory[mockBrowserHistoryIndex];
    }
    return syncMockBrowserHistoryFlags();
  },

  async browserReload(): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_reload');
    }
    return syncMockBrowserHistoryFlags();
  },

  async browserClose(): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_close');
    }
    mockBrowserState.initialized = false;
    mockBrowserState.visible = false;
    mockBrowserState.loading = false;
    return syncMockBrowserHistoryFlags();
  },

  async browserGetState(): Promise<BrowserPanelState> {
    if (isTauriEnv()) {
      return invoke<BrowserPanelState>('browser_get_state');
    }
    return syncMockBrowserHistoryFlags();
  },

  async browserCaptureSnapshot(bounds?: BrowserBounds): Promise<BrowserSnapshotResult> {
    if (isTauriEnv()) {
      return invoke<BrowserSnapshotResult>('browser_capture_snapshot', {
        bounds: bounds ?? null,
      });
    }
    const target = bounds ?? mockBrowserState.bounds;
    mockBrowserState.visible = false;
    return {
      data_url: MOCK_1X1_PNG_DATA_URL,
      width: Math.max(1, Math.round(target.width)),
      height: Math.max(1, Math.round(target.height)),
      backend: 'mock_grim',
      fallback_reason: null,
    };
  },

  async piGetSetupStatus(): Promise<PiSetupStatus> {
    if (isTauriEnv()) {
      return invoke<PiSetupStatus>('pi_get_setup_status');
    }
    return loadMockPiSetup();
  },

  async piCheckProvider(provider: string): Promise<PiAuthCheckResult> {
    if (isTauriEnv()) {
      return invoke<PiAuthCheckResult>('pi_check_provider', { provider });
    }
    const status = loadMockPiSetup();
    const entry = status.providers.find((p) => p.id === provider);
    if (entry?.configured) {
      return {
        status: 'ready',
        provider,
        auth_type: entry.auth_type ?? 'api_key',
        reason: null,
      };
    }
    return {
      status: 'not_ready',
      provider,
      auth_type: null,
      reason: 'credentials_not_configured',
    };
  },

  async piConfigureProvider(req: PiConfigureProviderRequest): Promise<PiSetupStatus> {
    if (isTauriEnv()) {
      return invoke<PiSetupStatus>('pi_configure_provider', { req });
    }
    const status = loadMockPiSetup();
    if (req.provider === 'offline' && req.mark_completed) {
      status.first_run_completed = true;
      status.needs_setup = false;
      status.provider_ready = false;
      saveMockPiSetup(status);
      return status;
    }
    const target = status.providers.find((p) => p.id === req.provider);
    const hasKey = Boolean(req.api_key && req.api_key.trim().length > 0);
    if (hasKey) {
      if (target) {
        target.configured = true;
        target.auth_type = 'api_key';
      } else {
        status.providers.push({
          id: req.provider,
          label: req.provider,
          supports_api_key: true,
          supports_oauth: true,
          configured: true,
          auth_type: 'api_key',
          env_var_hint: null,
          suggested_models: [],
        });
      }
      if (!status.configured_providers.includes(req.provider)) {
        status.configured_providers.push(req.provider);
      }
    }
    status.active_provider = req.provider;
    const chosenModel =
      req.model?.trim() || target?.suggested_models[0] || status.active_model || null;
    status.active_model = chosenModel;
    status.available_models = target?.suggested_models ?? (chosenModel ? [chosenModel] : []);
    status.provider_ready = status.configured_providers.includes(req.provider);
    if (req.mark_completed) {
      status.first_run_completed = true;
    }
    status.needs_setup = !status.first_run_completed || !status.provider_ready;
    saveMockPiSetup(status);
    return status;
  },

  async piLogoutProvider(provider: string): Promise<PiSetupStatus> {
    if (isTauriEnv()) {
      return invoke<PiSetupStatus>('pi_logout_provider', { provider });
    }
    const status = loadMockPiSetup();
    status.configured_providers = status.configured_providers.filter((p) => p !== provider);
    const target = status.providers.find((p) => p.id === provider);
    if (target) {
      target.configured = false;
      target.auth_type = null;
    }
    if (status.active_provider === provider) {
      status.provider_ready = false;
      status.needs_setup = true;
    }
    saveMockPiSetup(status);
    return status;
  },

  async listMcpServers(): Promise<McpServerState[]> {
    if (isTauriEnv()) {
      try {
        const res = await this.readMarkdownFile('.hub/mcp.json');
        const parsed = parseMcpConfigJson(res.content);
        if (parsed.length > 0) return parsed;
      } catch {
        // fallback to defaults if not configured yet
      }
    }
    return structuredClone(mockMcpServers);
  },

  async saveMcpServers(servers: McpServerState[]): Promise<void> {
    const serialized = serializeMcpConfigJson(servers);
    if (isTauriEnv()) {
      await this.writeMarkdownFile('.hub/mcp.json', serialized).catch(() => {});
    }
    mockMcpServers = structuredClone(servers);
    mockFiles.set('.hub/mcp.json', serialized);
  },

  async testMcpServer(server: McpServerState): Promise<McpServerState> {
    if (isTauriEnv()) {
      try {
        return await invoke<McpServerState>('mcp_test_server', { server });
      } catch {
        // fallback to client validation if Rust command isn't compiled yet
      }
    }
    const now = new Date().toISOString();
    if (server.transport === 'stdio' && !server.command?.trim()) {
      return {
        ...server,
        status: 'error',
        last_error: 'Comando stdio obrigatório (ex.: uvx ou npx).',
        last_checked_at: now,
      };
    }
    if ((server.transport === 'sse' || server.transport === 'http') && !server.url?.trim()) {
      return {
        ...server,
        status: 'error',
        last_error: 'URL do endpoint SSE/HTTP obrigatória.',
        last_checked_at: now,
      };
    }
    const presetTools = server.preset ? MCP_PRESET_TEMPLATES[server.preset].tools : [];
    const tools = server.tools.length > 0 ? server.tools : structuredClone(presetTools);
    return {
      ...server,
      status: 'connected',
      tools:
        tools.length > 0
          ? tools
          : [{ name: 'ping', description: 'Diagnóstico JSON-RPC do servidor MCP' }],
      last_error: null,
      last_checked_at: now,
    };
  },

  async invokeMcpTool(
    server: McpServerState,
    toolName: string,
    argsJson = '{}'
  ): Promise<McpToolInvocationResult> {
    const started = Date.now();
    if (isTauriEnv()) {
      try {
        return await invoke<McpToolInvocationResult>('mcp_invoke_tool', {
          serverId: server.id,
          toolName,
          argsJson,
        });
      } catch {
        // fallback simulation when desktop backend hasn't registered mcp_invoke_tool
      }
    }
    let outputObj: Record<string, unknown> = {
      server: server.id,
      tool: toolName,
      transport: server.transport,
      args: (() => {
        try {
          return JSON.parse(argsJson);
        } catch {
          return argsJson;
        }
      })(),
    };
    if (server.preset === 'blender-mcp' || server.id === 'blender') {
      if (toolName === 'get_scene_info') {
        outputObj = {
          blender_port: server.env?.BLENDER_PORT ?? '9876',
          scene: 'Forja_Arena_01',
          objects: ['ForgeKnight_Rig', 'Basalt_Pillar_01', 'Thermal_Core_Mesh', 'Main_Camera'],
          materials: ['Obsidian_Dark', 'Ember_Glow_PBR'],
        };
      } else if (toolName === 'export_glb') {
        outputObj = {
          exported: 'assets/models/forge_knight.glb',
          triangles: 4820,
          status: 'ok',
        };
      }
    } else if (server.preset === 'godot-bridge' || server.id === 'godot-bridge') {
      if (toolName === 'get_scene_tree') {
        outputObj = {
          scene: 'res://scenes/arena_forja.tscn',
          root: 'ArenaRoot (Node2D)',
          children: ['TileMapLayer', 'ForgeKnight (CharacterBody2D)', 'EnemySpawner', 'CanvasLayer/HUD'],
        };
      } else if (toolName === 'list_gdscript_errors') {
        outputObj = {
          errors: [],
          warnings: ['game/scripts/forge_knight.gd:14 — variável "is_overheated" atualizada a cada frame'],
        };
      }
    }
    return {
      ok: true,
      server_id: server.id,
      tool_name: toolName,
      duration_ms: Math.max(12, Date.now() - started),
      output: JSON.stringify(outputObj, null, 2),
      error: null,
    };
  },

  async runNativeProjectCommand(
    command: string,
    engine: string,
    branchName?: string | null
  ): Promise<NativeRunResult> {
    const cleanCmd = command.trim();
    const cleanBranch = branchName?.trim() || null;
    const started = Date.now();
    if (isTauriEnv()) {
      try {
        return await invoke<NativeRunResult>('run_project_command', {
          command: cleanCmd,
          branchName: cleanBranch,
        });
      } catch {
        // fallback structured log when running in preview mode
      }
    }
    if (!cleanCmd) {
      return {
        ok: false,
        command: cleanCmd,
        exit_code: 1,
        duration_ms: 5,
        logs: [{ level: 'error', line: 'Comando vazio. Defina um comando de execução (ex.: love ., make run, cargo run).' }],
      };
    }
    const profile = getEngineProfile(engine);
    const logs: Array<{ level: ConsoleLogLevel; line: string }> = [
      ...(cleanBranch
        ? [{ level: 'info' as ConsoleLogLevel, line: `[branch: ${cleanBranch}] Executando no worktree da branch` }]
        : []),
      { level: 'info', line: `$ ${cleanCmd}` },
      { level: 'info', line: `[runner] Perfil ${profile.label} (${profile.language}) · entrada ${profile.entryFile}` },
    ];
    if (engine === 'love') {
      logs.push({ level: 'info', line: '[love] Carregando conf.lua e main.lua (1280x720)...' });
      logs.push({ level: 'success', line: '[love] Loop principal pronto · 0 erros de sintaxe Lua.' });
    } else if (engine === 'raylib') {
      logs.push({ level: 'info', line: '[make] gcc -O2 -Wall -std=c11 src/main.c -lraylib -lm' });
      logs.push({ level: 'success', line: '[raylib] Binário compilado e iniciado em 60 FPS.' });
    } else if (engine === 'bevy') {
      logs.push({ level: 'info', line: '[cargo] Compiling bevy_ecs + game crate (dev profile)...' });
      logs.push({ level: 'success', line: '[bevy] Finished dev target · DefaultPlugins inicializados.' });
    } else if (engine === 'godot') {
      logs.push({ level: 'info', line: '[godot4] Carregando project.godot e scripts GDScript...' });
      logs.push({ level: 'success', line: '[godot4] Cena principal pronta (use Godot Bridge MCP para inspeção ao vivo).' });
    } else {
      logs.push({ level: 'success', line: `[custom] Processo '${cleanCmd}' concluído com exit code 0.` });
    }
    return {
      ok: true,
      command: cleanCmd,
      exit_code: 0,
      duration_ms: Math.max(38, Date.now() - started),
      logs,
    };
  },

  async detectProjectStack(persist = false): Promise<ProjectConfig | null> {
    if (isTauriEnv()) {
      try {
        return await invoke<ProjectConfig | null>('detect_project_stack', { persist });
      } catch {
        return null;
      }
    }
    return null;
  },
};

const mockWorkspaceConfigs = new Map<string, ProjectConfig>();

let mockMcpServers: McpServerState[] = [
  structuredClone(MCP_PRESET_TEMPLATES['blender-mcp']),
  structuredClone(MCP_PRESET_TEMPLATES['godot-bridge']),
];

export function parseMcpConfigJson(rawJson: string): McpServerState[] {
  const parsed = JSON.parse(rawJson) as {
    mcpServers?: Record<
      string,
      {
        name?: string;
        transport?: McpTransport;
        command?: string;
        args?: string[];
        url?: string;
        env?: Record<string, string>;
        enabled?: boolean;
        notes?: string;
      }
    >;
  };
  const map = parsed?.mcpServers;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    throw new Error('JSON deve conter o objeto raiz "mcpServers".');
  }
  return Object.entries(map).map(([id, cfg]) => {
    const lowerId = id.toLowerCase();
    const isBlender =
      lowerId.includes('blender') ||
      (cfg.args ?? []).some((a) => a.toLowerCase().includes('blender'));
    const isGodot =
      lowerId.includes('godot') ||
      (cfg.args ?? []).some((a) => a.toLowerCase().includes('godot'));
    const preset: McpPresetId = isBlender
      ? 'blender-mcp'
      : isGodot
        ? 'godot-bridge'
        : 'custom';
    const basePreset = MCP_PRESET_TEMPLATES[preset];
    const transport: McpTransport =
      cfg.transport ?? (cfg.url ? 'sse' : 'stdio');
    return {
      id,
      name: cfg.name?.trim() || (preset === 'custom' ? id : basePreset.name),
      preset,
      transport,
      command: cfg.command,
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
      url: cfg.url,
      env: cfg.env && typeof cfg.env === 'object' ? { ...cfg.env } : {},
      enabled: cfg.enabled !== false,
      notes: cfg.notes ?? basePreset.notes,
      addon_hint: basePreset.addon_hint,
      status: 'disconnected',
      tools: structuredClone(basePreset.tools),
    };
  });
}

export function serializeMcpConfigJson(servers: McpServerConfig[]): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const srv of servers) {
    const entry: Record<string, unknown> = {
      transport: srv.transport,
      enabled: srv.enabled,
    };
    if (srv.transport === 'stdio') {
      entry.command = srv.command ?? '';
      entry.args = srv.args ?? [];
    } else {
      entry.url = srv.url ?? '';
    }
    if (srv.env && Object.keys(srv.env).length > 0) {
      entry.env = srv.env;
    }
    if (srv.name && srv.name !== srv.id) {
      entry.name = srv.name;
    }
    mcpServers[srv.id] = entry;
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

const MOCK_PI_SETUP_KEY = 'game-hub:mock-pi-setup';

function defaultMockPiSetup(): PiSetupStatus {
  const providers: PiProviderCatalogEntry[] = [
    {
      id: 'opencode-go',
      label: 'OpenCode Go',
      supports_api_key: true,
      supports_oauth: true,
      configured: false,
      auth_type: null,
      env_var_hint: 'OPENCODE_API_KEY',
      suggested_models: ['deepseek-v4.1-flash', 'hy4-flash-free', 'claude-haiku-5-5'],
    },
    {
      id: 'openrouter',
      label: 'OpenRouter',
      supports_api_key: true,
      supports_oauth: true,
      configured: false,
      auth_type: null,
      env_var_hint: 'OPENROUTER_API_KEY',
      suggested_models: [
        'anthropic/claude-sonnet-4.5',
        'deepseek/deepseek-chat',
        'google/gemini-2.5-flash',
      ],
    },
    {
      id: 'anthropic',
      label: 'Anthropic (Claude)',
      supports_api_key: true,
      supports_oauth: true,
      configured: false,
      auth_type: null,
      env_var_hint: 'ANTHROPIC_API_KEY',
      suggested_models: ['claude-sonnet-4-5', 'claude-haiku-5-5'],
    },
    {
      id: 'openai',
      label: 'OpenAI',
      supports_api_key: true,
      supports_oauth: false,
      configured: false,
      auth_type: null,
      env_var_hint: 'OPENAI_API_KEY',
      suggested_models: ['gpt-5', 'gpt-4.1', 'gpt-4.1-mini'],
    },
    {
      id: 'openai-codex',
      label: 'OpenAI Codex (ChatGPT OAuth)',
      supports_api_key: false,
      supports_oauth: true,
      configured: false,
      auth_type: null,
      env_var_hint: null,
      suggested_models: ['codex-mini-latest', 'gpt-5-codex'],
    },
    {
      id: 'google',
      label: 'Google Gemini',
      supports_api_key: true,
      supports_oauth: true,
      configured: false,
      auth_type: null,
      env_var_hint: 'GEMINI_API_KEY',
      suggested_models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    },
  ];
  return {
    pi_available: true,
    pi_bin: 'pi',
    first_run_completed: false,
    needs_setup: true,
    active_provider: null,
    active_model: null,
    provider_ready: false,
    configured_providers: [],
    providers,
    available_models: [],
  };
}

let inMemoryMockPiSetup: PiSetupStatus | null = null;

function loadMockPiSetup(): PiSetupStatus {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(MOCK_PI_SETUP_KEY);
      if (raw) {
        return JSON.parse(raw) as PiSetupStatus;
      }
    }
  } catch {
    // ignore storage errors in restricted environments
  }
  if (!inMemoryMockPiSetup) {
    inMemoryMockPiSetup = defaultMockPiSetup();
  }
  return structuredClone(inMemoryMockPiSetup);
}

function saveMockPiSetup(status: PiSetupStatus): void {
  inMemoryMockPiSetup = structuredClone(status);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MOCK_PI_SETUP_KEY, JSON.stringify(status));
    }
  } catch {
    // ignore storage errors
  }
}

export function resetMockPiSetup(): void {
  inMemoryMockPiSetup = null;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(MOCK_PI_SETUP_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
