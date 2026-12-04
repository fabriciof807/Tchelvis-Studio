import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PresetsBar } from '../docking/PresetsBar';
import { BranchSelector } from '../components/BranchSelector';
import { useWorkspaceStore } from '../store/workspaceStore';
import type { GitBranchListResult } from '../types/ipc';

const sampleBranches: GitBranchListResult = {
  is_git_repo: true,
  current_branch: 'main',
  is_detached: false,
  dirty_files_count: 2,
  branches: [
    {
      name: 'main',
      is_current: true,
      is_remote: false,
      last_commit_short: 'abc1234',
    },
    {
      name: 'feat/combat',
      is_current: false,
      is_remote: false,
      last_commit_short: 'def5678',
    },
  ],
};

describe('Tchelvis Game Studio rebrand & BranchSelector', () => {
  const refreshGitBranches = vi.fn().mockResolvedValue(undefined);
  const createGitBranch = vi.fn().mockResolvedValue({
    current_branch: 'feat/new-branch',
    branches: sampleBranches,
  });
  const switchGitBranch = vi.fn().mockResolvedValue({
    current_branch: 'feat/combat',
    branches: sampleBranches,
  });

  beforeEach(() => {
    refreshGitBranches.mockClear();
    createGitBranch.mockClear();
    switchGitBranch.mockClear();

    useWorkspaceStore.setState({
      locale: 'en',
      workspace: {
        name: 'MyPixelGame',
        root_path: '/tmp/my-pixel-game',
        is_uninitialized: false,
        project_config: {
          schema_version: 1,
          engine: 'godot',
          game_dir: '.',
          default_branch: 'main',
        },
        orphan_worktrees: [],
        offline_completed_runs: [],
      },
      gitBranches: sampleBranches,
      refreshGitBranches,
      createGitBranch,
      switchGitBranch,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Tchelvis Game Studio and places BranchSelector directly beside the workspace name', () => {
    const { container } = render(
      React.createElement(PresetsBar, {
        onApplyPresetLayout: vi.fn(),
        onResetDefaultLayout: vi.fn(),
        onOpenSettings: vi.fn(),
      })
    );

    const brandLockup = container.querySelector('.brand-lockup');
    expect(brandLockup).toBeTruthy();
    expect(container.querySelector('.brand-logo-svg')).toBeTruthy();
    expect(container.querySelector('.brand-mark')?.textContent?.trim()).toBe('Tchelvis Game Studio');
    expect(container.querySelector('.brand-name-accent')?.textContent?.trim()).toBe('Game Studio');

    const leftBar = container.querySelector('.presets-bar-left');
    expect(leftBar).toBeTruthy();

    const children = Array.from(leftBar!.children);
    const workspaceIdx = children.findIndex((el) => el.classList.contains('workspace-pill'));
    const branchIdx = children.findIndex((el) => el.classList.contains('branch-selector'));
    const engineIdx = children.findIndex((el) => el.classList.contains('engine-pill'));

    expect(workspaceIdx).toBeGreaterThan(-1);
    expect(branchIdx).toBe(workspaceIdx + 1);
    expect(engineIdx).toBe(branchIdx + 1);
    expect(container.querySelector('.branch-caret')).toBeTruthy();
  });

  it('opens create-branch input directly from the quick + button and submits createGitBranch', async () => {
    render(React.createElement(BranchSelector));

    const quickAddBtn = screen.getByRole('button', { name: 'New Branch' });
    fireEvent.click(quickAddBtn);

    expect(refreshGitBranches).toHaveBeenCalledTimes(1);

    const input = screen.getByPlaceholderText('feat/my-branch');
    fireEvent.change(input, { target: { value: 'feat/boss-fight' } });

    const createBtn = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(createBtn);

    await waitFor(() => {
      expect(createGitBranch).toHaveBeenCalledWith('feat/boss-fight');
    });
  });

  it('offers 1-click quick-create when filtering for a non-existent branch and creates it on click', async () => {
    const { container } = render(React.createElement(BranchSelector));

    const triggerBtn = container.querySelector('.branch-trigger-btn') as HTMLButtonElement;
    expect(triggerBtn).toBeTruthy();
    fireEvent.click(triggerBtn);

    expect(refreshGitBranches).toHaveBeenCalledTimes(1);

    const filterInput = screen.getByPlaceholderText('Filter branches...');

    // Exact match with existing branch should not show quick-create
    fireEvent.change(filterInput, { target: { value: 'main' } });
    expect(container.querySelector('.branch-quick-create-item')).toBeNull();

    // Non-existent branch name should show quick-create
    fireEvent.change(filterInput, { target: { value: 'feat/hud-polish' } });
    const quickCreateItem = screen.getByRole('button', { name: '+ Create "feat/hud-polish"' });
    expect(quickCreateItem).toBeTruthy();

    fireEvent.click(quickCreateItem);

    await waitFor(() => {
      expect(createGitBranch).toHaveBeenCalledWith('feat/hud-polish');
    });
  });
});
