import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ipc, type LoopRunState } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { LoopsPanel } from '../panels/LoopsPanel';
import { PresetsBar } from '../docking/PresetsBar';
import { clampDrawerSizesForViewport } from '../docking/DockManager';

describe('Tchelvis loop IPC mocks, /loop chat command & LoopsPanel', () => {
  beforeEach(() => {
    cleanup();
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
    expect(workflows.some((w) => w.name === 'fast-worker-reviewer')).toBe(true);

    const check = await ipc.checkLoop('fast-worker-reviewer', [
      'implement=pi:opencode-go/deepseek-v4.1-flash',
    ]);
    expect(check.ok).toBe(true);
    expect(check.workflow).toBe('fast-worker-reviewer');

    const dispatched = await ipc.dispatchLoop(
      'fast-worker-reviewer',
      'Adicionar dash',
      'Implementar dash com cooldown',
      {
        use_overrides: [
          'implement=pi:opencode-go/deepseek-v4.1-flash',
          'review=pi:opencode-go/hy4-flash-free',
        ],
        max_cycles: 2,
        from_head: true,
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

  it('dispatches fast-worker-reviewer via /loop slash command in workspaceStore', async () => {
    const mockRun: LoopRunState = {
      run_id: '20261125-030000-abcd',
      workflow: 'fast-worker-reviewer',
      title: 'Corrigir colisão do escudo',
      status: 'running',
      raw_status: 'RUNNING',
      branch: 'loop/fast-worker-reviewer-20261125-030000-abcd',
      worktree_path: null,
      current_stage: 'implement',
      current_cycle: 1,
      max_cycles: 3,
      created_at: '2026-11-25T03:00:00Z',
      updated_at: '2026-11-25T03:00:00Z',
      stages: [],
      files: [],
    };

    const dispatchSpy = vi.spyOn(ipc, 'dispatchLoop').mockResolvedValueOnce(mockRun);
    const listSpy = vi.spyOn(ipc, 'listLoopRuns').mockResolvedValueOnce([mockRun]);

    await useWorkspaceStore.getState().sendChatMessage('/loop Corrigir colisão do escudo');

    expect(dispatchSpy).toHaveBeenCalledWith(
      'fast-worker-reviewer',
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

    dispatchSpy.mockRestore();
    listSpy.mockRestore();
  });

  it('renders LoopsPanel launcher, active stop button, stage details, and branch-only integrate action', async () => {
    const runningRun: LoopRunState = {
      run_id: '20261125-031000-live',
      workflow: 'fast-worker-reviewer',
      title: 'Loop em execução',
      status: 'running',
      raw_status: 'RUNNING',
      branch: 'loop/fast-worker-reviewer-20261125-031000-live',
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
      { name: 'fast-worker-reviewer', source: 'preset', description: 'Rápido' },
    ]);
    const checkSpy = vi.spyOn(ipc, 'checkLoop').mockResolvedValueOnce({
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: true,
      workflow: 'fast-worker-reviewer',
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
    expect(screen.getByText('Ciclo 1/2')).toBeTruthy();
    expect(screen.getByText('loop/fast-worker-reviewer-20261125-031000-live')).toBeTruthy();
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
    const verifyBtn = screen.getByRole('button', { name: 'Verificar' });
    fireEvent.click(verifyBtn);
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith('fast-worker-reviewer', [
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

  it('inspects workflow stages, supports live check & confirm models, and validates verdict-gate last stage', async () => {
    const details = await ipc.inspectLoopWorkflow('planner-worker-tester-critic');
    expect(details.workflow.stages?.map((s) => s.id)).toEqual([
      'plan',
      'implement',
      'test',
      'audit',
    ]);
    expect(details.workflow.stages?.[3]?.verdict_gate).toBe(true);

    await expect(
      ipc.createLoopWorkflow('bad-ending-wf', ['planner', 'worker', 'tester'])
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
    expect(clamped.left).toBeGreaterThanOrEqual(160);
    expect(clamped.right).toBeGreaterThanOrEqual(220);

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
});
