import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  FileDiffIcon,
  GitBranchIcon,
  GitMergeIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from './Icons';

export const BranchSelector: React.FC = () => {
  const { t } = useI18n();
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const refreshGitBranches = useWorkspaceStore((s) => s.refreshGitBranches);
  const switchGitBranch = useWorkspaceStore((s) => s.switchGitBranch);
  const createGitBranch = useWorkspaceStore((s) => s.createGitBranch);
  const deleteCleanGitBranch = useWorkspaceStore((s) => s.deleteCleanGitBranch);
  const openBranchReview = useWorkspaceStore((s) => s.openBranchReview);
  const startBranchPreview = useWorkspaceStore((s) => s.startBranchPreview);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Keep BrowserPanel child WebView hidden while dropdown is open and refresh branches
  useEffect(() => {
    if (!open) return;
    void refreshGitBranches();
    incrementModalCount();
    return () => {
      decrementModalCount();
    };
  }, [open, refreshGitBranches, incrementModalCount, decrementModalCount]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const localBranches = useMemo(() => {
    const list = gitBranches?.branches ?? [];
    const q = filter.trim().toLowerCase();
    return list.filter((b) => !b.is_remote && (!q || b.name.toLowerCase().includes(q)));
  }, [gitBranches, filter]);

  const baseBranchName = useMemo(() => {
    const list = gitBranches?.branches ?? [];
    if (list.some((b) => !b.is_remote && b.name === 'main')) return 'main';
    if (list.some((b) => !b.is_remote && b.name === 'master')) return 'master';
    return 'main';
  }, [gitBranches]);

  if (!gitBranches || !gitBranches.is_git_repo) {
    return null;
  }

  const currentBranch = gitBranches.current_branch;
  const currentLabel = currentBranch || (gitBranches.is_detached ? 'HEAD (detached)' : 'git');
  const isCurrentFeatureBranch = Boolean(currentBranch && currentBranch !== baseBranchName);

  const handleSwitch = async (branchName: string) => {
    if (busy || branchName === gitBranches.current_branch) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await switchGitBranch(branchName);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReviewBranch = (branchName: string) => {
    setOpen(false);
    openBranchReview(branchName);
  };

  const handlePlayBranch = async (branchName: string) => {
    setOpen(false);
    requestOpenPanel('preview', t('playtest.tabTitle'), {});
    await startBranchPreview(branchName);
  };

  const handleDeleteCleanBranch = async (branchName: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCleanGitBranch(branchName);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const trimmedFilter = filter.trim();
  const hasExactLocalMatch =
    trimmedFilter.length > 0 && localBranches.some((b) => b.name === trimmedFilter);
  const canQuickCreate = trimmedFilter.length > 0 && !hasExactLocalMatch;

  const handleQuickCreate = async (branchName: string) => {
    if (!branchName || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createGitBranch(branchName);
      setFilter('');
      setCreating(false);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newBranchName.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      await createGitBranch(clean);
      setNewBranchName('');
      setCreating(false);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={containerRef} className="branch-selector">
      <button
        type="button"
        className="btn-ghost-sm inline-icon-btn branch-trigger-btn"
        onClick={() => {
          setError(null);
          if (open) {
            setOpen(false);
            setCreating(false);
          } else {
            setCreating(false);
            setOpen(true);
          }
        }}
        title={t('git.branchTooltip')}
      >
        <GitBranchIcon size={13} />
        <span className="branch-trigger-name">{currentLabel}</span>
        {gitBranches.dirty_files_count > 0 && (
          <span
            className="branch-dirty-badge"
            title={t('git.dirtyFiles', { count: gitBranches.dirty_files_count })}
          >
            {gitBranches.dirty_files_count}
          </span>
        )}
        <span className="branch-caret" aria-hidden="true">
          ▾
        </span>
      </button>

      <button
        type="button"
        className="btn-ghost-sm inline-icon-btn branch-quick-create-btn"
        onClick={() => {
          setError(null);
          if (open && creating) {
            setOpen(false);
            setCreating(false);
          } else {
            setCreating(true);
            setOpen(true);
          }
        }}
        aria-label={t('git.newBranch')}
        title={t('git.newBranch')}
      >
        <PlusIcon size={12} />
      </button>

      {isCurrentFeatureBranch && currentBranch && (
        <button
          type="button"
          className="btn-ghost-sm inline-icon-btn branch-quick-merge-btn"
          data-testid="topbar-branch-review-btn"
          onClick={() => handleReviewBranch(currentBranch)}
          title={t('git.reviewBranchTooltip')}
        >
          <GitMergeIcon size={12} />
          <span>{t('git.mergeIntoMainShort', { base: baseBranchName })}</span>
        </button>
      )}

      {open && (
        <div className="branch-popover" role="dialog" aria-label={t('git.branchesTitle')}>
          <div className="branch-popover-header">
            <input
              type="text"
              className="loop-input-sm"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t('git.filterBranches')}
              autoFocus={!creating}
            />
          </div>

          {error && <div className="branch-popover-error">{error}</div>}

          <div className="branch-list">
            {localBranches.length === 0 && !canQuickCreate ? (
              <div className="branch-empty">{t('git.noBranches')}</div>
            ) : (
              <>
                {localBranches.map((b) => {
                  const canDeleteClean = Boolean(
                    b.is_merged &&
                      !b.is_current &&
                      b.name !== baseBranchName &&
                      b.name !== 'main' &&
                      b.name !== 'master'
                  );
                  return (
                    <div
                      key={b.name}
                      className={`branch-item-row ${b.is_current ? 'active' : ''}`}
                    >
                      <button
                        type="button"
                        className="branch-item-main"
                        disabled={busy}
                        onClick={() => void handleSwitch(b.name)}
                      >
                        <span className="branch-item-name">{b.name}</span>
                        {canDeleteClean && (
                          <span className="branch-clean-tag">{t('git.mergedCleanBadge')}</span>
                        )}
                        {b.last_commit_short && (
                          <code className="branch-item-sha">{b.last_commit_short}</code>
                        )}
                      </button>
                      <div className="branch-item-actions">
                        <button
                          type="button"
                          className="btn-icon-xs branch-row-action-btn"
                          data-testid={`branch-play-${b.name}`}
                          disabled={busy}
                          onClick={() => void handlePlayBranch(b.name)}
                          title={t('git.playBranchTooltip')}
                          aria-label={`${t('git.playBranch')} ${b.name}`}
                        >
                          <PlayIcon size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn-icon-xs branch-row-action-btn"
                          data-testid={`branch-review-${b.name}`}
                          disabled={busy}
                          onClick={() => handleReviewBranch(b.name)}
                          title={t('git.reviewBranchTooltip')}
                          aria-label={`${t('git.reviewBranch')} ${b.name}`}
                        >
                          <FileDiffIcon size={12} />
                        </button>
                        {canDeleteClean && (
                          <button
                            type="button"
                            className="btn-icon-xs branch-row-action-btn branch-delete-btn"
                            data-testid={`branch-delete-${b.name}`}
                            disabled={busy}
                            onClick={() => void handleDeleteCleanBranch(b.name)}
                            title={t('git.deleteCleanBranchTooltip')}
                            aria-label={`${t('git.deleteCleanBranch')} ${b.name}`}
                          >
                            <TrashIcon size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
                {canQuickCreate && (
                  <button
                    type="button"
                    className="branch-item branch-quick-create-item"
                    disabled={busy}
                    onClick={() => void handleQuickCreate(trimmedFilter)}
                  >
                    <span className="branch-item-name">
                      {`+ ${t('git.create')} "${trimmedFilter}"`}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>

          {isCurrentFeatureBranch && currentBranch && (
            <button
              type="button"
              className="btn-primary-sm inline-icon-btn branch-popover-merge-cta"
              data-testid="branch-popover-merge-current-btn"
              onClick={() => handleReviewBranch(currentBranch)}
            >
              <GitMergeIcon size={12} />
              <span>{t('git.mergeIntoMain', { base: baseBranchName })}</span>
            </button>
          )}

          <div className="branch-popover-footer">
            {creating ? (
              <form className="branch-create-form" onSubmit={(e) => void handleCreate(e)}>
                <input
                  type="text"
                  className="loop-input-sm"
                  value={newBranchName}
                  onChange={(e) => setNewBranchName(e.target.value)}
                  placeholder={t('git.newBranchPlaceholder')}
                  disabled={busy}
                  autoFocus
                />
                <button
                  type="submit"
                  className="btn-primary-sm"
                  disabled={busy || !newBranchName.trim()}
                >
                  {t('git.create')}
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn branch-new-btn"
                onClick={() => setCreating(true)}
              >
                <PlusIcon size={12} />
                <span>{t('git.newBranch')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

