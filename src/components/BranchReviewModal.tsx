import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import type { GitBranchDiffResult, GitMergeCheckResult } from '../types/ipc';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CloseIcon,
  CodeIcon,
  FileDiffIcon,
  GamepadIcon,
  GitBranchIcon,
  GitMergeIcon,
  RefreshIcon,
  SquareIcon,
  TrashIcon,
} from './Icons';
import { resolvePanelForWorkspaceFile } from '../lib/workspaceFileRouter';

interface DiffSection {
  filePath: string;
  lines: string[];
}

function splitDiffByFile(rawDiff: string): DiffSection[] {
  if (!rawDiff.trim()) return [];
  const sections: DiffSection[] = [];
  let current: DiffSection | null = null;
  for (const line of rawDiff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const filePath = match ? match[2] : line.replace('diff --git ', '').trim();
      current = { filePath, lines: [line] };
      sections.push(current);
    } else if (!current) {
      current = { filePath: '', lines: [line] };
      sections.push(current);
    } else {
      current.lines.push(line);
    }
  }
  return sections;
}

export const BranchReviewModal: React.FC = () => {
  const { t } = useI18n();
  const branchReviewTarget = useWorkspaceStore((s) => s.branchReviewTarget);
  const openBranchReview = useWorkspaceStore((s) => s.openBranchReview);
  const closeBranchReview = useWorkspaceStore((s) => s.closeBranchReview);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const getBranchDiff = useWorkspaceStore((s) => s.getBranchDiff);
  const checkBranchMerge = useWorkspaceStore((s) => s.checkBranchMerge);
  const mergeBranchIntoMain = useWorkspaceStore((s) => s.mergeBranchIntoMain);
  const commitGitChanges = useWorkspaceStore((s) => s.commitGitChanges);
  const deleteCleanGitBranch = useWorkspaceStore((s) => s.deleteCleanGitBranch);
  const startBranchPreview = useWorkspaceStore((s) => s.startBranchPreview);
  const stopPreview = useWorkspaceStore((s) => s.stopPreview);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const previewBranch = useWorkspaceStore((s) => s.previewBranch);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const [diffData, setDiffData] = useState<GitBranchDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeCheck, setMergeCheck] = useState<GitMergeCheckResult | null>(null);
  const [mergeMessage, setMergeMessage] = useState<string | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [launchingBranch, setLaunchingBranch] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [commitBusy, setCommitBusy] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const open = Boolean(branchReviewTarget);

  useEffect(() => {
    if (!open) return;
    incrementModalCount();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        closeBranchReview();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      decrementModalCount();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, incrementModalCount, decrementModalCount, closeBranchReview]);

  const loadDiff = useCallback(
    async (branchName: string, preserveFeedback = false) => {
      setLoadingDiff(true);
      setDiffError(null);
      setMergeCheck(null);
      if (!preserveFeedback) {
        setMergeError(null);
        setMergeMessage(null);
      }
      setSelectedFile(null);
      try {
        const res = await getBranchDiff(branchName);
        setDiffData(res);
      } catch (err) {
        setDiffData(null);
        setDiffError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingDiff(false);
      }
    },
    [getBranchDiff]
  );

  useEffect(() => {
    if (!branchReviewTarget) return;
    void loadDiff(branchReviewTarget);
  }, [branchReviewTarget, loadDiff]);

  const localBranches = useMemo(
    () => (gitBranches?.branches ?? []).filter((b) => !b.is_remote),
    [gitBranches]
  );

  const diffSections = useMemo(() => splitDiffByFile(diffData?.diff ?? ''), [diffData?.diff]);

  const visibleDiffLines = useMemo(() => {
    if (!diffData?.diff) return [];
    if (!selectedFile) {
      return diffData.diff.split('\n');
    }
    const cleanTarget = selectedFile.includes(' -> ')
      ? selectedFile.split(' -> ').pop() ?? selectedFile
      : selectedFile;
    const matched = diffSections.filter(
      (sec) => sec.filePath === cleanTarget || sec.filePath.endsWith(cleanTarget)
    );
    if (matched.length === 0) {
      return diffData.diff.split('\n');
    }
    return matched.flatMap((sec) => sec.lines);
  }, [diffData?.diff, diffSections, selectedFile]);

  if (!open || !branchReviewTarget) {
    return null;
  }

  const baseBranch = diffData?.base_branch ?? 'main';
  const isBaseBranch = branchReviewTarget === baseBranch;
  const isPlayingThisBranch = Boolean(previewStatus?.running && previewBranch === branchReviewTarget);
  const canDeleteCleanBranch = Boolean(
    !isBaseBranch &&
      branchReviewTarget !== 'main' &&
      branchReviewTarget !== 'master' &&
      diffData &&
      !diffData.is_current &&
      diffData.ahead_count === 0
  );

  const handlePlayBranch = async () => {
    setLaunchingBranch(true);
    try {
      await startBranchPreview(branchReviewTarget);
    } finally {
      setLaunchingBranch(false);
    }
  };

  const handleMergeClick = async () => {
    if (mergeBusy || isBaseBranch) return;
    setMergeBusy(true);
    setMergeError(null);
    setMergeMessage(null);
    setMergeCheck(null);
    try {
      const check = await checkBranchMerge(branchReviewTarget);
      if (!check.can_merge_cleanly && (check.requires_stash || check.colliding_files.length > 0)) {
        setMergeCheck(check);
        return;
      }
      const res = await mergeBranchIntoMain(branchReviewTarget, false);
      if (res.merged) {
        const msg = res.message || t('git.mergeSuccess');
        setMergeMessage(msg);
        pushToast({ kind: 'success', title: msg });
        await loadDiff(branchReviewTarget, true);
      } else {
        setMergeError(res.message);
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setMergeBusy(false);
    }
  };

  const handleOpenFileInEditor = (relPath: string) => {
    const resolved = resolvePanelForWorkspaceFile(relPath);
    requestOpenPanel(resolved.panelType, resolved.title, resolved.params);
    closeBranchReview();
  };

  const handleConfirmStashMerge = async () => {
    if (mergeBusy || isBaseBranch) return;
    setMergeBusy(true);
    setMergeError(null);
    setMergeMessage(null);
    try {
      const res = await mergeBranchIntoMain(branchReviewTarget, true);
      if (res.merged) {
        setMergeCheck(null);
        setMergeMessage(res.message || t('git.mergeSuccess'));
        await loadDiff(branchReviewTarget, true);
      } else {
        setMergeError(res.message);
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setMergeBusy(false);
    }
  };

  const handleQuickCommit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const clean = commitMessage.trim();
    if (!clean || commitBusy) return;
    setCommitBusy(true);
    setMergeError(null);
    setMergeMessage(null);
    try {
      const res = await commitGitChanges(clean, true);
      if (res.committed) {
        setCommitMessage('');
        setMergeCheck(null);
        setMergeMessage(res.message || t('git.commitSuccess'));
        await loadDiff(branchReviewTarget, true);
      } else {
        setMergeError(res.message);
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommitBusy(false);
    }
  };

  const handleDeleteCleanBranch = async () => {
    if (!canDeleteCleanBranch || deleteBusy) return;
    setDeleteBusy(true);
    setMergeError(null);
    try {
      const res = await deleteCleanGitBranch(branchReviewTarget);
      if (res.deleted) {
        closeBranchReview();
      } else {
        setMergeError(res.message);
      }
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const modalContent = (
    <div
      className="lightbox-backdrop"
      data-testid="branch-review-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('git.branchReviewTitle')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          closeBranchReview();
        }
      }}
    >
      <div className="settings-modal branch-review-modal">
        <div className="lightbox-header">
          <div className="branch-review-header-left">
            <FileDiffIcon size={16} />
            <span className="lightbox-title">{t('git.branchReviewTitle')}</span>
            <div className="branch-review-picker">
              <GitBranchIcon size={13} />
              <select
                className="loop-input-sm branch-review-select"
                data-testid="branch-review-select"
                value={branchReviewTarget}
                onChange={(e) => openBranchReview(e.target.value)}
              >
                {localBranches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                    {b.is_current ? ' *' : ''}
                  </option>
                ))}
              </select>
              <span className="branch-review-arrow">→</span>
              <code className="branch-review-base">{baseBranch}</code>
            </div>
          </div>

          <div className="branch-review-header-right">
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              onClick={() => void loadDiff(branchReviewTarget)}
              disabled={loadingDiff}
              title={t('loops.refresh')}
            >
              <RefreshIcon size={12} />
            </button>
            <button
              type="button"
              className="btn-icon-xs"
              onClick={closeBranchReview}
              aria-label={t('settings.close')}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        <div className="branch-review-actions-bar">
          <div className="branch-review-stats">
            {diffData && !isBaseBranch && (
              <>
                <span className="branch-stat-chip ahead">
                  {t('git.commitsAhead', { count: diffData.ahead_count })}
                </span>
                {diffData.behind_count > 0 && (
                  <span className="branch-stat-chip behind">
                    {t('git.commitsBehind', { count: diffData.behind_count })}
                  </span>
                )}
              </>
            )}
            {diffData && diffData.uncommitted_count > 0 && (
              <span className="branch-stat-chip dirty">
                {t('git.uncommittedBadge', { count: diffData.uncommitted_count })}
              </span>
            )}
            {isPlayingThisBranch && (
              <span className="branch-stat-chip running">
                {t('git.runningBranch', { branch: branchReviewTarget })}
              </span>
            )}
          </div>

          <div className="branch-review-cta-group">
            {isPlayingThisBranch ? (
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                data-testid="branch-review-stop-btn"
                onClick={() => void stopPreview()}
              >
                <SquareIcon size={11} />
                <span>{t('playtest.stopPreview')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                data-testid="branch-review-play-btn"
                disabled={launchingBranch}
                onClick={() => void handlePlayBranch()}
              >
                <GamepadIcon size={13} />
                <span>{t('git.playBranch')}</span>
              </button>
            )}

            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              onClick={() => {
                requestOpenPanel('preview', t('playtest.tabTitle'), {});
                closeBranchReview();
              }}
            >
              <span>{t('git.openPlaytestPanel')}</span>
            </button>

            {canDeleteCleanBranch && (
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn branch-delete-btn"
                data-testid="branch-review-delete-btn"
                disabled={deleteBusy || mergeBusy}
                onClick={() => void handleDeleteCleanBranch()}
                title={t('git.deleteCleanBranchTooltip')}
              >
                <TrashIcon size={12} />
                <span>{deleteBusy ? t('git.deletingBranch') : t('git.deleteCleanBranch')}</span>
              </button>
            )}

            <button
              type="button"
              className="btn-primary-sm inline-icon-btn"
              data-testid="branch-review-merge-btn"
              disabled={mergeBusy || isBaseBranch}
              onClick={() => void handleMergeClick()}
              title={isBaseBranch ? t('git.sameBranchHint', { base: baseBranch }) : undefined}
            >
              <GitMergeIcon size={13} />
              <span>
                {mergeBusy
                  ? t('git.merging')
                  : t('git.mergeIntoMain', { base: baseBranch })}
              </span>
            </button>
          </div>
        </div>

        {diffData?.is_current && diffData.uncommitted_count > 0 && (
          <form
            className="branch-review-commit-bar"
            data-testid="branch-review-commit-bar"
            onSubmit={(e) => void handleQuickCommit(e)}
          >
            <span className="branch-commit-label">{t('git.commitPendingTitle')}</span>
            <input
              type="text"
              className="loop-input-sm branch-commit-input"
              data-testid="branch-review-commit-input"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder={t('git.commitPlaceholder')}
              disabled={commitBusy}
            />
            <button
              type="submit"
              className="btn-primary-sm inline-icon-btn"
              data-testid="branch-review-commit-btn"
              disabled={commitBusy || !commitMessage.trim()}
            >
              <span>{commitBusy ? t('git.committing') : t('git.commitBtn')}</span>
            </button>
          </form>
        )}

        {mergeMessage && (
          <div className="branch-review-banner success" data-testid="branch-review-merge-success">
            <CheckCircleIcon size={14} />
            <span>{mergeMessage}</span>
          </div>
        )}

        {mergeError && (
          <div className="branch-review-banner error" data-testid="branch-review-merge-error">
            <AlertCircleIcon size={14} />
            <span>{mergeError}</span>
          </div>
        )}

        {mergeCheck && !mergeCheck.can_merge_cleanly && (
          <div className="branch-review-banner warn" data-testid="branch-review-collision-banner">
            <div className="branch-collision-copy">
              <div className="branch-collision-title">
                <AlertCircleIcon size={14} />
                <span>{t('git.mergeCollisionTitle')}</span>
              </div>
              <div className="branch-collision-files">
                {(mergeCheck.colliding_files.length > 0
                  ? mergeCheck.colliding_files
                  : mergeCheck.dirty_files
                ).map((f) => (
                  <code key={f} className="branch-collision-file">
                    {f}
                  </code>
                ))}
              </div>
              <div className="muted-text" style={{ fontSize: 11.5 }}>
                {t('git.mergeCollisionHint')}
              </div>
            </div>
            <button
              type="button"
              className="btn-primary-sm inline-icon-btn"
              data-testid="branch-review-stash-merge-btn"
              disabled={mergeBusy}
              onClick={() => void handleConfirmStashMerge()}
            >
              <GitMergeIcon size={13} />
              <span>{t('git.stashAndMerge', { base: baseBranch })}</span>
            </button>
          </div>
        )}

        <div className="branch-review-body">
          {loadingDiff ? (
            <div className="branch-review-empty">{t('git.loadingDiff')}</div>
          ) : diffError ? (
            <div className="branch-review-empty error">{diffError}</div>
          ) : !diffData ? (
            <div className="branch-review-empty">
              {t('git.noChanges', { base: baseBranch })}
            </div>
          ) : (
            <>
              <aside className="branch-review-sidebar">
                <div className="branch-review-section">
                  <div className="branch-review-section-title">
                    {t('git.changedFilesHeading', { count: diffData.files.length })}
                  </div>
                  {diffData.files.length === 0 ? (
                    <div className="muted-text" style={{ fontSize: 11.5 }}>
                      {isBaseBranch
                        ? t('git.sameBranchHint', { base: baseBranch })
                        : t('git.noChanges', { base: baseBranch })}
                    </div>
                  ) : (
                    <div className="branch-files-list">
                      <button
                        type="button"
                        className={`branch-file-row ${selectedFile === null ? 'active' : ''}`}
                        onClick={() => setSelectedFile(null)}
                      >
                        <span className="branch-file-path">{t('git.allFiles')}</span>
                      </button>
                      {diffData.files.map((file) => {
                        const isDeleted = file.status.trim().toUpperCase().startsWith('D');
                        return (
                          <div
                            key={`${file.status}-${file.path}`}
                            className={`branch-file-row-wrap ${selectedFile === file.path ? 'active' : ''}`}
                          >
                            <button
                              type="button"
                              className={`branch-file-row ${selectedFile === file.path ? 'active' : ''}`}
                              onClick={() => setSelectedFile(file.path)}
                              title={file.path}
                            >
                              <span
                                className={`branch-file-status status-${file.status.toLowerCase()}`}
                              >
                                {file.status}
                              </span>
                              <span className="branch-file-path">{file.path}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-icon-xs branch-file-open-btn"
                              data-testid={`branch-open-file-${file.path}`}
                              disabled={isDeleted}
                              title={
                                isDeleted
                                  ? t('branchReview.deletedFileDisabled')
                                  : t('branchReview.openInEditor')
                              }
                              aria-label={t('branchReview.openInEditor')}
                              onClick={() => handleOpenFileInEditor(file.path)}
                            >
                              <CodeIcon size={11} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {diffData.commits.length > 0 && (
                  <div className="branch-review-section">
                    <div className="branch-review-section-title">
                      {t('git.commitsHeading')}
                    </div>
                    <ul className="branch-commits-list">
                      {diffData.commits.map((c, idx) => (
                        <li key={`${c}-${idx}`} className="branch-commit-item">
                          {c}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </aside>

              <div className="branch-review-diff-pane" data-testid="branch-review-diff-pane">
                {selectedFile && (() => {
                  const fileEntry = diffData.files.find((f) => f.path === selectedFile);
                  const isDeleted = Boolean(
                    fileEntry?.status.trim().toUpperCase().startsWith('D')
                  );
                  return (
                    <div className="branch-diff-file-bar">
                      <span className="branch-diff-file-name truncate-text">{selectedFile}</span>
                      <button
                        type="button"
                        className="btn-ghost-sm inline-icon-btn"
                        data-testid="branch-diff-open-editor-btn"
                        disabled={isDeleted}
                        title={
                          isDeleted
                            ? t('branchReview.deletedFileDisabled')
                            : t('branchReview.openInEditor')
                        }
                        onClick={() => handleOpenFileInEditor(selectedFile)}
                      >
                        <CodeIcon size={12} />
                        <span>{t('branchReview.openInEditor')}</span>
                      </button>
                    </div>
                  );
                })()}
                {visibleDiffLines.length === 0 || !diffData.diff.trim() ? (
                  <div className="branch-review-empty">
                    {t('git.noChanges', { base: baseBranch })}
                  </div>
                ) : (
                  <pre className="branch-diff-pre">
                    {visibleDiffLines.map((line, idx) => {
                      let cls = 'diff-line';
                      if (line.startsWith('diff --git ') || line.startsWith('index ')) {
                        cls += ' diff-meta';
                      } else if (line.startsWith('@@')) {
                        cls += ' diff-hunk';
                      } else if (line.startsWith('+') && !line.startsWith('+++')) {
                        cls += ' diff-add';
                      } else if (line.startsWith('-') && !line.startsWith('---')) {
                        cls += ' diff-del';
                      }
                      return (
                        <div key={idx} className={cls}>
                          {line || ' '}
                        </div>
                      );
                    })}
                  </pre>
                )}
                {diffData.truncated && (
                  <div className="branch-diff-truncated">{t('git.diffTruncated')}</div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
};
