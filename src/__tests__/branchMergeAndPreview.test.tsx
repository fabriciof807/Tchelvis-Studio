import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import type { IDockviewPanelProps } from 'dockview-react';
import { BranchReviewModal } from '../components/BranchReviewModal';
import { BranchSelector } from '../components/BranchSelector';
import { PlaytestPreviewPanel } from '../panels/PlaytestPreviewPanel';
import { parseGitSlashCommand, useWorkspaceStore } from '../store/workspaceStore';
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

    const view = render(
      <>
        <PlaytestPreviewPanel {...({} as IDockviewPanelProps)} />
        <BranchReviewModal />
      </>
    );

    const select = view.getByTestId('playtest-branch-select') as HTMLSelectElement;
    expect(select.value).toBe('dash-mission');

    fireEvent.click(view.getByTestId('launch-engine-preview-btn'));
    await waitFor(() => {
      expect(playSpy).toHaveBeenCalledWith('dash-mission');
    });

    fireEvent.click(view.getByTestId('playtest-branch-diff-btn'));
    expect(useWorkspaceStore.getState().branchReviewTarget).toBe('dash-mission');
    await waitFor(() => {
      const backdrop = view.getByTestId('branch-review-modal-backdrop');
      expect(backdrop.className).toContain('lightbox-backdrop');
    });

    useWorkspaceStore.getState().closeBranchReview();
    fireEvent.click(view.getByTestId('playtest-branch-merge-btn'));
    expect(useWorkspaceStore.getState().branchReviewTarget).toBe('dash-mission');
    await waitFor(() => {
      expect(view.getByTestId('branch-review-modal-backdrop')).toBeTruthy();
    });
  });

  it('shows quick merge trigger in BranchSelector when on a feature branch', () => {
    const view = render(<BranchSelector />);
    const quickMergeBtn = view.getByTestId('topbar-branch-review-btn');
    expect(quickMergeBtn.textContent).toContain('main');

    fireEvent.click(quickMergeBtn);
    expect(useWorkspaceStore.getState().branchReviewTarget).toBe('dash-mission');
  });

  it('commits pending changes inline inside BranchReviewModal', async () => {
    const diffSpy = vi
      .spyOn(ipc, 'gitDiffBranch')
      .mockResolvedValueOnce({
        branch: 'dash-mission',
        base_branch: 'main',
        is_current: true,
        ahead_count: 1,
        behind_count: 0,
        uncommitted_count: 2,
        commits: ['abc1234 feat: unlock dash mission'],
        files: [{ status: 'M', path: 'scenes/player.tscn' }],
        diff: 'diff --git a/scenes/player.tscn b/scenes/player.tscn\n+speed = 320',
        truncated: false,
      })
      .mockResolvedValueOnce({
        branch: 'dash-mission',
        base_branch: 'main',
        is_current: true,
        ahead_count: 2,
        behind_count: 0,
        uncommitted_count: 0,
        commits: ['def5678 feat: finish dash tuning', 'abc1234 feat: unlock dash mission'],
        files: [{ status: 'M', path: 'scenes/player.tscn' }],
        diff: 'diff --git a/scenes/player.tscn b/scenes/player.tscn\n+speed = 320',
        truncated: false,
      });

    const commitSpy = vi.spyOn(ipc, 'gitCommit').mockResolvedValue({
      committed: true,
      branch: 'dash-mission',
      commit_short: 'def5678',
      files_count: 2,
      message: "Committed 2 file(s) on 'dash-mission' (def5678).",
    });

    useWorkspaceStore.getState().openBranchReview('dash-mission');
    const view = render(<BranchReviewModal />);

    await waitFor(() => {
      expect(view.getByTestId('branch-review-commit-bar')).toBeTruthy();
    });

    fireEvent.change(view.getByTestId('branch-review-commit-input'), {
      target: { value: 'feat: finish dash tuning' },
    });
    fireEvent.click(view.getByTestId('branch-review-commit-btn'));

    await waitFor(() => {
      expect(commitSpy).toHaveBeenCalledWith('feat: finish dash tuning', true);
      expect(diffSpy).toHaveBeenCalledTimes(2);
      expect(view.getByTestId('branch-review-merge-success')).toBeTruthy();
    });
  });

  it('executes /commit, /branch, and /merge --stash directly from Chat Assistant', async () => {
    expect(parseGitSlashCommand('/commit "feat: ajuste dash"')).toEqual({
      kind: 'commit',
      message: 'feat: ajuste dash',
    });
    expect(parseGitSlashCommand('/branch feat/boss main')).toEqual({
      kind: 'create_branch',
      branch: 'feat/boss',
      fromRef: 'main',
    });
    expect(parseGitSlashCommand('/merge dash-mission --stash')).toEqual({
      kind: 'merge',
      branch: 'dash-mission',
      stashDirty: true,
    });

    useWorkspaceStore.setState({ chatMessages: [], isSendingChat: false });

    const commitSpy = vi.spyOn(ipc, 'gitCommit').mockResolvedValue({
      committed: true,
      branch: 'dash-mission',
      commit_short: 'cafe123',
      files_count: 1,
      message: "Committed 1 file(s) on 'dash-mission' (cafe123).",
    });
    const branchSpy = vi.spyOn(ipc, 'gitCreateBranch').mockResolvedValue({
      previous_branch: 'dash-mission',
      current_branch: 'feat/boss',
      created: true,
      message: "Created and switched to branch 'feat/boss'.",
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
      message: "Merged 'dash-mission' into 'main'.",
    });

    await useWorkspaceStore.getState().sendChatMessage('/commit feat: salva dash');
    expect(commitSpy).toHaveBeenCalledWith('feat: salva dash', true);

    await useWorkspaceStore.getState().sendChatMessage('/branch feat/boss main');
    expect(branchSpy).toHaveBeenCalledWith('feat/boss', 'main');

    await useWorkspaceStore.getState().sendChatMessage('/merge dash-mission --stash');
    expect(checkSpy).toHaveBeenCalledWith('dash-mission');
    expect(mergeSpy).toHaveBeenCalledWith('dash-mission', true);

    const lastMsg = useWorkspaceStore.getState().chatMessages.at(-1);
    expect(lastMsg?.role).toBe('assistant');
    expect(lastMsg?.text).toContain("Merged 'dash-mission' into 'main'");
  });

  it('executes chained git_commit + git_merge_branch hub-action blocks from AI replies', async () => {
    useWorkspaceStore.setState({
      chatMessages: [],
      isSendingChat: false,
      chatBackendMode: 'local',
      localLlmConfig: {
        provider: 'llamacpp',
        model: 'lfm3-1.7b',
        baseUrls: {
          ollama: 'http://127.0.0.1:11434',
          lmstudio: 'http://127.0.0.1:1234',
          llamacpp: 'http://127.0.0.1:8080',
        },
      },
    });

    const commitSpy = vi.spyOn(ipc, 'gitCommit').mockResolvedValue({
      committed: true,
      branch: 'dash-mission',
      commit_short: '777aaaa',
      files_count: 3,
      message: "Committed 3 file(s) on 'dash-mission' (777aaaa).",
    });
    const checkSpy = vi.spyOn(ipc, 'gitCheckBranchMerge').mockResolvedValue({
      can_merge: true,
      can_merge_cleanly: true,
      dirty_files: [],
      colliding_files: [],
      conflicting_dirty_files: [],
      requires_stash: false,
      worktree_path: null,
      branch: 'dash-mission',
    });
    const mergeSpy = vi.spyOn(ipc, 'gitMergeBranch').mockResolvedValue({
      merged: true,
      stashed: false,
      message: "Merged 'dash-mission' into 'main'.",
    });

    vi.spyOn(ipc, 'localLlmChat').mockResolvedValue({
      reply_text: [
        'Vou commitar suas alterações e fazer o merge na main agora:',
        '```hub-action',
        '{"action":"git_commit","message":"feat: dash mission complete","stage_all":true}',
        '```',
        '```hub-action',
        '{"action":"git_merge_branch","branch":"dash-mission","stash_dirty":false}',
        '```',
      ].join('\n'),
      provider: 'llamacpp',
      model: 'lfm3-1.7b',
    });

    await useWorkspaceStore
      .getState()
      .sendChatMessage('Faça commit e merge da branch dash-mission na main');

    expect(commitSpy).toHaveBeenCalledWith('feat: dash mission complete', true);
    expect(checkSpy).toHaveBeenCalledWith('dash-mission');
    expect(mergeSpy).toHaveBeenCalledWith('dash-mission', false);

    const lastMsg = useWorkspaceStore.getState().chatMessages.at(-1);
    const toolNames = (lastMsg?.tool_calls ?? []).map((tc) => tc.name);
    expect(toolNames).toEqual(['git_commit', 'git_merge_branch']);
    expect(lastMsg?.tool_calls?.every((tc) => tc.status === 'completed')).toBe(true);
  });

  it('shows clean-branch delete button in BranchSelector only for merged non-current non-base branches', async () => {
    useWorkspaceStore.setState({
      gitBranches: {
        is_git_repo: true,
        current_branch: 'main',
        is_detached: false,
        dirty_files_count: 0,
        branches: [
          { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: '1112223' },
          { name: 'feat/merged-clean', is_current: false, is_remote: false, is_merged: true, last_commit_short: 'aaa1111' },
          { name: 'feat/unmerged-wip', is_current: false, is_remote: false, is_merged: false, last_commit_short: 'bbb2222' },
        ],
      },
    });

    const deleteSpy = vi.spyOn(ipc, 'gitDeleteBranch').mockResolvedValue({
      deleted: true,
      branch: 'feat/merged-clean',
      message: "Removed clean branch 'feat/merged-clean'.",
    });
    vi.spyOn(ipc, 'gitListBranches').mockResolvedValue({
      is_git_repo: true,
      current_branch: 'main',
      is_detached: false,
      dirty_files_count: 0,
      branches: [
        { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: '1112223' },
        { name: 'feat/unmerged-wip', is_current: false, is_remote: false, is_merged: false, last_commit_short: 'bbb2222' },
      ],
    });

    const view = render(<BranchSelector />);
    // Open branch selector popover
    fireEvent.click(view.getByRole('button', { name: /main/i }));

    expect(view.queryByTestId('branch-delete-main')).toBeNull();
    expect(view.queryByTestId('branch-delete-feat/unmerged-wip')).toBeNull();
    const cleanDeleteBtn = view.getByTestId('branch-delete-feat/merged-clean');
    expect(cleanDeleteBtn).toBeTruthy();

    fireEvent.click(cleanDeleteBtn);
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('feat/merged-clean');
    });
  });

  it('allows deleting a clean merged branch from BranchReviewModal', async () => {
    useWorkspaceStore.setState({
      gitBranches: {
        is_git_repo: true,
        current_branch: 'main',
        is_detached: false,
        dirty_files_count: 0,
        branches: [
          { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: '1112223' },
          { name: 'feat/merged-clean', is_current: false, is_remote: false, is_merged: true, last_commit_short: 'aaa1111' },
        ],
      },
    });

    vi.spyOn(ipc, 'gitDiffBranch').mockResolvedValue({
      branch: 'feat/merged-clean',
      base_branch: 'main',
      is_current: false,
      ahead_count: 0,
      behind_count: 0,
      uncommitted_count: 0,
      commits: [],
      files: [],
      diff: '',
      truncated: false,
    });
    const deleteSpy = vi.spyOn(ipc, 'gitDeleteBranch').mockResolvedValue({
      deleted: true,
      branch: 'feat/merged-clean',
      message: "Removed clean branch 'feat/merged-clean'.",
    });
    vi.spyOn(ipc, 'gitListBranches').mockResolvedValue({
      is_git_repo: true,
      current_branch: 'main',
      is_detached: false,
      dirty_files_count: 0,
      branches: [
        { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: '1112223' },
      ],
    });

    useWorkspaceStore.getState().openBranchReview('feat/merged-clean');
    const view = render(<BranchReviewModal />);

    const deleteBtn = await waitFor(() => view.getByTestId('branch-review-delete-btn'));
    fireEvent.click(deleteBtn);

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('feat/merged-clean');
      expect(useWorkspaceStore.getState().branchReviewTarget).toBeNull();
    });
  });

  it('supports /git delete slash command and git_delete_branch hub-action in Chat Assistant', async () => {
    expect(parseGitSlashCommand('/git delete feat/merged-clean')).toEqual({
      kind: 'delete_branch',
      branch: 'feat/merged-clean',
    });
    expect(parseGitSlashCommand('/git delete-branch feat/old')).toEqual({
      kind: 'delete_branch',
      branch: 'feat/old',
    });

    useWorkspaceStore.setState({
      chatMessages: [],
      isSendingChat: false,
      chatBackendMode: 'local',
      localLlmConfig: {
        provider: 'llamacpp',
        model: 'lfm3-1.7b',
        baseUrls: {
          ollama: 'http://127.0.0.1:11434',
          lmstudio: 'http://127.0.0.1:1234',
          llamacpp: 'http://127.0.0.1:8080',
        },
      },
    });

    const deleteSpy = vi.spyOn(ipc, 'gitDeleteBranch').mockResolvedValue({
      deleted: true,
      branch: 'feat/merged-clean',
      message: "Removed clean branch 'feat/merged-clean'.",
    });
    vi.spyOn(ipc, 'gitListBranches').mockResolvedValue({
      is_git_repo: true,
      current_branch: 'main',
      is_detached: false,
      dirty_files_count: 0,
      branches: [
        { name: 'main', is_current: true, is_remote: false, is_merged: false, last_commit_short: '1112223' },
      ],
    });

    await useWorkspaceStore.getState().sendChatMessage('/git delete feat/merged-clean');
    expect(deleteSpy).toHaveBeenCalledWith('feat/merged-clean');

    deleteSpy.mockClear();
    vi.spyOn(ipc, 'localLlmChat').mockResolvedValue({
      reply_text: [
        'Vou remover a branch limpa agora:',
        '```hub-action',
        '{"action":"git_delete_branch","branch":"feat/merged-clean"}',
        '```',
      ].join('\n'),
      provider: 'llamacpp',
      model: 'lfm3-1.7b',
    });

    await useWorkspaceStore.getState().sendChatMessage('Remova a branch limpa feat/merged-clean');
    expect(deleteSpy).toHaveBeenCalledWith('feat/merged-clean');
    const lastMsg = useWorkspaceStore.getState().chatMessages.at(-1);
    expect(lastMsg?.tool_calls?.map((tc) => tc.name)).toEqual(['git_delete_branch']);
    expect(lastMsg?.tool_calls?.[0]?.status).toBe('completed');
  });
});
