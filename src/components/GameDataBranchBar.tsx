import React, { useEffect, useMemo, useState } from 'react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { ThemedSelect } from './ThemedSelect';
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  FileDiffIcon,
  GamepadIcon,
  GitBranchIcon,
  GitMergeIcon,
  PlusIcon,
} from './Icons';

export interface BalanceDiffSummary {
  changedRowsCount: number;
  addedRowsCount: number;
  changedCellsCount: number;
}

interface GameDataBranchBarProps {
  activePath: string;
  dirty: boolean;
  baseBranchName: string;
  diffSummary: BalanceDiffSummary | null;
  onSaveBeforeAction: () => Promise<boolean>;
  onResetDirtyAfterDiscard: () => void;
  onTestInGame: () => Promise<void>;
}

export const GameDataBranchBar: React.FC<GameDataBranchBarProps> = ({
  activePath,
  dirty,
  baseBranchName,
  diffSummary,
  onSaveBeforeAction,
  onResetDirtyAfterDiscard,
  onTestInGame,
}) => {
  const { t } = useI18n();
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const refreshGitBranches = useWorkspaceStore((s) => s.refreshGitBranches);
  const switchGitBranch = useWorkspaceStore((s) => s.switchGitBranch);
  const createGitBranch = useWorkspaceStore((s) => s.createGitBranch);
  const commitGitChanges = useWorkspaceStore((s) => s.commitGitChanges);
  const discardGitChanges = useWorkspaceStore((s) => s.discardGitChanges);
  const openBranchReview = useWorkspaceStore((s) => s.openBranchReview);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const [creatingBranch, setCreatingBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [committingInline, setCommittingInline] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [pendingTargetBranch, setPendingTargetBranch] = useState<string | null>(null);
  const [guardCommitMsg, setGuardCommitMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileShortName = activePath.split('/').pop() ?? activePath;

  useEffect(() => {
    if (!gitBranches) {
      void refreshGitBranches();
    }
  }, [gitBranches, refreshGitBranches]);

  useEffect(() => {
    if (!pendingTargetBranch) return;
    incrementModalCount();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        setPendingTargetBranch(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      decrementModalCount();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pendingTargetBranch, busy, incrementModalCount, decrementModalCount]);

  const localBranches = useMemo(
    () => (gitBranches?.branches ?? []).filter((b) => !b.is_remote),
    [gitBranches]
  );

  if (!gitBranches || !gitBranches.is_git_repo) {
    return null;
  }

  const currentBranch = gitBranches.current_branch ?? baseBranchName;
  const isOnFeatureBranch = currentBranch !== baseBranchName;
  const uncommittedCount = gitBranches.dirty_files_count ?? 0;
  const hasPendingChanges = dirty || uncommittedCount > 0;
  const defaultCommitMsg = `balance: atualizar ${fileShortName}`;

  const performDirectSwitch = async (targetBranch: string) => {
    setBusy(true);
    setError(null);
    try {
      await switchGitBranch(targetBranch);
      setPendingTargetBranch(null);
      pushToast({
        kind: 'success',
        title: t('gamedata.branchSwitchedToast', { branch: targetBranch }),
        durationMs: 2400,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // If backend reports uncommitted files we hadn't seen yet, open the guard modal
      if (/uncommitted|dirty|commit or/i.test(msg)) {
        setGuardCommitMsg(defaultCommitMsg);
        setPendingTargetBranch(targetBranch);
      } else {
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestSwitch = (targetBranch: string) => {
    if (!targetBranch || targetBranch === currentBranch || busy) return;
    setError(null);
    if (hasPendingChanges) {
      setGuardCommitMsg(defaultCommitMsg);
      setPendingTargetBranch(targetBranch);
      return;
    }
    void performDirectSwitch(targetBranch);
  };

  const handleCreateBranchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newBranchName.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        const savedOk = await onSaveBeforeAction();
        if (!savedOk) {
          setBusy(false);
          return;
        }
      }
      await createGitBranch(clean);
      setNewBranchName('');
      setCreatingBranch(false);
      pushToast({
        kind: 'success',
        title: t('gamedata.branchCreatedToast', { branch: clean }),
        durationMs: 2600,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInlineCommitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const msg = (commitMessage || defaultCommitMsg).trim();
    if (!msg || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        const savedOk = await onSaveBeforeAction();
        if (!savedOk) {
          setBusy(false);
          return;
        }
      }
      const res = await commitGitChanges(msg, true);
      setCommittingInline(false);
      setCommitMessage('');
      pushToast({
        kind: 'success',
        title: res.committed ? t('git.commitSuccess') : res.message,
        durationMs: 2400,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGuardCommitAndSwitch = async () => {
    if (!pendingTargetBranch || busy) return;
    const target = pendingTargetBranch;
    const msg = (guardCommitMsg || defaultCommitMsg).trim();
    setBusy(true);
    setError(null);
    try {
      if (dirty) {
        const savedOk = await onSaveBeforeAction();
        if (!savedOk) {
          setBusy(false);
          return;
        }
      }
      await commitGitChanges(msg, true);
      await switchGitBranch(target);
      setPendingTargetBranch(null);
      pushToast({
        kind: 'success',
        title: t('gamedata.branchCommitAndSwitchedToast', { branch: target }),
        durationMs: 2800,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGuardDiscardAndSwitch = async () => {
    if (!pendingTargetBranch || busy) return;
    const target = pendingTargetBranch;
    setBusy(true);
    setError(null);
    try {
      await discardGitChanges(null);
      onResetDirtyAfterDiscard();
      await switchGitBranch(target);
      setPendingTargetBranch(null);
      pushToast({
        kind: 'info',
        title: t('gamedata.branchDiscardAndSwitchedToast', { branch: target }),
        durationMs: 2800,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const totalDiffCount = diffSummary
    ? diffSummary.changedCellsCount + diffSummary.addedRowsCount
    : 0;

  return (
    <>
      <div className="gamedata-branch-bar" data-testid="gamedata-branch-bar">
        <div className="gamedata-branch-bar-left">
          <div className="gamedata-branch-picker">
            <GitBranchIcon size={13} className="gamedata-branch-icon" />
            <ThemedSelect
              className="themed-select-sm gamedata-branch-select"
              testId="gamedata-branch-select"
              ariaLabel={t('gamedata.branchSelectAria')}
              value={currentBranch}
              mono
              searchable
              disabled={busy}
              options={localBranches.map((b) => ({
                value: b.name,
                label: b.name === baseBranchName ? `${b.name} (base)` : b.name,
                mono: true,
              }))}
              onChange={(next) => handleRequestSwitch(next)}
            />
          </div>

          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            data-testid="gamedata-new-branch-btn"
            disabled={busy}
            onClick={() => {
              setError(null);
              setCommittingInline(false);
              setCreatingBranch((prev) => !prev);
            }}
            title={t('gamedata.newBranchTooltip')}
          >
            <PlusIcon size={12} />
            <span>{t('git.newBranch')}</span>
          </button>

          {isOnFeatureBranch && (
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              data-testid="gamedata-return-main-btn"
              disabled={busy}
              onClick={() => handleRequestSwitch(baseBranchName)}
              title={t('gamedata.returnToBaseTooltip', { base: baseBranchName })}
            >
              <ArrowLeftIcon size={12} />
              <span>{t('gamedata.returnToBase', { base: baseBranchName })}</span>
            </button>
          )}

          <div className="gamedata-branch-meta" data-testid="gamedata-branch-meta">
            {isOnFeatureBranch ? (
              totalDiffCount > 0 ? (
                <span className="gamedata-meta-diff">
                  {t('gamedata.diffVsBaseSummary', {
                    cells: diffSummary?.changedCellsCount ?? 0,
                    rows: (diffSummary?.changedRowsCount ?? 0) + (diffSummary?.addedRowsCount ?? 0),
                    base: baseBranchName,
                  })}
                </span>
              ) : (
                <span className="muted-text">
                  {t('gamedata.identicalToBase', { base: baseBranchName })}
                </span>
              )
            ) : (
              <span className="muted-text">{t('gamedata.onBaseBranchHint')}</span>
            )}

            {hasPendingChanges && (
              <>
                <span className="gamedata-meta-sep" aria-hidden="true">·</span>
                <span className="gamedata-meta-pending">
                  {dirty
                    ? t('gamedata.unsavedBufferLabel')
                    : t('gamedata.uncommittedCountLabel', { count: uncommittedCount })}
                </span>
              </>
            )}
          </div>
        </div>

        <div className="gamedata-branch-bar-right">
          {hasPendingChanges && (
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              data-testid="gamedata-branch-commit-toggle-btn"
              disabled={busy}
              onClick={() => {
                setError(null);
                setCreatingBranch(false);
                setCommitMessage((prev) => prev || defaultCommitMsg);
                setCommittingInline((prev) => !prev);
              }}
              title={t('gamedata.commitOnBranchTooltip', { branch: currentBranch })}
            >
              <CheckIcon size={12} />
              <span>{t('git.commitBtn')}</span>
            </button>
          )}

          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            data-testid="gamedata-branch-test-btn"
            disabled={busy}
            onClick={() => void onTestInGame()}
            title={t('gamedata.testBranchTooltip', { branch: currentBranch })}
          >
            <GamepadIcon size={13} />
            <span>{t('gamedata.testBranchBtn')}</span>
          </button>

          {isOnFeatureBranch && (
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              data-testid="gamedata-branch-review-btn"
              disabled={busy}
              onClick={() => openBranchReview(currentBranch)}
              title={t('git.reviewBranchTooltip')}
            >
              <FileDiffIcon size={12} />
              <span>{t('git.mergeIntoMainShort', { base: baseBranchName })}</span>
            </button>
          )}
        </div>
      </div>

      {creatingBranch && (
        <form
          className="gamedata-branch-inline-form"
          data-testid="gamedata-new-branch-form"
          onSubmit={(e) => void handleCreateBranchSubmit(e)}
        >
          <GitBranchIcon size={13} className="muted-text" />
          <input
            type="text"
            className="loop-input-sm"
            data-testid="gamedata-new-branch-input"
            value={newBranchName}
            onChange={(e) => setNewBranchName(e.target.value)}
            placeholder={t('gamedata.newBranchPlaceholder')}
            disabled={busy}
            autoFocus
            required
          />
          <button
            type="submit"
            className="btn-primary-sm"
            data-testid="gamedata-new-branch-submit"
            disabled={busy || !newBranchName.trim()}
          >
            {t('gamedata.createAndSwitchBtn')}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => setCreatingBranch(false)}
          >
            {t('kanban.cancel')}
          </button>
        </form>
      )}

      {committingInline && (
        <form
          className="gamedata-branch-inline-form"
          data-testid="gamedata-inline-commit-form"
          onSubmit={(e) => void handleInlineCommitSubmit(e)}
        >
          <CheckIcon size={13} className="muted-text" />
          <input
            type="text"
            className="loop-input-sm"
            data-testid="gamedata-inline-commit-input"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder={defaultCommitMsg}
            disabled={busy}
            autoFocus
            required
          />
          <button
            type="submit"
            className="btn-primary-sm"
            data-testid="gamedata-inline-commit-submit"
            disabled={busy || !commitMessage.trim()}
          >
            {busy ? t('git.committing') : t('gamedata.commitOnBranchBtn', { branch: currentBranch })}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => setCommittingInline(false)}
          >
            {t('kanban.cancel')}
          </button>
        </form>
      )}

      {error && (
        <div className="banner-error gamedata-branch-error" data-testid="gamedata-branch-error">
          <span>{error}</span>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() => setError(null)}
            aria-label={t('kanban.cancel')}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

      {pendingTargetBranch && (
        <div
          className="modal-backdrop gamedata-guard-backdrop"
          data-testid="gamedata-branch-switch-modal"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !busy) {
              setPendingTargetBranch(null);
            }
          }}
        >
          <div
            className="modal-dialog gamedata-guard-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="gamedata-branch-guard-title"
          >
            <div className="modal-header">
              <div className="gamedata-guard-title-row">
                <AlertCircleIcon size={16} className="gamedata-guard-icon" />
                <h3 id="gamedata-branch-guard-title">
                  {t('gamedata.switchGuardTitle')}
                </h3>
              </div>
              <button
                type="button"
                className="btn-icon-xs"
                disabled={busy}
                onClick={() => setPendingTargetBranch(null)}
                aria-label={t('kanban.cancel')}
              >
                <CloseIcon size={14} />
              </button>
            </div>

            <div className="modal-body gamedata-guard-body">
              <p className="gamedata-guard-desc">
                {t('gamedata.switchGuardBody', {
                  from: currentBranch,
                  to: pendingTargetBranch,
                })}
              </p>

              <div className="gamedata-guard-field">
                <label htmlFor="gamedata-guard-commit-msg">
                  {t('gamedata.switchGuardCommitLabel')}
                </label>
                <input
                  id="gamedata-guard-commit-msg"
                  type="text"
                  className="loop-input-sm"
                  data-testid="branch-guard-commit-input"
                  value={guardCommitMsg}
                  onChange={(e) => setGuardCommitMsg(e.target.value)}
                  disabled={busy}
                  autoFocus
                />
              </div>
            </div>

            <div className="modal-footer gamedata-guard-footer">
              <button
                type="button"
                className="btn-ghost-sm"
                data-testid="branch-guard-cancel-btn"
                disabled={busy}
                onClick={() => setPendingTargetBranch(null)}
              >
                {t('kanban.cancel')}
              </button>
              <button
                type="button"
                className="btn-warn-sm"
                data-testid="branch-guard-discard-switch-btn"
                disabled={busy}
                onClick={() => void handleGuardDiscardAndSwitch()}
              >
                {t('gamedata.switchGuardDiscardBtn')}
              </button>
              <button
                type="button"
                className="btn-primary-sm inline-icon-btn"
                data-testid="branch-guard-commit-switch-btn"
                disabled={busy || !guardCommitMsg.trim()}
                onClick={() => void handleGuardCommitAndSwitch()}
              >
                <GitMergeIcon size={12} />
                <span>{t('gamedata.switchGuardCommitBtn')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
