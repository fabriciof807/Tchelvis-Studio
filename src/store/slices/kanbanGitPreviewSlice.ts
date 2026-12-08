import { translate } from '../../i18n';
import { ipc } from '../../types/ipc';
import type { ChatMessage, KanbanGitPreviewSlice, WorkspaceSliceCreator } from './types';

export const createKanbanGitPreviewSlice: WorkspaceSliceCreator<KanbanGitPreviewSlice> = (
  set,
  get
) => ({
  kanbanBoard: null,
  gitBranches: null,
  branchReviewTarget: null,
  previewStatus: null,
  previewBranch: null,
  previewLightboxOpen: false,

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
    get().bumpDataVersion();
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
    get().bumpDataVersion();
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
      get().bumpDataVersion();
    } else {
      get().appendConsoleLog('warn', 'workspace', res.message);
    }
    return res;
  },

  commitGitChanges: async (message: string, stageAll = true) => {
    const res = await ipc.gitCommit(message, stageAll);
    get().appendConsoleLog(res.committed ? 'success' : 'info', 'workspace', res.message);
    await Promise.all([
      get().refreshGitBranches().catch(() => {}),
      get().refreshFileTree().catch(() => {}),
    ]);
    return res;
  },

  discardGitChanges: async (relPath?: string | null) => {
    const count = await ipc.gitDiscardChanges(relPath ?? null);
    await Promise.all([
      get().refreshGitBranches().catch(() => {}),
      get().refreshFileTree().catch(() => {}),
    ]);
    get().bumpDataVersion();
    return count;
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
});
