import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { IDockviewPanelProps } from 'dockview-react';
import { BranchReviewModal } from '../components/BranchReviewModal';
import { BranchSelector } from '../components/BranchSelector';
import { PlaytestPreviewPanel } from '../panels/PlaytestPreviewPanel';
import { useWorkspaceStore } from '../store/workspaceStore';
import { ipc } from '../types/ipc';

const MOCK_GIT_BRANCHES = {
  is_git_repo: true,
  current_branch: 'dash-mission',
  is_detached: false,
  dirty_files_count: 1,
  branches: [
    { name: 'dash-mission', is_current: true, is_remote: false, last_commit_short: 'abc1234' },
    { name: 'main', is_current: false, is_remote: false, last_commit_short: '1112223' },
  ],
};

describe('Branch review, playtest on branch, and merge into main', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useWorkspaceStore.setState({
      locale: 'pt-BR',
      workspace: {
        name: 'roosters-project',
        root_path: '/tmp/roosters-project',
        is_uninitialized: false,
        orphan_worktrees: [],
        offline_completed_runs: [],
        project_config: {
          schema_version: 1,
          engine: 'godot',
          game_dir: '.',
          default_branch: 'main',
          run_command: 'godot4 --path .',
          detected_from: 'project.godot',
        },
      },
      fileTree: [
        { name: 'project.godot', rel_path: 'project.godot', is_dir: false, children: [] },
      ],
      gitBranches: MOCK_GIT_BRANCHES,
      branchReviewTarget: null,
      previewStatus: null,
      previewBranch: null,
      previewLightboxOpen: false,
      nativeRunning: false,
      lastNativeRun: null,
      activeModalCount: 0,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('shows branch diff, launches game on the selected branch, and handles stash-and-merge collision', async () => {
    const diffSpy = vi.spyOn(ipc, 'gitDiffBranch').mockResolvedValue({
      branch: 'dash-mission',
      base_branch: 'main',
      is_current: true,
      ahead_count: 2,
      behind_count: 0,
      uncommitted_count: 1,
      commits: ['abc1234 feat: unlock dash mission', '9876543 chore: tune dash cooldown'],
      files: [
        { status: 'A', path: 'scripts/dash.gd' },
        { status: 'M', path: 'scenes/player.tscn' },
      ],
      diff: [
        'diff --git a/scripts/dash.gd b/scripts/dash.gd',
        '--- /dev/null',
        '+++ b/scripts/dash.gd',
        '@@ -0,0 +1,2 @@',
        '+extends Node',
        '+func unlock_dash(): pass',
      ].join('\n'),
      truncated: false,
    });

    const playSpy = vi.spyOn(ipc, 'previewStartBranch').mockResolvedValue({
      running: true,
      mode: 'staging',
      engine: 'godot',
      pid: 4242,
      worktree_path: '/tmp/roosters-project/.hub/branch-preview',
      compositor_available: false,
      can_capture: true,
      logs: [],
    });

    const checkSpy = vi.spyOn(ipc, 'gitCheckBranchMerge').mockResolvedValue({
      can_merge: false,
      can_merge_cleanly: false,
      dirty_files: ['scenes/player.tscn'],
      colliding_files: ['scenes/player.tscn'],
      conflicting_dirty_files: ['scenes/player.tscn'],
      requires_stash: true,
      worktree_path: null,
      branch: 'dash-mission',
    });

    const mergeSpy = vi.spyOn(ipc, 'gitMergeBranch').mockResolvedValue({
      merged: true,
      stashed: true,
      message: "Merged 'dash-mission' into 'main'",
    });

    vi.spyOn(ipc, 'gitListBranches').mockResolvedValue({
      is_git_repo: true,
      current_branch: 'main',
      is_detached: false,
      dirty_files_count: 0,
      branches: [
        { name: 'main', is_current: true, is_remote: false, last_commit_short: 'fedcba9' },
        { name: 'dash-mission', is_current: false, is_remote: false, last_commit_short: 'abc1234' },
      ],
    });

    useWorkspaceStore.getState().openBranchReview('dash-mission');
    const view = render(<BranchReviewModal />);

    await waitFor(() => {
      expect(diffSpy).toHaveBeenCalledWith('dash-mission');
      expect(view.getByTestId('branch-review-diff-pane').textContent).toContain('unlock_dash');
    });

    expect(view.container.ownerDocument.body.textContent).toContain('scripts/dash.gd');
    expect(view.container.ownerDocument.body.textContent).toContain('unlock dash mission');

    // Launch game on branch
    fireEvent.click(view.getByTestId('branch-review-play-btn'));
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalledWith('dash-mission');
      expect(useWorkspaceStore.getState().previewBranch).toBe('dash-mission');
    });

    // Click merge -> hits dirty collision banner -> click Stash & Merge
    fireEvent.click(view.getByTestId('branch-review-merge-btn'));
    await waitFor(() => {
      expect(checkSpy).toHaveBeenCalledWith('dash-mission');
      expect(view.getByTestId('branch-review-collision-banner')).toBeTruthy();
    });

    fireEvent.click(view.getByTestId('branch-review-stash-merge-btn'));
    await waitFor(() => {
      expect(mergeSpy).toHaveBeenCalledWith('dash-mission', true);
      expect(view.getByTestId('branch-review-merge-success')).toBeTruthy();
    });
  });

  it('lets user pick a branch in PlaytestPreviewPanel and launch/inspect it', async () => {
    const playSpy = vi.spyOn(ipc, 'previewStartBranch').mockResolvedValue({
      running: true,
      mode: 'staging',
      engine: 'godot',
      pid: 7777,
      worktree_path: '/tmp/roosters-project/.hub/branch-preview',
      compositor_available: false,
      can_capture: true,
      logs: [],
    });

    const view = render(<PlaytestPreviewPanel {...({} as IDockviewPanelProps)} />);

    const select = view.getByTestId('playtest-branch-select') as HTMLSelectElement;
    expect(select.value).toBe('dash-mission');

    fireEvent.click(view.getByTestId('launch-engine-preview-btn'));
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalledWith('dash-mission');
    });

    fireEvent.click(view.getByTestId('playtest-branch-diff-btn'));
    expect(useWorkspaceStore.getState().branchReviewTarget).toBe('dash-mission');
  });

  it('shows quick merge trigger in BranchSelector when on a feature branch', () => {
    const view = render(<BranchSelector />);
    const quickMergeBtn = view.getByTestId('topbar-branch-review-btn');
    expect(quickMergeBtn.textContent).toContain('main');

    fireEvent.click(quickMergeBtn);
    expect(useWorkspaceStore.getState().branchReviewTarget).toBe('dash-mission');
  });
});
