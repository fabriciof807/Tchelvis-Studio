import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import {
  ipc,
  type GitMergeCheckResult,
  type LoopRunState,
  type LoopWorkflowInfo,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { injectLensCsp } from './CustomLensPanel';
import { LoopCreateModal } from '../components/LoopCreateModal';
import { WorkflowCreateModal } from '../components/WorkflowCreateModal';

export interface LoopsPanelParams {
  runId?: string;
  draftTitle?: string;
  draftSpec?: string;
}

const DEFAULT_WORKFLOW = 'fast-worker-reviewer';

function formatDurationMs(ms?: number | null): string | null {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return null;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatElapsedSince(iso: string | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  const totalSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const LoopsPanel: React.FC<IDockviewPanelProps<LoopsPanelParams>> = ({ params }) => {
  const { t } = useI18n();
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const loopWorkflows = useWorkspaceStore((s) => s.loopWorkflows);
  const tchelvisSyncStatus = useWorkspaceStore((s) => s.tchelvisSyncStatus);
  const syncingTchelvis = useWorkspaceStore((s) => s.syncingTchelvis);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const syncTchelvisLoops = useWorkspaceStore((s) => s.syncTchelvisLoops);
  const startPreview = useWorkspaceStore((s) => s.startPreview);
  const stopPreview = useWorkspaceStore((s) => s.stopPreview);
  const capturePreviewFrame = useWorkspaceStore((s) => s.capturePreviewFrame);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(params?.runId ?? null);
  const [reportHtml, setReportHtml] = useState<string | null>(null);
  const [mergeCheck, setMergeCheck] = useState<GitMergeCheckResult | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const [workflows, setWorkflows] = useState<LoopWorkflowInfo[]>([]);
  const [preferredWorkflow, setPreferredWorkflow] = useState<string>(DEFAULT_WORKFLOW);
  const [draftData, setDraftData] = useState<{ title?: string; spec?: string }>({});
  const [loopModalOpen, setLoopModalOpen] = useState<boolean>(
    () => Boolean(params?.draftTitle || params?.draftSpec)
  );
  const [workflowModalOpen, setWorkflowModalOpen] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const appliedParamRunIdRef = useRef<string | undefined>(undefined);
  const appliedDraftKeyRef = useRef<string>('');

  const loadWorkflows = useCallback(() => {
    void ipc
      .listLoopWorkflows()
      .then((list) => {
        if (list.length === 0) return;
        setWorkflows(list);
        setPreferredWorkflow((curr) =>
          list.some((w) => w.name === curr) ? curr : list[0].name
        );
      })
      .catch(() => {
        // Keep fallback option
      });
  }, []);

  useEffect(() => {
    loadWorkflows();
  }, [loadWorkflows]);

  useEffect(() => {
    if (loopWorkflows.length === 0) return;
    setWorkflows(loopWorkflows);
    setPreferredWorkflow((curr) =>
      loopWorkflows.some((w) => w.name === curr) ? curr : loopWorkflows[0].name
    );
  }, [loopWorkflows]);

  useEffect(() => {
    if (params?.runId && params.runId !== appliedParamRunIdRef.current) {
      appliedParamRunIdRef.current = params.runId;
      setSelectedRunId(params.runId);
    } else if (!selectedRunId && loopRuns.length > 0) {
      setSelectedRunId(loopRuns[0].run_id);
    }
  }, [params?.runId, loopRuns, selectedRunId]);

  useEffect(() => {
    if (params?.draftTitle || params?.draftSpec) {
      const draftKey = `${params.draftTitle ?? ''}::${params.draftSpec ?? ''}`;
      if (draftKey !== appliedDraftKeyRef.current) {
        appliedDraftKeyRef.current = draftKey;
        setDraftData({ title: params.draftTitle, spec: params.draftSpec });
        setLoopModalOpen(true);
      }
    }
  }, [params?.draftTitle, params?.draftSpec]);

  const handleCloseLoopModal = useCallback(() => {
    setLoopModalOpen(false);
    setDraftData({});
  }, []);

  const handleCloseWorkflowModal = useCallback(() => {
    setWorkflowModalOpen(false);
  }, []);

  const activeRun: LoopRunState | undefined = useMemo(
    () => loopRuns.find((r) => r.run_id === selectedRunId) ?? loopRuns[0],
    [loopRuns, selectedRunId]
  );

  useEffect(() => {
    if (activeRun?.status !== 'running') return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeRun?.status, activeRun?.run_id]);

  const handleStopLoop = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      await ipc.stopLoop(activeRun.run_id);
      await refreshLoopRuns();
      setActionMessage(`Cancelamento solicitado para ${activeRun.run_id}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLoadReport = async (runId: string) => {
    setActionError(null);
    try {
      const html = await ipc.readLoopReport(runId);
      setReportHtml(injectLensCsp(html));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStagingStart = async () => {
    if (!activeRun?.worktree_path) return;
    setBusy(true);
    setActionError(null);
    try {
      await startPreview('staging', activeRun.worktree_path);
      setActionMessage(`Staging iniciado para ${activeRun.run_id}.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStagingStop = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await stopPreview();
      setActionMessage('Preview de staging encerrado.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStagingRestart = async () => {
    if (!activeRun?.worktree_path) return;
    setBusy(true);
    setActionError(null);
    try {
      await stopPreview();
      await startPreview('staging', activeRun.worktree_path);
      setActionMessage('Preview de staging reiniciado.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCapture = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await capturePreviewFrame();
      setActionMessage('Frame + log anexados como chip one-shot no Chat.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleApproveAndIntegrate = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    setActionMessage(null);
    try {
      if (previewStatus?.running) {
        await stopPreview();
      }
      const check = await ipc.gitCheckWorktreeMerge(activeRun.run_id);
      if (!check.can_merge_cleanly || check.requires_stash || check.colliding_files.length > 0) {
        setMergeCheck(check);
        setBusy(false);
        return;
      }
      const res = await ipc.gitMergeWorktree(activeRun.run_id, false);
      setActionMessage(res.message);
      await refreshLoopRuns();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmStashMerge = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await ipc.gitMergeWorktree(activeRun.run_id, true);
      setMergeCheck(null);
      setActionMessage(res.message);
      await refreshLoopRuns();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const isStagingActiveForRun =
    Boolean(previewStatus?.running) &&
    previewStatus?.mode === 'staging' &&
    (!activeRun?.worktree_path || previewStatus?.worktree_path === activeRun.worktree_path);

  const canIntegrate =
    Boolean(activeRun) &&
    activeRun?.status === 'completed' &&
    Boolean(activeRun?.branch || activeRun?.worktree_path);

  const elapsedStr =
    activeRun?.status === 'running' ? formatElapsedSince(activeRun.created_at, nowMs) : null;

  return (
    <div className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <span className="file-badge">Tchelvis-Supervisor</span>
          {tchelvisSyncStatus?.installed_version && (
            <span className="sandbox-badge" title={tchelvisSyncStatus.message}>
              tchelvis v{tchelvisSyncStatus.installed_version}
              {tchelvisSyncStatus.installed_commit ? ` (${tchelvisSyncStatus.installed_commit})` : ''}
            </span>
          )}
          <select
            className="select-sm"
            value={activeRun?.run_id ?? ''}
            onChange={(e) => {
              setSelectedRunId(e.target.value);
              setReportHtml(null);
              setMergeCheck(null);
            }}
          >
            {loopRuns.length === 0 && <option value="">{t('loops.selectPlaceholder')}</option>}
            {loopRuns.map((run) => (
              <option key={run.run_id} value={run.run_id}>
                [{run.status}] {run.title} ({run.run_id})
              </option>
            ))}
          </select>
        </div>
        <div className="panel-toolbar-right">
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => setWorkflowModalOpen(true)}
          >
            + {t('loops.newWorkflow')}
          </button>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={() => setLoopModalOpen(true)}
          >
            + {t('loops.newLoop')}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => void syncTchelvisLoops(true)}
            disabled={syncingTchelvis}
          >
            {syncingTchelvis ? t('loops.syncingTchelvis') : t('loops.syncTchelvis')}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => void refreshLoopRuns()}
          >
            {t('loops.refresh')}
          </button>
          {activeRun && (
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => void handleLoadReport(activeRun.run_id)}
            >
              {t('loops.viewReport')}
            </button>
          )}
        </div>
      </div>

      {tchelvisSyncStatus?.auto_updated && (
        <div className="banner-info">{t('loops.tchelvisAutoUpdated')}</div>
      )}
      {actionMessage && <div className="banner-info">{actionMessage}</div>}
      {actionError && <div className="banner-error">{actionError}</div>}

      {mergeCheck && (
        <div className="banner-warning">
          <div>
            <strong>{t('loops.mergeWarning')}</strong>{' '}
            <code>
              {(mergeCheck.colliding_files.length > 0
                ? mergeCheck.colliding_files
                : mergeCheck.dirty_files
              ).join(', ') || 'working tree'}
            </code>
          </div>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-warn-sm"
              disabled={busy}
              onClick={() => void handleConfirmStashMerge()}
            >
              {t('loops.stashAndMerge')}
            </button>
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => setMergeCheck(null)}
            >
              {t('loops.abort')}
            </button>
          </div>
        </div>
      )}

      <div className="loops-content">
        {!activeRun ? (
          <div className="panel-empty">
            <div>{t('loops.noRunsHint')}</div>
            <button
              type="button"
              className="btn-primary-sm"
              style={{ marginTop: 12 }}
              onClick={() => setLoopModalOpen(true)}
            >
              + {t('loops.newLoop')}
            </button>
          </div>
        ) : (
          <>
            {activeRun.status === 'running' && (
              <div data-testid="loop-live-banner" className="loop-live-banner">
                <div className="loop-live-banner-left">
                  <span className="running-pulse-dot" aria-hidden="true" />
                  <strong>{t('loops.runningBannerTitle')}</strong>
                  {activeRun.current_stage && (
                    <span className="stage-chip">{activeRun.current_stage}</span>
                  )}
                  {activeRun.current_cycle != null && (
                    <span className="loop-cycle-pill">
                      {t('loops.cycle')} {activeRun.current_cycle}
                      {activeRun.max_cycles ? `/${activeRun.max_cycles}` : ''}
                    </span>
                  )}
                </div>
                {elapsedStr && (
                  <span className="loop-live-elapsed">
                    {t('loops.elapsed')}: <code>{elapsedStr}</code>
                  </span>
                )}
              </div>
            )}

            <div className="loop-header-card">
              <div className="loop-title-row">
                <h3>{activeRun.title}</h3>
                <div className="loop-badges">
                  {activeRun.current_cycle != null && (
                    <span className="loop-cycle-pill">
                      {t('loops.cycle')} {activeRun.current_cycle}
                      {activeRun.max_cycles ? `/${activeRun.max_cycles}` : ''}
                    </span>
                  )}
                  <span className={`loop-status-pill status-${activeRun.status}`}>
                    {activeRun.status}
                  </span>
                </div>
              </div>
              <div className="loop-meta">
                <span>Workflow: {activeRun.workflow}</span>
                {activeRun.branch && <span className="loop-branch-badge">{activeRun.branch}</span>}
                {activeRun.worktree_path && <span>Worktree: {activeRun.worktree_path}</span>}
              </div>
              {activeRun.summary && <p className="loop-summary">{activeRun.summary}</p>}
              {activeRun.error && <p className="loop-error-text">{activeRun.error}</p>}
              {activeRun.files && activeRun.files.length > 0 && (
                <div className="loop-files-list">
                  <span className="loop-files-label">{t('loops.changedFiles')}:</span>
                  {activeRun.files.map((f) => (
                    <code key={f} className="loop-file-chip">
                      {f}
                    </code>
                  ))}
                </div>
              )}
            </div>

            <div className="staging-bar">
              {activeRun.status === 'running' && (
                <button
                  type="button"
                  className="btn-warn-sm"
                  disabled={busy}
                  onClick={() => void handleStopLoop()}
                >
                  {t('loops.stop')}
                </button>
              )}
              {!isStagingActiveForRun && activeRun.worktree_path && (
                <button
                  type="button"
                  className="btn-primary-sm"
                  disabled={busy}
                  onClick={() => void handleStagingStart()}
                >
                  {t('loops.stagingStart')}
                </button>
              )}
              <button
                type="button"
                className="btn-ghost-sm"
                disabled={busy || !isStagingActiveForRun}
                onClick={() => void handleStagingStop()}
              >
                {t('loops.stagingStop')}
              </button>
              <button
                type="button"
                className="btn-ghost-sm"
                disabled={busy || !activeRun.worktree_path}
                onClick={() => void handleStagingRestart()}
              >
                {t('loops.stagingRestart')}
              </button>
              <button
                type="button"
                className="btn-ghost-sm"
                disabled={busy || !previewStatus?.running || !previewStatus?.can_capture}
                title={
                  previewStatus && !previewStatus.can_capture
                    ? previewStatus.degraded_reason ?? 'Captura indisponível sem compositor'
                    : 'Capturar frame da janela + log para o chat'
                }
                onClick={() => void handleCapture()}
              >
                {t('loops.captureFrame')}
              </button>
              <button
                type="button"
                className="btn-primary-sm"
                disabled={busy || !canIntegrate}
                onClick={() => void handleApproveAndIntegrate()}
              >
                {t('loops.approveAndIntegrate')}
              </button>
            </div>

            <div className="stages-list">
              {activeRun.stages.map((stage, idx) => {
                const dur = formatDurationMs(stage.duration_ms);
                return (
                  <div
                    key={`${stage.name}-${stage.cycle ?? idx}-${idx}`}
                    className={`stage-item status-${stage.status}`}
                  >
                    <span className="stage-name">
                      {stage.cycle ? `c${stage.cycle} · ` : ''}
                      {stage.name}
                    </span>
                    {stage.role && <span className="stage-chip">{stage.role}</span>}
                    {stage.model && <code className="stage-model">{stage.model}</code>}
                    <span className="stage-status">{stage.status}</span>
                    {stage.verdict && <span className="stage-verdict">{stage.verdict}</span>}
                    {dur && <span className="stage-duration">{dur}</span>}
                    {stage.summary && <span className="stage-summary">{stage.summary}</span>}
                  </div>
                );
              })}
            </div>

            {reportHtml && (
              <div className="loop-report-box">
                <div className="loop-report-header">
                  <span>{t('loops.viewReport')} (sandboxed)</span>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    onClick={() => setReportHtml(null)}
                  >
                    {t('loops.closeReport')}
                  </button>
                </div>
                <iframe
                  title={`report-${activeRun.run_id}`}
                  sandbox="allow-scripts"
                  srcDoc={reportHtml}
                  className="lens-iframe"
                />
              </div>
            )}
          </>
        )}
      </div>

      <LoopCreateModal
        open={loopModalOpen}
        workflows={workflows}
        initialWorkflow={preferredWorkflow}
        initialTitle={draftData.title}
        initialSpec={draftData.spec}
        onClose={handleCloseLoopModal}
        onOpenCreateWorkflow={() => setWorkflowModalOpen(true)}
        onCreated={(run) => {
          setSelectedRunId(run.run_id);
          setDraftData({});
          setActionError(null);
          setActionMessage(`Loop iniciado: ${run.run_id} (${run.status}).`);
        }}
      />

      <WorkflowCreateModal
        open={workflowModalOpen}
        onClose={handleCloseWorkflowModal}
        onCreated={(created) => {
          setWorkflows((prev) =>
            prev.some((w) => w.name === created.name)
              ? prev.map((w) => (w.name === created.name ? created : w))
              : [...prev, created]
          );
          setPreferredWorkflow(created.name);
          loadWorkflows();
          setLoopModalOpen(true);
          setActionError(null);
          setActionMessage(t('loops.workflowCreated', { name: created.name }));
        }}
      />
    </div>
  );
};
