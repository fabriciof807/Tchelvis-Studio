import React, { useMemo, useState } from 'react';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { useI18n } from '../../i18n/useI18n';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshIcon,
} from '../../components/Icons';

export const LoopsDrawerSection: React.FC = () => {
  const { t } = useI18n();
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const archivedLoopRunIds = useWorkspaceStore((s) => s.archivedLoopRunIds);
  const archiveLoopRun = useWorkspaceStore((s) => s.archiveLoopRun);
  const unarchiveLoopRun = useWorkspaceStore((s) => s.unarchiveLoopRun);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const [archivedLoopsExpanded, setArchivedLoopsExpanded] = useState(false);

  const archivedLoopSet = useMemo(() => new Set(archivedLoopRunIds), [archivedLoopRunIds]);
  const activeLoopRuns = useMemo(
    () => loopRuns.filter((r) => r.status === 'running' || !archivedLoopSet.has(r.run_id)),
    [loopRuns, archivedLoopSet]
  );
  const archivedLoopRuns = useMemo(
    () => loopRuns.filter((r) => r.status !== 'running' && archivedLoopSet.has(r.run_id)),
    [loopRuns, archivedLoopSet]
  );

  return (
    <div className="drawer-section">
      <div className="drawer-header">
        <span>{t('drawer.loops')}</span>
        <div className="drawer-header-actions">
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() =>
              requestOpenPanel('loops', 'Loops', {
                openCreateModal: true,
                openCreateModalNonce: Date.now(),
              })
            }
            title={t('loops.newLoop')}
            aria-label={t('loops.newLoop')}
          >
            <PlusIcon size={13} />
          </button>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() => void refreshLoopRuns()}
            title={t('loops.refresh')}
            aria-label={t('loops.refresh')}
          >
            <RefreshIcon size={13} />
          </button>
        </div>
      </div>
      <div className="drawer-scroll">
        {loopRuns.length === 0 ? (
          <div className="drawer-empty">
            <div>{t('drawer.noLoops')}</div>
            <button
              type="button"
              className="btn-primary-sm"
              style={{ marginTop: 8 }}
              onClick={() =>
                requestOpenPanel('loops', 'Loops', {
                  openCreateModal: true,
                  openCreateModalNonce: Date.now(),
                })
              }
            >
              + {t('loops.newLoop')}
            </button>
          </div>
        ) : activeLoopRuns.length === 0 ? (
          <div className="drawer-empty">{t('drawer.allLoopsArchived')}</div>
        ) : (
          activeLoopRuns.map((run) => (
            <div key={run.run_id} className="drawer-loop-row">
              <button
                type="button"
                className="drawer-list-item drawer-loop-main"
                onClick={() => requestOpenPanel('loops', 'Loops', { runId: run.run_id })}
              >
                <div className="drawer-item-title">{run.title}</div>
                <span className={`loop-status-pill status-${run.status}`}>
                  {run.raw_status ?? run.status}
                </span>
              </button>
              {run.status !== 'running' && (
                <button
                  type="button"
                  className="btn-icon-xs drawer-loop-archive-btn"
                  onClick={() => archiveLoopRun(run.run_id)}
                  title={t('drawer.archiveLoop')}
                  aria-label={`${t('drawer.archiveLoop')}: ${run.title}`}
                >
                  <ArchiveIcon size={13} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
      {loopRuns.length > 0 && (
        <div className={`drawer-archived-section ${archivedLoopsExpanded ? 'expanded' : ''}`}>
          <button
            type="button"
            className="drawer-archived-bar"
            aria-expanded={archivedLoopsExpanded}
            onClick={() => setArchivedLoopsExpanded((prev) => !prev)}
          >
            <span className="drawer-archived-bar-left">
              {archivedLoopsExpanded ? (
                <ChevronDownIcon size={12} />
              ) : (
                <ChevronRightIcon size={12} />
              )}
              <ArchiveIcon size={12} />
              <span>{t('drawer.archivedLoops')}</span>
            </span>
            <span className="drawer-archived-count">{archivedLoopRuns.length}</span>
          </button>
          {archivedLoopsExpanded && (
            <div className="drawer-archived-list">
              {archivedLoopRuns.length === 0 ? (
                <div className="drawer-archived-empty">{t('drawer.noArchivedLoops')}</div>
              ) : (
                archivedLoopRuns.map((run) => (
                  <div key={run.run_id} className="drawer-loop-row drawer-loop-row-archived">
                    <button
                      type="button"
                      className="drawer-list-item drawer-loop-main"
                      onClick={() => requestOpenPanel('loops', 'Loops', { runId: run.run_id })}
                    >
                      <div className="drawer-item-title">{run.title}</div>
                      <span className={`loop-status-pill status-${run.status}`}>
                        {run.raw_status ?? run.status}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-icon-xs drawer-loop-archive-btn"
                      onClick={() => unarchiveLoopRun(run.run_id)}
                      title={t('drawer.unarchiveLoop')}
                      aria-label={`${t('drawer.unarchiveLoop')}: ${run.title}`}
                    >
                      <ArchiveRestoreIcon size={13} />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
