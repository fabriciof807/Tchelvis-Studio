import { detectProjectStackFromTree } from '../../utils/detectProjectStack';
import { loadWorkspaceFilters } from '../../lib/uiPersistence';
import {
  isSafeWorkspacePath,
  normalizeWorkspacePath,
  resolveWorkspaceFileRoute,
} from '../../lib/workspaceFileRouter';
import {
  ipc,
  type ConsoleLogEntry,
  type FileTreeNode,
  type GameEngineId,
  type NativeRunResult,
  type ProjectConfig,
  type WorkspaceInfo,
} from '../../types/ipc';
import { loadArchivedLoopRunIds } from './loopsSlice';
import { clearPendingPiEvents } from './piEventBatcher';
import {
  computeZenMode,
  type ChatMessage,
  type WorkspaceFilesSlice,
  type WorkspaceSliceCreator,
} from './types';

async function readStackMarkerContents(nodes: FileTreeNode[]): Promise<Record<string, string>> {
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
}

export const createWorkspaceFilesSlice: WorkspaceSliceCreator<WorkspaceFilesSlice> = (
  set,
  get
) => ({
  workspace: null,
  recentWorkspaces: [],
  fileTree: [],
  openTabs: [],
  focusedPanel: null,
  dirtyFiles: [],
  dirtyFilesSet: new Set<string>(),
  nativeRunning: false,
  lastNativeRun: null,
  pendingTerminalCommand: null,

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
      const markerContents = await readStackMarkerContents(tree);
      detected = detectProjectStackFromTree(tree, markerContents);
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

  consumePendingTerminalCommand: () => {
    const cmd = get().pendingTerminalCommand;
    if (cmd !== null) {
      set({ pendingTerminalCommand: null });
    }
    return cmd;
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

  openWorkspaceFile: (relPath, options) => {
    if (!isSafeWorkspacePath(relPath)) return false;
    const normalized = normalizeWorkspacePath(relPath);
    const { openMarkdownInNeovim, nvimAvailability, requestOpenPanel } = get();
    const resolved = resolveWorkspaceFileRoute(normalized, {
      preferCode: options?.preferCode,
      openMarkdownInNeovim,
      nvimAvailable: Boolean(nvimAvailability?.available),
    });
    if (options?.syncSelection !== false) {
      set({ selectedExplorerPath: normalized });
    }
    requestOpenPanel(resolved.panelType, options?.title ?? resolved.title, resolved.params);
    return true;
  },
});
