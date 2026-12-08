import type { StateCreator } from 'zustand';
import type { Locale } from '../../i18n';
import type {
  CustomThemePreset,
  ThemeColorKey,
  ThemeColorOverrides,
  ThemeSelection,
} from '../../themes';
import type { LoopModelPrefs } from '../../utils/loopModelCatalog';
import type { PersistedWorkspaceFilters } from '../../lib/uiPersistence';
import type {
  AssetTagMetadata,
  ConsoleLogEntry,
  ConsoleLogLevel,
  ConsoleLogSource,
  FileTreeNode,
  GameEngineId,
  GitBranchDiffResult,
  GitBranchListResult,
  GitCommitResult,
  GitDeleteBranchResult,
  GitMergeCheckResult,
  GitMergeResult,
  GitSwitchBranchResult,
  KanbanBoard,
  LensInfo,
  LocalLlmChatConfig,
  LocalLlmProviderId,
  LocalLlmProviderStatus,
  LoopRunState,
  LoopWorkflowInfo,
  McpServerConfig,
  McpServerState,
  McpToolInvocationResult,
  NativeRunResult,
  NvimAvailability,
  OneShotAttachment,
  PiConfigureProviderRequest,
  PiEventPayload,
  PiSetupStatus,
  PiToolCall,
  PreviewStatus,
  ProjectConfig,
  ProviderModelsDiscovery,
  RecentWorkspace,
  StageProviderId,
  TchelvisLoopSyncStatus,
  UpdateChannel,
  WorkspaceInfo,
} from '../../types/ipc';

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

export function computeZenMode(left: boolean, right: boolean, bottom: boolean): boolean {
  return left && right && bottom;
}

export interface WorkspaceFilesSlice {
  workspace: WorkspaceInfo | null;
  recentWorkspaces: RecentWorkspace[];
  fileTree: FileTreeNode[];
  openTabs: string[];
  focusedPanel: string | null;
  dirtyFiles: string[];
  dirtyFilesSet: ReadonlySet<string>;
  nativeRunning: boolean;
  lastNativeRun: NativeRunResult | null;
  pendingTerminalCommand: string | null;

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
  consumePendingTerminalCommand: () => string | null;
  refreshFileTree: () => Promise<void>;
  createWorkspaceFile: (relPath: string, content: string) => Promise<void>;
  deleteWorkspaceFile: (relPath: string) => Promise<void>;
  setFocusedPanel: (panelId: string | null) => void;
  registerOpenTab: (relPath: string) => void;
  unregisterOpenTab: (relPath: string) => void;
  markDirty: (relPath: string, isDirty: boolean) => void;
  openWorkspaceFile: (
    relPath: string,
    options?: {
      title?: string;
      preferCode?: boolean;
      syncSelection?: boolean;
    }
  ) => boolean;
}

export interface LayoutUiSlice {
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
  toasts: ToastItem[];
  pendingPanelRequest: PanelOpenRequest | null;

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
  requestOpenPanel: (
    panelType: PanelOpenRequest['panelType'],
    title: string,
    params: Record<string, unknown>
  ) => void;
  clearPendingPanelRequest: () => void;
}

export interface LoopsSlice {
  loopRuns: LoopRunState[];
  archivedLoopRunIds: string[];
  loopWorkflows: LoopWorkflowInfo[];
  tchelvisSyncStatus: TchelvisLoopSyncStatus | null;
  syncingTchelvis: boolean;
  loopModelPrefs: LoopModelPrefs;
  providerDiscoveryCache: Partial<Record<StageProviderId, ProviderDiscoveryEntry>>;

  archiveLoopRun: (runId: string) => void;
  unarchiveLoopRun: (runId: string) => void;
  refreshLoopRuns: () => Promise<void>;
  refreshLoopWorkflows: () => Promise<void>;
  syncTchelvisLoops: (autoUpdate?: boolean) => Promise<TchelvisLoopSyncStatus | null>;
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
}

export interface KanbanGitPreviewSlice {
  kanbanBoard: KanbanBoard | null;
  gitBranches: GitBranchListResult | null;
  branchReviewTarget: string | null;
  previewStatus: PreviewStatus | null;
  previewBranch: string | null;
  previewLightboxOpen: boolean;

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
  discardGitChanges: (relPath?: string | null) => Promise<number>;
  deleteCleanGitBranch: (branchName: string) => Promise<GitDeleteBranchResult>;
  startPreview: (mode: 'main' | 'staging', worktreePath?: string) => Promise<void>;
  startBranchPreview: (branchName: string) => Promise<void>;
  stopPreview: () => Promise<void>;
  capturePreviewFrame: () => Promise<void>;
  setPreviewLightboxOpen: (open: boolean) => void;
}

export interface AssetsMcpConsoleSlice {
  assetTags: Record<string, AssetTagMetadata>;
  lenses: LensInfo[];
  mcpServers: McpServerState[];
  consoleLogs: ConsoleLogEntry[];
  dataVersion: number;

  loadAssetTags: () => Promise<void>;
  updateAssetTags: (relPath: string, tags: string[], notes?: string) => Promise<void>;
  refreshLenses: () => Promise<void>;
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
  appendConsoleLog: (
    level: ConsoleLogLevel,
    source: ConsoleLogSource,
    message: string,
    detail?: string
  ) => void;
  clearConsoleLogs: () => void;
  bumpDataVersion: () => void;
}

export interface PreferencesThemeSlice {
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
}

export interface ChatSlice {
  oneShotAttachments: OneShotAttachment[];
  totalCapturesBytes: number;
  capturesQuotaExceeded: boolean;
  piSetupStatus: PiSetupStatus | null;
  piSetupOpen: boolean;
  studioManualOpen: boolean;
  chatBackendMode: 'cloud' | 'local';
  localLlmConfig: LocalLlmChatConfig;
  localLlmProviders: LocalLlmProviderStatus[];
  localLlmProbing: boolean;
  chatMessages: ChatMessage[];
  subagentStatuses: Record<string, { status: string; detail?: string }>;
  compactionNotice: string | null;
  isSendingChat: boolean;
  isCancellingChat: boolean;
  chatThinkingStage: string | null;
  chatThinkingStartedAt: number | null;
  activeTurnId: string | null;
  pendingChatDraft: ChatDraftIntent | null;

  addOneShotAttachment: (attachment: OneShotAttachment) => void;
  removeOneShotAttachment: (index: number) => void;
  clearOneShotAttachments: () => void;
  setCaptureQuotaStatus: (totalBytes: number, exceeded: boolean) => void;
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
}

export type WorkspaceState = WorkspaceFilesSlice &
  LayoutUiSlice &
  LoopsSlice &
  KanbanGitPreviewSlice &
  AssetsMcpConsoleSlice &
  PreferencesThemeSlice &
  ChatSlice;

export type WorkspaceSliceCreator<T> = StateCreator<WorkspaceState, [], [], T>;
