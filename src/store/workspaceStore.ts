import { create } from 'zustand';
import {
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  translate,
  type Locale,
} from '../i18n';
import {
  applyThemeState,
  getInitialCustomThemePresets,
  getInitialThemeOverrides,
  getInitialThemeSelection,
  normalizeHexColor,
  resolveBaseTheme,
  resolveEffectivePalette,
  saveCustomThemePresetsToStorage,
  type CustomThemePreset,
  type ThemeColorKey,
  type ThemeColorOverrides,
  type ThemeSelection,
} from '../themes';
import {
  buildStudioManualSystemPrompt,
  renderChatHelpMarkdown,
  type StudioManualContext,
} from '../chat/studioManual';
import { detectProjectStackFromTree } from '../utils/detectProjectStack';
import {
  createEmptyLoopModelPrefs,
  loadLoopModelPrefs,
  normalizeModelIdForProvider,
  saveLoopModelPrefs,
  type LoopModelPrefs,
} from '../utils/loopModelCatalog';
import {
  buildBalanceUpsertPlanFromChat,
  ensureDescriptionEndsWithLinkedRefs,
  extractKanbanCardFromTicket,
  hasExplicitBalanceJsonIntent,
  hasExplicitKanbanCardIntent,
  mergeGameDataPayload,
  referencesConversationHistory,
  slugifyJsonFilePath,
  type JsonValue,
} from '../utils/gameDataHelpers';
import {
  loadLayoutPrefs,
  loadWorkspaceFilters,
  saveLayoutPrefs,
  saveWorkspaceFilters,
  type PersistedWorkspaceFilters,
} from '../lib/uiPersistence';
import { isTicketFilePath } from '../utils/workspaceMentions';
import {
  DEFAULT_LOCAL_LLM_URLS,
  ipc,
  MCP_PRESET_TEMPLATES,
  parseMcpConfigJson,
  type AmbientEnvelope,
  type AssetTagMetadata,
  type ConsoleLogEntry,
  type ConsoleLogLevel,
  type ConsoleLogSource,
  type FileTreeNode,
  type GameEngineId,
  type GitBranchDiffResult,
  type GitBranchListResult,
  type GitCommitResult,
  type GitDeleteBranchResult,
  type GitMergeCheckResult,
  type GitMergeResult,
  type GitSwitchBranchResult,
  type KanbanBoard,
  type LensInfo,
  type LocalLlmChatConfig,
  type LocalLlmProviderId,
  type LocalLlmProviderStatus,
  type LoopRunState,
  type LoopWorkflowInfo,
  type McpServerConfig,
  type McpServerState,
  type McpToolInvocationResult,
  type NativeRunResult,
  type NvimAvailability,
  type OneShotAttachment,
  type PiConfigureProviderRequest,
  type PiEventPayload,
  type PiSetupStatus,
  type PiToolCall,
  type PreviewStatus,
  type ProjectConfig,
  type ProviderModelsDiscovery,
  type RecentWorkspace,
  type StageProviderId,
  type TchelvisLoopSyncStatus,
  type UpdateChannel,
  type WorkspaceInfo,
} from '../types/ipc';

export const ARCHIVED_LOOPS_STORAGE_KEY = 'tchelvis.studio.archivedLoops.v1';

function readArchivedLoopsMap(): Record<string, string[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(ARCHIVED_LOOPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function loadArchivedLoopRunIds(workspaceRoot?: string | null): string[] {
  const key = workspaceRoot?.trim() || '__default__';
  const map = readArchivedLoopsMap();
  return map[key] ?? [];
}

function saveArchivedLoopRunIds(workspaceRoot: string | null | undefined, ids: string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const key = workspaceRoot?.trim() || '__default__';
    const map = readArchivedLoopsMap();
    if (ids.length === 0) {
      delete map[key];
    } else {
      map[key] = ids;
    }
    window.localStorage.setItem(ARCHIVED_LOOPS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export interface ProviderDiscoveryEntry {
  loading: boolean;
  result: ProviderModelsDiscovery | null;
  error: string | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  mode?: string;
  tool_calls?: PiToolCall[];
  attachments?: OneShotAttachment[];
  cancelled?: boolean;
}

export type ToastKind = 'success' | 'info' | 'warn' | 'error';

export interface ToastItem {
  id: string;
  kind: ToastKind;
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
}

export interface ChatDraftIntent {
  text?: string;
  mode: 'replace' | 'append';
  attachments?: OneShotAttachment[];
  focus: boolean;
  nonce: number;
}

export interface PanelOpenRequest {
  requestId: string;
  panelType:
    | 'markdown'
    | 'code'
    | 'gamedata'
    | 'assets'
    | 'preview'
    | 'loops'
    | 'terminal'
    | 'lens'
    | 'media'
    | 'kanban'
    | 'browser'
    | 'mcp';
  title: string;
  params: Record<string, unknown>;
}

export type LeftSection = 'explorer' | 'loops' | 'lenses';
export type ExplorerViewMode = 'tree' | 'grid';
export type BottomDrawerTab = 'console' | 'terminal';

interface WorkspaceState {
  // Workspace & Files
  workspace: WorkspaceInfo | null;
  recentWorkspaces: RecentWorkspace[];
  fileTree: FileTreeNode[];
  openTabs: string[];
  focusedPanel: string | null;
  dirtyFiles: string[];
  dirtyFilesSet: ReadonlySet<string>;

  // One-shot attachments & captures
  oneShotAttachments: OneShotAttachment[];
  totalCapturesBytes: number;
  capturesQuotaExceeded: boolean;

  // Modals & Drawers
  activeModalCount: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  bottomCollapsed: boolean;
  bottomTab: BottomDrawerTab;
  zenMode: boolean;
  activeLeftSection: LeftSection;
  explorerViewMode: ExplorerViewMode;
  showHiddenDirs: boolean;
  workspaceFilters: PersistedWorkspaceFilters;
  selectedExplorerPath: string | null;
  inspectorOpen: boolean;
  commandPaletteOpen: boolean;

  // Lightweight Toast Queue (Bloco B5)
  toasts: ToastItem[];

  // Allusion Asset Tags, Visual Console & Live Data Sync
  assetTags: Record<string, AssetTagMetadata>;
  consoleLogs: ConsoleLogEntry[];
  dataVersion: number;

  // Loops, Lenses, Kanban, Git, Preview
  loopRuns: LoopRunState[];
  archivedLoopRunIds: string[];
  archiveLoopRun: (runId: string) => void;
  unarchiveLoopRun: (runId: string) => void;
  loopWorkflows: LoopWorkflowInfo[];
  tchelvisSyncStatus: TchelvisLoopSyncStatus | null;
  syncingTchelvis: boolean;
  lenses: LensInfo[];
  kanbanBoard: KanbanBoard | null;
  gitBranches: GitBranchListResult | null;
  branchReviewTarget: string | null;
  previewStatus: PreviewStatus | null;
  previewBranch: string | null;
  previewLightboxOpen: boolean;

  piSetupStatus: PiSetupStatus | null;
  piSetupOpen: boolean;
  studioManualOpen: boolean;
  chatBackendMode: 'cloud' | 'local';
  localLlmConfig: LocalLlmChatConfig;
  localLlmProviders: LocalLlmProviderStatus[];
  localLlmProbing: boolean;
  pendingTerminalCommand: string | null;

  // Loop Model Catalog & Visibility Preferences
  loopModelPrefs: LoopModelPrefs;
  providerDiscoveryCache: Partial<Record<StageProviderId, ProviderDiscoveryEntry>>;
  toggleLoopModelEnabled: (
    provider: StageProviderId,
    modelId: string,
    enabled?: boolean
  ) => void;
  setLoopModelsEnabledBatch: (
    provider: StageProviderId,
    modelIds: string[],
    enabled: boolean
  ) => void;
  addCustomLoopModel: (provider: StageProviderId, rawModelId: string) => string | null;
  removeCustomLoopModel: (provider: StageProviderId, modelId: string) => void;
  resetLoopModelPrefs: (provider?: StageProviderId) => void;
  discoverProviderModels: (
    provider: StageProviderId,
    force?: boolean
  ) => Promise<ProviderModelsDiscovery | null>;

  // UI Language, Theme & Update Channel
  locale: Locale;
  setLocale: (locale: Locale) => void;
  theme: ThemeSelection;
  customThemeColors: ThemeColorOverrides;
  customThemePresets: CustomThemePreset[];
  setTheme: (theme: ThemeSelection) => void;
  setCustomThemeColor: (key: ThemeColorKey, hex: string) => void;
  resetCustomThemeColor: (key: ThemeColorKey) => void;
  resetCustomThemeColors: () => void;
  saveCustomThemePreset: (name: string) => CustomThemePreset | null;
  deleteCustomThemePreset: (id: string) => void;
  updateChannel: UpdateChannel;
  setUpdateChannel: (channel: UpdateChannel) => void;

  // Chat
  chatMessages: ChatMessage[];
  subagentStatuses: Record<string, { status: string; detail?: string }>;
  compactionNotice: string | null;
  isSendingChat: boolean;
  isCancellingChat: boolean;
  chatThinkingStage: string | null;
  chatThinkingStartedAt: number | null;
  activeTurnId: string | null;
  pendingChatDraft: ChatDraftIntent | null;

  // Neovim Hybrid Editor Preferences
  defaultTextEditor: 'neovim' | 'builtin';
  openMarkdownInNeovim: boolean;
  nvimAvailability: NvimAvailability | null;
  setDefaultTextEditor: (engine: 'neovim' | 'builtin') => void;
  setOpenMarkdownInNeovim: (enabled: boolean) => void;
  refreshNvimAvailability: () => Promise<NvimAvailability>;

  editorVimMode: boolean;
  editorRelativeLineNumbers: boolean;
  editorVimPointerIndicator: boolean;
  setEditorVimMode: (enabled: boolean) => void;
  toggleEditorVimMode: () => void;
  setEditorRelativeLineNumbers: (enabled: boolean) => void;
  setEditorVimPointerIndicator: (enabled: boolean) => void;

  // Native Runner & MCP Bridges
  nativeRunning: boolean;
  lastNativeRun: NativeRunResult | null;
  mcpServers: McpServerState[];

  // Panel open bridge for DockManager
  pendingPanelRequest: PanelOpenRequest | null;

  // Actions
  loadRecentWorkspaces: () => Promise<void>;
  openWorkspace: (path: string) => Promise<void>;
  createProject: (
    name: string,
    engine: GameEngineId,
    customRunCommand?: string
  ) => Promise<void>;
  closeWorkspace: () => void;
  updateProjectRunCommand: (runCommand: string, buildCommand?: string) => void;
  redetectProjectStack: (persist?: boolean) => Promise<ProjectConfig | null>;
  runProjectCommand: (
    commandOverride?: string,
    branchName?: string | null
  ) => Promise<NativeRunResult>;
  openCommandInTerminal: (command: string) => void;
  refreshFileTree: () => Promise<void>;
  createWorkspaceFile: (relPath: string, content: string) => Promise<void>;
  deleteWorkspaceFile: (relPath: string) => Promise<void>;
  refreshLenses: () => Promise<void>;
  refreshLoopRuns: () => Promise<void>;
  refreshLoopWorkflows: () => Promise<void>;
  syncTchelvisLoops: (autoUpdate?: boolean) => Promise<TchelvisLoopSyncStatus | null>;
  refreshKanbanBoard: () => Promise<void>;
  refreshGitBranches: () => Promise<void>;
  switchGitBranch: (branchName: string) => Promise<GitSwitchBranchResult>;
  createGitBranch: (branchName: string, fromRef?: string | null) => Promise<GitSwitchBranchResult>;
  openBranchReview: (branchName: string) => void;
  closeBranchReview: () => void;
  getBranchDiff: (branchName: string) => Promise<GitBranchDiffResult>;
  checkBranchMerge: (branchName: string) => Promise<GitMergeCheckResult>;
  mergeBranchIntoMain: (branchName: string, stashDirty: boolean) => Promise<GitMergeResult>;
  commitGitChanges: (message: string, stageAll?: boolean) => Promise<GitCommitResult>;
  deleteCleanGitBranch: (branchName: string) => Promise<GitDeleteBranchResult>;

  // MCP Bridges Actions
  refreshMcpServers: () => Promise<void>;
  upsertMcpServer: (config: McpServerConfig) => Promise<void>;
  removeMcpServer: (id: string) => Promise<void>;
  toggleMcpServer: (id: string) => Promise<void>;
  importMcpJson: (rawJson: string) => Promise<number>;
  testMcpServer: (id: string) => Promise<McpServerState | null>;
  invokeMcpTool: (
    serverId: string,
    toolName: string,
    argsJson?: string
  ) => Promise<McpToolInvocationResult>;

  setFocusedPanel: (panelId: string | null) => void;
  registerOpenTab: (relPath: string) => void;
  unregisterOpenTab: (relPath: string) => void;
  markDirty: (relPath: string, isDirty: boolean) => void;

  addOneShotAttachment: (attachment: OneShotAttachment) => void;
  removeOneShotAttachment: (index: number) => void;
  clearOneShotAttachments: () => void;
  setCaptureQuotaStatus: (totalBytes: number, exceeded: boolean) => void;

  incrementModalCount: () => void;
  decrementModalCount: () => void;

  setActiveLeftSection: (section: LeftSection) => void;
  setExplorerViewMode: (mode: ExplorerViewMode) => void;
  setShowHiddenDirs: (show: boolean) => void;
  updateWorkspaceFilters: (patch: Partial<PersistedWorkspaceFilters>) => void;
  setSelectedExplorerPath: (relPath: string | null) => void;
  setInspectorOpen: (open: boolean) => void;
  setBottomTab: (tab: BottomDrawerTab) => void;
  openBottomTab: (tab: BottomDrawerTab) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  toggleBottom: () => void;
  toggleZenMode: () => void;

  pushToast: (toast: {
    kind?: ToastKind;
    title: string;
    detail?: string;
    actionLabel?: string;
    onAction?: () => void;
    durationMs?: number;
  }) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;

  loadAssetTags: () => Promise<void>;
  updateAssetTags: (relPath: string, tags: string[], notes?: string) => Promise<void>;
  appendConsoleLog: (
    level: ConsoleLogLevel,
    source: ConsoleLogSource,
    message: string,
    detail?: string
  ) => void;
  clearConsoleLogs: () => void;
  bumpDataVersion: () => void;

  requestOpenPanel: (
    panelType: PanelOpenRequest['panelType'],
    title: string,
    params: Record<string, unknown>
  ) => void;
  clearPendingPanelRequest: () => void;

  openChatWithDraft: (options?: {
    draft?: string;
    mode?: 'replace' | 'append';
    attachments?: OneShotAttachment[];
    focus?: boolean;
  }) => void;
  clearPendingChatDraft: () => void;
  sendChatMessage: (userMessage: string) => Promise<void>;
  cancelActiveChatTurn: () => Promise<void>;
  startNewChatSession: () => Promise<void>;
  handlePiEvent: (event: PiEventPayload) => void;

  startPreview: (mode: 'main' | 'staging', worktreePath?: string) => Promise<void>;
  startBranchPreview: (branchName: string) => Promise<void>;
  stopPreview: () => Promise<void>;
  capturePreviewFrame: () => Promise<void>;
  setPreviewLightboxOpen: (open: boolean) => void;

  refreshPiSetupStatus: () => Promise<PiSetupStatus | null>;
  setPiSetupOpen: (open: boolean) => void;
  setStudioManualOpen: (open: boolean) => void;
  setChatBackendMode: (mode: 'cloud' | 'local') => void;
  setLocalLlmConfig: (
    patch: Partial<LocalLlmChatConfig> & {
      providerUrl?: { provider: LocalLlmProviderId; url: string };
    }
  ) => void;
  probeLocalLlmProviders: (
    urlOverrides?: Partial<Record<LocalLlmProviderId, string>>
  ) => Promise<LocalLlmProviderStatus[]>;
  configurePiProvider: (req: PiConfigureProviderRequest) => Promise<PiSetupStatus>;
  logoutPiProvider: (provider: string) => Promise<PiSetupStatus>;
  skipPiSetup: () => Promise<PiSetupStatus>;
  launchPiInteractiveLogin: (provider: string) => void;
  consumePendingTerminalCommand: () => string | null;
}

const UPDATE_CHANNEL_KEY = 'game-hub:update-channel';
const DEFAULT_TEXT_EDITOR_KEY = 'game-hub:default-text-editor';
const OPEN_MARKDOWN_IN_NEOVIM_KEY = 'game-hub:open-markdown-in-neovim';
const VIM_MODE_KEY = 'game-hub:editor-vim-mode';
const REL_LINE_NUMBERS_KEY = 'game-hub:editor-relative-line-numbers';
const VIM_POINTER_INDICATOR_KEY = 'game-hub:editor-vim-pointer-indicator';
const CHAT_BACKEND_MODE_KEY = 'hub-chat-backend-mode';
const LOCAL_LLM_CONFIG_KEY = 'hub-local-llm-config';

function getInitialDefaultTextEditor(): 'neovim' | 'builtin' {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(DEFAULT_TEXT_EDITOR_KEY);
      if (saved === 'neovim' || saved === 'builtin') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'neovim';
}

function getInitialChatBackendMode(): 'cloud' | 'local' {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(CHAT_BACKEND_MODE_KEY);
      if (saved === 'local' || saved === 'cloud') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'cloud';
}

function getInitialLocalLlmConfig(): LocalLlmChatConfig {
  const fallback: LocalLlmChatConfig = {
    provider: 'ollama',
    baseUrls: { ...DEFAULT_LOCAL_LLM_URLS },
    model: '',
  };
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(LOCAL_LLM_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalLlmChatConfig>;
        const provider: LocalLlmProviderId =
          parsed.provider === 'lmstudio' || parsed.provider === 'llamacpp'
            ? parsed.provider
            : 'ollama';
        return {
          provider,
          baseUrls: {
            ollama: parsed.baseUrls?.ollama || DEFAULT_LOCAL_LLM_URLS.ollama,
            lmstudio: parsed.baseUrls?.lmstudio || DEFAULT_LOCAL_LLM_URLS.lmstudio,
            llamacpp: parsed.baseUrls?.llamacpp || DEFAULT_LOCAL_LLM_URLS.llamacpp,
          },
          model: typeof parsed.model === 'string' ? parsed.model : '',
        };
      }
    } catch {
      // ignore storage errors
    }
  }
  return fallback;
}

function persistLocalLlmConfig(cfg: LocalLlmChatConfig): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCAL_LLM_CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      // ignore storage errors
    }
  }
}

function getInitialBoolPref(key: string, fallback: boolean): boolean {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(key);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
  }
  return fallback;
}

function getInitialUpdateChannel(): UpdateChannel {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(UPDATE_CHANNEL_KEY);
      if (saved === 'nightly' || saved === 'stable') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'stable';
}

function parseFlowSlashCommand(
  trimmed: string
): { save_path: string; prompt: string; aspect_ratio?: string } | null {
  if (!trimmed.startsWith('/flow ')) return null;
  const rest = trimmed.slice(6).trim();
  if (!rest) return null;

  const firstSpace = rest.indexOf(' ');
  const firstToken = firstSpace >= 0 ? rest.slice(0, firstSpace) : rest;
  const isImagePath = /\.(png|jpe?g|webp)$/i.test(firstToken) && firstSpace > 0;

  if (isImagePath) {
    return {
      save_path: firstToken,
      prompt: rest.slice(firstSpace + 1).trim(),
    };
  }
  return {
    save_path: `brainstorm/img/flow-${Date.now()}.png`,
    prompt: rest,
  };
}

const KANBAN_COLUMN_IDS = new Set(['backlog', 'todo', 'in_progress', 'review', 'done']);

export function parseKanbanSlashCommand(
  trimmed: string,
  knownColumnIds?: ReadonlySet<string>
): { column_id: string; title: string; description: string } | null {
  if (!trimmed.startsWith('/kanban ')) return null;
  let rest = trimmed.slice(8).trim();
  if (!rest) return null;

  const validCols = knownColumnIds && knownColumnIds.size > 0 ? knownColumnIds : KANBAN_COLUMN_IDS;
  let column_id = validCols.has('todo') ? 'todo' : Array.from(validCols)[0] ?? 'todo';
  const firstSpace = rest.indexOf(' ');
  if (firstSpace > 0) {
    const firstToken = rest.slice(0, firstSpace).trim();
    if (validCols.has(firstToken)) {
      column_id = firstToken;
      rest = rest.slice(firstSpace + 1).trim();
    }
  }

  const pipeIdx = rest.indexOf('|');
  const title = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
  const description = (pipeIdx >= 0 ? rest.slice(pipeIdx + 1) : '').trim();
  if (!title) return null;

  return { column_id, title, description };
}

export function parseLoopSlashCommand(
  trimmed: string
): { workflow: string; title: string; prompt: string; commitOnPass?: boolean } | null {
  if (!trimmed.startsWith('/loop ')) return null;
  let rest = trimmed.slice(6).trim();
  if (!rest) return null;

  let commitOnPass = false;
  if (/(?:^|\s)--commit-on-pass(?:\s|$)/.test(rest)) {
    commitOnPass = true;
    rest = rest.replace(/(?:^|\s)--commit-on-pass(?=\s|$)/g, ' ').trim();
  }
  if (!rest) return null;

  let workflow = 'worker-reviewer';
  let prompt = rest;

  if (rest.startsWith('--workflow ')) {
    const afterFlag = rest.slice('--workflow '.length).trim();
    const spaceIdx = afterFlag.search(/\s/);
    if (spaceIdx > 0) {
      workflow = afterFlag.slice(0, spaceIdx).trim();
      prompt = afterFlag.slice(spaceIdx + 1).trim();
    }
  } else {
    const colonMatch = /^([a-z0-9-]+):\s+([\s\S]+)$/.exec(rest);
    if (colonMatch) {
      workflow = colonMatch[1];
      prompt = colonMatch[2].trim();
    }
  }

  if (!prompt) return null;
  const firstLine = prompt.split('\n')[0]?.trim() ?? prompt;
  const title = firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine;
  return commitOnPass ? { workflow, title, prompt, commitOnPass } : { workflow, title, prompt };
}

export function parseMcpSlashCommand(
  trimmed: string
): { serverId: string; toolName: string; argsJson: string } | null {
  if (!trimmed.startsWith('/mcp ')) return null;
  const rest = trimmed.slice(5).trim();
  if (!rest) return null;
  const firstSpace = rest.search(/\s/);
  const target = firstSpace >= 0 ? rest.slice(0, firstSpace).trim() : rest;
  const argsJson = firstSpace >= 0 ? rest.slice(firstSpace + 1).trim() || '{}' : '{}';
  const dotIdx = target.indexOf('.');
  if (dotIdx <= 0 || dotIdx === target.length - 1) return null;
  return {
    serverId: target.slice(0, dotIdx),
    toolName: target.slice(dotIdx + 1),
    argsJson,
  };
}

export type ParsedGitSlashCommand =
  | { kind: 'status' }
  | { kind: 'commit'; message: string }
  | { kind: 'create_branch'; branch: string; fromRef?: string }
  | { kind: 'switch_branch'; branch: string }
  | { kind: 'merge'; branch?: string; stashDirty: boolean }
  | { kind: 'diff'; branch?: string }
  | { kind: 'delete_branch'; branch: string };

export function parseGitSlashCommand(trimmed: string): ParsedGitSlashCommand | null {
  if (/^\/commit(?:\s+|$)/i.test(trimmed)) {
    const message = trimmed.replace(/^\/commit\s*/i, '').trim().replace(/^["']|["']$/g, '');
    return { kind: 'commit', message };
  }
  if (/^\/branch(?:\s+|$)/i.test(trimmed)) {
    const tokens = trimmed.replace(/^\/branch\s*/i, '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { kind: 'status' };
    return { kind: 'create_branch', branch: tokens[0], fromRef: tokens[1] };
  }
  if (/^\/merge(?:\s+|$)/i.test(trimmed)) {
    const tokens = trimmed.replace(/^\/merge\s*/i, '').trim().split(/\s+/).filter(Boolean);
    const stashDirty = tokens.some((t) => t === '--stash' || t === '-s');
    const branch = tokens.find((t) => t !== '--stash' && t !== '-s');
    return { kind: 'merge', branch, stashDirty };
  }
  if (!/^\/git(?:\s+|$)/i.test(trimmed)) {
    return null;
  }
  const rest = trimmed.replace(/^\/git\s*/i, '').trim();
  if (!rest || /^status$/i.test(rest)) {
    return { kind: 'status' };
  }
  const spaceIdx = rest.search(/\s/);
  const sub = (spaceIdx >= 0 ? rest.slice(0, spaceIdx) : rest).toLowerCase();
  const argStr = spaceIdx >= 0 ? rest.slice(spaceIdx + 1).trim() : '';

  if (sub === 'commit') {
    const message = argStr.replace(/^(?:-m\s+)?/, '').trim().replace(/^["']|["']$/g, '');
    return { kind: 'commit', message };
  }
  if (sub === 'branch' || sub === 'new-branch' || sub === 'create') {
    const tokens = argStr.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { kind: 'status' };
    return { kind: 'create_branch', branch: tokens[0], fromRef: tokens[1] };
  }
  if (sub === 'switch' || sub === 'checkout') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0] ?? '';
    if (!branch) return { kind: 'status' };
    return { kind: 'switch_branch', branch };
  }
  if (sub === 'merge') {
    const tokens = argStr.split(/\s+/).filter(Boolean);
    const stashDirty = tokens.some((t) => t === '--stash' || t === '-s');
    const branch = tokens.find((t) => t !== '--stash' && t !== '-s');
    return { kind: 'merge', branch, stashDirty };
  }
  if (sub === 'diff' || sub === 'review') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0];
    return { kind: 'diff', branch };
  }
  if (sub === 'delete' || sub === 'delete-branch' || sub === 'rm' || sub === 'clean-branch') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0] ?? '';
    if (!branch) return { kind: 'status' };
    return { kind: 'delete_branch', branch };
  }
  return null;
}

export function parseHubActionBlocks(text: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const regex = /```hub-action\s*([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed hub-action JSON block
    }
  }
  return results;
}

function computeZenMode(left: boolean, right: boolean, bottom: boolean): boolean {
  return left && right && bottom;
}

const pendingDeltas = new Map<string, string>();
const pendingToolCalls = new Map<string, PiToolCall[]>();
const pendingToolResults = new Map<
  string,
  Map<string, { result_json: string; status: string }>
>();
const pendingSubagentStatuses = new Map<string, { status: string; detail?: string }>();
let piEventRafId: number | null = null;
let piBatchScheduled = false;
let piBatchEpoch = 0;
let activeChatSendSeq = 0;
let toastSeq = 0;
const initialLayoutPrefs = loadLayoutPrefs();

function cancelScheduledPiBatch(): void {
  if (
    piEventRafId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(piEventRafId);
  }
  piEventRafId = null;
  piBatchScheduled = false;
  piBatchEpoch += 1;
}

function clearPendingPiEvents(): void {
  pendingDeltas.clear();
  pendingToolCalls.clear();
  pendingToolResults.clear();
  pendingSubagentStatuses.clear();
  cancelScheduledPiBatch();
}

function findTurnIndex(
  messages: ChatMessage[],
  turnIndexMap: Map<string, number> | null,
  turnId: string
): { idx: number; map: Map<string, number> | null } {
  if (messages.length > 0 && messages[messages.length - 1].id === turnId) {
    return { idx: messages.length - 1, map: turnIndexMap };
  }
  let map = turnIndexMap;
  if (!map) {
    map = new Map<string, number>();
    for (let i = 0; i < messages.length; i += 1) {
      map.set(messages[i].id, i);
    }
  }
  return { idx: map.get(turnId) ?? -1, map };
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => {
  const flushPendingPiEvents = (): void => {
    cancelScheduledPiBatch();

    if (
      pendingDeltas.size === 0 &&
      pendingToolCalls.size === 0 &&
      pendingToolResults.size === 0 &&
      pendingSubagentStatuses.size === 0
    ) {
      return;
    }

    const deltas = pendingDeltas.size > 0 ? Array.from(pendingDeltas.entries()) : null;
    const toolCalls = pendingToolCalls.size > 0 ? Array.from(pendingToolCalls.entries()) : null;
    const toolResults = pendingToolResults.size > 0 ? Array.from(pendingToolResults.entries()) : null;
    const subagents =
      pendingSubagentStatuses.size > 0 ? Array.from(pendingSubagentStatuses.entries()) : null;

    pendingDeltas.clear();
    pendingToolCalls.clear();
    pendingToolResults.clear();
    pendingSubagentStatuses.clear();

    set((state) => {
      const patch: Partial<WorkspaceState> = {};

      if (deltas || toolCalls || toolResults) {
        const updated = [...state.chatMessages];
        let turnIndexMap: Map<string, number> | null = null;
        let lastTurnId = state.activeTurnId;
        const nowIso = new Date().toISOString();

        if (deltas) {
          for (const [turnId, deltaText] of deltas) {
            lastTurnId = turnId;
            const found = findTurnIndex(updated, turnIndexMap, turnId);
            turnIndexMap = found.map;
            if (found.idx >= 0) {
              updated[found.idx] = {
                ...updated[found.idx],
                text: updated[found.idx].text + deltaText,
              };
            } else {
              updated.push({
                id: turnId,
                role: 'assistant',
                text: deltaText,
                timestamp: nowIso,
              });
              turnIndexMap?.set(turnId, updated.length - 1);
            }
          }
          patch.activeTurnId = lastTurnId;
        }

        if (toolCalls) {
          for (const [turnId, calls] of toolCalls) {
            const found = findTurnIndex(updated, turnIndexMap, turnId);
            turnIndexMap = found.map;
            if (found.idx >= 0) {
              const existingCalls = updated[found.idx].tool_calls ?? [];
              updated[found.idx] = {
                ...updated[found.idx],
                tool_calls: [...existingCalls, ...calls],
              };
            } else {
              updated.push({
                id: turnId,
                role: 'assistant',
                text: '',
                timestamp: nowIso,
                tool_calls: [...calls],
              });
              turnIndexMap?.set(turnId, updated.length - 1);
            }
          }
        }

        if (toolResults) {
          for (const [turnId, resultsMap] of toolResults) {
            const found = findTurnIndex(updated, turnIndexMap, turnId);
            turnIndexMap = found.map;
            if (found.idx < 0) continue;
            const existingCalls = updated[found.idx].tool_calls;
            if (!existingCalls || existingCalls.length === 0) continue;
            let nextCalls: PiToolCall[] | null = null;
            for (let j = 0; j < existingCalls.length; j += 1) {
              const tc = existingCalls[j];
              const res = resultsMap.get(tc.id);
              if (res) {
                if (!nextCalls) {
                  nextCalls = [...existingCalls];
                }
                nextCalls[j] = {
                  ...tc,
                  result_json: res.result_json,
                  status: res.status,
                };
              }
            }
            if (nextCalls) {
              updated[found.idx] = {
                ...updated[found.idx],
                tool_calls: nextCalls,
              };
            }
          }
        }

        patch.chatMessages = updated;
      }

      if (subagents) {
        const nextStatuses = { ...state.subagentStatuses };
        for (const [subagent, info] of subagents) {
          nextStatuses[subagent] = info;
        }
        patch.subagentStatuses = nextStatuses;
      }

      return patch;
    });
  };

  const schedulePiEventFlush = (): void => {
    if (piBatchScheduled) return;
    piBatchScheduled = true;
    const epoch = piBatchEpoch;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      piEventRafId = window.requestAnimationFrame(() => {
        piEventRafId = null;
        if (epoch !== piBatchEpoch) return;
        flushPendingPiEvents();
      });
    } else {
      queueMicrotask(() => {
        if (epoch !== piBatchEpoch) return;
        flushPendingPiEvents();
      });
    }
  };

  return {
  workspace: null,
  recentWorkspaces: [],
  fileTree: [],
  openTabs: [],
  focusedPanel: null,
  dirtyFiles: [],
  dirtyFilesSet: new Set<string>(),

  oneShotAttachments: [],
  totalCapturesBytes: 0,
  capturesQuotaExceeded: false,

  activeModalCount: 0,
  leftCollapsed: initialLayoutPrefs.leftCollapsed,
  rightCollapsed: initialLayoutPrefs.rightCollapsed,
  bottomCollapsed: initialLayoutPrefs.bottomCollapsed,
  bottomTab: initialLayoutPrefs.bottomTab,
  zenMode: computeZenMode(
    initialLayoutPrefs.leftCollapsed,
    initialLayoutPrefs.rightCollapsed,
    initialLayoutPrefs.bottomCollapsed
  ),
  activeLeftSection: initialLayoutPrefs.activeLeftSection,
  explorerViewMode: initialLayoutPrefs.explorerViewMode,
  showHiddenDirs: initialLayoutPrefs.showHiddenDirs,
  workspaceFilters: loadWorkspaceFilters(null),
  selectedExplorerPath: null,
  inspectorOpen: true,
  commandPaletteOpen: false,
  toasts: [],

  assetTags: {},
  consoleLogs: [],
  dataVersion: 0,

  loopRuns: [],
  archivedLoopRunIds: loadArchivedLoopRunIds(null),
  archiveLoopRun: (runId: string) => {
    const trimmed = runId.trim();
    if (!trimmed) return;
    set((state) => {
      const target = state.loopRuns.find((r) => r.run_id === trimmed);
      if (target && target.status === 'running') return state;
      if (state.archivedLoopRunIds.includes(trimmed)) return state;
      const next = [...state.archivedLoopRunIds, trimmed];
      saveArchivedLoopRunIds(state.workspace?.root_path, next);
      return { archivedLoopRunIds: next };
    });
  },
  unarchiveLoopRun: (runId: string) => {
    const trimmed = runId.trim();
    if (!trimmed) return;
    set((state) => {
      if (!state.archivedLoopRunIds.includes(trimmed)) return state;
      const next = state.archivedLoopRunIds.filter((id) => id !== trimmed);
      saveArchivedLoopRunIds(state.workspace?.root_path, next);
      return { archivedLoopRunIds: next };
    });
  },
  loopWorkflows: [],
  tchelvisSyncStatus: null,
  syncingTchelvis: false,
  lenses: [],
  kanbanBoard: null,
  gitBranches: null,
  branchReviewTarget: null,
  previewStatus: null,
  previewBranch: null,
  previewLightboxOpen: false,

  piSetupStatus: null,
  piSetupOpen: false,
  studioManualOpen: false,
  chatBackendMode: getInitialChatBackendMode(),
  localLlmConfig: getInitialLocalLlmConfig(),
  localLlmProviders: [],
  localLlmProbing: false,
  pendingTerminalCommand: null,

  loopModelPrefs: loadLoopModelPrefs(),
  providerDiscoveryCache: {},
  toggleLoopModelEnabled: (provider, modelId, enabled) => {
    const normalized = normalizeModelIdForProvider(provider, modelId);
    if (!normalized) return;
    set((state) => {
      const prevList = state.loopModelPrefs.disabledModels[provider] ?? [];
      const currentlyDisabled = prevList.includes(normalized);
      const nextEnabled = enabled !== undefined ? enabled : currentlyDisabled;
      const nextDisabled = nextEnabled
        ? prevList.filter((m) => m !== normalized)
        : currentlyDisabled
          ? prevList
          : [...prevList, normalized];
      const nextPrefs: LoopModelPrefs = {
        ...state.loopModelPrefs,
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: nextDisabled,
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },
  setLoopModelsEnabledBatch: (provider, modelIds, enabled) => {
    const normalizedSet = new Set(
      modelIds
        .map((id) => normalizeModelIdForProvider(provider, id))
        .filter((id) => Boolean(id) && id !== 'pi:')
    );
    if (normalizedSet.size === 0) return;
    set((state) => {
      const prevDisabled = new Set(state.loopModelPrefs.disabledModels[provider] ?? []);
      if (enabled) {
        for (const id of normalizedSet) {
          prevDisabled.delete(id);
        }
      } else {
        for (const id of normalizedSet) {
          prevDisabled.add(id);
        }
      }
      const nextPrefs: LoopModelPrefs = {
        ...state.loopModelPrefs,
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: Array.from(prevDisabled),
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },
  addCustomLoopModel: (provider, rawModelId) => {
    const normalized = normalizeModelIdForProvider(provider, rawModelId);
    if (!normalized || normalized === 'pi:') return null;
    set((state) => {
      const prevCustom = state.loopModelPrefs.customModels[provider] ?? [];
      const nextCustom = prevCustom.includes(normalized)
        ? prevCustom
        : [normalized, ...prevCustom];
      const nextDisabled = (state.loopModelPrefs.disabledModels[provider] ?? []).filter(
        (m) => m !== normalized
      );
      const nextPrefs: LoopModelPrefs = {
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: nextDisabled,
        },
        customModels: {
          ...state.loopModelPrefs.customModels,
          [provider]: nextCustom,
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
    return normalized;
  },
  removeCustomLoopModel: (provider, modelId) => {
    const normalized = normalizeModelIdForProvider(provider, modelId);
    if (!normalized) return;
    set((state) => {
      const nextPrefs: LoopModelPrefs = {
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: (state.loopModelPrefs.disabledModels[provider] ?? []).filter(
            (m) => m !== normalized
          ),
        },
        customModels: {
          ...state.loopModelPrefs.customModels,
          [provider]: (state.loopModelPrefs.customModels[provider] ?? []).filter(
            (m) => m !== normalized
          ),
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },
  resetLoopModelPrefs: (provider) => {
    set((state) => {
      const nextPrefs: LoopModelPrefs = provider
        ? {
            disabledModels: {
              ...state.loopModelPrefs.disabledModels,
              [provider]: [],
            },
            customModels: {
              ...state.loopModelPrefs.customModels,
              [provider]: [],
            },
          }
        : createEmptyLoopModelPrefs();
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },
  discoverProviderModels: async (provider, force = false) => {
    const existing = get().providerDiscoveryCache[provider];
    if (!force && existing && (existing.loading || existing.result)) {
      return existing.result;
    }
    set((state) => ({
      providerDiscoveryCache: {
        ...state.providerDiscoveryCache,
        [provider]: {
          loading: true,
          result: state.providerDiscoveryCache[provider]?.result ?? null,
          error: null,
        },
      },
    }));
    try {
      const result = await ipc.discoverProviderModels(provider);
      set((state) => ({
        providerDiscoveryCache: {
          ...state.providerDiscoveryCache,
          [provider]: {
            loading: false,
            result,
            error: null,
          },
        },
      }));
      return result;
    } catch (err) {
      set((state) => ({
        providerDiscoveryCache: {
          ...state.providerDiscoveryCache,
          [provider]: {
            loading: false,
            result: state.providerDiscoveryCache[provider]?.result ?? null,
            error: err instanceof Error ? err.message : String(err),
          },
        },
      }));
      return null;
    }
  },

  locale: getInitialLocale(),
  setLocale: (locale) => {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
    set({ locale });
  },
  theme: getInitialThemeSelection(getInitialCustomThemePresets()),
  customThemeColors: getInitialThemeOverrides(),
  customThemePresets: getInitialCustomThemePresets(),
  setTheme: (theme) => {
    const presets = get().customThemePresets;
    applyThemeState(theme, {}, presets);
    set({ theme, customThemeColors: {} });
  },
  setCustomThemeColor: (key, hex) => {
    const normalized = normalizeHexColor(hex);
    if (!normalized) return;
    const { theme, customThemeColors, customThemePresets } = get();
    const nextOverrides: ThemeColorOverrides = {
      ...customThemeColors,
      [key]: normalized,
    };
    applyThemeState(theme, nextOverrides, customThemePresets);
    set({ customThemeColors: nextOverrides });
  },
  resetCustomThemeColor: (key) => {
    const { theme, customThemeColors, customThemePresets } = get();
    if (!(key in customThemeColors)) return;
    const nextOverrides: ThemeColorOverrides = { ...customThemeColors };
    delete nextOverrides[key];
    applyThemeState(theme, nextOverrides, customThemePresets);
    set({ customThemeColors: nextOverrides });
  },
  resetCustomThemeColors: () => {
    const { theme, customThemePresets } = get();
    applyThemeState(theme, {}, customThemePresets);
    set({ customThemeColors: {} });
  },
  saveCustomThemePreset: (name) => {
    const cleanName = name.trim();
    if (!cleanName) return null;
    const { theme, customThemeColors, customThemePresets } = get();
    const baseTheme = resolveBaseTheme(theme, customThemePresets);
    const colors = resolveEffectivePalette(theme, customThemeColors, customThemePresets);
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const id = `${slug || 'preset'}-${Date.now().toString(36)}`;
    const preset: CustomThemePreset = {
      id,
      name: cleanName,
      baseTheme,
      colors,
      swatches: [colors.bg, colors.surface, colors.accent],
      createdAt: new Date().toISOString(),
    };
    const nextPresets = [...customThemePresets, preset];
    saveCustomThemePresetsToStorage(nextPresets);
    const nextSelection: ThemeSelection = `custom:${id}`;
    applyThemeState(nextSelection, {}, nextPresets);
    set({
      customThemePresets: nextPresets,
      theme: nextSelection,
      customThemeColors: {},
    });
    return preset;
  },
  deleteCustomThemePreset: (id) => {
    const { theme, customThemeColors, customThemePresets } = get();
    const target = customThemePresets.find((p) => p.id === id);
    if (!target) return;
    const nextPresets = customThemePresets.filter((p) => p.id !== id);
    saveCustomThemePresetsToStorage(nextPresets);
    if (theme === `custom:${id}`) {
      const fallback: ThemeSelection = target.baseTheme;
      applyThemeState(fallback, {}, nextPresets);
      set({
        customThemePresets: nextPresets,
        theme: fallback,
        customThemeColors: {},
      });
    } else {
      applyThemeState(theme, customThemeColors, nextPresets);
      set({ customThemePresets: nextPresets });
    }
  },
  updateChannel: getInitialUpdateChannel(),
  setUpdateChannel: (updateChannel) => {
    try {
      window.localStorage.setItem(UPDATE_CHANNEL_KEY, updateChannel);
    } catch {
      // ignore storage errors
    }
    set({ updateChannel });
  },

  chatMessages: [],
  subagentStatuses: {},
  compactionNotice: null,
  isSendingChat: false,
  isCancellingChat: false,
  chatThinkingStage: null,
  chatThinkingStartedAt: null,
  activeTurnId: null,
  pendingChatDraft: null,

  defaultTextEditor: getInitialDefaultTextEditor(),
  openMarkdownInNeovim: getInitialBoolPref(OPEN_MARKDOWN_IN_NEOVIM_KEY, false),
  nvimAvailability: null,
  setDefaultTextEditor: (engine) => {
    try {
      window.localStorage.setItem(DEFAULT_TEXT_EDITOR_KEY, engine);
    } catch {
      // ignore storage errors
    }
    set({ defaultTextEditor: engine });
  },
  setOpenMarkdownInNeovim: (enabled) => {
    try {
      window.localStorage.setItem(OPEN_MARKDOWN_IN_NEOVIM_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ openMarkdownInNeovim: enabled });
  },
  refreshNvimAvailability: async () => {
    try {
      const status = await ipc.checkNvimAvailable();
      set({ nvimAvailability: status });
      return status;
    } catch {
      const fallback: NvimAvailability = {
        available: false,
        editor_name: null,
        bin_path: null,
        version: null,
        fallback_used: false,
      };
      set({ nvimAvailability: fallback });
      return fallback;
    }
  },

  editorVimMode: getInitialBoolPref(VIM_MODE_KEY, false),
  editorRelativeLineNumbers: getInitialBoolPref(REL_LINE_NUMBERS_KEY, false),
  editorVimPointerIndicator: getInitialBoolPref(VIM_POINTER_INDICATOR_KEY, true),
  setEditorVimMode: (enabled) => {
    try {
      window.localStorage.setItem(VIM_MODE_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorVimMode: enabled });
  },
  toggleEditorVimMode: () => {
    const next = !get().editorVimMode;
    get().setEditorVimMode(next);
  },
  setEditorRelativeLineNumbers: (enabled) => {
    try {
      window.localStorage.setItem(REL_LINE_NUMBERS_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorRelativeLineNumbers: enabled });
  },
  setEditorVimPointerIndicator: (enabled) => {
    try {
      window.localStorage.setItem(VIM_POINTER_INDICATOR_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorVimPointerIndicator: enabled });
  },

  nativeRunning: false,
  lastNativeRun: null,
  mcpServers: [],

  pendingPanelRequest: null,

  loadRecentWorkspaces: async () => {
    try {
      const recent = await ipc.listRecentWorkspaces();
      set({ recentWorkspaces: recent });
    } catch (err) {
      console.error('Erro ao carregar workspaces recentes:', err);
    }
  },

  openWorkspace: async (path: string) => {
    clearPendingPiEvents();
    const info = await ipc.openWorkspace(path);
    set({
      workspace: info,
      openTabs: [],
      dirtyFiles: [],
      dirtyFilesSet: new Set<string>(),
      oneShotAttachments: [],
      chatMessages: [],
      subagentStatuses: {},
      compactionNotice: null,
      previewStatus: null,
      previewLightboxOpen: false,
    });

    const [tree, lenses, runs, workflows, kanbanBoard, gitBranches, piSetup, assetTags, mcpServers] =
      await Promise.all([
        ipc.getWorkspaceTree().catch(() => []),
        ipc.listLenses().catch(() => []),
        ipc.listLoopRuns().catch(() => []),
        ipc.listLoopWorkflows().catch(() => []),
        ipc.kanbanGetBoard().catch(() => null),
        ipc.gitListBranches().catch(() => null),
        ipc.piGetSetupStatus().catch(() => null),
        ipc.listAssetTags().catch(() => ({})),
        ipc.listMcpServers().catch(() => []),
      ]);

    const readStackMarkerContents = async (nodes: FileTreeNode[]): Promise<Record<string, string>> => {
      const targetNames = new Set([
        'project.godot',
        'Cargo.toml',
        'main.lua',
        'Makefile',
        'CMakeLists.txt',
      ]);
      const paths: string[] = [];
      const walk = (list: FileTreeNode[], depth: number) => {
        if (depth > 2) return;
        for (const n of list) {
          if (n.is_dir) {
            if (!n.name.startsWith('.') && n.name !== 'node_modules' && n.name !== 'target') {
              walk(n.children ?? [], depth + 1);
            }
          } else if (targetNames.has(n.name)) {
            paths.push(n.rel_path);
          }
        }
      };
      walk(nodes, 0);
      const entries = await Promise.all(
        paths.slice(0, 8).map(async (relPath) => {
          try {
            const file = await ipc.readMarkdownFile(relPath);
            return [relPath, file.content] as const;
          } catch {
            return [relPath, ''] as const;
          }
        })
      );
      return Object.fromEntries(entries);
    };

    let resolvedConfig: ProjectConfig | null = info.project_config ?? null;
    if (!resolvedConfig && !info.is_uninitialized) {
      resolvedConfig = await ipc.detectProjectStack(false).catch(() => null);
      if (!resolvedConfig && tree.length > 0) {
        const markerContents = await readStackMarkerContents(tree);
        resolvedConfig = detectProjectStackFromTree(tree, markerContents);
      }
    }
    const effectiveWorkspace: WorkspaceInfo =
      resolvedConfig && resolvedConfig !== info.project_config
        ? { ...info, project_config: resolvedConfig }
        : info;

    const systemNotes: ChatMessage[] = [];
    if (effectiveWorkspace.is_uninitialized) {
      systemNotes.push({
        id: `sys-init-${Date.now()}`,
        role: 'system',
        text: 'Diretório não inicializado detectado. Skill `init-game-project` pronta para estruturar o projeto (escolha engine: godot, web, love, raylib, bevy ou custom).',
        timestamp: new Date().toISOString(),
      });
    }
    if (effectiveWorkspace.offline_completed_runs.length > 0) {
      systemNotes.push({
        id: `sys-offline-${Date.now()}`,
        role: 'system',
        text: `${effectiveWorkspace.offline_completed_runs.length} loop(s) concluído(s) enquanto o Hub estava fechado: ${effectiveWorkspace.offline_completed_runs
          .map((r) => `${r.title} (${r.status})`)
          .join(', ')}.`,
        timestamp: new Date().toISOString(),
      });
    }

    const nowIso = new Date().toISOString();
    const detectedDetail = effectiveWorkspace.project_config?.detected_from
      ? `detectado via ${effectiveWorkspace.project_config.detected_from}`
      : undefined;
    const initialLogs: ConsoleLogEntry[] = [
      {
        id: `log-ws-${Date.now()}`,
        timestamp: nowIso,
        level: 'success',
        source: 'workspace',
        message: `Workspace "${effectiveWorkspace.name}" carregado`,
        detail: effectiveWorkspace.root_path,
      },
      {
        id: `log-data-${Date.now() + 1}`,
        timestamp: nowIso,
        level: 'info',
        source: 'data',
        message: `Engine ativa: ${effectiveWorkspace.project_config?.engine ?? 'custom'} · branch ${gitBranches?.current_branch ?? 'main'}`,
        detail: detectedDetail,
      },
    ];

    const localReady =
      get().chatBackendMode === 'local' && get().localLlmConfig.model.trim().length > 0;

    set({
      workspace: effectiveWorkspace,
      fileTree: tree,
      lenses,
      loopRuns: runs,
      archivedLoopRunIds: loadArchivedLoopRunIds(effectiveWorkspace.root_path),
      workspaceFilters: loadWorkspaceFilters(effectiveWorkspace.root_path),
      loopWorkflows: workflows,
      kanbanBoard,
      gitBranches,
      assetTags,
      mcpServers,
      lastNativeRun: null,
      nativeRunning: false,
      consoleLogs: initialLogs,
      chatMessages: systemNotes,
      piSetupStatus: piSetup,
      piSetupOpen: !localReady && piSetup?.needs_setup === true,
    });

    void get().syncTchelvisLoops(true);
    void get().refreshNvimAvailability();
  },

  createProject: async (name: string, engine: GameEngineId, customRunCommand?: string) => {
    const info = await ipc.createNewProject(name, engine, customRunCommand);
    await get().loadRecentWorkspaces();
    await get().openWorkspace(info.root_path);
    get().appendConsoleLog(
      'success',
      'workspace',
      `Novo projeto "${info.name}" inicializado (${engine}).`,
      info.project_config?.run_command ?? undefined
    );
  },

  updateProjectRunCommand: (runCommand: string, buildCommand?: string) => {
    set((state) => {
      if (!state.workspace) return state;
      const prevCfg = state.workspace.project_config ?? {
        schema_version: 1,
        engine: 'custom',
        game_dir: '.',
        default_branch: 'main',
      };
      return {
        workspace: {
          ...state.workspace,
          project_config: {
            ...prevCfg,
            run_command: runCommand.trim(),
            build_command: buildCommand !== undefined ? buildCommand.trim() : prevCfg.build_command,
          },
        },
      };
    });
  },

  redetectProjectStack: async (persist = false) => {
    const currentWs = get().workspace;
    if (!currentWs) return null;

    let detected = await ipc.detectProjectStack(persist).catch(() => null);
    if (!detected) {
      const tree = get().fileTree;
      const targetNames = new Set([
        'project.godot',
        'Cargo.toml',
        'main.lua',
        'Makefile',
        'CMakeLists.txt',
      ]);
      const paths: string[] = [];
      const walk = (list: FileTreeNode[], depth: number) => {
        if (depth > 2) return;
        for (const n of list) {
          if (n.is_dir) {
            if (!n.name.startsWith('.') && n.name !== 'node_modules' && n.name !== 'target') {
              walk(n.children ?? [], depth + 1);
            }
          } else if (targetNames.has(n.name)) {
            paths.push(n.rel_path);
          }
        }
      };
      walk(tree, 0);
      const entries = await Promise.all(
        paths.slice(0, 8).map(async (relPath) => {
          try {
            const file = await ipc.readMarkdownFile(relPath);
            return [relPath, file.content] as const;
          } catch {
            return [relPath, ''] as const;
          }
        })
      );
      detected = detectProjectStackFromTree(tree, Object.fromEntries(entries));
    }

    if (detected) {
      set((state) => {
        if (!state.workspace) return state;
        return {
          workspace: {
            ...state.workspace,
            project_config: detected,
          },
        };
      });
      get().appendConsoleLog(
        'success',
        'workspace',
        `Stack detectada: ${detected.engine}${detected.detected_from ? ` (${detected.detected_from})` : ''}`,
        detected.run_command ?? undefined
      );
    } else {
      get().appendConsoleLog(
        'warn',
        'workspace',
        'Nenhuma stack conhecida detectada automaticamente neste diretório.'
      );
    }
    return detected;
  },

  runProjectCommand: async (commandOverride?: string, branchName?: string | null) => {
    const ws = get().workspace;
    const engine = ws?.project_config?.engine ?? 'custom';
    const cmd = (commandOverride ?? ws?.project_config?.run_command ?? '').trim();
    const cleanBranch = branchName?.trim() || null;
    set({ nativeRunning: true });
    get().appendConsoleLog(
      'info',
      'build',
      cleanBranch
        ? `Executando comando na branch ${cleanBranch}: ${cmd || '(vazio)'}`
        : `Executando comando: ${cmd || '(vazio)'}`
    );
    try {
      const res = await ipc.runNativeProjectCommand(cmd, engine, cleanBranch);
      for (const item of res.logs) {
        get().appendConsoleLog(item.level, 'build', item.line);
      }
      get().appendConsoleLog(
        res.ok ? 'success' : 'error',
        'build',
        `Processo finalizado (exit ${res.exit_code}) em ${res.duration_ms}ms`
      );
      set({ lastNativeRun: res, nativeRunning: false });
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const fallback: NativeRunResult = {
        ok: false,
        command: cmd,
        exit_code: 1,
        duration_ms: 0,
        logs: [{ level: 'error', line: msg }],
      };
      get().appendConsoleLog('error', 'build', `Erro ao executar comando: ${msg}`);
      set({ lastNativeRun: fallback, nativeRunning: false });
      return fallback;
    }
  },

  openCommandInTerminal: (command: string) => {
    const clean = command.trim();
    if (!clean) return;
    set((state) => ({
      bottomCollapsed: false,
      bottomTab: 'terminal',
      zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, false),
      pendingTerminalCommand: `${clean}\r`,
    }));
  },

  closeWorkspace: () => {
    clearPendingPiEvents();
    set({
      workspace: null,
      fileTree: [],
      openTabs: [],
      focusedPanel: null,
      selectedExplorerPath: null,
      dirtyFiles: [],
      dirtyFilesSet: new Set<string>(),
      oneShotAttachments: [],
      chatMessages: [],
      activeTurnId: null,
      subagentStatuses: {},
      compactionNotice: null,
      pendingPanelRequest: null,
      isSendingChat: false,
      chatThinkingStage: null,
      chatThinkingStartedAt: null,
      lenses: [],
      loopRuns: [],
      archivedLoopRunIds: [],
      loopWorkflows: [],
      kanbanBoard: null,
      gitBranches: null,
      branchReviewTarget: null,
      assetTags: {},
      mcpServers: [],
      lastNativeRun: null,
      nativeRunning: false,
      consoleLogs: [],
      commandPaletteOpen: false,
      previewStatus: null,
      previewBranch: null,
      previewLightboxOpen: false,
    });
  },

  refreshMcpServers: async () => {
    const mcpServers = await ipc.listMcpServers().catch(() => []);
    set({ mcpServers });
  },

  upsertMcpServer: async (config: McpServerConfig) => {
    const current = get().mcpServers;
    const idx = current.findIndex((s) => s.id === config.id);
    const presetDefaults = config.preset ? MCP_PRESET_TEMPLATES[config.preset] : null;
    const nextItem: McpServerState = {
      ...(idx >= 0 ? current[idx] : {}),
      ...config,
      status: idx >= 0 ? current[idx].status : 'disconnected',
      tools:
        idx >= 0 && current[idx].tools.length > 0
          ? current[idx].tools
          : structuredClone(presetDefaults?.tools ?? []),
      addon_hint: config.preset ? presetDefaults?.addon_hint ?? null : current[idx]?.addon_hint ?? null,
    };
    const nextList =
      idx >= 0
        ? current.map((s, i) => (i === idx ? nextItem : s))
        : [...current, nextItem];
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
    get().appendConsoleLog('info', 'mcp', `Servidor MCP salvo: ${nextItem.name} (${nextItem.id})`);
  },

  removeMcpServer: async (id: string) => {
    const nextList = get().mcpServers.filter((s) => s.id !== id);
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
    get().appendConsoleLog('warn', 'mcp', `Servidor MCP removido: ${id}`);
  },

  toggleMcpServer: async (id: string) => {
    const nextList = get().mcpServers.map((s) =>
      s.id === id
        ? {
            ...s,
            enabled: !s.enabled,
            status: !s.enabled ? s.status : ('disconnected' as const),
          }
        : s
    );
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
  },

  importMcpJson: async (rawJson: string) => {
    const imported = parseMcpConfigJson(rawJson);
    const map = new Map<string, McpServerState>();
    for (const existing of get().mcpServers) {
      map.set(existing.id, existing);
    }
    for (const srv of imported) {
      map.set(srv.id, srv);
    }
    const merged = Array.from(map.values());
    set({ mcpServers: merged });
    await ipc.saveMcpServers(merged);
    get().appendConsoleLog(
      'success',
      'mcp',
      `${imported.length} servidor(es) MCP importado(s) para .hub/mcp.json`
    );
    return imported.length;
  },

  testMcpServer: async (id: string) => {
    const target = get().mcpServers.find((s) => s.id === id);
    if (!target) return null;
    set((state) => ({
      mcpServers: state.mcpServers.map((s) =>
        s.id === id ? { ...s, status: 'connecting', last_error: null } : s
      ),
    }));
    const updated = await ipc.testMcpServer(target);
    const nextList = get().mcpServers.map((s) => (s.id === id ? updated : s));
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList).catch(() => {});
    get().appendConsoleLog(
      updated.status === 'connected' ? 'success' : 'error',
      'mcp',
      updated.status === 'connected'
        ? `MCP "${updated.name}" conectado · ${updated.tools.length} ferramenta(s) descoberta(s)`
        : `Falha ao conectar MCP "${updated.name}"`,
      updated.last_error ?? undefined
    );
    return updated;
  },

  invokeMcpTool: async (serverId: string, toolName: string, argsJson = '{}') => {
    const server = get().mcpServers.find((s) => s.id === serverId);
    if (!server) {
      const errRes: McpToolInvocationResult = {
        ok: false,
        server_id: serverId,
        tool_name: toolName,
        duration_ms: 0,
        output: '',
        error: `Servidor MCP '${serverId}' não encontrado.`,
      };
      get().appendConsoleLog('error', 'mcp', errRes.error!);
      return errRes;
    }
    if (!server.enabled) {
      const errRes: McpToolInvocationResult = {
        ok: false,
        server_id: serverId,
        tool_name: toolName,
        duration_ms: 0,
        output: '',
        error: `Servidor MCP '${server.name}' está desabilitado.`,
      };
      get().appendConsoleLog('warn', 'mcp', errRes.error!);
      return errRes;
    }
    const res = await ipc.invokeMcpTool(server, toolName, argsJson);
    get().appendConsoleLog(
      res.ok ? 'success' : 'error',
      'mcp',
      `mcp:${server.id}.${toolName} (${res.duration_ms}ms)`,
      res.error ?? undefined
    );
    return res;
  },

  refreshFileTree: async () => {
    const tree = await ipc.getWorkspaceTree();
    set({ fileTree: tree });
  },

  createWorkspaceFile: async (relPath: string, content: string) => {
    await ipc.createWorkspaceFile(relPath, content);
    await get().refreshFileTree();
    set({ selectedExplorerPath: relPath });
    get().appendConsoleLog('success', 'workspace', `Arquivo criado: ${relPath}`);
  },

  deleteWorkspaceFile: async (relPath: string) => {
    await ipc.deleteWorkspaceFile(relPath);
    await get().refreshFileTree();
    set((state) => ({
      selectedExplorerPath:
        state.selectedExplorerPath === relPath ? null : state.selectedExplorerPath,
    }));
    get().appendConsoleLog('warn', 'workspace', `Arquivo removido: ${relPath}`);
  },

  refreshLenses: async () => {
    const lenses = await ipc.listLenses();
    set({ lenses });
  },

  refreshLoopRuns: async () => {
    const loopRuns = await ipc.listLoopRuns();
    set({ loopRuns });
  },

  refreshLoopWorkflows: async () => {
    const loopWorkflows = await ipc.listLoopWorkflows();
    set({ loopWorkflows });
  },

  syncTchelvisLoops: async (autoUpdate = true) => {
    set({ syncingTchelvis: true });
    try {
      const res = await ipc.syncTchelvisLoops(autoUpdate);
      set({ tchelvisSyncStatus: res });
      if (res.internal_loop_synced || res.auto_updated) {
        get().refreshLoopWorkflows().catch(() => {});
      }
      return res;
    } catch {
      return null;
    } finally {
      set({ syncingTchelvis: false });
    }
  },

  refreshKanbanBoard: async () => {
    const kanbanBoard = await ipc.kanbanGetBoard();
    set({ kanbanBoard });
  },

  refreshGitBranches: async () => {
    const gitBranches = await ipc.gitListBranches();
    set({ gitBranches });
  },

  switchGitBranch: async (branchName: string) => {
    const res = await ipc.gitSwitchBranch(branchName);
    await Promise.all([
      get().refreshGitBranches().catch(() => {}),
      get().refreshFileTree().catch(() => {}),
      get().refreshKanbanBoard().catch(() => {}),
      get().refreshLoopRuns().catch(() => {}),
      get().refreshLenses().catch(() => {}),
    ]);
    return res;
  },

  createGitBranch: async (branchName: string, fromRef?: string | null) => {
    const res = await ipc.gitCreateBranch(branchName, fromRef);
    await Promise.all([
      get().refreshGitBranches().catch(() => {}),
      get().refreshFileTree().catch(() => {}),
      get().refreshKanbanBoard().catch(() => {}),
      get().refreshLoopRuns().catch(() => {}),
      get().refreshLenses().catch(() => {}),
    ]);
    return res;
  },

  openBranchReview: (branchName: string) => set({ branchReviewTarget: branchName }),

  closeBranchReview: () => set({ branchReviewTarget: null }),

  getBranchDiff: async (branchName: string) => ipc.gitDiffBranch(branchName),

  checkBranchMerge: async (branchName: string) => ipc.gitCheckBranchMerge(branchName),

  mergeBranchIntoMain: async (branchName: string, stashDirty: boolean) => {
    const res = await ipc.gitMergeBranch(branchName, stashDirty);
    if (res.merged) {
      set({ previewStatus: null, previewBranch: null, previewLightboxOpen: false });
      get().appendConsoleLog('success', 'workspace', res.message);
      await Promise.all([
        get().refreshGitBranches().catch(() => {}),
        get().refreshFileTree().catch(() => {}),
        get().refreshKanbanBoard().catch(() => {}),
        get().refreshLoopRuns().catch(() => {}),
        get().refreshLenses().catch(() => {}),
      ]);
    } else {
      get().appendConsoleLog('warn', 'workspace', res.message);
    }
    return res;
  },

  commitGitChanges: async (message: string, stageAll = true) => {
    const res = await ipc.gitCommit(message, stageAll);
    get().appendConsoleLog(
      res.committed ? 'success' : 'info',
      'workspace',
      res.message
    );
    await Promise.all([
      get().refreshGitBranches().catch(() => {}),
      get().refreshFileTree().catch(() => {}),
    ]);
    return res;
  },

  deleteCleanGitBranch: async (branchName: string) => {
    const res = await ipc.gitDeleteBranch(branchName);
    if (res.deleted) {
      if (get().branchReviewTarget === branchName) {
        set({ branchReviewTarget: null });
      }
      get().appendConsoleLog('success', 'workspace', res.message);
      await get().refreshGitBranches().catch(() => {});
    }
    return res;
  },

  setFocusedPanel: (panelId) => set({ focusedPanel: panelId }),

  registerOpenTab: (relPath) =>
    set((state) => ({
      openTabs: state.openTabs.includes(relPath) ? state.openTabs : [...state.openTabs, relPath],
    })),

  unregisterOpenTab: (relPath) =>
    set((state) => {
      const openTabs = state.openTabs.filter((t) => t !== relPath);
      if (!state.dirtyFilesSet.has(relPath)) {
        return { openTabs };
      }
      const nextSet = new Set(state.dirtyFilesSet);
      nextSet.delete(relPath);
      return {
        openTabs,
        dirtyFiles: state.dirtyFiles.filter((f) => f !== relPath),
        dirtyFilesSet: nextSet,
      };
    }),

  markDirty: (relPath, isDirty) =>
    set((state) => {
      const exists = state.dirtyFilesSet.has(relPath);
      if (isDirty && !exists) {
        const nextSet = new Set(state.dirtyFilesSet);
        nextSet.add(relPath);
        return { dirtyFiles: [...state.dirtyFiles, relPath], dirtyFilesSet: nextSet };
      }
      if (!isDirty && exists) {
        const nextSet = new Set(state.dirtyFilesSet);
        nextSet.delete(relPath);
        return {
          dirtyFiles: state.dirtyFiles.filter((f) => f !== relPath),
          dirtyFilesSet: nextSet,
        };
      }
      return state;
    }),

  addOneShotAttachment: (attachment) =>
    set((state) => ({
      oneShotAttachments: [...state.oneShotAttachments, attachment],
    })),

  removeOneShotAttachment: (index) =>
    set((state) => ({
      oneShotAttachments: state.oneShotAttachments.filter((_, idx) => idx !== index),
    })),

  clearOneShotAttachments: () => set({ oneShotAttachments: [] }),

  setCaptureQuotaStatus: (totalBytes, exceeded) =>
    set({ totalCapturesBytes: totalBytes, capturesQuotaExceeded: exceeded }),

  incrementModalCount: () =>
    set((state) => ({ activeModalCount: state.activeModalCount + 1 })),

  decrementModalCount: () =>
    set((state) => ({ activeModalCount: Math.max(0, state.activeModalCount - 1) })),

  setActiveLeftSection: (section) => {
    saveLayoutPrefs({ activeLeftSection: section, leftCollapsed: false });
    set({ activeLeftSection: section, leftCollapsed: false, zenMode: false });
  },

  setExplorerViewMode: (explorerViewMode) => {
    saveLayoutPrefs({ explorerViewMode });
    set({ explorerViewMode });
  },

  setShowHiddenDirs: (showHiddenDirs) => {
    saveLayoutPrefs({ showHiddenDirs });
    set({ showHiddenDirs });
  },

  updateWorkspaceFilters: (patch) =>
    set((state) => {
      const next = saveWorkspaceFilters(state.workspace?.root_path, patch);
      return { workspaceFilters: next };
    }),

  setSelectedExplorerPath: (selectedExplorerPath) => set({ selectedExplorerPath }),

  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),

  setBottomTab: (bottomTab) => {
    saveLayoutPrefs({ bottomTab });
    set({ bottomTab });
  },

  openBottomTab: (bottomTab) =>
    set((state) => {
      saveLayoutPrefs({ bottomTab, bottomCollapsed: false });
      return {
        bottomTab,
        bottomCollapsed: false,
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, false),
      };
    }),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  toggleLeft: () =>
    set((state) => {
      const leftCollapsed = !state.leftCollapsed;
      saveLayoutPrefs({ leftCollapsed });
      return {
        leftCollapsed,
        zenMode: computeZenMode(leftCollapsed, state.rightCollapsed, state.bottomCollapsed),
      };
    }),

  toggleRight: () =>
    set((state) => {
      const rightCollapsed = !state.rightCollapsed;
      saveLayoutPrefs({ rightCollapsed });
      return {
        rightCollapsed,
        zenMode: computeZenMode(state.leftCollapsed, rightCollapsed, state.bottomCollapsed),
        piSetupOpen:
          !rightCollapsed && state.piSetupStatus?.needs_setup ? true : state.piSetupOpen,
      };
    }),

  toggleBottom: () =>
    set((state) => {
      const bottomCollapsed = !state.bottomCollapsed;
      saveLayoutPrefs({ bottomCollapsed });
      return {
        bottomCollapsed,
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, bottomCollapsed),
      };
    }),

  toggleZenMode: () =>
    set((state) => {
      const nextZen = !state.zenMode;
      saveLayoutPrefs({
        leftCollapsed: nextZen,
        rightCollapsed: nextZen,
        bottomCollapsed: nextZen,
      });
      return {
        zenMode: nextZen,
        leftCollapsed: nextZen,
        rightCollapsed: nextZen,
        bottomCollapsed: nextZen,
      };
    }),

  pushToast: ({ kind = 'info', title, detail, actionLabel, onAction, durationMs }) => {
    const id = `toast-${Date.now()}-${++toastSeq}`;
    const effectiveDuration =
      durationMs ?? (kind === 'error' ? 5000 : kind === 'warn' ? 4500 : 3600);
    set((state) => {
      // Deduplicate identical active toast titles in rapid succession
      const filtered = state.toasts.filter(
        (existing) => !(existing.title === title && existing.kind === kind)
      );
      const next: ToastItem[] = [
        ...filtered,
        {
          id,
          kind,
          title,
          detail,
          actionLabel,
          onAction,
          durationMs: effectiveDuration,
        },
      ].slice(-4);
      return { toasts: next };
    });
    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((item) => item.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),

  loadAssetTags: async () => {
    const assetTags = await ipc.listAssetTags().catch(() => ({}));
    set({ assetTags });
  },

  updateAssetTags: async (relPath: string, tags: string[], notes?: string) => {
    const cleaned = Array.from(
      new Set(
        tags
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    const current = get().assetTags;
    const prev = current[relPath] ?? { tags: [] };
    const nextMap: Record<string, AssetTagMetadata> = {
      ...current,
      [relPath]: {
        ...prev,
        tags: cleaned,
        notes: notes !== undefined ? notes : prev.notes,
      },
    };
    set({ assetTags: nextMap });
    await ipc.saveAssetTags(nextMap).catch(() => {});
  },

  appendConsoleLog: (level, source, message, detail) =>
    set((state) => {
      const entry: ConsoleLogEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        level,
        source,
        message,
        detail,
      };
      const nextLogs = [...state.consoleLogs, entry];
      return { consoleLogs: nextLogs.length > 200 ? nextLogs.slice(-200) : nextLogs };
    }),

  clearConsoleLogs: () => set({ consoleLogs: [] }),

  bumpDataVersion: () => set((state) => ({ dataVersion: state.dataVersion + 1 })),

  requestOpenPanel: (panelType, title, params) =>
    set({
      pendingPanelRequest: {
        requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        panelType,
        title,
        params,
      },
    }),

  clearPendingPanelRequest: () => set({ pendingPanelRequest: null }),

  openChatWithDraft: (options) =>
    set((state) => {
      const nextAttachments =
        options?.attachments && options.attachments.length > 0
          ? [...state.oneShotAttachments, ...options.attachments]
          : state.oneShotAttachments;
      if (state.rightCollapsed) {
        saveLayoutPrefs({ rightCollapsed: false });
      }
      return {
        rightCollapsed: false,
        zenMode: computeZenMode(state.leftCollapsed, false, state.bottomCollapsed),
        oneShotAttachments: nextAttachments,
        pendingChatDraft: {
          text: options?.draft,
          mode: options?.mode ?? 'append',
          attachments: options?.attachments,
          focus: options?.focus ?? true,
          nonce: Date.now() + Math.random(),
        },
      };
    }),

  clearPendingChatDraft: () => set({ pendingChatDraft: null }),

  sendChatMessage: async (userMessage: string) => {
    const trimmed = userMessage.trim();
    if (!trimmed && get().oneShotAttachments.length === 0) return;

    const sendSeq = ++activeChatSendSeq;

    // Atomically consume one_shot_attachments before async IPC call
    const state = get();
    const attachmentsToSend = [...state.oneShotAttachments];

    // Collect workspace file paths to resolve @file mentions typed or selected
    const allProjectPaths = new Set<string>();
    const collectPaths = (nodes: FileTreeNode[]) => {
      for (const n of nodes) {
        if (n.is_dir) {
          if (n.children) collectPaths(n.children);
        } else {
          allProjectPaths.add(n.rel_path);
        }
      }
    };
    collectPaths(state.fileTree);

    const referencedSet = new Set<string>();
    for (const att of attachmentsToSend) {
      if (att.type === 'project_file' && att.image_path) {
        referencedSet.add(att.image_path);
      }
    }

    const mentionRegex = /(?:^|\s)@([^\s@,;!?()[\]{}"']+)/g;
    let match: RegExpExecArray | null;
    while ((match = mentionRegex.exec(trimmed)) !== null) {
      const candidate = match[1].replace(/[.:]+$/, '');
      if (!candidate) continue;
      if (allProjectPaths.has(candidate)) {
        if (!referencedSet.has(candidate)) {
          referencedSet.add(candidate);
          attachmentsToSend.push({
            type: 'project_file',
            image_path: candidate,
            user_note: candidate.split('/').pop() ?? candidate,
          });
        }
      }
    }

    const referencedFiles = Array.from(referencedSet);

    const latestRun = state.loopRuns[0]
      ? {
          run_id: state.loopRuns[0].run_id,
          status: state.loopRuns[0].status,
          title: state.loopRuns[0].title,
        }
      : null;

    const manualCtx: StudioManualContext = {
      workspaceName: state.workspace?.name ?? null,
      engine: state.workspace?.project_config?.engine ?? 'web',
      currentBranch: state.gitBranches?.current_branch ?? null,
      availableWorkflows: state.loopWorkflows.map((w) => w.name),
      kanbanColumns: state.kanbanBoard?.columns ?? [],
      latestLoop: latestRun,
      openTabs: [...state.openTabs],
    };
    const priorSessionMessages = state.chatMessages.map((m) => ({
      role: m.role,
      text: m.text,
    }));
    const existingJsonPaths = Array.from(allProjectPaths).filter((p) =>
      p.toLowerCase().endsWith('.json')
    );

    const sessionHistoryDigest =
      (referencesConversationHistory(trimmed) || hasExplicitBalanceJsonIntent(trimmed)) &&
      priorSessionMessages.length > 0
        ? [
            '',
            '[Current Chat Session History — for consolidating agreed values if explicitly requested]:',
            ...priorSessionMessages
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .slice(-16)
              .map((m) => `${m.role}: ${m.text.slice(0, 600)}`),
          ].join('\n')
        : '';

    const studioManualPrompt = `${buildStudioManualSystemPrompt(manualCtx)}${sessionHistoryDigest}`;

    const envelope: AmbientEnvelope = {
      user_message: trimmed,
      active_context: {
        focused_panel: state.focusedPanel,
        open_tabs: [...state.openTabs],
        dirty_files: [...state.dirtyFiles],
        referenced_files: referencedFiles,
        latest_loop: latestRun,
        current_branch: state.gitBranches?.current_branch ?? null,
        available_workflows: state.loopWorkflows.map((w) => w.name),
        kanban_columns: state.kanbanBoard?.columns ?? [],
        studio_manual_hint: studioManualPrompt,
      },
      one_shot_attachments: attachmentsToSend,
    };

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
      attachments: attachmentsToSend,
    };

    set((s) => ({
      oneShotAttachments: [],
      isSendingChat: true,
      chatThinkingStage: translate(s.locale, 'chat.thinking'),
      chatThinkingStartedAt: Date.now(),
      chatMessages: [...s.chatMessages, userMsg],
    }));

    if (trimmed === '/help' || trimmed.startsWith('/help ')) {
      const helpMarkdown = renderChatHelpMarkdown(get().locale, manualCtx);
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        chatMessages: [
          ...s.chatMessages,
          {
            id: `help-${Date.now()}`,
            role: 'assistant',
            text: helpMarkdown,
            timestamp: new Date().toISOString(),
            mode: 'manual',
          },
        ],
      }));
      return;
    }

    const mcpCmd = parseMcpSlashCommand(trimmed);
    if (mcpCmd) {
      const turnId = `mcp-turn-${Date.now()}`;
      const toolId = `mcp-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: `mcp:${mcpCmd.serverId}.${mcpCmd.toolName}`,
        arguments_json: mcpCmd.argsJson,
        status: 'running',
      };
      set((s) => ({
        chatThinkingStage: translate(s.locale, 'chat.queryingMcp', {
          server: mcpCmd.serverId,
          tool: mcpCmd.toolName,
        }),
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.runningMcpTool', {
              server: mcpCmd.serverId,
              tool: mcpCmd.toolName,
            }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));
      const res = await get().invokeMcpTool(mcpCmd.serverId, mcpCmd.toolName, mcpCmd.argsJson);
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        chatMessages: s.chatMessages.map((m) =>
          m.id === turnId
            ? {
                ...m,
                text: res.ok
                  ? `${translate(s.locale, 'chat.mcpResult', {
                      server: res.server_id,
                      tool: res.tool_name,
                      ms: res.duration_ms,
                    })}\n\n\`\`\`json\n${res.output}\n\`\`\``
                  : translate(s.locale, 'chat.mcpError', {
                      server: res.server_id,
                      tool: res.tool_name,
                      error: res.error ?? 'unknown error',
                    }),
                tool_calls: [
                  {
                    ...runningTool,
                    status: res.ok ? 'completed' : 'error',
                    result_json: res.ok ? res.output : (res.error ?? 'error'),
                  },
                ],
              }
            : m
        ),
      }));
      return;
    }

    const flowCmd = parseFlowSlashCommand(trimmed);
    if (flowCmd) {
      const turnId = `flow-turn-${Date.now()}`;
      const toolId = `flow-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'generate_flow_reference',
        arguments_json: JSON.stringify(flowCmd, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.flowGenerating', { path: flowCmd.save_path }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const res = await ipc.dispatchFlowGeneration(flowCmd);
        await get().refreshFileTree().catch(() => {});
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `${translate(s.locale, 'chat.flowSaved', {
                    path: res.saved_path,
                    bytes: res.byte_size,
                    backend: res.backend_used,
                  })}\n\nEmbeds:\n- \`${res.markdown_embed}\`\n- \`${res.obsidian_embed}\``,
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(res, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.flowFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    const activeKanbanColIds = new Set((get().kanbanBoard?.columns ?? []).map((c) => c.id));
    const kanbanCmd = parseKanbanSlashCommand(trimmed, activeKanbanColIds);
    if (kanbanCmd) {
      const turnId = `kanban-turn-${Date.now()}`;
      const toolId = `kanban-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'create_kanban_card',
        arguments_json: JSON.stringify(kanbanCmd, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.kanbanCreating', { column: kanbanCmd.column_id }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const card = await ipc.kanbanCreateCard({
          title: kanbanCmd.title,
          description: kanbanCmd.description,
          column_id: kanbanCmd.column_id,
          priority: 'medium',
          labels: [],
          linked_files: [],
        });
        await get().refreshKanbanBoard().catch(() => {});
        get().requestOpenPanel('kanban', 'Kanban', {});
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.kanbanCreated', {
                    title: card.title,
                    column: card.column_id,
                  }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(card, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.kanbanFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    const loopCmd = parseLoopSlashCommand(trimmed);
    if (loopCmd) {
      const turnId = `loop-turn-${Date.now()}`;
      const toolId = `loop-tool-${Date.now()}`;
      const piSetup = get().piSetupStatus;
      const activePiSpec =
        piSetup?.provider_ready && piSetup.active_provider && piSetup.active_model
          ? `pi:${piSetup.active_provider}/${piSetup.active_model}`
          : null;

      const inspected = await ipc.inspectLoopWorkflow(loopCmd.workflow).catch(() => null);
      const stages = inspected?.workflow.stages ?? [];
      let useOverrides: string[] = [];
      if (stages.length > 0) {
        useOverrides = stages
          .filter((stage) => stage.role !== 'command' && !stage.default_model)
          .map((stage) => {
            const isGate =
              Boolean(stage.verdict_gate) ||
              stage.role === 'reviewer' ||
              stage.role === 'critic';
            const fallbackModel =
              activePiSpec ??
              (isGate
                ? 'pi:opencode-go/hy4-flash-free'
                : 'pi:opencode-go/deepseek-v4.1-flash');
            return `${stage.id}=${fallbackModel}`;
          });
      } else if (
        loopCmd.workflow === 'worker-reviewer' ||
        loopCmd.workflow === 'fast-worker-reviewer'
      ) {
        useOverrides = [
          `implement=${activePiSpec ?? 'pi:opencode-go/deepseek-v4.1-flash'}`,
          `review=${activePiSpec ?? 'pi:opencode-go/hy4-flash-free'}`,
        ];
      }

      const dispatchArgs = {
        workflow: loopCmd.workflow,
        title: loopCmd.title,
        spec_markdown: loopCmd.prompt,
        options: {
          from_head: true,
          max_cycles: 3,
          use_overrides: useOverrides,
          ...(loopCmd.commitOnPass ? { commit_on_pass: true } : {}),
        },
      };
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'dispatch_tchelvis_loop',
        arguments_json: JSON.stringify(dispatchArgs, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.loopStarting', { workflow: dispatchArgs.workflow }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const run = await ipc.dispatchLoop(
          dispatchArgs.workflow,
          dispatchArgs.title,
          dispatchArgs.spec_markdown,
          dispatchArgs.options
        );
        await get().refreshLoopRuns().catch(() => {});
        get().requestOpenPanel('loops', 'Loops', { runId: run.run_id });
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.loopStarted', {
                    runId: run.run_id,
                    workflow: run.workflow,
                    status: run.status,
                    branch: run.branch ? ` · branch: \`${run.branch}\`` : '',
                  }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(run, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.loopFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    // Direct /git, /commit, /branch, /merge slash commands (zero-token, instant execution)
    const gitCmd = parseGitSlashCommand(trimmed);
    if (gitCmd) {
      const turnId = `git-${Date.now()}`;
      const callId = `git-call-${Date.now()}`;
      const toolName = `git_${gitCmd.kind}`;
      const runningTool: PiToolCall = {
        id: callId,
        name: toolName,
        arguments_json: JSON.stringify(gitCmd, null, 2),
        status: 'running',
      };

      set((s) => ({
        isSendingChat: true,
        chatThinkingStage: translate(s.locale, 'chat.writingResponse'),
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.gitRunning', { tool: toolName }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      const finishGitTurn = (text: string, status: 'completed' | 'error', resultPayload: unknown) => {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text,
                  tool_calls: [
                    {
                      ...runningTool,
                      status,
                      result_json:
                        typeof resultPayload === 'string'
                          ? resultPayload
                          : JSON.stringify(resultPayload, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      };

      try {
        if (gitCmd.kind === 'status') {
          await get().refreshGitBranches();
          const info = get().gitBranches;
          const cur = info?.current_branch ?? '(desconhecida)';
          const dirty = info?.dirty_files_count ?? 0;
          const localList = (info?.branches ?? [])
            .filter((b) => !b.is_remote)
            .map((b) => `${b.is_current ? '* ' : ''}\`${b.name}\``)
            .join(', ');
          finishGitTurn(
            [
              `**Git Status** — branch atual: \`${cur}\` · pendentes: **${dirty}**`,
              localList ? `Branches locais: ${localList}` : '',
              '',
              'Comandos: `/commit <mensagem>`, `/branch <nome> [base]`, `/git switch <nome>`, `/merge [branch] [--stash]`, `/git diff [branch]`, `/git delete <branch>`.',
            ]
              .filter(Boolean)
              .join('\n'),
            'completed',
            info
          );
        } else if (gitCmd.kind === 'commit') {
          if (!gitCmd.message) {
            finishGitTurn(
              'Informe uma mensagem de commit. Exemplo: `/commit feat: ajusta dash`',
              'error',
              'Commit message is required'
            );
            return;
          }
          const res = await get().commitGitChanges(gitCmd.message, true);
          finishGitTurn(
            res.committed
              ? `Commit criado na branch \`${res.branch}\`${res.commit_short ? ` (\`${res.commit_short}\`)` : ''}: ${res.message}`
              : res.message,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'create_branch') {
          const res = await get().createGitBranch(gitCmd.branch, gitCmd.fromRef ?? null);
          finishGitTurn(
            `Branch \`${res.current_branch}\` criada e ativada (${res.message}).`,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'switch_branch') {
          const res = await get().switchGitBranch(gitCmd.branch);
          finishGitTurn(
            `Alternado para a branch \`${res.current_branch}\` (${res.message}).`,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'diff') {
          const target = gitCmd.branch || get().gitBranches?.current_branch || '';
          if (!target) {
            finishGitTurn('Nenhuma branch identificada para inspecionar.', 'error', 'No target branch');
            return;
          }
          const diff = await get().getBranchDiff(target);
          get().openBranchReview(target);
          finishGitTurn(
            `Diff da branch \`${diff.branch}\` → \`${diff.base_branch}\`: **${diff.ahead_count}** commit(s) à frente, **${diff.files.length}** arquivo(s) alterado(s), **${diff.uncommitted_count}** pendente(s). Painel de revisão aberto.`,
            'completed',
            {
              branch: diff.branch,
              base_branch: diff.base_branch,
              ahead_count: diff.ahead_count,
              behind_count: diff.behind_count,
              uncommitted_count: diff.uncommitted_count,
              files: diff.files,
            }
          );
        } else if (gitCmd.kind === 'merge') {
          await get().refreshGitBranches().catch(() => {});
          const target = gitCmd.branch || get().gitBranches?.current_branch || '';
          if (!target || target === 'main' || target === 'master') {
            finishGitTurn(
              'Informe a branch que deseja mergear na `main` (ou troque para ela antes). Exemplo: `/merge dash-mission`',
              'error',
              'Cannot merge main/master into itself'
            );
            return;
          }
          const check = await get().checkBranchMerge(target);
          if (!check.can_merge_cleanly && !gitCmd.stashDirty) {
            const files = (
              check.colliding_files.length > 0 ? check.colliding_files : check.dirty_files
            ).map((f) => `\`${f}\``);
            finishGitTurn(
              [
                `Existem alterações locais não commitadas que bloqueiam o merge de \`${target}\` na \`main\`: ${files.join(', ')}.`,
                `Você pode:`,
                `1. Commitar antes: \`/commit wip: salva alterações\``,
                `2. Ou fazer auto-stash e mergear: \`/merge ${target} --stash\``,
              ].join('\n'),
              'error',
              check
            );
            return;
          }
          const res = await get().mergeBranchIntoMain(target, gitCmd.stashDirty);
          finishGitTurn(
            res.merged
              ? `Merge concluído: ${res.message}`
              : `Não foi possível concluir o merge: ${res.message}`,
            res.merged ? 'completed' : 'error',
            res
          );
        } else if (gitCmd.kind === 'delete_branch') {
          const res = await get().deleteCleanGitBranch(gitCmd.branch);
          finishGitTurn(
            `Branch limpa \`${res.branch}\` removida (${res.message}).`,
            'completed',
            res
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        finishGitTurn(`Erro no comando Git: ${msg}`, 'error', msg);
      }
      return;
    }

    const applyGameDataUpsert = async (args: {
      path?: string;
      mode?: 'create' | 'replace' | 'merge' | 'append';
      data: JsonValue;
      open_editor?: boolean;
    }): Promise<{ path: string; mode: string; data: JsonValue }> => {
      const targetPath = slugifyJsonFilePath(args.path || 'data/custom-balance.json');
      const mode = args.mode || 'create';
      let existingData: JsonValue | null = null;
      if (mode === 'merge' || mode === 'append') {
        try {
          const existingFile = await ipc.readMarkdownFile(targetPath);
          existingData = JSON.parse(existingFile.content) as JsonValue;
        } catch {
          existingData = null;
        }
      }
      const finalData = mergeGameDataPayload(existingData, args.data, mode);
      const serialized = JSON.stringify(finalData, null, 2);
      await ipc.writeMarkdownFile(targetPath, serialized);
      await get().refreshFileTree().catch(() => {});
      get().bumpDataVersion();
      if (args.open_editor !== false) {
        const fileName = targetPath.split('/').pop() ?? targetPath;
        get().requestOpenPanel('gamedata', fileName, { relPath: targetPath });
      }
      return { path: targetPath, mode, data: finalData };
    };

    // Explicit `/balance` or `/gamedata` slash command shortcut
    if (/^\/(?:balance|gamedata|entityjson)\b/i.test(trimmed)) {
      const plan = buildBalanceUpsertPlanFromChat(
        trimmed,
        priorSessionMessages,
        referencedFiles,
        existingJsonPaths
      );
      const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (!plan) {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-empty-${Date.now()}`,
              role: 'assistant',
              text:
                s.locale === 'pt-BR'
                  ? 'Não encontrei atributos numéricos/chave-valor para converter. Exemplo: `/balance hp 5, mana 10, vel 7` ou peça após discutir os valores na conversa.'
                  : 'No key/value attributes found to convert. Example: `/balance hp 5, mana 10, vel 7` or ask after discussing values in this session.',
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return;
      }
      try {
        const saved = await applyGameDataUpsert({
          path: plan.path,
          mode: plan.mode,
          data: plan.data,
          open_editor: true,
        });
        const toolCall: PiToolCall = {
          id: callId,
          name: 'gamedata_upsert',
          arguments_json: JSON.stringify(
            { path: plan.path, mode: plan.mode, used_session_history: plan.usedSessionHistory },
            null,
            2
          ),
          result_json: JSON.stringify(saved, null, 2),
          status: 'completed',
        };
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-ok-${Date.now()}`,
              role: 'assistant',
              text:
                s.locale === 'pt-BR'
                  ? `Arquivo \`${saved.path}\` salvo${plan.usedSessionHistory ? ' (consolidado do histórico da conversa)' : ''} e aberto no **Entity & Balance Editor**.`
                  : `Saved \`${saved.path}\`${plan.usedSessionHistory ? ' (consolidated from session history)' : ''} and opened it in **Entity & Balance Editor**.`,
              timestamp: new Date().toISOString(),
              tool_calls: [toolCall],
            },
          ],
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-err-${Date.now()}`,
              role: 'system',
              text: `Erro ao salvar JSON de balanceamento: ${msg}`,
              timestamp: new Date().toISOString(),
            },
          ],
        }));
      }
      return;
    }

    const executeHubActionsFromReply = async (replyText: string): Promise<PiToolCall[]> => {
      const hubActions = parseHubActionBlocks(replyText || '');
      const extraToolCalls: PiToolCall[] = [];
      let changedKanban = false;

      for (const act of hubActions) {
        const actionType = typeof act.action === 'string' ? act.action : '';
        if (actionType === 'kanban_create_card' || actionType === 'kanban_create_cards') {
          const rawCards =
            actionType === 'kanban_create_cards' && Array.isArray(act.cards)
              ? (act.cards as Array<Record<string, unknown>>)
              : [
                  (act.card && typeof act.card === 'object'
                    ? act.card
                    : act) as Record<string, unknown>,
                ];
          const ticketRefsFromPrompt = referencedFiles.filter((f) => isTicketFilePath(f));
          for (const rawCard of rawCards) {
            const cardTitle = typeof rawCard.title === 'string' ? rawCard.title.trim() : '';
            if (!cardTitle) continue;
            const explicitLinked = Array.isArray(rawCard.linked_files)
              ? rawCard.linked_files.filter((f): f is string => typeof f === 'string' && Boolean(f.trim()))
              : [];
            const mergedLinked = Array.from(
              new Set(
                explicitLinked.length > 0
                  ? [...explicitLinked, ...ticketRefsFromPrompt]
                  : ticketRefsFromPrompt.length > 0
                    ? ticketRefsFromPrompt
                    : referencedFiles
              )
            );
            const rawDesc = typeof rawCard.description === 'string' ? rawCard.description : '';
            const finalDesc =
              mergedLinked.length > 0
                ? ensureDescriptionEndsWithLinkedRefs(rawDesc, mergedLinked)
                : rawDesc;
            const reqPayload = {
              title: cardTitle,
              description: finalDesc,
              column_id: typeof rawCard.column_id === 'string' ? rawCard.column_id : 'todo',
              priority: typeof rawCard.priority === 'string' ? rawCard.priority : 'medium',
              labels: Array.isArray(rawCard.labels)
                ? rawCard.labels.filter((l): l is string => typeof l === 'string')
                : [],
              linked_files: mergedLinked,
            };
            const callId = `hub-kanban-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const created = await ipc.kanbanCreateCard(reqPayload);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(reqPayload, null, 2),
                result_json: JSON.stringify(created, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(reqPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'gamedata_upsert') {
          const targetPath = typeof act.path === 'string' && act.path.trim()
            ? act.path.trim()
            : 'data/custom-balance.json';
          const rawMode = typeof act.mode === 'string' ? act.mode.trim().toLowerCase() : 'create';
          const mode: 'create' | 'replace' | 'merge' | 'append' =
            rawMode === 'replace' || rawMode === 'merge' || rawMode === 'append'
              ? rawMode
              : 'create';
          const openEditor = typeof act.open_editor === 'boolean' ? act.open_editor : true;
          const payloadData = act.data as JsonValue | undefined;
          if (payloadData !== undefined && payloadData !== null && typeof payloadData === 'object') {
            const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const saved = await applyGameDataUpsert({
                path: targetPath,
                mode,
                data: payloadData,
                open_editor: openEditor,
              });
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: saved.path, mode: saved.mode }, null, 2),
                result_json: JSON.stringify(saved.data, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: targetPath, mode }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'kanban_create_column') {
          const colTitle = typeof act.title === 'string' ? act.title.trim() : '';
          if (colTitle) {
            const callId = `hub-kcol-add-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const board = await ipc.kanbanCreateColumn(colTitle);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'kanban_create_column',
                arguments_json: JSON.stringify({ title: colTitle }, null, 2),
                result_json: JSON.stringify({ columns: board.columns }, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'kanban_create_column',
                arguments_json: JSON.stringify({ title: colTitle }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'kanban_delete_column') {
          const colId = typeof act.column_id === 'string' ? act.column_id.trim() : '';
          if (colId) {
            const callId = `hub-kcol-del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const board = await ipc.kanbanDeleteColumn(colId);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'kanban_delete_column',
                arguments_json: JSON.stringify({ column_id: colId }, null, 2),
                result_json: JSON.stringify({ columns: board.columns }, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'kanban_delete_column',
                arguments_json: JSON.stringify({ column_id: colId }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'dispatch_loop') {
          const wf =
            typeof act.workflow === 'string' && act.workflow.trim()
              ? act.workflow.trim()
              : 'worker-reviewer';
          const spec =
            typeof act.spec_markdown === 'string' && act.spec_markdown.trim()
              ? act.spec_markdown.trim()
              : typeof act.prompt === 'string'
                ? act.prompt.trim()
                : '';
          const loopTitle =
            typeof act.title === 'string' && act.title.trim()
              ? act.title.trim()
              : spec.split('\n')[0]?.slice(0, 60) || wf;
          const maxCycles = typeof act.max_cycles === 'number' ? act.max_cycles : 3;
          const fromRef =
            typeof act.from_ref === 'string' && act.from_ref.trim()
              ? act.from_ref.trim()
              : null;
          const fromHead = fromRef
            ? false
            : typeof act.from_head === 'boolean'
              ? act.from_head
              : true;
          const commitOnPass =
            typeof act.commit_on_pass === 'boolean' ? act.commit_on_pass : false;
          const callId = `hub-loop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const argsPayload = {
            workflow: wf,
            title: loopTitle,
            spec_markdown: spec,
            max_cycles: maxCycles,
            from_head: fromHead,
            from_ref: fromRef,
            ...(commitOnPass ? { commit_on_pass: true } : {}),
          };
          if (spec) {
            try {
              const run = await ipc.dispatchLoop(wf, loopTitle, spec, {
                max_cycles: maxCycles,
                from_head: fromHead,
                from_ref: fromRef,
                ...(commitOnPass ? { commit_on_pass: true } : {}),
              });
              await get().refreshLoopRuns().catch(() => {});
              get().requestOpenPanel('loops', 'Loops', { runId: run.run_id });
              extraToolCalls.push({
                id: callId,
                name: 'dispatch_tchelvis_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: JSON.stringify(run, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'dispatch_tchelvis_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'inspect_loop') {
          const runId =
            typeof act.run_id === 'string' && act.run_id.trim()
              ? act.run_id.trim()
              : get().loopRuns[0]?.run_id ?? '';
          if (runId) {
            const callId = `hub-loop-inspect-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const inspected = await ipc.inspectLoop(runId);
              get().requestOpenPanel('loops', 'Loops', { runId });
              extraToolCalls.push({
                id: callId,
                name: 'inspect_loop',
                arguments_json: JSON.stringify({ run_id: runId }, null, 2),
                result_json: JSON.stringify(inspected, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'inspect_loop',
                arguments_json: JSON.stringify({ run_id: runId }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'resume_loop') {
          const runId =
            typeof act.run_id === 'string' && act.run_id.trim()
              ? act.run_id.trim()
              : get().loopRuns[0]?.run_id ?? '';
          if (runId) {
            const note =
              typeof act.note === 'string'
                ? act.note.trim()
                : typeof act.extra_instruction === 'string'
                  ? act.extra_instruction.trim()
                  : '';
            const extraCycles =
              typeof act.extra_cycles === 'number' ? act.extra_cycles : 2;
            const maxCycles =
              typeof act.max_cycles === 'number' ? act.max_cycles : null;
            const fromStage =
              typeof act.from_stage === 'string' && act.from_stage.trim()
                ? act.from_stage.trim()
                : null;
            const useOverrides = Array.isArray(act.use_overrides)
              ? act.use_overrides.filter((u): u is string => typeof u === 'string')
              : [];
            const callId = `hub-loop-resume-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const argsPayload = {
              run_id: runId,
              extra_cycles: extraCycles,
              max_cycles: maxCycles,
              from_stage: fromStage,
              use_overrides: useOverrides,
              note,
            };
            try {
              const resumed = await ipc.resumeLoop(
                runId,
                note || undefined,
                undefined,
                {
                  extra_cycles: maxCycles ? null : extraCycles,
                  max_cycles: maxCycles,
                  from_stage: fromStage,
                  use_overrides: useOverrides,
                  note: note || null,
                }
              );
              await get().refreshLoopRuns().catch(() => {});
              get().requestOpenPanel('loops', 'Loops', { runId: resumed.run_id });
              extraToolCalls.push({
                id: callId,
                name: 'resume_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: JSON.stringify(resumed, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'resume_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'open_panel') {
          const allowedPanels = new Set<PanelOpenRequest['panelType']>([
            'kanban',
            'loops',
            'gamedata',
            'preview',
            'assets',
            'mcp',
            'browser',
            'terminal',
            'markdown',
            'code',
          ]);
          const panelRaw = typeof act.panel === 'string' ? act.panel.trim() : '';
          if (allowedPanels.has(panelRaw as PanelOpenRequest['panelType'])) {
            const panelType = panelRaw as PanelOpenRequest['panelType'];
            const title =
              typeof act.title === 'string' && act.title.trim()
                ? act.title.trim()
                : panelType.charAt(0).toUpperCase() + panelType.slice(1);
            const panelRelPath =
              typeof act.relPath === 'string' && act.relPath.trim()
                ? act.relPath.trim()
                : typeof act.path === 'string' && act.path.trim()
                  ? act.path.trim()
                  : undefined;
            const panelParams = panelRelPath ? { relPath: panelRelPath } : {};
            get().requestOpenPanel(panelType, title, panelParams);
            extraToolCalls.push({
              id: `hub-panel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: 'open_panel',
              arguments_json: JSON.stringify({ panel: panelType, title, ...panelParams }, null, 2),
              result_json: JSON.stringify({ opened: panelType, ...panelParams }),
              status: 'completed',
            });
          }
        } else if (actionType === 'git_commit') {
          const message =
            typeof act.message === 'string' && act.message.trim()
              ? act.message.trim()
              : 'chore: save workspace changes';
          const stageAll = typeof act.stage_all === 'boolean' ? act.stage_all : true;
          const callId = `hub-git-commit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          try {
            const res = await get().commitGitChanges(message, stageAll);
            extraToolCalls.push({
              id: callId,
              name: 'git_commit',
              arguments_json: JSON.stringify({ message, stage_all: stageAll }, null, 2),
              result_json: JSON.stringify(res, null, 2),
              status: 'completed',
            });
          } catch (err) {
            extraToolCalls.push({
              id: callId,
              name: 'git_commit',
              arguments_json: JSON.stringify({ message, stage_all: stageAll }, null, 2),
              result_json: err instanceof Error ? err.message : String(err),
              status: 'error',
            });
          }
        } else if (actionType === 'git_create_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          const fromRef =
            typeof act.from_ref === 'string' && act.from_ref.trim() ? act.from_ref.trim() : null;
          if (branch) {
            const callId = `hub-git-branch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().createGitBranch(branch, fromRef);
              extraToolCalls.push({
                id: callId,
                name: 'git_create_branch',
                arguments_json: JSON.stringify({ branch, from_ref: fromRef }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_create_branch',
                arguments_json: JSON.stringify({ branch, from_ref: fromRef }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_switch_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          if (branch) {
            const callId = `hub-git-switch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().switchGitBranch(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_switch_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_switch_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_merge_branch') {
          const branch =
            typeof act.branch === 'string' && act.branch.trim()
              ? act.branch.trim()
              : get().gitBranches?.current_branch ?? '';
          const stashDirty = typeof act.stash_dirty === 'boolean' ? act.stash_dirty : false;
          if (branch) {
            const callId = `hub-git-merge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const check = await get().checkBranchMerge(branch);
              if (!check.can_merge_cleanly && !stashDirty) {
                extraToolCalls.push({
                  id: callId,
                  name: 'git_merge_branch',
                  arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                  result_json: JSON.stringify(
                    {
                      merged: false,
                      reason: 'Uncommitted files collide with merge. Commit first or retry with stash_dirty: true.',
                      colliding_files: check.colliding_files,
                      dirty_files: check.dirty_files,
                    },
                    null,
                    2
                  ),
                  status: 'error',
                });
              } else {
                const res = await get().mergeBranchIntoMain(branch, stashDirty);
                extraToolCalls.push({
                  id: callId,
                  name: 'git_merge_branch',
                  arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                  result_json: JSON.stringify(res, null, 2),
                  status: res.merged ? 'completed' : 'error',
                });
              }
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_merge_branch',
                arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_delete_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          if (branch) {
            const callId = `hub-git-delete-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().deleteCleanGitBranch(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_delete_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: res.deleted ? 'completed' : 'error',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_delete_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_diff_branch') {
          const branch =
            typeof act.branch === 'string' && act.branch.trim()
              ? act.branch.trim()
              : get().gitBranches?.current_branch ?? '';
          if (branch) {
            const callId = `hub-git-diff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const diff = await get().getBranchDiff(branch);
              get().openBranchReview(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_diff_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(
                  {
                    branch: diff.branch,
                    base_branch: diff.base_branch,
                    ahead_count: diff.ahead_count,
                    uncommitted_count: diff.uncommitted_count,
                    files_count: diff.files.length,
                  },
                  null,
                  2
                ),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_diff_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        }
      }

      if (changedKanban) {
        await get().refreshKanbanBoard().catch(() => {});
        get().requestOpenPanel('kanban', 'Kanban', {});
      }

      return extraToolCalls;
    };

    // Route directly to configured Local LLM when Local mode is active
    const backendMode = get().chatBackendMode;
    const localCfg = get().localLlmConfig;
    if (backendMode === 'local') {
      if (!localCfg.model.trim()) {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          piSetupOpen: true,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `sys-local-setup-${Date.now()}`,
              role: 'system',
              text: translate(s.locale, 'localLlm.selectModelHint'),
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return;
      }

      try {
        const recentHistory = get()
          .chatMessages.filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-24)
          .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }));
        // Inject text contents of @referenced files (tickets, JSONs, docs) into the latest user turn for Local LLM
        if (referencedFiles.length > 0 && recentHistory.length > 0) {
          const excerpts: string[] = [];
          for (const rel of referencedFiles.slice(0, 3)) {
            if (/\.(png|jpg|jpeg|webp|gif|glb|gltf|mp4|wav|mp3)$/i.test(rel)) continue;
            try {
              const filePayload = await ipc.readMarkdownFile(rel);
              const snippet = filePayload.content.slice(0, 6000);
              excerpts.push(`--- @${rel} ---\n${snippet}`);
            } catch {
              // Ignore unreadable file
            }
          }
          if (excerpts.length > 0) {
            const lastIdx = recentHistory.length - 1;
            recentHistory[lastIdx] = {
              ...recentHistory[lastIdx],
              content: `${recentHistory[lastIdx].content}\n\n[Referenced Workspace Files]\n${excerpts.join('\n\n')}`,
            };
          }
        }
        const baseUrl =
          localCfg.baseUrls[localCfg.provider] || DEFAULT_LOCAL_LLM_URLS[localCfg.provider];
        const res = await ipc.localLlmChat({
          provider: localCfg.provider,
          base_url: baseUrl,
          model: localCfg.model,
          system_prompt: studioManualPrompt,
          messages: recentHistory,
        });
        if (sendSeq !== activeChatSendSeq) return;
        const extraToolCalls = await executeHubActionsFromReply(res.reply_text);
        if (sendSeq !== activeChatSendSeq) return;
        const assistantMsg: ChatMessage = {
          id: `local-${Date.now()}`,
          role: 'assistant',
          text: res.reply_text,
          timestamp: new Date().toISOString(),
          mode: `local:${res.provider}`,
          tool_calls: extraToolCalls,
        };
        set((s) => ({
          chatMessages: [...s.chatMessages, assistantMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        }));
      } catch (err) {
        const rawErr = err instanceof Error ? err.message : String(err);
        if (sendSeq !== activeChatSendSeq || rawErr.includes('PI_TURN_CANCELLED')) {
          set({
            isSendingChat: false,
            isCancellingChat: false,
            chatThinkingStage: null,
            chatThinkingStartedAt: null,
            activeTurnId: null,
          });
          return;
        }
        const errorMsg: ChatMessage = {
          id: `err-${Date.now()}`,
          role: 'system',
          text: translate(get().locale, 'chat.sendError', {
            error: rawErr,
          }),
          timestamp: new Date().toISOString(),
        };
        set((s) => ({
          chatMessages: [...s.chatMessages, errorMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        }));
      }
      return;
    }

    if (get().piSetupStatus?.needs_setup) {
      const hint = translate(get().locale, 'piSetup.chatBlockedHint');
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        piSetupOpen: true,
        chatMessages: [
          ...s.chatMessages,
          {
            id: `sys-pi-setup-${Date.now()}`,
            role: 'system',
            text: hint,
            timestamp: new Date().toISOString(),
          },
        ],
      }));
      return;
    }

    try {
      const ack = await ipc.piSendMessage(envelope);
      if (sendSeq !== activeChatSendSeq) return;
      const extraToolCalls = await executeHubActionsFromReply(ack.reply_text || '');
      if (sendSeq !== activeChatSendSeq) return;
      let finalReplyText = ack.reply_text;

      // Offline / web-preview fallback: execute explicit Chat -> Kanban (@ticket) or explicit Chat -> Balance JSON intents
      const isOfflineAck = ack.mode === 'offline_fallback' || ack.mode === 'offline';
      if (isOfflineAck && extraToolCalls.length === 0) {
        const ticketOrDocRefs = referencedFiles.filter(
          (f) => isTicketFilePath(f) || /\.(md|markdown|txt)$/i.test(f)
        );
        if (ticketOrDocRefs.length > 0 && hasExplicitKanbanCardIntent(trimmed)) {
          const boardColumns = get().kanbanBoard?.columns ?? [];
          const createdTitles: string[] = [];
          for (const refPath of ticketOrDocRefs) {
            const callId = `hub-kanban-ticket-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const payload = await ipc.readMarkdownFile(refPath);
              const extraLinked = referencedFiles.filter((f) => f !== refPath);
              const draftCard = extractKanbanCardFromTicket(
                refPath,
                payload.content,
                trimmed,
                boardColumns,
                extraLinked
              );
              const created = await ipc.kanbanCreateCard(draftCard);
              createdTitles.push(`**${created.title}** (\`${refPath}\`)`);
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(draftCard, null, 2),
                result_json: JSON.stringify(created, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify({ ticket: refPath }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
          if (createdTitles.length > 0) {
            await get().refreshKanbanBoard().catch(() => {});
            get().requestOpenPanel('kanban', 'Kanban', {});
            finalReplyText =
              get().locale === 'pt-BR'
                ? `Card criado no Kanban a partir do ticket: ${createdTitles.join(', ')}. O link \`@ticket\` foi adicionado ao final da descrição e vinculado ao card.`
                : `Created Kanban card from ticket: ${createdTitles.join(', ')}. The \`@ticket\` link was appended to the end of the description and attached to the card.`;
          }
        } else if (hasExplicitBalanceJsonIntent(trimmed)) {
          const plan = buildBalanceUpsertPlanFromChat(
            trimmed,
            priorSessionMessages,
            referencedFiles,
            existingJsonPaths
          );
          if (plan) {
            const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const saved = await applyGameDataUpsert({
                path: plan.path,
                mode: plan.mode,
                data: plan.data,
                open_editor: true,
              });
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify(
                  { path: saved.path, mode: saved.mode, used_session_history: plan.usedSessionHistory },
                  null,
                  2
                ),
                result_json: JSON.stringify(saved.data, null, 2),
                status: 'completed',
              });
              finalReplyText =
                get().locale === 'pt-BR'
                  ? `Arquivo \`${saved.path}\` gerado${plan.usedSessionHistory ? ' com os valores consolidados da conversa' : ''} e aberto no **Entity & Balance Editor**.`
                  : `Generated \`${saved.path}\`${plan.usedSessionHistory ? ' from consolidated session values' : ''} and opened it in **Entity & Balance Editor**.`;
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: plan.path, mode: plan.mode }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        }
      }

      if (sendSeq !== activeChatSendSeq) return;
      const combinedToolCalls = [...(ack.tool_calls ?? []), ...extraToolCalls];
      const assistantMsg: ChatMessage = {
        id: ack.turn_id,
        role: 'assistant',
        text: finalReplyText,
        timestamp: new Date().toISOString(),
        mode: ack.mode,
        tool_calls: combinedToolCalls,
      };
      flushPendingPiEvents();
      set((s) => {
        // Avoid duplicating if streaming already created this turn_id
        const existingIdx = s.chatMessages.findIndex((m) => m.id === ack.turn_id);
        if (existingIdx >= 0) {
          const updated = [...s.chatMessages];
          const existingTools = updated[existingIdx].tool_calls ?? [];
          updated[existingIdx] = {
            ...updated[existingIdx],
            text: finalReplyText || updated[existingIdx].text,
            mode: ack.mode,
            tool_calls:
              combinedToolCalls.length > 0 ? combinedToolCalls : existingTools,
          };
          return {
            chatMessages: updated,
            isSendingChat: false,
            isCancellingChat: false,
            chatThinkingStage: null,
            chatThinkingStartedAt: null,
            activeTurnId: null,
          };
        }
        return {
          chatMessages: [...s.chatMessages, assistantMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        };
      });
    } catch (err) {
      flushPendingPiEvents();
      const rawErr = err instanceof Error ? err.message : String(err);
      if (sendSeq !== activeChatSendSeq || rawErr.includes('PI_TURN_CANCELLED')) {
        set({
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        });
        return;
      }
      const errorMsg: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'system',
        text: translate(get().locale, 'chat.sendError', {
          error: rawErr,
        }),
        timestamp: new Date().toISOString(),
      };
      set((s) => ({
        chatMessages: [...s.chatMessages, errorMsg],
        isSendingChat: false,
        isCancellingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        activeTurnId: null,
      }));
    }
  },

  cancelActiveChatTurn: async () => {
    if (!get().isSendingChat) return;
    activeChatSendSeq += 1;
    set({ isCancellingChat: true });
    flushPendingPiEvents();
    const { activeTurnId, locale } = get();
    try {
      await ipc.piCancelTurn();
    } catch {
      // Never leave the composer stuck even if cancel IPC fails
    }
    set((state) => {
      const updated = [...state.chatMessages];
      let targetIdx = activeTurnId
        ? updated.findIndex((m) => m.id === activeTurnId)
        : -1;
      if (targetIdx < 0 && updated.length > 0 && updated[updated.length - 1].role === 'assistant') {
        targetIdx = updated.length - 1;
      }
      if (targetIdx >= 0) {
        updated[targetIdx] = {
          ...updated[targetIdx],
          cancelled: true,
        };
      } else {
        updated.push({
          id: `cancelled-${Date.now()}`,
          role: 'assistant',
          text: '',
          timestamp: new Date().toISOString(),
          cancelled: true,
        });
      }
      return {
        chatMessages: updated,
        isSendingChat: false,
        isCancellingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        activeTurnId: null,
      };
    });
    get().pushToast({
      kind: 'info',
      title: translate(locale, 'chat.turnCancelledToast'),
    });
  },

  startNewChatSession: async () => {
    activeChatSendSeq += 1;
    clearPendingPiEvents();
    const locale = get().locale;
    set({
      chatMessages: [],
      subagentStatuses: {},
      compactionNotice: null,
      oneShotAttachments: [],
      isSendingChat: false,
      isCancellingChat: false,
      chatThinkingStage: null,
      chatThinkingStartedAt: null,
      activeTurnId: null,
    });
    try {
      await ipc.piResetSession();
    } catch {
      // Ignore reset error when no workspace is open or in web fallback
    }
    get().pushToast({
      kind: 'success',
      title: translate(locale, 'chat.newChatToast'),
    });
  },

  handlePiEvent: (event: PiEventPayload) => {
    if (event.kind === 'message_delta') {
      if (!piBatchScheduled) {
        set((state) => {
          const msgs = state.chatMessages;
          const idx =
            msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
              ? msgs.length - 1
              : msgs.findIndex((m) => m.id === event.turn_id);
          if (idx >= 0) {
            const updated = [...msgs];
            updated[idx] = { ...updated[idx], text: updated[idx].text + event.delta };
            return {
              chatMessages: updated,
              activeTurnId: event.turn_id,
              chatThinkingStage: translate(state.locale, 'chat.writingResponse'),
            };
          }
          return {
            activeTurnId: event.turn_id,
            chatThinkingStage: translate(state.locale, 'chat.writingResponse'),
            chatMessages: [
              ...msgs,
              {
                id: event.turn_id,
                role: 'assistant',
                text: event.delta,
                timestamp: new Date().toISOString(),
              },
            ],
          };
        });
        schedulePiEventFlush();
      } else {
        pendingDeltas.set(
          event.turn_id,
          (pendingDeltas.get(event.turn_id) ?? '') + event.delta
        );
      }
    } else if (event.kind === 'tool_call') {
      if (!piBatchScheduled) {
        set((state) => {
          const msgs = state.chatMessages;
          const idx =
            msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
              ? msgs.length - 1
              : msgs.findIndex((m) => m.id === event.turn_id);
          if (idx < 0) {
            return {
              chatThinkingStage: translate(state.locale, 'chat.runningTool', {
                tool: event.tool_call.name,
              }),
              chatMessages: [
                ...msgs,
                {
                  id: event.turn_id,
                  role: 'assistant',
                  text: '',
                  timestamp: new Date().toISOString(),
                  tool_calls: [event.tool_call],
                },
              ],
            };
          }
          const updated = [...msgs];
          const existingCalls = updated[idx].tool_calls ?? [];
          updated[idx] = { ...updated[idx], tool_calls: [...existingCalls, event.tool_call] };
          return {
            chatMessages: updated,
            chatThinkingStage: translate(state.locale, 'chat.runningTool', {
              tool: event.tool_call.name,
            }),
          };
        });
        schedulePiEventFlush();
      } else {
        let list = pendingToolCalls.get(event.turn_id);
        if (!list) {
          list = [];
          pendingToolCalls.set(event.turn_id, list);
        }
        list.push(event.tool_call);
      }
    } else if (event.kind === 'tool_result') {
      if (!piBatchScheduled) {
        set((state) => {
          const msgs = state.chatMessages;
          const idx =
            msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
              ? msgs.length - 1
              : msgs.findIndex((m) => m.id === event.turn_id);
          if (idx < 0) return state;
          const updated = [...msgs];
          const calls = (updated[idx].tool_calls ?? []).map((tc) =>
            tc.id === event.tool_id
              ? { ...tc, result_json: event.result_json, status: event.status }
              : tc
          );
          updated[idx] = { ...updated[idx], tool_calls: calls };
          return { chatMessages: updated };
        });
        schedulePiEventFlush();
      } else {
        let turnResults = pendingToolResults.get(event.turn_id);
        if (!turnResults) {
          turnResults = new Map();
          pendingToolResults.set(event.turn_id, turnResults);
        }
        turnResults.set(event.tool_id, {
          result_json: event.result_json,
          status: event.status,
        });
      }
    } else if (event.kind === 'subagent_status') {
      if (!piBatchScheduled) {
        set((state) => ({
          subagentStatuses: {
            ...state.subagentStatuses,
            [event.subagent]: { status: event.status, detail: event.detail },
          },
        }));
        schedulePiEventFlush();
      } else {
        pendingSubagentStatuses.set(event.subagent, {
          status: event.status,
          detail: event.detail,
        });
      }
    } else if (event.kind === 'compaction_notice') {
      flushPendingPiEvents();
      set({ compactionNotice: event.message });
    }
  },

  startPreview: async (mode, worktreePath) => {
    try {
      const status = await ipc.previewStart(mode, worktreePath);
      const currentBranch = get().gitBranches?.current_branch ?? 'main';
      set({
        previewStatus: status,
        previewBranch: mode === 'main' ? currentBranch : null,
        previewLightboxOpen: status.engine === 'web' && status.running,
      });
    } catch (err) {
      const errorMsg: ChatMessage = {
        id: `preview-err-${Date.now()}`,
        role: 'system',
        text: translate(get().locale, 'preview.startError', {
          error: err instanceof Error ? err.message : String(err),
        }),
        timestamp: new Date().toISOString(),
      };
      set((s) => ({
        previewStatus: null,
        previewBranch: null,
        previewLightboxOpen: false,
        chatMessages: [...s.chatMessages, errorMsg],
      }));
    }
  },

  startBranchPreview: async (branchName: string) => {
    const clean = branchName.trim();
    if (!clean) return;
    const engine = get().workspace?.project_config?.engine ?? 'web';
    get().appendConsoleLog('info', 'preview', `Iniciando jogo na branch '${clean}' (${engine})...`);
    if (engine !== 'godot' && engine !== 'web') {
      await get().runProjectCommand(undefined, clean);
      return;
    }
    try {
      const status = await ipc.previewStartBranch(clean);
      set({
        previewStatus: status,
        previewBranch: clean,
        previewLightboxOpen: status.engine === 'web' && status.running,
      });
      get().appendConsoleLog(
        'success',
        'preview',
        `Preview iniciado na branch '${clean}' (${status.engine}${status.pid ? ` · PID ${status.pid}` : ''})`
      );
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      get().appendConsoleLog('error', 'preview', `Falha ao iniciar branch '${clean}': ${errText}`);
      const errorMsg: ChatMessage = {
        id: `preview-err-${Date.now()}`,
        role: 'system',
        text: translate(get().locale, 'preview.startError', {
          error: errText,
        }),
        timestamp: new Date().toISOString(),
      };
      set((s) => ({
        previewStatus: null,
        previewBranch: null,
        previewLightboxOpen: false,
        chatMessages: [...s.chatMessages, errorMsg],
      }));
    }
  },

  stopPreview: async () => {
    await ipc.previewStop();
    set({ previewStatus: null, previewBranch: null, previewLightboxOpen: false });
  },

  capturePreviewFrame: async () => {
    const res = await ipc.previewCapture();
    get().addOneShotAttachment({
      type: 'staging_capture',
      image_path: res.image_path,
      user_note: res.log_tail.slice(-5).join('\n'),
    });
  },

  setPreviewLightboxOpen: (open) => set({ previewLightboxOpen: open }),

  refreshPiSetupStatus: async () => {
    try {
      const status = await ipc.piGetSetupStatus();
      set((s) => ({
        piSetupStatus: status,
        piSetupOpen: status.needs_setup ? s.piSetupOpen : false,
      }));
      return status;
    } catch {
      return null;
    }
  },

  setPiSetupOpen: (open) => set({ piSetupOpen: open }),

  setStudioManualOpen: (open) => set({ studioManualOpen: open }),

  setChatBackendMode: (mode) => {
    try {
      window.localStorage.setItem(CHAT_BACKEND_MODE_KEY, mode);
    } catch {
      // ignore storage errors
    }
    set({ chatBackendMode: mode });
  },

  setLocalLlmConfig: (patch) => {
    set((s) => {
      const nextBaseUrls = { ...s.localLlmConfig.baseUrls, ...(patch.baseUrls ?? {}) };
      if (patch.providerUrl) {
        nextBaseUrls[patch.providerUrl.provider] = patch.providerUrl.url;
      }
      const next: LocalLlmChatConfig = {
        provider: patch.provider ?? s.localLlmConfig.provider,
        baseUrls: nextBaseUrls,
        model: patch.model !== undefined ? patch.model : s.localLlmConfig.model,
      };
      persistLocalLlmConfig(next);
      return { localLlmConfig: next };
    });
  },

  probeLocalLlmProviders: async (urlOverrides) => {
    set({ localLlmProbing: true });
    try {
      const overrides = {
        ...get().localLlmConfig.baseUrls,
        ...(urlOverrides ?? {}),
      };
      const statuses = await ipc.localLlmDiscover(overrides);
      set((s) => {
        const activeStatus = statuses.find((st) => st.provider === s.localLlmConfig.provider);
        let nextConfig = s.localLlmConfig;
        if (
          !s.localLlmConfig.model.trim() &&
          activeStatus &&
          activeStatus.online &&
          activeStatus.models.length > 0
        ) {
          nextConfig = { ...s.localLlmConfig, model: activeStatus.models[0] };
          persistLocalLlmConfig(nextConfig);
        }
        return {
          localLlmProviders: statuses,
          localLlmProbing: false,
          localLlmConfig: nextConfig,
        };
      });
      return statuses;
    } catch {
      set({ localLlmProbing: false });
      return [];
    }
  },

  configurePiProvider: async (req) => {
    const status = await ipc.piConfigureProvider(req);
    set({
      piSetupStatus: status,
      piSetupOpen: status.needs_setup,
    });
    return status;
  },

  logoutPiProvider: async (provider) => {
    const status = await ipc.piLogoutProvider(provider);
    set({
      piSetupStatus: status,
    });
    return status;
  },

  skipPiSetup: async () => {
    const status = await ipc.piConfigureProvider({
      provider: 'offline',
      mark_completed: true,
    });
    set({
      piSetupStatus: status,
      piSetupOpen: false,
    });
    return status;
  },

  launchPiInteractiveLogin: (provider) => {
    const clean = provider.trim();
    if (!clean) return;
    set((state) => ({
      bottomCollapsed: false,
      bottomTab: 'terminal',
      zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, false),
      pendingTerminalCommand: `pi auth login ${clean}\r`,
    }));
  },

  consumePendingTerminalCommand: () => {
    const cmd = get().pendingTerminalCommand;
    if (cmd !== null) {
      set({ pendingTerminalCommand: null });
    }
    return cmd;
  },
  };
});
