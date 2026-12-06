import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ipc, type LoopRunState } from '../types/ipc';
import { ARCHIVED_LOOPS_STORAGE_KEY, useWorkspaceStore } from '../store/workspaceStore';
import { LoopsPanel } from '../panels/LoopsPanel';
import { SettingsModal } from '../components/SettingsModal';
import { PresetsBar } from '../docking/PresetsBar';
import { clampDrawerSizesForViewport, LoopsDrawerSection } from '../docking/DockManager';
import {
  createEmptyLoopModelPrefs,
  LOOP_MODEL_PREFS_STORAGE_KEY,
} from '../utils/loopModelCatalog';

function pickThemedOption(trigger: HTMLElement, value: string) {
  fireEvent.click(trigger);
  const listbox = screen.getByRole('listbox');
  const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));
  const match = options.find((el) => el.getAttribute('data-value') === value);
  if (!match) {
    throw new Error(
      `ThemedSelect option "${value}" not found. Available: ${options
        .map((o) => o.getAttribute('data-value'))
        .join(', ')}`
    );
  }
  fireEvent.mouseDown(match);
}

describe('Tchelvis loop IPC mocks, /loop chat command & LoopsPanel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    cleanup();
    window.localStorage.removeItem(LOOP_MODEL_PREFS_STORAGE_KEY);
    window.localStorage.removeItem(ARCHIVED_LOOPS_STORAGE_KEY);
    useWorkspaceStore.setState({
      workspace: {
        root_path: '/tmp/mock-game',
        name: 'mock-game',
        is_uninitialized: false,
        project_config: {
          schema_version: 1,
          engine: 'web',
          game_dir: 'game',
          default_branch: 'main',
        },
        orphan_worktrees: [],
        offline_completed_runs: [],
      },
      loopRuns: [],
      archivedLoopRunIds: [],
      loopWorkflows: [],
      providerDiscoveryCache: {},
      loopModelPrefs: createEmptyLoopModelPrefs(),
      chatMessages: [],
      oneShotAttachments: [],
      pendingPanelRequest: null,
      previewStatus: null,
      piSetupStatus: null,
      isSendingChat: false,
      locale: 'pt-BR',
    });
  });

  it('provides browser/Vitest mock implementations for listLoopWorkflows, checkLoop, dispatchLoop and stopLoop', async () => {
    const workflows = await ipc.listLoopWorkflows();
    expect(workflows.some((w) => w.name === 'worker-reviewer')).toBe(true);
    expect(workflows.some((w) => w.name === 'planner-worker-reviewer')).toBe(true);
    expect(workflows.some((w) => w.name === 'worker')).toBe(true);
    const wr = workflows.find((w) => w.name === 'worker-reviewer');
    expect(wr?.stages?.find((s) => s.id === 'gate')?.role).toBe('command');

    const check = await ipc.checkLoop('worker-reviewer', [
      'implement=pi:opencode-go/deepseek-v4.1-flash',
    ]);
    expect(check.ok).toBe(true);
    expect(check.workflow).toBe('worker-reviewer');

    const dispatched = await ipc.dispatchLoop(
      'worker-reviewer',
      'Adicionar dash',
      'Implementar dash com cooldown',
      {
        use_overrides: [
          'implement=pi:opencode-go/deepseek-v4.1-flash',
          'review=pi:opencode-go/hy4-flash-free',
        ],
        max_cycles: 2,
        from_head: true,
        commit_on_pass: true,
      }
    );
    expect(dispatched.status).toBe('running');
    expect(dispatched.max_cycles).toBe(2);

    const runs = await ipc.listLoopRuns();
    expect(runs.some((r) => r.run_id === dispatched.run_id)).toBe(true);

    await ipc.stopLoop(dispatched.run_id);
    const afterStop = await ipc.listLoopRuns();
    const stopped = afterStop.find((r) => r.run_id === dispatched.run_id);
    expect(stopped?.status).toBe('cancelled');
  });

  it('dispatches worker-reviewer via /loop slash command skipping command gate stage and supports --commit-on-pass', async () => {
    const mockRun: LoopRunState = {
      run_id: '20261125-030000-abcd',
      workflow: 'worker-reviewer',
      title: 'Corrigir colisão do escudo',
      status: 'running',
      raw_status: 'RUNNING',
      branch: 'loop/worker-reviewer-20261125-030000-abcd',
      worktree_path: null,
      current_stage: 'implement',
      current_cycle: 1,
      max_cycles: 3,
      created_at: '2026-11-25T03:00:00Z',
      updated_at: '2026-11-25T03:00:00Z',
      stages: [],
      files: [],
    };

    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop').mockResolvedValue(mockRun);
    const listSpy = vi.spyOn(ipc, 'listLoopRuns').mockResolvedValue([mockRun]);

    await useWorkspaceStore.getState().sendChatMessage('/loop Corrigir colisão do escudo');

    expect(dispatchSpy).toHaveBeenCalledWith(
      'worker-reviewer',
      'Corrigir colisão do escudo',
      'Corrigir colisão do escudo',
      {
        from_head: true,
        max_cycles: 3,
        use_overrides: [
          'implement=pi:opencode-go/deepseek-v4.1-flash',
          'review=pi:opencode-go/hy4-flash-free',
        ],
      }
    );
    expect(useWorkspaceStore.getState().loopRuns).toEqual([mockRun]);
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('loops');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({
      runId: mockRun.run_id,
    });
    expect(useWorkspaceStore.getState().chatMessages.some((m) => m.text.includes(mockRun.run_id))).toBe(true);

    await useWorkspaceStore
      .getState()
      .sendChatMessage('/loop --commit-on-pass Corrigir colisão do escudo');

    expect(dispatchSpy).toHaveBeenLastCalledWith(
      'worker-reviewer',
      'Corrigir colisão do escudo',
      'Corrigir colisão do escudo',
      {
        from_head: true,
        max_cycles: 3,
        commit_on_pass: true,
        use_overrides: [
          'implement=pi:opencode-go/deepseek-v4.1-flash',
          'review=pi:opencode-go/hy4-flash-free',
        ],
      }
    );

    dispatchSpy.mockRestore();
    listSpy.mockRestore();
  });

  it('renders LoopsPanel launcher, active stop button, stage details, and branch-only integrate action', async () => {
    const runningRun: LoopRunState = {
      run_id: '20261125-031000-live',
      workflow: 'worker-reviewer',
      title: 'Loop em execução',
      status: 'running',
      raw_status: 'RUNNING',
      branch: 'loop/worker-reviewer-20261125-031000-live',
      worktree_path: null,
      current_stage: 'implement',
      current_cycle: 1,
      max_cycles: 2,
      created_at: '2026-11-25T03:10:00Z',
      updated_at: '2026-11-25T03:10:05Z',
      stages: [
        {
          name: 'implement',
          role: 'worker',
          model: 'pi:opencode-go/deepseek-v4.1-flash',
          cycle: 1,
          status: 'completed',
          duration_ms: 4200,
          verdict: 'OK',
        },
      ],
      files: ['README.md'],
    };

    useWorkspaceStore.setState({ loopRuns: [runningRun] });

    const listWfSpy = vi.spyOn(ipc, 'listLoopWorkflows').mockResolvedValueOnce([
      {
        name: 'worker-reviewer',
        source: 'preset',
        description: 'Padrão',
        stages: [
          { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
          {
            id: 'gate',
            role: 'command',
            edits: false,
            verdict_gate: false,
            default_model: 'cargo test',
            model_source: 'command',
          },
          { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
        ],
      },
    ]);
    const checkSpy = vi.spyOn(ipc, 'checkLoop').mockResolvedValueOnce({
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: true,
      workflow: 'worker-reviewer',
      output: 'Workflow válido',
    });
    const stopSpy = vi.spyOn(ipc, 'stopLoop').mockResolvedValueOnce();
    const listRunsSpy = vi.spyOn(ipc, 'listLoopRuns').mockResolvedValue([runningRun]);

    render(
      React.createElement(LoopsPanel, {
        params: { runId: runningRun.run_id },
        api: {} as never,
        containerApi: {} as never,
      })
    );

    expect(screen.getByText('Loop em execução')).toBeTruthy();
    expect(screen.getByTestId('loop-live-banner')).toBeTruthy();
    expect(screen.getAllByText('Ciclo 1/2').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('loop/worker-reviewer-20261125-031000-live')).toBeTruthy();
    expect(screen.getByText('README.md')).toBeTruthy();
    expect(screen.getByText('pi:opencode-go/deepseek-v4.1-flash')).toBeTruthy();

    // Stop button should trigger ipc.stopLoop
    const stopBtn = screen.getByRole('button', { name: 'Parar Loop' });
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(stopSpy).toHaveBeenCalledWith(runningRun.run_id);
    });

    // Open launcher and run checkLoop
    const newLoopBtn = screen.getByRole('button', { name: '+ Novo Loop' });
    fireEvent.click(newLoopBtn);
    await screen.findByTestId('stage-model-row-implement');
    const gateRow = screen.getByTestId('stage-model-row-gate');
    expect(gateRow.className).toContain('stage-command-row');
    const verifyBtn = screen.getByRole('button', { name: 'Verificar' });
    fireEvent.click(verifyBtn);
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith('worker-reviewer', [
        'implement=pi:opencode-go/deepseek-v4.1-flash',
        'review=pi:opencode-go/hy4-flash-free',
      ]);
      expect(screen.getByText('Workflow válido')).toBeTruthy();
    });

    listWfSpy.mockRestore();
    checkSpy.mockRestore();
    stopSpy.mockRestore();
    listRunsSpy.mockRestore();
  });

  it('enables Approve & Integrate for completed branch-only runs without worktree_path', async () => {
    const completedBranchRun: LoopRunState = {
      run_id: '20261125-023057-eec8',
      workflow: 'fast-worker-reviewer',
      title: 'Branch-only completed run',
      status: 'completed',
      raw_status: 'PASS',
      branch: 'loop/fast-worker-reviewer-20261125-023057-eec8',
      worktree_path: null,
      current_stage: 'review',
      current_cycle: 1,
      max_cycles: 2,
      created_at: '2026-11-25T02:30:57Z',
      updated_at: '2026-11-25T02:31:32Z',
      stages: [],
      files: ['README.md'],
    };

    useWorkspaceStore.setState({ loopRuns: [completedBranchRun] });
    const checkMergeSpy = vi.spyOn(ipc, 'gitCheckWorktreeMerge').mockResolvedValueOnce({
      can_merge: true,
      can_merge_cleanly: true,
      dirty_files: [],
      colliding_files: [],
      conflicting_dirty_files: [],
      requires_stash: false,
      worktree_path: null,
      branch: completedBranchRun.branch!,
    });
    const mergeSpy = vi.spyOn(ipc, 'gitMergeWorktree').mockResolvedValueOnce({
      merged: true,
      stashed: false,
      message: 'Merged branch',
    });
    const listRunsSpy = vi.spyOn(ipc, 'listLoopRuns').mockResolvedValue([completedBranchRun]);

    render(
      React.createElement(LoopsPanel, {
        params: { runId: completedBranchRun.run_id },
        api: {} as never,
        containerApi: {} as never,
      })
    );

    const integrateBtn = screen.getByRole('button', { name: 'Aprovar & Integrar' }) as HTMLButtonElement;
    expect(integrateBtn.disabled).toBe(false);
    fireEvent.click(integrateBtn);

    await waitFor(() => {
      expect(checkMergeSpy).toHaveBeenCalledWith(completedBranchRun.run_id);
      expect(mergeSpy).toHaveBeenCalledWith(completedBranchRun.run_id, false);
    });

    checkMergeSpy.mockRestore();
    mergeSpy.mockRestore();
    listRunsSpy.mockRestore();
  });

  it('inspects workflow stages including command gate, supports live check & confirm models, and validates verdict-gate last stage', async () => {
    const details = await ipc.inspectLoopWorkflow('planner-worker-reviewer');
    expect(details.workflow.stages?.map((s) => s.id)).toEqual([
      'plan',
      'implement',
      'gate',
      'review',
    ]);
    expect(details.workflow.stages?.[2]?.role).toBe('command');
    expect(details.workflow.stages?.[3]?.verdict_gate).toBe(true);

    await expect(
      ipc.createLoopWorkflow('bad-ending-wf', ['planner', 'worker'])
    ).rejects.toThrow();

    const created = await ipc.createLoopWorkflow('custom-staged-wf', [
      'planner',
      'worker',
      'worker',
      'reviewer',
    ]);
    expect(created.stages?.map((s) => s.id)).toEqual([
      'planner',
      'worker',
      'worker-2',
      'reviewer',
    ]);

    const liveCheck = await ipc.checkLoop('custom-staged-wf', ['worker=pi:opencode-go/deepseek-v4.1-flash'], true);
    expect(liveCheck.ok).toBe(true);
    expect(liveCheck.output).toContain('--live');

    const confirmMsg = await ipc.confirmLoopModels('custom-staged-wf');
    expect(confirmMsg).toContain('custom-staged-wf');
  });

  it('dispatches /loop with stage-specific overrides and omits stages with configured defaults', async () => {
    const mockRun: LoopRunState = {
      run_id: '20261202-010000-plan',
      workflow: 'planner-worker-tester-critic',
      title: 'Adicionar testes de colisão',
      status: 'running',
      raw_status: 'RUNNING',
      branch: 'loop/planner-worker-tester-critic-20261202-010000-plan',
      worktree_path: null,
      current_stage: 'plan',
      current_cycle: 1,
      max_cycles: 3,
      created_at: '2026-12-02T01:00:00Z',
      updated_at: '2026-12-02T01:00:00Z',
      stages: [],
      files: [],
    };

    useWorkspaceStore.setState({
      piSetupStatus: {
        pi_available: true,
        pi_bin: 'pi',
        first_run_completed: true,
        needs_setup: false,
        active_provider: 'anthropic',
        active_model: 'claude-sonnet-4-5',
        provider_ready: true,
        configured_providers: ['anthropic'],
        providers: [],
        available_models: ['claude-sonnet-4-5'],
      },
    });

    const inspectSpy = vi.spyOn(ipc, 'inspectLoopWorkflow').mockResolvedValueOnce({
      workflow: {
        name: 'planner-worker-tester-critic',
        source: 'preset',
        description: '',
        stages: [
          {
            id: 'plan',
            role: 'planner',
            edits: false,
            verdict_gate: false,
            default_model: 'claude:sonnet',
            model_source: 'global',
          },
          { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
          { id: 'test', role: 'tester', edits: true, verdict_gate: false },
          { id: 'audit', role: 'critic', edits: false, verdict_gate: true },
        ],
      },
      models_configured: false,
      pending_confirmation: false,
      warnings: [],
      raw_models_output: '',
    });
    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop').mockResolvedValueOnce(mockRun);
    const listSpy = vi.spyOn(ipc, 'listLoopRuns').mockResolvedValueOnce([mockRun]);

    await useWorkspaceStore
      .getState()
      .sendChatMessage('/loop --workflow planner-worker-tester-critic Adicionar testes de colisão');

    expect(inspectSpy).toHaveBeenCalledWith('planner-worker-tester-critic');
    expect(dispatchSpy).toHaveBeenCalledWith(
      'planner-worker-tester-critic',
      'Adicionar testes de colisão',
      'Adicionar testes de colisão',
      {
        from_head: true,
        max_cycles: 3,
        use_overrides: [
          'implement=pi:anthropic/claude-sonnet-4-5',
          'test=pi:anthropic/claude-sonnet-4-5',
          'audit=pi:anthropic/claude-sonnet-4-5',
        ],
      }
    );

    inspectSpy.mockRestore();
    dispatchSpy.mockRestore();
    listSpy.mockRestore();
  });

  it('clamps drawer widths proportionally on half-screen viewports', () => {
    const clamped = clampDrawerSizesForViewport({ left: 320, right: 420, bottom: 220 }, 760);
    expect(760 - 44 - clamped.left - clamped.right).toBeGreaterThanOrEqual(280);
    expect(760 - 44 - 8 - clamped.left - clamped.right).toBeGreaterThanOrEqual(280);
    expect(clamped.left).toBeGreaterThanOrEqual(160);
    expect(clamped.right).toBeGreaterThanOrEqual(220);

    const rightOnly = clampDrawerSizesForViewport(
      { left: 320, right: 420, bottom: 220 },
      760,
      { leftCollapsed: true, rightCollapsed: false }
    );
    expect(760 - 44 - 4 - rightOnly.right).toBeGreaterThanOrEqual(280);
    expect(rightOnly.right).toBe(420);

    const wide = clampDrawerSizesForViewport({ left: 260, right: 360, bottom: 220 }, 1600);
    expect(wide.left).toBe(260);
    expect(wide.right).toBe(360);
  });

  it('shows clickable running-loop pill in PresetsBar only while a loop is running', () => {
    const completedRun: LoopRunState = {
      run_id: 'run-done',
      workflow: 'fast-worker-reviewer',
      title: 'Done run',
      status: 'completed',
      created_at: '2026-12-02T00:00:00Z',
      updated_at: '2026-12-02T00:05:00Z',
      stages: [],
    };
    useWorkspaceStore.setState({ loopRuns: [completedRun], pendingPanelRequest: null });

    const { rerender } = render(
      React.createElement(PresetsBar, {
        onApplyPresetLayout: () => {},
        onResetDefaultLayout: () => {},
        onOpenSettings: () => {},
      })
    );
    expect(screen.queryByTestId('running-loops-pill')).toBeNull();

    const runningRun: LoopRunState = {
      ...completedRun,
      run_id: 'run-active-1',
      title: 'Implementar inventário',
      status: 'running',
      current_stage: 'implement',
      current_cycle: 1,
      max_cycles: 3,
    };
    act(() => {
      useWorkspaceStore.setState({ loopRuns: [runningRun, completedRun] });
    });

    rerender(
      React.createElement(PresetsBar, {
        onApplyPresetLayout: () => {},
        onResetDefaultLayout: () => {},
        onOpenSettings: () => {},
      })
    );
    const pill = screen.getByTestId('running-loops-pill');
    expect(pill.textContent).toContain('Loop rodando');
    fireEvent.click(pill);
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('loops');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({
      runId: 'run-active-1',
    });
  });

  it('dynamically builds per-stage model selectors for non-default workflows and supports --live + repo confirm in LoopCreateModal', async () => {
    useWorkspaceStore.setState({
      loopRuns: [],
      piSetupStatus: {
        pi_available: true,
        pi_bin: 'pi',
        first_run_completed: true,
        needs_setup: false,
        active_provider: 'anthropic',
        active_model: 'claude-sonnet-4-5',
        provider_ready: true,
        configured_providers: ['anthropic'],
        providers: [
          {
            id: 'anthropic',
            label: 'Anthropic',
            supports_api_key: true,
            supports_oauth: true,
            configured: true,
            auth_type: 'api_key',
            env_var_hint: 'ANTHROPIC_API_KEY',
            suggested_models: ['claude-sonnet-4-5', 'claude-haiku-5-5'],
          },
        ],
        available_models: ['claude-sonnet-4-5', 'claude-haiku-5-5'],
      },
    });

    const listWfSpy = vi.spyOn(ipc, 'listLoopWorkflows').mockResolvedValue([
      {
        name: 'fast-worker-reviewer',
        source: 'preset',
        description: 'Rápido',
        stages: [
          { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
          { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
        ],
      },
      {
        name: 'my-custom-flow',
        source: 'local',
        description: 'Custom',
        stages: [
          { id: 'planner', role: 'planner', edits: false, verdict_gate: false },
          { id: 'worker', role: 'worker', edits: true, verdict_gate: false },
          { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
        ],
      },
    ]);

    const inspectSpy = vi.spyOn(ipc, 'inspectLoopWorkflow').mockImplementation(async (wf) => {
      if (wf === 'my-custom-flow') {
        return {
          workflow: {
            name: 'my-custom-flow',
            source: 'local',
            description: 'Custom',
            stages: [
              { id: 'planner', role: 'planner', edits: false, verdict_gate: false },
              {
                id: 'worker',
                role: 'worker',
                edits: true,
                verdict_gate: false,
                default_model: 'pi:anthropic/claude-sonnet-4-5',
                model_source: 'projeto',
              },
              { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
            ],
          },
          models_configured: false,
          pending_confirmation: true,
          warnings: [],
          raw_models_output: 'Confirmação pendente',
        };
      }
      return {
        workflow: {
          name: 'fast-worker-reviewer',
          source: 'preset',
          description: 'Rápido',
          stages: [
            { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
            { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
          ],
        },
        models_configured: false,
        pending_confirmation: false,
        warnings: [],
        raw_models_output: '',
      };
    });

    const checkSpy = vi.spyOn(ipc, 'checkLoop').mockResolvedValue({
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: true,
      workflow: 'my-custom-flow',
      output: 'Validado com --live',
    });
    const confirmSpy = vi.spyOn(ipc, 'confirmLoopModels').mockResolvedValue('Confirmado!');
    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop').mockResolvedValue({
      run_id: 'custom-run-1',
      workflow: 'my-custom-flow',
      title: 'Custom task',
      status: 'running',
      created_at: '2026-12-02T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      stages: [],
    });

    render(
      React.createElement(LoopsPanel, {
        params: {},
        api: {} as never,
        containerApi: {} as never,
      })
    );

    const newLoopBtn = screen.getAllByRole('button', { name: /\+ Novo Loop/i })[0];
    fireEvent.click(newLoopBtn);

    const wfSelect = await screen.findByLabelText('Loop');
    await waitFor(() => {
      fireEvent.click(wfSelect);
      const listbox = screen.getByRole('listbox');
      const opt = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]')).find(
        (el) => el.getAttribute('data-value') === 'my-custom-flow'
      );
      expect(opt).toBeTruthy();
      fireEvent.mouseDown(opt!);
    });

    await waitFor(() => {
      expect(screen.getByTestId('stage-model-row-planner')).toBeTruthy();
      expect(screen.getByTestId('stage-model-row-worker')).toBeTruthy();
      expect(screen.getByTestId('stage-model-row-reviewer')).toBeTruthy();
    });

    // Pending confirmation quick-action button should appear and call confirmLoopModels
    const confirmBtn = screen.getByRole('button', { name: 'Confirmar Modelos do Repo' });
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith('my-custom-flow');
    });

    // Toggle --live and click Verificar
    const liveCheckbox = screen.getByLabelText(/Teste live/i);
    fireEvent.click(liveCheckbox);
    const verifyBtn = screen.getByRole('button', { name: 'Verificar' });
    fireEvent.click(verifyBtn);
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith(
        'my-custom-flow',
        expect.arrayContaining([
          'planner=pi:anthropic/claude-sonnet-4-5',
          'reviewer=pi:anthropic/claude-sonnet-4-5',
        ]),
        true
      );
      expect(screen.getByText('tchelvis disponível')).toBeTruthy();
      expect(screen.getByText('auto_approve_in_sandbox: ativo')).toBeTruthy();
    });

    // Fill prompt and dispatch: must NOT send implement= or review=
    const promptInput = screen.getByPlaceholderText('Descreva a tarefa em Markdown...');
    fireEvent.change(promptInput, { target: { value: 'Implementar sistema de save' } });
    const startBtn = screen.getByRole('button', { name: 'Iniciar Loop' });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(
        'my-custom-flow',
        'Implementar sistema de save',
        'Implementar sistema de save',
        expect.objectContaining({
          use_overrides: [
            'planner=pi:anthropic/claude-sonnet-4-5',
            'reviewer=pi:anthropic/claude-sonnet-4-5',
          ],
        })
      );
    });

    listWfSpy.mockRestore();
    inspectSpy.mockRestore();
    checkSpy.mockRestore();
    confirmSpy.mockRestore();
    dispatchSpy.mockRestore();
  });

  it('enforces verdict-gate last stage in WorkflowCreateModal', async () => {
    useWorkspaceStore.setState({ loopRuns: [] });
    const createWfSpy = vi.spyOn(ipc, 'createLoopWorkflow').mockResolvedValue({
      name: 'gated-flow',
      source: 'local',
      description: 'Fluxo',
      stages: [
        { id: 'worker', role: 'worker', edits: true, verdict_gate: false },
        { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
      ],
    });

    render(
      React.createElement(LoopsPanel, {
        params: {},
        api: {} as never,
        containerApi: {} as never,
      })
    );

    const newWfBtn = screen.getByRole('button', { name: /\+ Criar Workflow/i });
    fireEvent.click(newWfBtn);

    const slugInput = await screen.findByPlaceholderText('fast-gameplay-loop');
    fireEvent.change(slugInput, { target: { value: 'gated-flow' } });

    // Remove the default reviewer stage so last stage becomes 'worker' (invalid)
    const removeButtons = screen.getAllByTitle('Remove');
    fireEvent.click(removeButtons[removeButtons.length - 1]);

    expect(
      screen.getByText('A última etapa precisa ser um portão de veredito (reviewer ou critic).')
    ).toBeTruthy();
    const submitBtn = screen.getByRole('button', {
      name: 'Salvar Workflow Local',
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Click quick "+ Adicionar Reviewer no fim" helper
    const addGateBtn = screen.getByRole('button', { name: '+ Adicionar Reviewer no fim' });
    fireEvent.click(addGateBtn);

    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(createWfSpy).toHaveBeenCalledWith('gated-flow', ['worker', 'reviewer'], null);
    });

    createWfSpy.mockRestore();
  });

  it('prevents stale workflow inspection race and keeps newly created workflow selected', async () => {
    useWorkspaceStore.setState({ loopRuns: [], activeModalCount: 0 });

    const listWfSpy = vi.spyOn(ipc, 'listLoopWorkflows').mockResolvedValue([
      {
        name: 'fast-worker-reviewer',
        source: 'preset',
        description: 'Rápido',
        stages: [
          { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
          { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
        ],
      },
      {
        name: 'custom-flow',
        source: 'local',
        description: 'Custom',
        stages: [
          { id: 'planner', role: 'planner', edits: false, verdict_gate: false },
          { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
        ],
      },
    ]);

    let resolveSlowA!: (val: Awaited<ReturnType<typeof ipc.inspectLoopWorkflow>>) => void;
    let resolveB!: (val: Awaited<ReturnType<typeof ipc.inspectLoopWorkflow>>) => void;

    const inspectSpy = vi.spyOn(ipc, 'inspectLoopWorkflow').mockImplementation((wf) => {
      if (wf === 'fast-worker-reviewer') {
        return new Promise((res) => {
          resolveSlowA = res;
        });
      }
      return new Promise((res) => {
        resolveB = res;
      });
    });

    render(
      React.createElement(LoopsPanel, {
        params: {},
        api: {} as never,
        containerApi: {} as never,
      })
    );

    fireEvent.click(screen.getAllByRole('button', { name: /\+ Novo Loop/i })[0]);
    const wfSelect = await screen.findByLabelText('Loop');
    await waitFor(() => {
      expect(wfSelect.getAttribute('data-value')).toBe('fast-worker-reviewer');
    });

    // While fast-worker-reviewer is still inspecting, submit must be disabled
    const startBtnWhileInspecting = screen.getByRole('button', {
      name: 'Iniciar Loop',
    }) as HTMLButtonElement;
    expect(startBtnWhileInspecting.disabled).toBe(true);

    // Switch immediately to custom-flow before fast-worker-reviewer resolves
    pickThemedOption(wfSelect, 'custom-flow');

    // Even before resolveB, stale fast-worker-reviewer stages must NOT stay visible
    expect(screen.queryByTestId('stage-model-row-implement')).toBeNull();
    expect(screen.getByTestId('stage-model-row-planner')).toBeTruthy();

    // Resolve B first, then resolve slower A out of order
    await act(async () => {
      resolveB({
        workflow: {
          name: 'custom-flow',
          source: 'local',
          description: 'Custom',
          stages: [
            { id: 'planner', role: 'planner', edits: false, verdict_gate: false },
            { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
          ],
        },
        models_configured: false,
        pending_confirmation: false,
        warnings: [],
        raw_models_output: '',
      });
    });

    await act(async () => {
      resolveSlowA({
        workflow: {
          name: 'fast-worker-reviewer',
          source: 'preset',
          description: 'Rápido',
          stages: [
            { id: 'implement', role: 'worker', edits: true, verdict_gate: false },
            { id: 'review', role: 'reviewer', edits: false, verdict_gate: true },
          ],
        },
        models_configured: false,
        pending_confirmation: false,
        warnings: [],
        raw_models_output: '',
      });
    });

    // Slower A response must be ignored; custom-flow stages stay active
    expect(screen.getByTestId('stage-model-row-planner')).toBeTruthy();
    expect(screen.queryByTestId('stage-model-row-implement')).toBeNull();

    // Now test creating a new workflow stays selected even if listLoopWorkflows is slow
    const createWfSpy = vi.spyOn(ipc, 'createLoopWorkflow').mockResolvedValue({
      name: 'brand-new-wf',
      source: 'local',
      description: 'New',
      stages: [
        { id: 'worker', role: 'worker', edits: true, verdict_gate: false },
        { id: 'reviewer', role: 'reviewer', edits: false, verdict_gate: true },
      ],
    });
    listWfSpy.mockImplementation(
      () =>
        new Promise(() => {
          // Never resolves during this check
        })
    );

    fireEvent.click(screen.getAllByRole('button', { name: /\+ Criar Workflow/i })[0]);
    fireEvent.change(screen.getByPlaceholderText('fast-gameplay-loop'), {
      target: { value: 'brand-new-wf' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar Workflow Local' }));

    await waitFor(() => {
      const selectAfterCreate = screen.getByLabelText('Loop');
      expect(selectAfterCreate.getAttribute('data-value')).toBe('brand-new-wf');
    });

    listWfSpy.mockRestore();
    inspectSpy.mockRestore();
    createWfSpy.mockRestore();
  });

  it('keeps activeModalCount stable during 1s timer ticks, preserves selected run on polling, and clears Kanban draft after close', async () => {
    const run1: LoopRunState = {
      run_id: 'run-1',
      workflow: 'fast-worker-reviewer',
      title: 'Run Um',
      status: 'running',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      stages: [],
    };
    const run2: LoopRunState = {
      run_id: 'run-2',
      workflow: 'fast-worker-reviewer',
      title: 'Run Dois',
      status: 'completed',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      stages: [],
    };

    useWorkspaceStore.setState({ loopRuns: [run1, run2], activeModalCount: 0 });
    const modalCountsObserved: number[] = [];
    const unsub = useWorkspaceStore.subscribe((st) => {
      modalCountsObserved.push(st.activeModalCount);
    });

    vi.useFakeTimers();
    try {
      render(
        React.createElement(LoopsPanel, {
          params: { runId: 'run-1', draftTitle: 'Draft Card', draftSpec: 'Draft Spec' },
          api: {} as never,
          containerApi: {} as never,
        })
      );

      // Modal opened from Kanban draft; activeModalCount should be 1
      expect(useWorkspaceStore.getState().activeModalCount).toBe(1);
      expect((screen.getByPlaceholderText('Ex: Implementar dash do jogador') as HTMLInputElement).value).toBe('Draft Card');

      modalCountsObserved.length = 0;
      act(() => {
        vi.advanceTimersByTime(3100);
      });
      // Elapsed 1s timer ticks must NOT drop activeModalCount to 0
      expect(modalCountsObserved.some((c) => c === 0)).toBe(false);
      expect(useWorkspaceStore.getState().activeModalCount).toBe(1);

      // Close modal and reopen via + Novo Loop: Kanban draft must be cleared
      fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
      expect(useWorkspaceStore.getState().activeModalCount).toBe(0);
      fireEvent.click(screen.getByRole('button', { name: '+ Novo Loop' }));
      expect((screen.getByPlaceholderText('Ex: Implementar dash do jogador') as HTMLInputElement).value).toBe('');
      fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));

      // Switch selected run to run-2, then simulate 3s loopRuns refresh
      const runSelector = screen.getAllByRole('combobox')[0];
      pickThemedOption(runSelector, 'run-2');
      expect(screen.getByText('Run Dois')).toBeTruthy();

      act(() => {
        useWorkspaceStore.setState({
          loopRuns: [{ ...run1, updated_at: new Date().toISOString() }, run2],
        });
      });
      // Must NOT snap back to run-1!
      expect(screen.getByText('Run Dois')).toBeTruthy();
    } finally {
      vi.useRealTimers();
      unsub();
    }
  });

  it('portals LoopCreateModal and WorkflowCreateModal to document.body and auto-discovers models when selecting a provider', async () => {
    const discoverSpy = vi.spyOn(ipc, 'discoverProviderModels').mockImplementation(async (prov) => {
      if (prov === 'opencode') {
        return {
          provider: 'opencode',
          models: ['anthropic/claude-opus-4-1', 'openai/gpt-5'],
          source: 'cli',
          cli_available: true,
          note: null,
        };
      }
      if (prov === 'claude') {
        return {
          provider: 'claude',
          models: ['sonnet', 'opus'],
          source: 'hybrid',
          cli_available: true,
          note: null,
        };
      }
      return {
        provider: prov,
        models: ['pi:opencode-go/deepseek-v4.1-flash'],
        source: 'fallback',
        cli_available: true,
        note: null,
      };
    });
    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop');

    try {
      const { container } = render(
        React.createElement(LoopsPanel, {
          params: {},
          api: {} as never,
          containerApi: {} as never,
        })
      );

      // Open + Novo Loop modal
      fireEvent.click(screen.getAllByRole('button', { name: /\+ Novo Loop/i })[0]);
      const loopBackdrop = await screen.findByTestId('loop-create-modal-backdrop');
      // Modal must be portaled directly into document.body (outside panel container)
      expect(loopBackdrop.parentElement).toBe(document.body);
      expect(container.contains(loopBackdrop)).toBe(false);

      // Switch implement stage provider to opencode -> triggers automatic discovery
      const implCliSelect = await screen.findByLabelText('implement CLI');
      pickThemedOption(implCliSelect, 'opencode');

      await waitFor(() => {
        expect(discoverSpy).toHaveBeenCalledWith('opencode');
      });

      const implModelSelect = await screen.findByLabelText('implement model');
      await waitFor(() => {
        expect(screen.getByTestId('stage-discovery-badge-implement').textContent).toContain(
          'CLI local · 2'
        );
      });

      // Open themed model dropdown and verify discovered options are rendered cleanly
      fireEvent.click(implModelSelect);
      const implListbox = screen.getByRole('listbox');
      const implOptionValues = Array.from(
        implListbox.querySelectorAll<HTMLElement>('[role="option"]')
      ).map((o) => o.getAttribute('data-value'));
      expect(implOptionValues).toContain('anthropic/claude-opus-4-1');
      expect(implOptionValues).toContain('openai/gpt-5');

      // Pick discovered model for implement
      const opusOpt = Array.from(
        implListbox.querySelectorAll<HTMLElement>('[role="option"]')
      ).find((o) => o.getAttribute('data-value') === 'anthropic/claude-opus-4-1');
      fireEvent.mouseDown(opusOpt!);

      // Switch review stage to claude, pick Custom, and enter custom model ID
      const reviewCliSelect = screen.getByLabelText('review CLI');
      pickThemedOption(reviewCliSelect, 'claude');
      await waitFor(() => {
        expect(discoverSpy).toHaveBeenCalledWith('claude');
      });
      const reviewModelSelect = screen.getByLabelText('review model');
      pickThemedOption(reviewModelSelect, '__custom_model__');
      const customInput = screen.getByPlaceholderText('modelo opcional (padrão da CLI)');
      fireEvent.change(customInput, { target: { value: 'claude-haiku-4-5' } });

      // Verify command gate stage is rendered read-only and toggle --commit-on-pass
      const gateRow = screen.getByTestId('stage-model-row-gate');
      expect(gateRow.className).toContain('stage-command-row');
      const commitOnPassCheckbox = screen.getByTestId('loop-commit-on-pass-checkbox');
      fireEvent.click(commitOnPassCheckbox);

      // Dispatch and verify overrides include discovered + custom models (without gate=) and commit_on_pass
      const promptInput = screen.getByPlaceholderText('Descreva a tarefa em Markdown...');
      fireEvent.change(promptInput, { target: { value: 'Testar descoberta de modelos' } });
      fireEvent.click(screen.getByRole('button', { name: 'Iniciar Loop' }));

      await waitFor(() => {
        expect(dispatchSpy).toHaveBeenCalledWith(
          'worker-reviewer',
          'Testar descoberta de modelos',
          'Testar descoberta de modelos',
          expect.objectContaining({
            commit_on_pass: true,
            use_overrides: [
              'implement=opencode:anthropic/claude-opus-4-1',
              'review=claude:claude-haiku-4-5',
            ],
          })
        );
      });

      // Also verify WorkflowCreateModal portals to document.body
      fireEvent.click(screen.getAllByRole('button', { name: /\+ Criar Workflow/i })[0]);
      const wfBackdrop = await screen.findByTestId('workflow-create-modal-backdrop');
      expect(wfBackdrop.parentElement).toBe(document.body);
      expect(container.contains(wfBackdrop)).toBe(false);
    } finally {
      discoverSpy.mockRestore();
      dispatchSpy.mockRestore();
    }
  });

  it('includes a simulated ESCALATE run in browser mock mode and supports diagnostic inspection, restart, and ESCALATE simulation in LoopsPanel', async () => {
    const initialRuns = await ipc.listLoopRuns();
    const escalatedRun = initialRuns.find(
      (r) => r.status === 'escalated' || r.raw_status === 'ESCALATE'
    );
    expect(escalatedRun).toBeTruthy();

    const specText = await ipc.readLoopSpec(escalatedRun!.run_id);
    expect(specText.length).toBeGreaterThan(10);

    const reportHtml = await ipc.readLoopReport(escalatedRun!.run_id);
    expect(reportHtml).toContain('ESCALATE');

    useWorkspaceStore.setState({
      loopRuns: initialRuns,
      rightCollapsed: true,
    });

    const checkSpy = vi.spyOn(ipc, 'checkLoop').mockResolvedValue({
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: true,
      workflow: escalatedRun!.workflow,
      output: 'Workflow fast-worker-reviewer validado.',
    });
    const sendChatSpy = vi
      .spyOn(useWorkspaceStore.getState(), 'sendChatMessage')
      .mockResolvedValue();

    render(
      React.createElement(LoopsPanel, {
        params: { runId: escalatedRun!.run_id },
        api: {} as never,
        containerApi: {} as never,
      })
    );

    // Diagnostic & recovery banner should appear for ESCALATE run
    const recoveryBanner = screen.getByTestId('loop-recovery-banner');
    expect(recoveryBanner.textContent).toContain('ESCALATE');

    // Click changed file chip -> requests opening file in Studio editor
    const fileChip = screen.getByRole('button', { name: 'game/src/heatSystem.ts' });
    fireEvent.click(fileChip);
    expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('code');
    expect(useWorkspaceStore.getState().pendingPanelRequest?.params).toEqual({
      relPath: 'game/src/heatSystem.ts',
    });

    // Click Verify Workflow inline
    fireEvent.click(screen.getByTestId('verify-workflow-btn'));
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith(escalatedRun!.workflow, [], false);
      expect(screen.getByTestId('inline-workflow-check').textContent).toContain(
        'Workflow fast-worker-reviewer validado.'
      );
    });

    // Click Verify Report -> renders sandboxed diagnostic iframe
    fireEvent.click(screen.getByTestId('verify-report-btn'));
    await waitFor(() => {
      expect(screen.getByTitle(`report-${escalatedRun!.run_id}`)).toBeTruthy();
    });

    // Click View Logs -> renders inline tchelvis logs viewer
    fireEvent.click(screen.getByTestId('view-loop-logs-btn'));
    await waitFor(() => {
      const box = screen.getByTestId('loop-inspector-box');
      expect(box.textContent).toContain('VERDICT: RETRY');
    });

    // Click View Branch Diff -> renders git diff viewer
    fireEvent.click(screen.getByTestId('view-loop-diff-btn'));
    await waitFor(() => {
      const box = screen.getByTestId('loop-inspector-box');
      expect(box.textContent).toContain('diff --git');
    });

    // Click Analyze in Chat -> expands right drawer, attaches changed files, sends diagnostic prompt
    fireEvent.click(screen.getByTestId('analyze-in-chat-btn'));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().rightCollapsed).toBe(false);
      expect(
        useWorkspaceStore
          .getState()
          .oneShotAttachments.some((a) => a.image_path === 'game/src/heatSystem.ts')
      ).toBe(true);
      expect(sendChatSpy).toHaveBeenCalledWith(expect.stringContaining(escalatedRun!.run_id));
    });

    // Click Edit & Restart -> opens LoopCreateModal pre-filled with original spec + diagnostic
    fireEvent.click(screen.getByTestId('edit-restart-loop-btn'));
    const titleInput = (await screen.findByPlaceholderText(
      'Ex: Implementar dash do jogador'
    )) as HTMLInputElement;
    expect(titleInput.value).toBe(escalatedRun!.title);
    const specTextarea = screen.getByPlaceholderText(
      'Descreva a tarefa em Markdown...'
    ) as HTMLTextAreaElement;
    expect(specTextarea.value).toContain(escalatedRun!.run_id);
    const modalBackdrop = screen.getByTestId('loop-create-modal-backdrop');
    const modalCloseBtn = modalBackdrop.querySelector('button[aria-label="Fechar"]') as HTMLButtonElement;
    expect(modalCloseBtn).toBeTruthy();
    fireEvent.click(modalCloseBtn);

    // Enter extra guidance and click Restart Loop (1-click resume)
    const guidanceInput = screen.getByPlaceholderText(/Instrução opcional/i);
    fireEvent.change(guidanceInput, {
      target: { value: 'Garantir decay constante mesmo durante stun' },
    });
    fireEvent.click(screen.getByTestId('restart-loop-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('loop-live-banner')).toBeTruthy();
    });

    // Now simulate ESCALATE on the running loop directly from the UI
    fireEvent.click(screen.getByTestId('simulate-escalate-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('loop-recovery-banner')).toBeTruthy();
    });

    checkSpy.mockRestore();
    sendChatSpy.mockRestore();
  });

  it('provides branch autocomplete in LoopCreateModal and auto-creates missing branches on dispatch', async () => {
    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop');

    useWorkspaceStore.setState({
      loopRuns: [],
      gitBranches: {
        is_git_repo: true,
        current_branch: 'main',
        is_detached: false,
        dirty_files_count: 0,
        branches: [
          { name: 'main', is_current: true, is_remote: false, last_commit_short: '111aaaa' },
          { name: 'feat/combat-ai', is_current: false, is_remote: false, last_commit_short: '222bbbb' },
        ],
      },
    });

    render(
      React.createElement(LoopsPanel, {
        params: {},
        api: {} as never,
        containerApi: {} as never,
      })
    );

    fireEvent.click(screen.getAllByRole('button', { name: /\+ Novo Loop/i })[0]);
    const fromRefInput = (await screen.findByTestId('loop-from-ref-input')) as HTMLInputElement;

    // Focus opens autocomplete dropdown with existing branches
    fireEvent.focus(fromRefInput);
    expect(screen.getByTestId('loop-from-ref-dropdown')).toBeTruthy();
    expect(screen.getByTestId('loop-from-ref-option-main')).toBeTruthy();

    // Filter and pick an existing branch
    fireEvent.change(fromRefInput, { target: { value: 'main' } });
    fireEvent.mouseDown(screen.getByTestId('loop-from-ref-option-main'));
    expect(fromRefInput.value).toBe('main');
    expect(screen.queryByTestId('loop-from-ref-dropdown')).toBeNull();

    // Invalid branch syntax shows error hint and prevents dispatch
    fireEvent.change(fromRefInput, { target: { value: 'invalid branch' } });
    expect(screen.getByTestId('loop-from-ref-invalid-hint')).toBeTruthy();

    // Non-existent valid branch shows auto-create option & hint, then auto-creates on submit
    const newBranch = 'feat/auto-created-loop-base';
    fireEvent.change(fromRefInput, { target: { value: newBranch } });
    expect(screen.getByTestId('loop-from-ref-create-option')).toBeTruthy();
    expect(screen.getByTestId('loop-from-ref-autocreate-hint').textContent).toContain(newBranch);

    const promptInput = screen.getByPlaceholderText('Descreva a tarefa em Markdown...');
    fireEvent.change(promptInput, { target: { value: 'Criar boss arena na nova branch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar Loop' }));

    await waitFor(() => {
      expect(dispatchSpy).toHaveBeenCalledWith(
        'worker-reviewer',
        'Criar boss arena na nova branch',
        'Criar boss arena na nova branch',
        expect.objectContaining({
          from_head: false,
          from_ref: newBranch,
        })
      );
    });

    const branchesAfter = await ipc.gitListBranches();
    expect(branchesAfter.branches.some((b) => b.name === newBranch)).toBe(true);

    dispatchSpy.mockRestore();
  });

  it('toggles models ON/OFF and adds custom models from + New Loop manager, reflecting immediately in themed dropdowns', async () => {
    const listWfSpy = vi.spyOn(ipc, 'listLoopWorkflows').mockResolvedValue([
      {
        name: 'worker-reviewer',
        source: 'preset',
        description: 'Preset',
        stages: [
          {
            id: 'implement',
            role: 'worker',
            edits: true,
            verdict_gate: false,
            default_model: 'pi:opencode-go/deepseek-v4.1-flash:high',
          },
          {
            id: 'review',
            role: 'reviewer',
            edits: false,
            verdict_gate: true,
            default_model: 'claude:claude-sonnet-5-5',
          },
        ],
      },
    ]);
    const inspectSpy = vi.spyOn(ipc, 'inspectLoopWorkflow').mockResolvedValue({
      workflow: {
        name: 'worker-reviewer',
        source: 'preset',
        description: 'Preset',
        stages: [
          {
            id: 'implement',
            role: 'worker',
            edits: true,
            verdict_gate: false,
            default_model: 'pi:opencode-go/deepseek-v4.1-flash:high',
          },
          {
            id: 'review',
            role: 'reviewer',
            edits: false,
            verdict_gate: true,
            default_model: 'claude:claude-sonnet-5-5',
          },
        ],
      },
      models_configured: true,
      pending_confirmation: false,
      warnings: [],
      raw_models_output: '',
    });
    const discoverSpy = vi.spyOn(ipc, 'discoverProviderModels').mockImplementation(async (prov) => {
      if (prov === 'pi') {
        return {
          provider: 'pi',
          models: [
            'pi:opencode-go/deepseek-v4.1-flash:high',
            'pi:anthropic/claude-sonnet-4-5',
          ],
          source: 'config',
          cli_available: true,
          note: null,
        };
      }
      if (prov === 'claude') {
        return {
          provider: 'claude',
          models: ['claude-sonnet-5-5', 'sonnet', 'opus'],
          source: 'config',
          cli_available: true,
          note: 'Claude CLI does not list models; loaded from tchelvis config.toml.',
        };
      }
      return {
        provider: prov,
        models: ['opencode-go/deepseek-v4.1-flash'],
        source: 'cli',
        cli_available: true,
        note: null,
      };
    });

    try {
      render(
        React.createElement(LoopsPanel, {
          params: {},
          api: {} as never,
          containerApi: {} as never,
        })
      );

      fireEvent.click(screen.getAllByRole('button', { name: /\+ Novo Loop/i })[0]);
      fireEvent.click(await screen.findByTestId('stage-model-toggle-implement'));
      const implCli = await screen.findByLabelText('implement CLI');

      // Switch implement to Pi -> configured tchelvis default model is natively selected (not Custom!)
      pickThemedOption(implCli, 'pi');
      const implModel = await screen.findByLabelText('implement model');
      await waitFor(() => {
        expect(implModel.getAttribute('data-value')).toBe(
          'pi:opencode-go/deepseek-v4.1-flash:high'
        );
      });

      // Open inline Models Manager from + New Loop header
      fireEvent.click(screen.getByTestId('open-models-manager-btn'));
      expect(await screen.findByTestId('loop-models-manager')).toBeTruthy();

      // Toggle OFF pi:anthropic/claude-sonnet-4-5
      const toggleBtn = await screen.findByTestId('toggle-model-pi:anthropic/claude-sonnet-4-5');
      expect(toggleBtn.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(toggleBtn);
      expect(toggleBtn.getAttribute('aria-checked')).toBe('false');

      // Switch to Claude tab, verify hint note, and add a custom model
      fireEvent.click(screen.getByTestId('models-provider-tab-claude'));
      expect(screen.getByTestId('models-claude-hint')).toBeTruthy();

      const addInput = screen.getByTestId('models-manager-add-input');
      fireEvent.change(addInput, { target: { value: 'claude-opus-4-6' } });
      fireEvent.click(screen.getByTestId('models-manager-add-btn'));
      expect(screen.getByTestId('toggle-model-claude-opus-4-6')).toBeTruthy();

      // Return to + New Loop form (draft preserved)
      fireEvent.click(screen.getByTestId('models-manager-back-btn'));

      // Verify hidden pi model is no longer in the implement model dropdown
      const implModelAfter = await screen.findByLabelText('implement model');
      fireEvent.click(implModelAfter);
      const piOptions = Array.from(
        screen.getByRole('listbox').querySelectorAll<HTMLElement>('[role="option"]')
      ).map((el) => el.getAttribute('data-value'));
      expect(piOptions).toContain('pi:opencode-go/deepseek-v4.1-flash:high');
      expect(piOptions).not.toContain('pi:anthropic/claude-sonnet-4-5');
      // Close popover
      fireEvent.click(implModelAfter);

      // Switch review to claude and verify tchelvis default + custom model both appear
      fireEvent.click(screen.getByTestId('stage-model-toggle-review'));
      const reviewCli = screen.getByLabelText('review CLI');
      pickThemedOption(reviewCli, 'claude');
      const reviewModel = await screen.findByLabelText('review model');
      fireEvent.click(reviewModel);
      const claudeOptions = Array.from(
        screen.getByRole('listbox').querySelectorAll<HTMLElement>('[role="option"]')
      ).map((el) => el.getAttribute('data-value'));
      expect(claudeOptions).toContain('claude-sonnet-5-5');
      expect(claudeOptions).toContain('claude-opus-4-6');

      // Verify localStorage persisted the disabled + custom model preferences
      const stored = JSON.parse(
        window.localStorage.getItem(LOOP_MODEL_PREFS_STORAGE_KEY) || '{}'
      );
      expect(stored.disabledModels?.pi).toContain('pi:anthropic/claude-sonnet-4-5');
      expect(stored.customModels?.claude).toContain('claude-opus-4-6');
    } finally {
      listWfSpy.mockRestore();
      inspectSpy.mockRestore();
      discoverSpy.mockRestore();
    }
  });

  it('exposes the shared Models visibility panel in SettingsModal Models tab', async () => {
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));

    const modelsTab = screen.getByTestId('settings-tab-models');
    fireEvent.click(modelsTab);

    expect(await screen.findByTestId('loop-models-manager')).toBeTruthy();
    expect(screen.getByTestId('models-provider-tab-pi')).toBeTruthy();
    expect(screen.getByTestId('models-provider-tab-opencode')).toBeTruthy();
    expect(screen.getByTestId('models-provider-tab-claude')).toBeTruthy();
    expect(screen.getByTestId('models-provider-tab-agy')).toBeTruthy();
  });

  it('archives finished loops into a collapsible Archived bar in the Loops drawer respecting locale', () => {
    const now = new Date().toISOString();
    const runningRun: LoopRunState = {
      run_id: 'run-active',
      workflow: 'worker-reviewer',
      title: 'Loop em andamento',
      status: 'running',
      raw_status: 'RUNNING',
      current_cycle: 1,
      max_cycles: 3,
      created_at: now,
      updated_at: now,
      stages: [],
    };
    const completedRun: LoopRunState = {
      run_id: 'run-done',
      workflow: 'worker-reviewer',
      title: 'Corrigir bugs',
      status: 'completed',
      raw_status: 'PASS',
      current_cycle: 1,
      max_cycles: 3,
      created_at: now,
      updated_at: now,
      stages: [],
    };

    useWorkspaceStore.setState({
      loopRuns: [runningRun, completedRun],
      archivedLoopRunIds: [],
      locale: 'pt-BR',
    });

    render(React.createElement(LoopsDrawerSection));

    // Running loop cannot be archived; finished loop can
    expect(screen.queryByRole('button', { name: 'Arquivar loop: Loop em andamento' })).toBeNull();
    const archiveBtn = screen.getByRole('button', { name: 'Arquivar loop: Corrigir bugs' });

    // Archived bar starts collapsed with count 0
    const archivedBar = screen.getByRole('button', { name: /Arquivados/i });
    expect(archivedBar.getAttribute('aria-expanded')).toBe('false');
    expect(archivedBar.textContent).toContain('0');

    // Archive finished loop -> disappears from active list, count becomes 1, persisted in localStorage
    fireEvent.click(archiveBtn);
    expect(screen.queryByText('Corrigir bugs')).toBeNull();
    expect(archivedBar.textContent).toContain('1');
    const persisted = JSON.parse(
      window.localStorage.getItem(ARCHIVED_LOOPS_STORAGE_KEY) || '{}'
    );
    expect(persisted['/tmp/mock-game']).toEqual(['run-done']);

    // Expand Archived bar -> archived loop is revealed and can be unarchived
    fireEvent.click(archivedBar);
    expect(archivedBar.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Corrigir bugs')).toBeTruthy();

    // Respects locale changes (EN and CN)
    act(() => {
      useWorkspaceStore.setState({ locale: 'en' });
    });
    expect(screen.getByRole('button', { name: /Archived/i })).toBeTruthy();

    act(() => {
      useWorkspaceStore.setState({ locale: 'zh-CN' });
    });
    expect(screen.getByRole('button', { name: /已归档/i })).toBeTruthy();

    // Unarchive restores the loop to the active list and updates count to 0
    const unarchiveBtn = screen.getByRole('button', { name: '取消归档: Corrigir bugs' });
    fireEvent.click(unarchiveBtn);
    expect(screen.getByRole('button', { name: /已归档/i }).textContent).toContain('0');
    expect(screen.getByText('Corrigir bugs')).toBeTruthy();
  });
});
