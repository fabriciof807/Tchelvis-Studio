import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GameDataPanel } from '../panels/GameDataPanel';
import { ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import {
  computeCollectionDiff,
  formatFieldLabel,
  formatNumericDelta,
} from '../utils/balanceDiff';

describe('Balance diff helpers', () => {
  it('formats human-readable labels and signed deltas cleanly', () => {
    expect(formatFieldLabel('train_time_sec')).toBe('Train Time (s)');
    expect(formatFieldLabel('hp')).toBe('HP');
    expect(formatFieldLabel('atk')).toBe('ATK');
    expect(formatNumericDelta(40)).toBe('+40');
    expect(formatNumericDelta(-0.4)).toBe('-0.4');
  });

  it('computes row-level and cell-level deltas against main baseline', () => {
    const base = [
      { id: 'cultist', name: 'Cultista', category: 'combat', hp: 110, atk: 12 },
      { id: 'demon', name: 'Besta', category: 'demon', hp: 85, atk: 9 },
    ];
    const current = [
      { id: 'cultist', name: 'Cultista', category: 'combat', hp: 150, atk: 10 },
      { id: 'demon', name: 'Besta', category: 'demon', hp: 85, atk: 9 },
      { id: 'golem', name: 'Golem', category: 'combat', hp: 280, atk: 7 },
    ];
    const diff = computeCollectionDiff(current, base);
    expect(diff).not.toBeNull();
    expect(diff?.changedRowsCount).toBe(1);
    expect(diff?.addedRowsCount).toBe(1);
    expect(diff?.changedCellsCount).toBe(2);
    expect(diff?.rowsByIndex[0].status).toBe('modified');
    expect(diff?.rowsByIndex[0].fields.hp.numericDelta).toBe(40);
    expect(diff?.rowsByIndex[0].fields.atk.numericDelta).toBe(-2);
    expect(diff?.rowsByIndex[1].status).toBe('unchanged');
    expect(diff?.rowsByIndex[2].status).toBe('added');
  });
});

describe('Entity & Balance Editor: Improved UI + Git Branch Workflow', () => {
  beforeEach(async () => {
    await useWorkspaceStore.getState().openWorkspace('/tmp/balance-branch-test');
    // Ensure we start cleanly on main with committed baseline
    const branches = await ipc.gitListBranches();
    if (branches.dirty_files_count > 0) {
      await ipc.gitDiscardChanges(null);
    }
    if (branches.current_branch !== 'main') {
      await useWorkspaceStore.getState().switchGitBranch('main');
    }
    await ipc.writeMarkdownFile(
      'data/unit-balance.json',
      JSON.stringify(
        [
          {
            id: 'cultist_01',
            name: 'Cultista',
            category: 'combat',
            hp: 110,
            atk: 12,
            speed: 3.7,
          },
          {
            id: 'beast_01',
            name: 'Besta Demoniaca',
            category: 'demon',
            hp: 85,
            atk: 9,
            speed: 3.9,
          },
        ],
        null,
        2
      )
    );
    await useWorkspaceStore.getState().commitGitChanges('chore: baseline units', true);
    await useWorkspaceStore.getState().refreshFileTree();
    await useWorkspaceStore.getState().refreshGitBranches();
    useWorkspaceStore.setState({ pendingPanelRequest: null });
  });

  it('creates a branch, highlights live deltas vs main, tests in game, guards switch back to main, and restores values per branch', async () => {
    render(
      <GameDataPanel
        params={{ relPath: 'data/unit-balance.json' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    // Wait for table and right-hand Entity Inspector
    await waitFor(() => {
      expect(screen.getByTestId('gamedata-dynamic-table')).toBeTruthy();
      expect(screen.getByTestId('gamedata-entity-inspector')).toBeTruthy();
      expect(screen.getByTestId('gamedata-branch-bar')).toBeTruthy();
    });

    // 1. Create a new balance branch directly from the editor
    const branchName = `balance/buff-${Date.now()}`;
    fireEvent.click(screen.getByTestId('gamedata-new-branch-btn'));
    const branchInput = screen.getByTestId('gamedata-new-branch-input');
    fireEvent.change(branchInput, { target: { value: branchName } });
    fireEvent.submit(screen.getByTestId('gamedata-new-branch-form'));

    await waitFor(() => {
      expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe(branchName);
    });

    // 2. Edit HP of Cultista from 110 to 150 -> verify inline +40 delta appears
    const hpInput = screen.getByLabelText('Cultista hp') as HTMLInputElement;
    expect(hpInput.value).toBe('110');
    fireEvent.change(hpInput, { target: { value: '150' } });

    await waitFor(() => {
      expect(screen.getByTestId('gamedata-cell-delta-0-hp').textContent).toBe('+40');
    });

    // 3. Click "Testar no jogo" -> auto-saves edits to the branch and opens Playtest preview
    fireEvent.click(screen.getByTestId('gamedata-branch-test-btn'));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().pendingPanelRequest?.panelType).toBe('preview');
    });

    // 4. Click "Voltar p/ main" while branch has uncommitted saved changes -> Guard Modal appears
    fireEvent.click(screen.getByTestId('gamedata-return-main-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('gamedata-branch-switch-modal')).toBeTruthy();
    });

    // 5. Commit & switch back to main -> table reloads main's original HP (110) and clears delta
    fireEvent.click(screen.getByTestId('branch-guard-commit-switch-btn'));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe('main');
      expect((screen.getByLabelText('Cultista hp') as HTMLInputElement).value).toBe('110');
    });
    expect(screen.queryByTestId('gamedata-cell-delta-0-hp')).toBeNull();

    // 6. Switch back to the experimental branch -> modified value (150) & +40 delta return
    await useWorkspaceStore.getState().switchGitBranch(branchName);
    await waitFor(() => {
      expect((screen.getByLabelText('Cultista hp') as HTMLInputElement).value).toBe('150');
      expect(screen.getByTestId('gamedata-cell-delta-0-hp').textContent).toBe('+40');
    });
  });

  it('allows discarding pending edits when switching back to main via the guard modal', async () => {
    render(
      <GameDataPanel
        params={{ relPath: 'data/unit-balance.json' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('gamedata-dynamic-table')).toBeTruthy();
    });

    const branchName = `balance/discard-${Date.now()}`;
    fireEvent.click(screen.getByTestId('gamedata-new-branch-btn'));
    fireEvent.change(screen.getByTestId('gamedata-new-branch-input'), {
      target: { value: branchName },
    });
    fireEvent.submit(screen.getByTestId('gamedata-new-branch-form'));

    await waitFor(() => {
      expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe(branchName);
    });

    // Edit HP without committing
    fireEvent.change(screen.getByLabelText('Cultista hp'), { target: { value: '999' } });
    fireEvent.click(screen.getByTestId('gamedata-return-main-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('gamedata-branch-switch-modal')).toBeTruthy();
    });

    // Discard & switch to main
    fireEvent.click(screen.getByTestId('branch-guard-discard-switch-btn'));
    await waitFor(() => {
      expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe('main');
      expect((screen.getByLabelText('Cultista hp') as HTMLInputElement).value).toBe('110');
    });
  });
});
