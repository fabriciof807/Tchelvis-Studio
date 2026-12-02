import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ipc, type TchelvisLoopSyncStatus } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { LoopsPanel } from '../panels/LoopsPanel';

describe('Tchelvis loop version check & auto-sync', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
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
      loopWorkflows: [],
      tchelvisSyncStatus: null,
      syncingTchelvis: false,
      chatMessages: [],
      oneShotAttachments: [],
      pendingPanelRequest: null,
      previewStatus: null,
      isSendingChat: false,
      locale: 'en',
    });
  });

  it('returns expected TchelvisLoopSyncStatus from ipc.syncTchelvisLoops mock', async () => {
    const status = await ipc.syncTchelvisLoops(true);
    expect(status.tchelvis_available).toBe(true);
    expect(status.installed_version).toBe('0.2.0');
    expect(status.installed_commit).toBe('0a21cc7');
    expect(status.internal_synced_version).toBe('0.2.0');
    expect(status.internal_synced_commit).toBe('0a21cc7');
    expect(status.update_available).toBe(false);
    expect(status.auto_updated).toBe(false);
    expect(status.internal_loop_synced).toBe(true);
    expect(status.workflows_count).toBeGreaterThan(0);
    expect(status.message).toBe('Tchelvis loops synced');
  });

  it('triggers syncTchelvisLoops(true) automatically on openWorkspace and updates tchelvisSyncStatus', async () => {
    const spy = vi.spyOn(ipc, 'syncTchelvisLoops');
    await useWorkspaceStore.getState().openWorkspace('/tmp/mock-game');

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith(true);
      const state = useWorkspaceStore.getState();
      expect(state.tchelvisSyncStatus).not.toBeNull();
      expect(state.tchelvisSyncStatus?.installed_version).toBe('0.2.0');
      expect(state.tchelvisSyncStatus?.internal_loop_synced).toBe(true);
    });
  });

  it('renders tchelvis version badge and triggers syncTchelvisLoops(true) when clicking Sync in LoopsPanel', async () => {
    const mockStatus: TchelvisLoopSyncStatus = {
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
      auto_updated: true,
      internal_loop_synced: true,
      workflows_count: 3,
      synced_at: '2026-12-02T03:00:00Z',
      message: 'Tchelvis loops synced',
    };

    const syncAction = vi.fn().mockResolvedValue(mockStatus);
    useWorkspaceStore.setState({
      tchelvisSyncStatus: mockStatus,
      syncTchelvisLoops: syncAction,
    });

    render(React.createElement(LoopsPanel, { params: {} } as never));

    expect(screen.getByText('tchelvis v0.2.0 (0a21cc7)')).toBeTruthy();
    expect(
      screen.getByText('Tchelvis and internal loop workflows were automatically updated.')
    ).toBeTruthy();

    const syncButton = screen.getByRole('button', { name: 'Sync' });
    fireEvent.click(syncButton);

    await waitFor(() => {
      expect(syncAction).toHaveBeenCalledWith(true);
    });
  });
});
