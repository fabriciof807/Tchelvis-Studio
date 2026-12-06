import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KanbanPanel } from '../panels/KanbanPanel';
import { LoopsPanel } from '../panels/LoopsPanel';
import { ChatPanel } from '../panels/ChatPanel';
import { useWorkspaceStore } from '../store/workspaceStore';
import {
  DEFAULT_LOCAL_LLM_URLS,
  ipc,
  resetMockPiSetup,
  type KanbanBoard,
  type LoopInspectResult,
  type LoopRunState,
} from '../types/ipc';
import { buildStudioManualSystemPrompt, renderChatHelpMarkdown } from '../chat/studioManual';

const mockPanelApi = {
  api: { id: 'test-panel', title: 'Test' },
  containerApi: {},
  params: {},
} as any;

const baseWorkspace = {
  name: 'EmberForge',
  root_path: '/tmp/ember-forge',
  is_uninitialized: false,
  project_config: {
    schema_version: 1,
    engine: 'web',
    game_dir: '.',
    default_branch: 'main',
  },
  orphan_worktrees: [],
  offline_completed_runs: [],
};

describe('Studio 6-Pillar Upgrades (Kanban columns, native tchelvis resume/inspect, Local LLM, Manual)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetMockPiSetup();
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.clear();
    }
    useWorkspaceStore.setState({
      locale: 'en',
      workspace: baseWorkspace,
      fileTree: [],
      openTabs: [],
      dirtyFiles: [],
      oneShotAttachments: [],
      chatMessages: [],
      studioManualOpen: false,
      chatBackendMode: 'cloud',
      localLlmConfig: {
        provider: 'ollama',
        baseUrls: { ...DEFAULT_LOCAL_LLM_URLS },
        model: '',
      },
      localLlmProviders: [],
      localLlmProbing: false,
      piSetupStatus: {
        pi_available: true,
        pi_bin: '/usr/local/bin/pi',
        needs_setup: false,
        first_run_completed: true,
        provider_ready: true,
        active_provider: 'openrouter',
        active_model: 'anthropic/claude-sonnet-4.5',
        configured_providers: ['openrouter'],
        available_models: ['anthropic/claude-sonnet-4.5'],
        providers: [],
      },
      piSetupOpen: false,
      isSendingChat: false,
      kanbanBoard: null,
      loopRuns: [],
      loopWorkflows: [
        {
          name: 'fast-worker-reviewer',
          description: 'Worker + reviewer gate',
          source: 'preset',
        },
      ],
      activeModalCount: 0,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('supports adding and deleting Kanban columns with card-count confirmation and last-column guard', async () => {
    const initialBoard: KanbanBoard = {
      schema_version: 1,
      columns: [
        { id: 'backlog', title: 'Backlog' },
        { id: 'todo', title: 'To Do' },
      ],
      cards: [
        {
          id: 'card-1',
          column_id: 'todo',
          title: 'Balance boss HP',
          description: 'Tune phase 2',
          priority: 'high',
          labels: ['balance'],
          linked_files: [],
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
        },
      ],
    };

    const boardAfterAdd: KanbanBoard = {
      ...initialBoard,
      columns: [...initialBoard.columns, { id: 'qa', title: 'QA' }],
    };
    const boardAfterDelete: KanbanBoard = {
      schema_version: 1,
      columns: [{ id: 'backlog', title: 'Backlog' }],
      cards: [],
    };

    vi.spyOn(ipc, 'kanbanGetBoard').mockResolvedValue(initialBoard);
    const createColSpy = vi.spyOn(ipc, 'kanbanCreateColumn').mockResolvedValue(boardAfterAdd);
    const deleteColSpy = vi.spyOn(ipc, 'kanbanDeleteColumn').mockResolvedValue(boardAfterDelete);

    render(<KanbanPanel {...mockPanelApi} />);

    await waitFor(() => {
      expect(screen.getByText('Backlog')).toBeTruthy();
      expect(screen.getByText('To Do')).toBeTruthy();
    });

    // Add a new column ("QA")
    fireEvent.click(screen.getByTestId('kanban-add-column-toolbar-btn'));
    const colInput = screen.getByTestId('kanban-new-column-input');
    fireEvent.change(colInput, { target: { value: 'QA' } });
    fireEvent.submit(screen.getByTestId('kanban-new-column-form'));

    await waitFor(() => {
      expect(createColSpy).toHaveBeenCalledWith('QA');
      expect(screen.getByText('QA')).toBeTruthy();
    });

    // Delete "To Do" column (which has 1 card) and confirm via modal
    fireEvent.click(screen.getByTestId('delete-column-btn-todo'));
    const confirmModal = await screen.findByTestId('kanban-delete-column-modal');
    expect(confirmModal.textContent).toContain('To Do');
    expect(confirmModal.textContent).toContain('1');

    fireEvent.click(screen.getByTestId('confirm-delete-column-btn'));

    await waitFor(() => {
      expect(deleteColSpy).toHaveBeenCalledWith('todo');
      expect(screen.queryByText('To Do')).toBeNull();
      expect(screen.queryByText('Balance boss HP')).toBeNull();
    });

    // Last remaining column ("Backlog") must have delete disabled
    const lastColDeleteBtn = screen.getByTestId('delete-column-btn-backlog') as HTMLButtonElement;
    expect(lastColDeleteBtn.disabled).toBe(true);
  });

  it('displays native tchelvis inspect diagnostics, resumed_from lineage, and passes native resume options', async () => {
    const escalatedRun: LoopRunState = {
      run_id: 'run-escalated-2',
      workflow: 'fast-worker-reviewer',
      title: 'Fix overheat clamp',
      status: 'escalate',
      current_cycle: 2,
      max_cycles: 3,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:05:00Z',
      branch: 'loop/run-escalated-2',
      resumed_from: 'run-parent-1',
      error: 'Reviewer escalated on heat edge case',
      files: ['src/combat.ts'],
      stages: [
        { name: 'implement', status: 'completed', verdict: 'DONE', cycle: 2 },
        { name: 'review', status: 'escalated', verdict: 'ESCALATE', cycle: 2 },
      ],
    };

    const inspectPayload: LoopInspectResult = {
      run_id: 'run-escalated-2',
      workflow: 'fast-worker-reviewer',
      status: 'escalate',
      resumed_from: 'run-parent-1',
      last_stage: 'review',
      last_outcome: 'ESCALATE',
      sandbox: 'git-worktree',
      source: 'cli',
      files: ['src/combat.ts'],
      executions_count: 2,
      resumable: true,
      stop: {
        reason: 'reviewer_escalate',
        process: { exit_code: 0 },
      },
      artifacts: [
        { name: 'review.md', path: '.loops/runs/run-escalated-2/review.md', bytes: 256 },
      ],
      logs: [
        {
          name: 'cycle-2-review.log',
          path: '.loops/runs/run-escalated-2/logs/cycle-2-review.log',
          stage_id: 'review',
          cycle: 2,
          bytes: 1024,
        },
      ],
    };

    const resumedChild: LoopRunState = {
      ...escalatedRun,
      run_id: 'run-resumed-3',
      status: 'running',
      resumed_from: 'run-escalated-2',
      error: undefined,
    };

    useWorkspaceStore.setState({ loopRuns: [escalatedRun] });
    vi.spyOn(ipc, 'listLoopRuns').mockResolvedValue([escalatedRun]);
    vi.spyOn(ipc, 'listLoopWorkflows').mockResolvedValue(useWorkspaceStore.getState().loopWorkflows);
    vi.spyOn(ipc, 'inspectLoop').mockResolvedValue(inspectPayload);
    const readArtifactSpy = vi
      .spyOn(ipc, 'readLoopArtifact')
      .mockResolvedValue('# Review\nClamp heat at maxHeat.');
    const resumeSpy = vi.spyOn(ipc, 'resumeLoop').mockResolvedValue(resumedChild);

    render(<LoopsPanel {...mockPanelApi} />);

    // Structured inspect card and resumed_from lineage badge appear
    const inspectCard = await screen.findByTestId('loop-inspect-card');
    expect(inspectCard.textContent).toContain('tchelvis inspect');
    expect(inspectCard.textContent).toContain('reviewer_escalate');
    expect(screen.getByTestId('loop-resumed-from-badge').textContent).toContain('run-parent-1');

    // Clicking artifact reads it via readLoopArtifact
    fireEvent.click(screen.getByTestId('loop-artifact-btn-review.md'));
    await waitFor(() => {
      expect(readArtifactSpy).toHaveBeenCalledWith('run-escalated-2', 'review.md');
      expect(screen.getByTestId('loop-inspector-box').textContent).toContain('Clamp heat at maxHeat.');
    });

    // Configure native resume options & trigger resumeLoop
    fireEvent.change(screen.getByTestId('resume-extra-cycles-input'), { target: { value: '2' } });
    fireEvent.click(screen.getByTestId('resume-from-stage-select'));
    const implStageOpt = screen
      .getByRole('listbox')
      .querySelector<HTMLElement>('[role="option"][data-value="implement"]');
    expect(implStageOpt).toBeTruthy();
    fireEvent.mouseDown(implStageOpt!);
    fireEvent.change(screen.getByPlaceholderText(/Optional guidance/i), {
      target: { value: 'Fix boundary test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Restart Loop' }));

    await waitFor(() => {
      expect(resumeSpy).toHaveBeenCalledWith(
        'run-escalated-2',
        'Fix boundary test',
        undefined,
        {
          extra_cycles: 2,
          from_stage: 'implement',
          note: 'Fix boundary test',
        }
      );
    });
  });

  it('serves /help zero-token manual in Chat, opens StudioManualModal, and inserts prompts', async () => {
    const piSendSpy = vi.spyOn(ipc, 'piSendMessage');
    const localChatSpy = vi.spyOn(ipc, 'localLlmChat');

    const manualCtx = {
      workspaceName: 'EmberForge',
      engine: 'web',
      currentBranch: 'main',
      kanbanColumns: [
        { id: 'backlog', title: 'Backlog' },
        { id: 'qa', title: 'QA' },
      ],
      availableWorkflows: ['fast-worker-reviewer'],
    };

    const sysPrompt = buildStudioManualSystemPrompt(manualCtx);
    expect(sysPrompt).toContain('kanban_create_column');
    expect(sysPrompt).toContain('resume_loop');
    expect(sysPrompt).toContain('qa (QA)');

    const helpMd = renderChatHelpMarkdown('en', manualCtx);
    expect(helpMd).toContain('/help');
    expect(helpMd).toContain('`qa` (QA)');

    // Execute /help via store (zero LLM calls)
    await useWorkspaceStore.getState().sendChatMessage('/help');
    expect(piSendSpy).not.toHaveBeenCalled();
    expect(localChatSpy).not.toHaveBeenCalled();

    const msgs = useWorkspaceStore.getState().chatMessages;
    const manualMsg = msgs.find((m) => m.mode === 'manual');
    expect(manualMsg).toBeTruthy();
    expect(manualMsg?.text).toContain('Capabilities Manual');

    // Render ChatPanel, open Manual modal, and click "Use in Chat"
    render(<ChatPanel />);
    fireEvent.click(screen.getByTestId('chat-manual-btn'));

    const modal = await screen.findByTestId('studio-manual-modal');
    expect(modal).toBeTruthy();

    const useButtons = screen.getAllByRole('button', { name: 'Use in Chat' });
    expect(useButtons.length).toBeGreaterThan(0);
    fireEvent.click(useButtons[0]);

    await waitFor(() => {
      expect(screen.queryByTestId('studio-manual-modal')).toBeNull();
      const textarea = screen.getByPlaceholderText(/Message Chat/i) as HTMLTextAreaElement;
      expect(textarea.value.length).toBeGreaterThan(0);
    });
  });

  it('detects local LLM providers in PiSetupWizard and routes Chat through localLlmChat without Pi setup', async () => {
    // Force Pi cloud setup to be unconfigured so we verify local mode bypasses it
    useWorkspaceStore.setState({
      piSetupStatus: {
        pi_available: false,
        pi_bin: null,
        needs_setup: true,
        first_run_completed: false,
        provider_ready: false,
        active_provider: null,
        active_model: null,
        configured_providers: [],
        available_models: [],
        providers: [],
      },
      piSetupOpen: true,
    });

    const discoverSpy = vi.spyOn(ipc, 'localLlmDiscover').mockResolvedValue([
      {
        provider: 'ollama',
        label: 'Ollama',
        base_url: 'http://127.0.0.1:11434',
        online: true,
        models: ['qwen2.5-coder:14b', 'llama3.2:latest'],
      },
      {
        provider: 'lmstudio',
        label: 'LM Studio',
        base_url: 'http://127.0.0.1:1234',
        online: false,
        models: [],
        error: 'Connection refused',
      },
      {
        provider: 'llamacpp',
        label: 'llama.cpp',
        base_url: 'http://127.0.0.1:8080',
        online: false,
        models: [],
        error: 'Connection refused',
      },
    ]);

    const localChatSpy = vi.spyOn(ipc, 'localLlmChat').mockResolvedValue({
      reply_text: 'Local model ready! Let us balance the combat entities.',
      model: 'qwen2.5-coder:14b',
      provider: 'ollama',
    });

    render(<ChatPanel />);

    // Switch to Local tab
    fireEvent.click(screen.getByTestId('chat-backend-mode-local'));

    await waitFor(() => {
      expect(discoverSpy).toHaveBeenCalled();
    });

    // Save discovered model & switch to local mode
    fireEvent.click(screen.getByTestId('local-llm-save-btn'));

    await waitFor(() => {
      const state = useWorkspaceStore.getState();
      expect(state.chatBackendMode).toBe('local');
      expect(state.localLlmConfig.model).toBe('qwen2.5-coder:14b');
      expect(state.piSetupOpen).toBe(false);
    });

    // Send a chat message — must bypass Pi setup and call localLlmChat with Studio Manual in system prompt
    await useWorkspaceStore.getState().sendChatMessage('How can you help with my game?');

    expect(localChatSpy).toHaveBeenCalledTimes(1);
    const reqArg = localChatSpy.mock.calls[0][0];
    expect(reqArg.provider).toBe('ollama');
    expect(reqArg.model).toBe('qwen2.5-coder:14b');
    expect(reqArg.system_prompt).toContain('kanban_create_column');

    const lastMsg = useWorkspaceStore.getState().chatMessages.at(-1);
    expect(lastMsg?.role).toBe('assistant');
    expect(lastMsg?.text).toContain('Local model ready!');
    expect(lastMsg?.mode).toContain('local:ollama');
  });
});
