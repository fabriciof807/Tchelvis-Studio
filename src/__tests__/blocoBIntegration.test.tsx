import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useExternalFileSync } from '../hooks/useExternalFileSync';
import { ChatMarkdown } from '../components/ChatMarkdown';
import { ToastViewport } from '../components/ToastViewport';
import { BranchReviewModal } from '../components/BranchReviewModal';
import { ChatPanel } from '../panels/ChatPanel';
import { KanbanPanel } from '../panels/KanbanPanel';
import { LoopsPanel } from '../panels/LoopsPanel';
import { McpBridgesPanel } from '../panels/McpBridgesPanel';
import { useWorkspaceStore } from '../store/workspaceStore';
import {
  DEFAULT_LAYOUT_PREFS,
  DEFAULT_WORKSPACE_FILTERS,
  loadLayoutPrefs,
  loadWorkspaceFilters,
  saveLayoutPrefs,
  saveWorkspaceFilters,
} from '../lib/uiPersistence';
import { isSafeWorkspacePath, normalizeWorkspacePath } from '../lib/workspaceFileRouter';
import { emitMockEvent, ipc, type FileTreeNode } from '../types/ipc';

const MOCK_TREE: FileTreeNode[] = [
  {
    name: 'game',
    rel_path: 'game',
    is_dir: true,
    children: [
      {
        name: 'src',
        rel_path: 'game/src',
        is_dir: true,
        children: [
          { name: 'dash.ts', rel_path: 'game/src/dash.ts', is_dir: false, children: [] },
        ],
      },
    ],
  },
  {
    name: 'data',
    rel_path: 'data',
    is_dir: true,
    children: [
      { name: 'entities.json', rel_path: 'data/entities.json', is_dir: false, children: [] },
    ],
  },
  {
    name: 'gdd',
    rel_path: 'gdd',
    is_dir: true,
    children: [
      { name: 'combat.md', rel_path: 'gdd/combat.md', is_dir: false, children: [] },
    ],
  },
];

function ExternalSyncHarness({
  relPath,
  initialDirty = false,
  initialSha = 'sha-initial',
  onReload,
}: {
  relPath: string;
  initialDirty?: boolean;
  initialSha?: string;
  onReload: () => Promise<void>;
}) {
  const [dirty, setDirty] = useState(initialDirty);
  const savedShaRef = useRef(initialSha);
  const { externalConflict, clearConflict } = useExternalFileSync({
    relPath,
    enabled: true,
    isDirty: dirty,
    savedSha256Ref: savedShaRef,
    onReloadFromDisk: onReload,
  });

  return (
    <div>
      <span data-testid="sync-conflict">{externalConflict ? 'conflict' : 'clean'}</span>
      <button type="button" data-testid="sync-mark-dirty" onClick={() => setDirty(true)}>
        dirty
      </button>
      <button type="button" data-testid="sync-clear" onClick={clearConflict}>
        clear
      </button>
    </div>
  );
}

describe('Bloco B integration (B1-B5)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    useWorkspaceStore.setState({
      locale: 'pt-BR',
      workspace: {
        name: 'forja-demo',
        root_path: '/tmp/forja-demo',
        is_uninitialized: false,
        orphan_worktrees: [],
        offline_completed_runs: [],
        project_config: {
          schema_version: 1,
          engine: 'web',
          game_dir: '.',
          default_branch: 'main',
          run_command: 'npm run dev',
        },
      },
      fileTree: MOCK_TREE,
      openTabs: ['game/src/dash.ts'],
      focusedPanel: 'code:game/src/dash.ts',
      dirtyFiles: [],
      dirtyFilesSet: new Set<string>(),
      rightCollapsed: true,
      leftCollapsed: false,
      bottomCollapsed: true,
      pendingPanelRequest: null,
      pendingChatDraft: null,
      chatMessages: [],
      isSendingChat: false,
      isCancellingChat: false,
      oneShotAttachments: [],
      toasts: [],
      workspaceFilters: { ...DEFAULT_WORKSPACE_FILTERS },
      gitBranches: {
        is_git_repo: true,
        current_branch: 'feat/dash',
        is_detached: false,
        dirty_files_count: 1,
        branches: [
          { name: 'feat/dash', is_current: true, is_remote: false, last_commit_short: 'abc123' },
          { name: 'main', is_current: false, is_remote: false, last_commit_short: '111222' },
        ],
      },
      kanbanBoard: {
        schema_version: 1,
        columns: [
          { id: 'backlog', title: 'Backlog' },
          { id: 'in_progress', title: 'Em Progresso' },
          { id: 'done', title: 'Concluído' },
        ],
        cards: [
          {
            id: 'card-1',
            column_id: 'backlog',
            title: 'Ajustar dash cooldown',
            description: 'Reduzir cooldown do dash em 15%',
            priority: 'high',
            labels: ['combat'],
            linked_files: ['game/src/dash.ts'],
            loop_run_id: 'run-42',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
          },
        ],
      },
      loopRuns: [
        {
          run_id: 'run-42',
          title: 'Ajustar dash cooldown',
          workflow: 'fast-worker-reviewer',
          status: 'running',
          raw_status: 'RUNNING',
          current_cycle: 1,
          max_cycles: 3,
          stages: [],
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
      loopWorkflows: [
        {
          name: 'fast-worker-reviewer',
          source: 'project',
          description: 'Worker + Reviewer',
        },
      ],
      branchReviewTarget: null,
      mcpServers: [
        {
          id: 'godot-mcp',
          name: 'Godot MCP',
          preset: 'godot-bridge',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'godot-mcp'],
          env: {},
          enabled: true,
          status: 'connected',
          tools: [
            {
              name: 'inspect_scene',
              description: 'Inspect scene tree',
              input_schema: {
                type: 'object',
                properties: {
                  scenePath: { type: 'string' },
                  maxDepth: { type: 'number' },
                },
              },
            },
          ],
        },
      ],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('B1: auto-reloads clean buffers, ignores self-save echo, and flags conflict when dirty', async () => {
    const onReload = vi.fn().mockResolvedValue(undefined);
    const { getByTestId } = render(
      <ExternalSyncHarness relPath="game/src/dash.ts" onReload={onReload} />
    );

    // Self-save echo (same sha256) should NOT reload or flag conflict
    await act(async () => {
      emitMockEvent('fs://changed', {
        rel_path: 'game/src/dash.ts',
        kind: 'modify',
        sha256: 'sha-initial',
      });
    });
    expect(onReload).not.toHaveBeenCalled();
    expect(getByTestId('sync-conflict').textContent).toBe('clean');

    // External change on clean buffer -> auto-reloads
    await act(async () => {
      emitMockEvent('fs://changed', {
        rel_path: 'game/src/dash.ts',
        kind: 'modify',
        sha256: 'sha-external-2',
      });
    });
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
    expect(getByTestId('sync-conflict').textContent).toBe('clean');

    // External change on dirty buffer -> flags conflict without overwriting
    fireEvent.click(getByTestId('sync-mark-dirty'));
    await act(async () => {
      emitMockEvent('fs://changed', {
        rel_path: 'game/src/dash.ts',
        kind: 'modify',
        sha256: 'sha-external-3',
      });
    });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(getByTestId('sync-conflict').textContent).toBe('conflict');
  });

  it('B2: Kanban quick actions discuss in chat, send to loop with draftCardId, and cross-link with LoopsPanel', async () => {
    const { getByTestId, unmount } = render(
      <KanbanPanel {...({ params: {} } as unknown as IDockviewPanelProps)} />
    );

    // Clicking live loop badge navigates to LoopsPanel with runId
    fireEvent.click(getByTestId('kanban-card-loop-badge-card-1'));
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('loops');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({ runId: 'run-42' });

    // Clicking Discuss in Chat opens right drawer and populates pendingChatDraft
    fireEvent.click(getByTestId('kanban-discuss-chat-card-1'));
    const stAfterDiscuss = useWorkspaceStore.getState();
    expect(stAfterDiscuss.rightCollapsed).toBe(false);
    expect(stAfterDiscuss.pendingChatDraft?.text).toContain('Ajustar dash cooldown');
    expect(stAfterDiscuss.pendingChatDraft?.text).toContain('@game/src/dash.ts');

    // Clicking Send to Loop passes draftCardId
    fireEvent.click(getByTestId('kanban-send-loop-card-1'));
    const req = useWorkspaceStore.getState().pendingPanelRequest;
    expect(req?.panelType).toBe('loops');
    expect(req?.params.draftCardId).toBe('card-1');

    unmount();

    // Reverse link in LoopsPanel navigates back to Kanban with focusCardId
    const loopsView = render(
      <LoopsPanel {...({ params: { runId: 'run-42' } } as unknown as IDockviewPanelProps)} />
    );
    const reverseLink = loopsView.getByTestId('loop-linked-kanban-card');
    expect(reverseLink.textContent).toContain('Ajustar dash cooldown');
    fireEvent.click(reverseLink);
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('kanban');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({
      focusCardId: 'card-1',
    });
  });

  it('B3: ChatMarkdown copies code blocks and only opens validated workspace file paths', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const onOpenFile = vi.fn();
    const validFilePaths = new Set(['game/src/dash.ts', 'data/entities.json']);
    const md = [
      'Confira `@game/src/dash.ts` e `data/entities.json` mas não `../secret.env` ou `missing/foo.ts`.',
      '',
      '```ts',
      'export const dash = 1;',
      '```',
    ].join('\n');

    const { getAllByTestId, getByTestId } = render(
      <ChatMarkdown
        content={md}
        validFilePaths={validFilePaths}
        onOpenFile={onOpenFile}
      />
    );

    const fileLinks = getAllByTestId('chat-md-file-link');
    expect(fileLinks).toHaveLength(2);
    fireEvent.click(fileLinks[0]);
    expect(onOpenFile).toHaveBeenCalledWith('game/src/dash.ts');

    expect(isSafeWorkspacePath('../secret.env')).toBe(false);
    expect(normalizeWorkspacePath('./game/src/dash.ts')).toBe('game/src/dash.ts');

    fireEvent.click(getByTestId('chat-code-copy-btn'));
    expect(writeText).toHaveBeenCalledWith('export const dash = 1;');
  });

  it('B3: McpBridgesPanel validates custom JSON args, invokes tool with parsed args, and sends result to chat', async () => {
    const invokeSpy = vi.spyOn(ipc, 'invokeMcpTool').mockResolvedValue({
      ok: true,
      server_id: 'godot-mcp',
      tool_name: 'inspect_scene',
      output: '{"nodes":3}',
      duration_ms: 42,
    });

    const { container, getByTestId, getByText } = render(
      <McpBridgesPanel {...({ params: {} } as unknown as IDockviewPanelProps)} />
    );

    // Open args editor and enter invalid JSON
    fireEvent.click(getByTestId('mcp-tool-args-toggle-inspect_scene'));
    const textarea = getByTestId('mcp-tool-args-input-inspect_scene') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '{invalid json' } });
    expect(container.querySelector('.mcp-tool-args-error')).toBeTruthy();

    // Enter valid JSON object and run tool
    fireEvent.change(textarea, { target: { value: '{"scenePath":"res://main.tscn","maxDepth":2}' } });
    expect(container.querySelector('.mcp-tool-args-error')).toBeNull();
    fireEvent.click(getByText('Testar'));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'godot-mcp' }),
        'inspect_scene',
        '{"scenePath":"res://main.tscn","maxDepth":2}'
      );
    });

    // Send tool command to chat opens right drawer + pre-fills draft + pushes toast
    fireEvent.click(getByText('Chat'));
    expect(useWorkspaceStore.getState().rightCollapsed).toBe(false);
    expect(useWorkspaceStore.getState().pendingChatDraft?.text).toContain('inspect_scene');
    expect(useWorkspaceStore.getState().pendingChatDraft?.text).toContain('res://main.tscn');
    expect(useWorkspaceStore.getState().toasts.length).toBeGreaterThan(0);
  });

  it('B3: BranchReviewModal opens modified files in editor and disables deleted files', async () => {
    vi.spyOn(ipc, 'gitDiffBranch').mockResolvedValue({
      branch: 'feat/dash',
      base_branch: 'main',
      is_current: true,
      ahead_count: 1,
      behind_count: 0,
      uncommitted_count: 0,
      commits: ['abc123 feat: dash'],
      files: [
        { status: 'M', path: 'game/src/dash.ts' },
        { status: 'D', path: 'game/src/old.ts' },
      ],
      diff: 'diff --git a/game/src/dash.ts b/game/src/dash.ts\n+const ok = true;',
      truncated: false,
    });
    vi.spyOn(ipc, 'gitCheckBranchMerge').mockResolvedValue({
      can_merge: true,
      can_merge_cleanly: true,
      dirty_files: [],
      colliding_files: [],
      conflicting_dirty_files: [],
      requires_stash: false,
      worktree_path: null,
      branch: 'feat/dash',
    });

    useWorkspaceStore.setState({ branchReviewTarget: 'feat/dash' });

    const { getByTestId } = render(<BranchReviewModal />);
    const openModified = await waitFor(() => getByTestId('branch-open-file-game/src/dash.ts'));
    const openDeleted = getByTestId('branch-open-file-game/src/old.ts') as HTMLButtonElement;
    expect(openDeleted.disabled).toBe(true);

    fireEvent.click(openModified);
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('code');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({
      relPath: 'game/src/dash.ts',
    });
    expect(useWorkspaceStore.getState().branchReviewTarget).toBeNull();
  });

  it('B4: ChatPanel shows ambient context, auto-expands running tools, cancels turn preserving partial text, and resets session', async () => {
    const cancelSpy = vi.spyOn(ipc, 'piCancelTurn').mockResolvedValue(undefined);
    const resetSpy = vi.spyOn(ipc, 'piResetSession').mockResolvedValue({ archived_files: 1 });

    useWorkspaceStore.setState({
      rightCollapsed: false,
      dirtyFiles: ['game/src/dash.ts'],
      dirtyFilesSet: new Set(['game/src/dash.ts']),
      isSendingChat: true,
      chatMessages: [
        {
          id: 'msg-asst-1',
          role: 'assistant',
          text: 'Analisando arquivo parcial...',
          timestamp: '2026-01-01T00:00:00Z',
          tool_calls: [
            { id: 'tc-1', name: 'read_file', arguments_json: '{}', status: 'running' },
          ],
        },
      ],
    });

    const { container, getByTestId } = render(<ChatPanel />);

    // Ambient context bar renders active file, branch, and dirty count
    const ambient = getByTestId('chat-ambient-context');
    expect(ambient.textContent).toContain('dash.ts');
    expect(ambient.textContent).toContain('feat/dash');

    // Running tool group auto-expands
    const summaryBtn = container.querySelector('.tool-calls-summary');
    expect(summaryBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.tool-calls-items')).toBeTruthy();

    // Clicking Stop invokes piCancelTurn and preserves partial assistant text with cancelled badge
    fireEvent.click(getByTestId('chat-stop-btn'));
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const msg = useWorkspaceStore.getState().chatMessages[0];
      expect(msg.text).toBe('Analisando arquivo parcial...');
      expect(msg.cancelled).toBe(true);
      expect(useWorkspaceStore.getState().isSendingChat).toBe(false);
    });
    expect(getByTestId('chat-msg-cancelled')).toBeTruthy();

    // New Chat resets messages and invokes piResetSession
    fireEvent.click(getByTestId('chat-new-session-btn'));
    await waitFor(() => expect(resetSpy).toHaveBeenCalledTimes(1));
    expect(useWorkspaceStore.getState().chatMessages).toHaveLength(0);
  });

  it('B5: ToastViewport enforces max 3 visible toasts, runs action callbacks, and uiPersistence isolates workspace filters', () => {
    const actionSpy = vi.fn();
    const store = useWorkspaceStore.getState();
    store.pushToast({ kind: 'info', title: 'Toast 1' });
    store.pushToast({ kind: 'info', title: 'Toast 2' });
    store.pushToast({ kind: 'warn', title: 'Toast 3' });
    store.pushToast({
      kind: 'success',
      title: 'Toast 4',
      actionLabel: 'Abrir',
      onAction: actionSpy,
    });

    const { queryByText, getByTestId } = render(<ToastViewport />);
    expect(queryByText('Toast 1')).toBeNull();
    expect(queryByText('Toast 2')).toBeTruthy();
    expect(queryByText('Toast 3')).toBeTruthy();
    expect(queryByText('Toast 4')).toBeTruthy();

    fireEvent.click(getByTestId('toast-action-btn'));
    expect(actionSpy).toHaveBeenCalledTimes(1);
    expect(queryByText('Toast 4')).toBeNull();

    // Persistence checks
    saveLayoutPrefs({ ...DEFAULT_LAYOUT_PREFS, leftCollapsed: true, showHiddenDirs: true });
    expect(loadLayoutPrefs().leftCollapsed).toBe(true);
    expect(loadLayoutPrefs().showHiddenDirs).toBe(true);

    saveWorkspaceFilters('/tmp/project-a', {
      ...DEFAULT_WORKSPACE_FILTERS,
      kanbanPriority: 'urgent',
      explorerFormat: 'code',
    });
    saveWorkspaceFilters('/tmp/project-b', {
      ...DEFAULT_WORKSPACE_FILTERS,
      kanbanPriority: 'low',
    });

    expect(loadWorkspaceFilters('/tmp/project-a').kanbanPriority).toBe('urgent');
    expect(loadWorkspaceFilters('/tmp/project-a').explorerFormat).toBe('code');
    expect(loadWorkspaceFilters('/tmp/project-b').kanbanPriority).toBe('low');
    expect(loadWorkspaceFilters('/tmp/project-b').explorerFormat).toBe('all');
  });
});
