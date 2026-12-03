import { create } from 'zustand';
import {
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  translate,
  type Locale,
} from '../i18n';
import { applyTheme, getInitialTheme, type ThemeId } from '../themes';
import {
  ipc,
  type AmbientEnvelope,
  type FileTreeNode,
  type GitBranchListResult,
  type GitSwitchBranchResult,
  type KanbanBoard,
  type LensInfo,
  type LoopRunState,
  type LoopWorkflowInfo,
  type OneShotAttachment,
  type PiConfigureProviderRequest,
  type PiEventPayload,
  type PiSetupStatus,
  type PiToolCall,
  type PreviewStatus,
  type RecentWorkspace,
  type TchelvisLoopSyncStatus,
  type UpdateChannel,
  type WorkspaceInfo,
} from '../types/ipc';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  mode?: string;
  tool_calls?: PiToolCall[];
  attachments?: OneShotAttachment[];
}

export interface PanelOpenRequest {
  requestId: string;
  panelType: 'markdown' | 'loops' | 'terminal' | 'lens' | 'media' | 'kanban' | 'browser';
  title: string;
  params: Record<string, unknown>;
}

export type LeftSection = 'explorer' | 'loops' | 'lenses';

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
  zenMode: boolean;
  activeLeftSection: LeftSection;

  // Loops, Lenses, Kanban, Git, Preview
  loopRuns: LoopRunState[];
  loopWorkflows: LoopWorkflowInfo[];
  tchelvisSyncStatus: TchelvisLoopSyncStatus | null;
  syncingTchelvis: boolean;
  lenses: LensInfo[];
  kanbanBoard: KanbanBoard | null;
  gitBranches: GitBranchListResult | null;
  previewStatus: PreviewStatus | null;
  previewLightboxOpen: boolean;

  piSetupStatus: PiSetupStatus | null;
  piSetupOpen: boolean;
  pendingTerminalCommand: string | null;

  // UI Language, Theme & Update Channel
  locale: Locale;
  setLocale: (locale: Locale) => void;
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  updateChannel: UpdateChannel;
  setUpdateChannel: (channel: UpdateChannel) => void;

  // Chat
  chatMessages: ChatMessage[];
  subagentStatuses: Record<string, { status: string; detail?: string }>;
  compactionNotice: string | null;
  isSendingChat: boolean;
  activeTurnId: string | null;

  // Panel open bridge for DockManager
  pendingPanelRequest: PanelOpenRequest | null;

  // Actions
  loadRecentWorkspaces: () => Promise<void>;
  openWorkspace: (path: string) => Promise<void>;
  closeWorkspace: () => void;
  refreshFileTree: () => Promise<void>;
  refreshLenses: () => Promise<void>;
  refreshLoopRuns: () => Promise<void>;
  refreshLoopWorkflows: () => Promise<void>;
  syncTchelvisLoops: (autoUpdate?: boolean) => Promise<TchelvisLoopSyncStatus | null>;
  refreshKanbanBoard: () => Promise<void>;
  refreshGitBranches: () => Promise<void>;
  switchGitBranch: (branchName: string) => Promise<GitSwitchBranchResult>;
  createGitBranch: (branchName: string, fromRef?: string | null) => Promise<GitSwitchBranchResult>;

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
  toggleLeft: () => void;
  toggleRight: () => void;
  toggleBottom: () => void;
  toggleZenMode: () => void;

  requestOpenPanel: (
    panelType: PanelOpenRequest['panelType'],
    title: string,
    params: Record<string, unknown>
  ) => void;
  clearPendingPanelRequest: () => void;

  sendChatMessage: (userMessage: string) => Promise<void>;
  handlePiEvent: (event: PiEventPayload) => void;

  startPreview: (mode: 'main' | 'staging', worktreePath?: string) => Promise<void>;
  stopPreview: () => Promise<void>;
  capturePreviewFrame: () => Promise<void>;
  setPreviewLightboxOpen: (open: boolean) => void;

  refreshPiSetupStatus: () => Promise<PiSetupStatus | null>;
  setPiSetupOpen: (open: boolean) => void;
  configurePiProvider: (req: PiConfigureProviderRequest) => Promise<PiSetupStatus>;
  logoutPiProvider: (provider: string) => Promise<PiSetupStatus>;
  skipPiSetup: () => Promise<PiSetupStatus>;
  launchPiInteractiveLogin: (provider: string) => void;
  consumePendingTerminalCommand: () => string | null;
}

const UPDATE_CHANNEL_KEY = 'game-hub:update-channel';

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
  trimmed: string
): { column_id: string; title: string; description: string } | null {
  if (!trimmed.startsWith('/kanban ')) return null;
  let rest = trimmed.slice(8).trim();
  if (!rest) return null;

  let column_id = 'todo';
  const firstSpace = rest.indexOf(' ');
  if (firstSpace > 0) {
    const firstToken = rest.slice(0, firstSpace).trim();
    if (KANBAN_COLUMN_IDS.has(firstToken)) {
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
): { workflow: string; title: string; prompt: string } | null {
  if (!trimmed.startsWith('/loop ')) return null;
  const rest = trimmed.slice(6).trim();
  if (!rest) return null;

  let workflow = 'worker-gate-review';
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
  return { workflow, title, prompt };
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
  leftCollapsed: false,
  rightCollapsed: false,
  bottomCollapsed: false,
  zenMode: false,
  activeLeftSection: 'explorer',

  loopRuns: [],
  loopWorkflows: [],
  tchelvisSyncStatus: null,
  syncingTchelvis: false,
  lenses: [],
  kanbanBoard: null,
  gitBranches: null,
  previewStatus: null,
  previewLightboxOpen: false,

  piSetupStatus: null,
  piSetupOpen: false,
  pendingTerminalCommand: null,

  locale: getInitialLocale(),
  setLocale: (locale) => {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
    set({ locale });
  },
  theme: getInitialTheme(),
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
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
  activeTurnId: null,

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

    const [tree, lenses, runs, workflows, kanbanBoard, gitBranches, piSetup] = await Promise.all([
      ipc.getWorkspaceTree().catch(() => []),
      ipc.listLenses().catch(() => []),
      ipc.listLoopRuns().catch(() => []),
      ipc.listLoopWorkflows().catch(() => []),
      ipc.kanbanGetBoard().catch(() => null),
      ipc.gitListBranches().catch(() => null),
      ipc.piGetSetupStatus().catch(() => null),
    ]);

    const systemNotes: ChatMessage[] = [];
    if (info.is_uninitialized) {
      systemNotes.push({
        id: `sys-init-${Date.now()}`,
        role: 'system',
        text: 'Diretório não inicializado detectado. Skill `init-game-project` pronta para estruturar o projeto (escolha engine: godot ou web).',
        timestamp: new Date().toISOString(),
      });
    }
    if (info.offline_completed_runs.length > 0) {
      systemNotes.push({
        id: `sys-offline-${Date.now()}`,
        role: 'system',
        text: `${info.offline_completed_runs.length} loop(s) concluído(s) enquanto o Hub estava fechado: ${info.offline_completed_runs
          .map((r) => `${r.title} (${r.status})`)
          .join(', ')}.`,
        timestamp: new Date().toISOString(),
      });
    }

    set({
      fileTree: tree,
      lenses,
      loopRuns: runs,
      loopWorkflows: workflows,
      kanbanBoard,
      gitBranches,
      chatMessages: systemNotes,
      piSetupStatus: piSetup,
      piSetupOpen: piSetup?.needs_setup === true,
    });

    void get().syncTchelvisLoops(true);
  },

  closeWorkspace: () => {
    clearPendingPiEvents();
    set({
      workspace: null,
      fileTree: [],
      openTabs: [],
      dirtyFiles: [],
      dirtyFilesSet: new Set<string>(),
      oneShotAttachments: [],
      chatMessages: [],
      lenses: [],
      loopRuns: [],
      loopWorkflows: [],
      kanbanBoard: null,
      gitBranches: null,
      previewStatus: null,
      previewLightboxOpen: false,
    });
  },

  refreshFileTree: async () => {
    const tree = await ipc.getWorkspaceTree();
    set({ fileTree: tree });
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

  setActiveLeftSection: (section) =>
    set({ activeLeftSection: section, leftCollapsed: false, zenMode: false }),

  toggleLeft: () =>
    set((state) => {
      const leftCollapsed = !state.leftCollapsed;
      return {
        leftCollapsed,
        zenMode: computeZenMode(leftCollapsed, state.rightCollapsed, state.bottomCollapsed),
      };
    }),

  toggleRight: () =>
    set((state) => {
      const rightCollapsed = !state.rightCollapsed;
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
      return {
        bottomCollapsed,
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, bottomCollapsed),
      };
    }),

  toggleZenMode: () =>
    set((state) => {
      const nextZen = !state.zenMode;
      return {
        zenMode: nextZen,
        leftCollapsed: nextZen,
        rightCollapsed: nextZen,
        bottomCollapsed: nextZen,
      };
    }),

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

  sendChatMessage: async (userMessage: string) => {
    const trimmed = userMessage.trim();
    if (!trimmed && get().oneShotAttachments.length === 0) return;

    // Atomically consume one_shot_attachments before async IPC call
    const state = get();
    const attachmentsToSend = [...state.oneShotAttachments];
    const latestRun = state.loopRuns[0]
      ? {
          run_id: state.loopRuns[0].run_id,
          status: state.loopRuns[0].status,
          title: state.loopRuns[0].title,
        }
      : null;

    const envelope: AmbientEnvelope = {
      user_message: trimmed,
      active_context: {
        focused_panel: state.focusedPanel,
        open_tabs: [...state.openTabs],
        dirty_files: [...state.dirtyFiles],
        latest_loop: latestRun,
        current_branch: state.gitBranches?.current_branch ?? null,
        available_workflows: state.loopWorkflows.map((w) => w.name),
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
      chatMessages: [...s.chatMessages, userMsg],
    }));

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
            text: `Gerando referência em \`${flowCmd.save_path}\`...`,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Imagem salva em \`${res.saved_path}\` (${res.byte_size} bytes via ${res.backend_used}).\n\nEmbeds:\n- \`${res.markdown_embed}\`\n- \`${res.obsidian_embed}\``,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Falha ao gerar imagem via Flow: ${msg}`,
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

    const kanbanCmd = parseKanbanSlashCommand(trimmed);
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
            text: `Criando card no Kanban (${kanbanCmd.column_id})...`,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Card \`${card.title}\` criado na coluna \`${card.column_id}\`.`,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Falha ao criar card no Kanban: ${msg}`,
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
          .filter((stage) => !stage.is_command && stage.role !== 'command' && !stage.default_model)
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
      } else if (loopCmd.workflow === 'worker-gate-review') {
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
            text: `Iniciando loop \`${dispatchArgs.workflow}\`...`,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Loop \`${run.run_id}\` iniciado (${run.workflow} · status: ${run.status}${run.branch ? ` · branch: \`${run.branch}\`` : ''}).`,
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
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `Falha ao iniciar loop: ${msg}`,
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

    if (get().piSetupStatus?.needs_setup) {
      const hint = translate(get().locale, 'piSetup.chatBlockedHint');
      set((s) => ({
        isSendingChat: false,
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
      const hubActions = parseHubActionBlocks(ack.reply_text || '');
      const extraToolCalls: PiToolCall[] = [];
      let createdAnyKanban = false;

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
          for (const rawCard of rawCards) {
            const cardTitle = typeof rawCard.title === 'string' ? rawCard.title.trim() : '';
            if (!cardTitle) continue;
            const reqPayload = {
              title: cardTitle,
              description: typeof rawCard.description === 'string' ? rawCard.description : '',
              column_id: typeof rawCard.column_id === 'string' ? rawCard.column_id : 'todo',
              priority: typeof rawCard.priority === 'string' ? rawCard.priority : 'medium',
              labels: Array.isArray(rawCard.labels)
                ? rawCard.labels.filter((l): l is string => typeof l === 'string')
                : [],
              linked_files: Array.isArray(rawCard.linked_files)
                ? rawCard.linked_files.filter((f): f is string => typeof f === 'string')
                : [],
            };
            const callId = `hub-kanban-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const created = await ipc.kanbanCreateCard(reqPayload);
              createdAnyKanban = true;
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
        } else if (actionType === 'dispatch_loop') {
          const wf =
            typeof act.workflow === 'string' && act.workflow.trim()
              ? act.workflow.trim()
              : 'worker-gate-review';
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
          const fromHead = typeof act.from_head === 'boolean' ? act.from_head : true;
          const callId = `hub-loop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const argsPayload = { workflow: wf, title: loopTitle, spec_markdown: spec, max_cycles: maxCycles, from_head: fromHead };
          if (spec) {
            try {
              const run = await ipc.dispatchLoop(wf, loopTitle, spec, {
                max_cycles: maxCycles,
                from_head: fromHead,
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
        }
      }

      if (createdAnyKanban) {
        await get().refreshKanbanBoard().catch(() => {});
        get().requestOpenPanel('kanban', 'Kanban', {});
      }

      const combinedToolCalls = [...(ack.tool_calls ?? []), ...extraToolCalls];
      const assistantMsg: ChatMessage = {
        id: ack.turn_id,
        role: 'assistant',
        text: ack.reply_text,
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
            text: ack.reply_text || updated[existingIdx].text,
            mode: ack.mode,
            tool_calls:
              combinedToolCalls.length > 0 ? combinedToolCalls : existingTools,
          };
          return { chatMessages: updated, isSendingChat: false, activeTurnId: null };
        }
        return {
          chatMessages: [...s.chatMessages, assistantMsg],
          isSendingChat: false,
          activeTurnId: null,
        };
      });
    } catch (err) {
      flushPendingPiEvents();
      const errorMsg: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'system',
        text: translate(get().locale, 'chat.sendError', {
          error: err instanceof Error ? err.message : String(err),
        }),
        timestamp: new Date().toISOString(),
      };
      set((s) => ({
        chatMessages: [...s.chatMessages, errorMsg],
        isSendingChat: false,
        activeTurnId: null,
      }));
    }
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
            return { chatMessages: updated, activeTurnId: event.turn_id };
          }
          return {
            activeTurnId: event.turn_id,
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
          return { chatMessages: updated };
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
      set({
        previewStatus: status,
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
        previewLightboxOpen: false,
        chatMessages: [...s.chatMessages, errorMsg],
      }));
    }
  },

  stopPreview: async () => {
    await ipc.previewStop();
    set({ previewStatus: null, previewLightboxOpen: false });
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
