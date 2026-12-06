import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import {
  ipc,
  isTauriEnv,
  type GitMergeCheckResult,
  type LoopCheckResult,
  type LoopInspectResult,
  type LoopRunState,
  type LoopWorkflowInfo,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { injectLensCsp } from './CustomLensPanel';
import { LoopCreateModal } from '../components/LoopCreateModal';
import { WorkflowCreateModal } from '../components/WorkflowCreateModal';
import { CloseIcon } from '../components/Icons';
import { getMediaKind, resolvePanelForWorkspaceFile } from './mediaUtils';

export interface LoopsPanelParams {
  runId?: string;
  draftTitle?: string;
  draftSpec?: string;
  draftCardId?: string;
  openCreateModal?: boolean;
  openCreateModalNonce?: number;
}

const DEFAULT_WORKFLOW = 'worker-reviewer';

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

function isNonCompletedTerminalRun(run: LoopRunState | undefined): boolean {
  if (!run) return false;
  const norm = run.status.trim().toLowerCase();
  return norm !== 'completed' && norm !== 'running';
}

function isEscalatedRun(run: LoopRunState | undefined): boolean {
  if (!run) return false;
  const norm = run.status.trim().toLowerCase();
  const raw = (run.raw_status ?? '').trim().toLowerCase();
  return norm === 'escalated' || norm === 'escalate' || raw === 'escalate' || raw === 'escalated';
}


export const LoopsPanel: React.FC<IDockviewPanelProps<LoopsPanelParams>> = ({ params }) => {
  const { t } = useI18n();
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const loopWorkflows = useWorkspaceStore((s) => s.loopWorkflows);
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const tchelvisSyncStatus = useWorkspaceStore((s) => s.tchelvisSyncStatus);
  const syncingTchelvis = useWorkspaceStore((s) => s.syncingTchelvis);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const syncTchelvisLoops = useWorkspaceStore((s) => s.syncTchelvisLoops);
  const startPreview = useWorkspaceStore((s) => s.startPreview);
  const stopPreview = useWorkspaceStore((s) => s.stopPreview);
  const capturePreviewFrame = useWorkspaceStore((s) => s.capturePreviewFrame);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const addOneShotAttachment = useWorkspaceStore((s) => s.addOneShotAttachment);
  const sendChatMessage = useWorkspaceStore((s) => s.sendChatMessage);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(params?.runId ?? null);
  const [reportHtml, setReportHtml] = useState<string | null>(null);
  const [inspectData, setInspectData] = useState<LoopInspectResult | null>(null);
  const [loadingInspect, setLoadingInspect] = useState<boolean>(false);
  const [inspectorView, setInspectorView] = useState<{
    kind: 'logs' | 'diff' | 'artifact';
    title: string;
    content: string;
  } | null>(null);
  const [loadingInspector, setLoadingInspector] = useState<boolean>(false);
  const [workflowCheck, setWorkflowCheck] = useState<LoopCheckResult | null>(null);
  const [checkingWorkflow, setCheckingWorkflow] = useState<boolean>(false);
  const [retryGuidance, setRetryGuidance] = useState<string>('');
  const [resumeExtraCycles, setResumeExtraCycles] = useState<number>(2);
  const [resumeFromStage, setResumeFromStage] = useState<string>('');
  const [restartingLoop, setRestartingLoop] = useState<boolean>(false);
  const [mergeCheck, setMergeCheck] = useState<GitMergeCheckResult | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  const [workflows, setWorkflows] = useState<LoopWorkflowInfo[]>([]);
  const [preferredWorkflow, setPreferredWorkflow] = useState<string>(DEFAULT_WORKFLOW);
  const [draftData, setDraftData] = useState<{
    title?: string;
    spec?: string;
    fromRef?: string;
    cardId?: string;
  }>(() => ({
    title: params?.draftTitle,
    spec: params?.draftSpec,
    cardId: params?.draftCardId,
  }));
  const [loopModalOpen, setLoopModalOpen] = useState<boolean>(
    () => Boolean(params?.draftTitle || params?.draftSpec || params?.openCreateModal)
  );
  const [workflowModalOpen, setWorkflowModalOpen] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const appliedParamRunIdRef = useRef<string | undefined>(undefined);
  const appliedDraftKeyRef = useRef<string>('');
  const appliedModalNonceRef = useRef<number | undefined>(params?.openCreateModalNonce);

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
    if (params?.draftTitle || params?.draftSpec || params?.draftCardId) {
      const draftKey = `${params.draftCardId ?? ''}::${params.draftTitle ?? ''}::${params.draftSpec ?? ''}`;
      if (draftKey !== appliedDraftKeyRef.current) {
        appliedDraftKeyRef.current = draftKey;
        setDraftData({
          title: params.draftTitle,
          spec: params.draftSpec,
          cardId: params.draftCardId,
        });
        setLoopModalOpen(true);
      }
    }
  }, [params?.draftTitle, params?.draftSpec, params?.draftCardId]);

  useEffect(() => {
    if (
      params?.openCreateModal &&
      params.openCreateModalNonce !== undefined &&
      params.openCreateModalNonce !== appliedModalNonceRef.current
    ) {
      appliedModalNonceRef.current = params.openCreateModalNonce;
      setLoopModalOpen(true);
    }
  }, [params?.openCreateModal, params?.openCreateModalNonce]);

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

  const loadRunInspect = useCallback(async (runId: string) => {
    setLoadingInspect(true);
    try {
      const res = await ipc.inspectLoop(runId);
      setInspectData(res);
    } catch {
      setInspectData(null);
    } finally {
      setLoadingInspect(false);
    }
  }, []);

  useEffect(() => {
    if (!activeRun?.run_id) {
      setInspectData(null);
      return;
    }
    let cancelled = false;
    setLoadingInspect(true);
    void ipc
      .inspectLoop(activeRun.run_id)
      .then((res) => {
        if (!cancelled) setInspectData(res);
      })
      .catch(() => {
        if (!cancelled) setInspectData(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingInspect(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRun?.run_id, activeRun?.updated_at, activeRun?.status]);

  const handleStopLoop = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      await ipc.stopLoop(activeRun.run_id);
      await refreshLoopRuns();
      setActionMessage(t('loops.stopRequested', { runId: activeRun.run_id }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSimulateEscalate = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated = await ipc.simulateLoopEscalate(activeRun.run_id);
      await refreshLoopRuns();
      setSelectedRunId(updated.run_id);
      setActionMessage(t('loops.simulatedEscalateMsg', { runId: updated.run_id }));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRestartLoop = async () => {
    if (!activeRun) return;
    setRestartingLoop(true);
    setActionError(null);
    setActionMessage(null);
    try {
      const extraCyclesVal = Math.max(1, Math.min(20, Number(resumeExtraCycles) || 2));
      const cleanStage = resumeFromStage.trim() || null;
      const cleanNote = retryGuidance.trim() || null;
      const restarted = await ipc.resumeLoop(
        activeRun.run_id,
        cleanNote ?? undefined,
        undefined,
        {
          extra_cycles: extraCyclesVal,
          from_stage: cleanStage,
          note: cleanNote,
        }
      );
      await refreshLoopRuns();
      setSelectedRunId(restarted.run_id);
      setRetryGuidance('');
      setResumeFromStage('');
      setReportHtml(null);
      setWorkflowCheck(null);
      setActionMessage(
        t('loops.restartedMsg', { runId: restarted.run_id, status: restarted.status })
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestartingLoop(false);
    }
  };

  const handleLoadArtifact = async (runId: string, artifactName: string) => {
    setLoadingInspector(true);
    setActionError(null);
    try {
      const content = await ipc.readLoopArtifact(runId, artifactName);
      setInspectorView({
        kind: 'artifact',
        title: `${runId} · ${artifactName}`,
        content,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInspector(false);
    }
  };

  const handleContinueFromBranch = () => {
    if (!activeRun?.branch) return;
    setPreferredWorkflow(activeRun.workflow || DEFAULT_WORKFLOW);
    setDraftData({
      title: `${activeRun.title} (follow-up)`,
      spec: '',
      fromRef: activeRun.branch,
    });
    setLoopModalOpen(true);
  };

  const handleEditAndRestart = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      const originalSpec = await ipc.readLoopSpec(activeRun.run_id);
      const outcomeLines = [
        `<!-- Previous run: ${activeRun.run_id} (${activeRun.raw_status ?? activeRun.status}) -->`,
        activeRun.error ? `## Diagnóstico anterior\n- ${activeRun.error}` : '',
        retryGuidance.trim() ? `## Orientação para esta tentativa\n${retryGuidance.trim()}` : '',
      ].filter(Boolean);
      const composedSpec = [originalSpec.trim(), ...outcomeLines].filter(Boolean).join('\n\n');
      setPreferredWorkflow(activeRun.workflow || DEFAULT_WORKFLOW);
      setDraftData({
        title: activeRun.title,
        spec: composedSpec,
      });
      setLoopModalOpen(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyWorkflow = async () => {
    if (!activeRun) return;
    setCheckingWorkflow(true);
    setActionError(null);
    try {
      const result = await ipc.checkLoop(activeRun.workflow, [], false);
      setWorkflowCheck(result);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingWorkflow(false);
    }
  };

  const handleOpenChangedFile = (relPath: string) => {
    const fileName = relPath.split('/').pop() || relPath;
    const { openMarkdownInNeovim, nvimAvailability, setSelectedExplorerPath } =
      useWorkspaceStore.getState();
    setSelectedExplorerPath(relPath);
    const targetPanel = resolvePanelForWorkspaceFile(relPath, {
      openMarkdownInNeovim,
      nvimAvailable: Boolean(nvimAvailability?.available),
    });
    if (targetPanel === 'media') {
      const mediaKind = getMediaKind(relPath) ?? 'image';
      requestOpenPanel('media', fileName, { relPath, mediaKind });
    } else {
      requestOpenPanel(targetPanel, fileName, { relPath });
    }
  };

  const handleAnalyzeInChat = async () => {
    if (!activeRun) return;
    setBusy(true);
    setActionError(null);
    try {
      for (const filePath of activeRun.files ?? []) {
        addOneShotAttachment({
          type: 'project_file',
          image_path: filePath,
          user_note: `${activeRun.run_id} (${activeRun.raw_status ?? activeRun.status})`,
        });
      }
      if (rightCollapsed) {
        toggleRight();
      }
      const reason =
        activeRun.error || activeRun.summary || (activeRun.raw_status ?? activeRun.status);
      const cycleStr =
        activeRun.current_cycle != null
          ? `${activeRun.current_cycle}${activeRun.max_cycles ? `/${activeRun.max_cycles}` : ''}`
          : '-';
      const prompt = t('loops.chatDiagnosticPrompt', {
        title: activeRun.title,
        runId: activeRun.run_id,
        status: activeRun.raw_status ?? activeRun.status,
        stage: activeRun.current_stage ?? 'review',
        cycle: cycleStr,
        reason,
      });
      await sendChatMessage(prompt);
      setActionMessage(t('loops.chatDiagnosticSent'));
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

  const handleLoadLogs = async (runId: string, stage?: string) => {
    setLoadingInspector(true);
    setActionError(null);
    try {
      const text = await ipc.readLoopLogs(runId, stage ?? null);
      setInspectorView({
        kind: 'logs',
        title: t('loops.logsTitle', { target: stage ? `${runId} · ${stage}` : runId }),
        content: text,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInspector(false);
    }
  };

  const handleLoadDiff = async (runId: string, branch?: string | null) => {
    setLoadingInspector(true);
    setActionError(null);
    try {
      const diffText = await ipc.readLoopDiff(runId);
      setInspectorView({
        kind: 'diff',
        title: t('loops.diffTitle', { branch: branch || runId }),
        content: diffText,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInspector(false);
    }
  };

  const handleStagingStart = async () => {
    if (!activeRun?.worktree_path) return;
    setBusy(true);
    setActionError(null);
    try {
      await startPreview('staging', activeRun.worktree_path);
      setActionMessage(t('loops.stagingStarted', { runId: activeRun.run_id }));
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
      setActionMessage(t('loops.stagingStopped'));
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
      setActionMessage(t('loops.stagingRestarted'));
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
      setActionMessage(t('loops.frameAttached'));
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

  const isRecoverableRun =
    inspectData && inspectData.run_id === activeRun?.run_id
      ? inspectData.resumable
      : isNonCompletedTerminalRun(activeRun);
  const runIsEscalated = isEscalatedRun(activeRun);
  const activeInspect =
    inspectData && activeRun && inspectData.run_id === activeRun.run_id ? inspectData : null;

  const resumeStageOptions = useMemo(() => {
    const names = new Set<string>();
    const wf = workflows.find((w) => w.name === activeRun?.workflow);
    for (const st of wf?.stages ?? []) {
      names.add(st.id);
    }
    for (const st of activeRun?.stages ?? []) {
      if (st.name) names.add(st.name);
    }
    return Array.from(names);
  }, [workflows, activeRun]);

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
              setInspectorView(null);
              setWorkflowCheck(null);
              setMergeCheck(null);
              setRetryGuidance('');
            }}
          >
            {loopRuns.length === 0 && <option value="">{t('loops.selectPlaceholder')}</option>}
            {loopRuns.map((run) => (
              <option key={run.run_id} value={run.run_id}>
                [{run.raw_status ?? run.status}] {run.title} ({run.run_id})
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
      {actionMessage && (
        <div className="banner-info">
          <span>{actionMessage}</span>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() => setActionMessage(null)}
            title={t('loops.dismissBanner')}
            aria-label={t('loops.dismissBanner')}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}
      {actionError && (
        <div className="banner-error">
          <span>{actionError}</span>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() => setActionError(null)}
            title={t('loops.dismissBanner')}
            aria-label={t('loops.dismissBanner')}
          >
            <CloseIcon size={12} />
          </button>
        </div>
      )}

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

            {isRecoverableRun && (
              <div
                data-testid="loop-recovery-banner"
                className={`loop-recovery-card ${runIsEscalated ? 'is-escalated' : 'is-failed'}`}
              >
                <div className="loop-recovery-header">
                  <div className="loop-recovery-title-row">
                    <strong>
                      {runIsEscalated
                        ? t('loops.recoveryTitleEscalate')
                        : t('loops.recoveryTitleFailed', {
                            status: activeRun.raw_status ?? activeRun.status,
                          })}
                    </strong>
                    <span className={`loop-status-pill status-${activeRun.status}`}>
                      {activeRun.raw_status ?? activeRun.status}
                    </span>
                    {activeRun.current_stage && (
                      <span className="loop-recovery-meta">
                        {t('loops.stoppedAt', {
                          stage: activeRun.current_stage,
                          cycle:
                            activeRun.current_cycle != null
                              ? `${activeRun.current_cycle}${activeRun.max_cycles ? `/${activeRun.max_cycles}` : ''}`
                              : '-',
                        })}
                      </span>
                    )}
                  </div>
                </div>
                <p className="loop-recovery-hint">{t('loops.recoveryHint')}</p>
                {(activeInspect?.stop_hint || activeRun.error || activeRun.summary) && (
                  <div className="loop-recovery-reason">
                    {activeInspect?.stop_hint || activeRun.error || activeRun.summary}
                  </div>
                )}
                <div className="loop-resume-options-row">
                  <label className="loop-resume-inline-field">
                    <span>{t('loops.extraCyclesLabel')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      className="loop-input-sm loop-resume-cycles-input"
                      data-testid="resume-extra-cycles-input"
                      value={resumeExtraCycles}
                      onChange={(e) => setResumeExtraCycles(Number(e.target.value) || 1)}
                    />
                  </label>
                  <label className="loop-resume-inline-field">
                    <span>{t('loops.fromStageLabel')}</span>
                    <select
                      className="select-sm"
                      data-testid="resume-from-stage-select"
                      value={resumeFromStage}
                      onChange={(e) => setResumeFromStage(e.target.value)}
                    >
                      <option value="">{t('loops.fromStageAuto')}</option>
                      {resumeStageOptions.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="loop-recovery-guidance">
                  <input
                    type="text"
                    className="loop-input-sm"
                    value={retryGuidance}
                    onChange={(e) => setRetryGuidance(e.target.value)}
                    placeholder={t('loops.retryGuidancePlaceholder')}
                    aria-label={t('loops.retryGuidancePlaceholder')}
                  />
                </div>
                <div className="loop-recovery-actions">
                  <button
                    type="button"
                    className="btn-primary-sm"
                    data-testid="restart-loop-btn"
                    disabled={busy || restartingLoop}
                    onClick={() => void handleRestartLoop()}
                  >
                    {restartingLoop ? t('loops.restartingLoop') : t('loops.restartLoop')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    data-testid="edit-restart-loop-btn"
                    disabled={busy || restartingLoop}
                    onClick={() => void handleEditAndRestart()}
                  >
                    {t('loops.editAndRestart')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    data-testid="verify-report-btn"
                    disabled={busy}
                    onClick={() => void handleLoadReport(activeRun.run_id)}
                  >
                    {t('loops.verifyReport')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    data-testid="view-loop-logs-btn"
                    disabled={busy || loadingInspector}
                    onClick={() => void handleLoadLogs(activeRun.run_id)}
                  >
                    {t('loops.viewLogs')}
                  </button>
                  {activeRun.branch && (
                    <button
                      type="button"
                      className="btn-ghost-sm"
                      data-testid="view-loop-diff-btn"
                      disabled={busy || loadingInspector}
                      onClick={() => void handleLoadDiff(activeRun.run_id, activeRun.branch)}
                    >
                      {t('loops.viewDiff')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    data-testid="verify-workflow-btn"
                    disabled={busy || checkingWorkflow}
                    onClick={() => void handleVerifyWorkflow()}
                  >
                    {checkingWorkflow ? t('loops.verifyingWorkflow') : t('loops.verifyWorkflow')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    data-testid="analyze-in-chat-btn"
                    disabled={busy}
                    onClick={() => void handleAnalyzeInChat()}
                  >
                    {t('loops.analyzeInChat')}
                  </button>
                </div>

                {workflowCheck && (
                  <div
                    data-testid="inline-workflow-check"
                    className={`loop-check-box ${workflowCheck.ok ? 'check-ok' : 'check-fail'}`}
                  >
                    <div className="loop-check-header">
                      <strong>
                        {workflowCheck.ok ? 'OK' : t('loops.checkFailed')} — {workflowCheck.workflow}
                      </strong>
                      <button
                        type="button"
                        className="btn-ghost-sm"
                        onClick={() => setWorkflowCheck(null)}
                      >
                        {t('loops.closeReport')}
                      </button>
                    </div>
                    <pre className="loop-check-output">
                      {workflowCheck.output}
                    </pre>
                  </div>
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
                    {activeRun.raw_status ?? activeRun.status}
                  </span>
                </div>
              </div>
              <div className="loop-meta">
                <span>Workflow: {activeRun.workflow}</span>
                {activeRun.branch && <span className="loop-branch-badge">{activeRun.branch}</span>}
                {(() => {
                  const linkedCard = kanbanBoard?.cards.find(
                    (c) => c.loop_run_id === activeRun.run_id
                  );
                  if (!linkedCard) return null;
                  return (
                    <button
                      type="button"
                      className="loop-lineage-badge"
                      data-testid="loop-linked-kanban-card"
                      title={t('loops.openLinkedCardTooltip')}
                      onClick={() =>
                        requestOpenPanel('kanban', 'Kanban', {
                          focusCardId: linkedCard.id,
                        })
                      }
                    >
                      {t('loops.linkedCard', { title: linkedCard.title })}
                    </button>
                  );
                })()}
                {(activeRun.resumed_from || activeInspect?.resumed_from) && (
                  <button
                    type="button"
                    className="loop-lineage-badge"
                    data-testid="loop-resumed-from-badge"
                    title={t('loops.resumedFromTooltip')}
                    onClick={() => {
                      const parentId = activeRun.resumed_from || activeInspect?.resumed_from;
                      if (parentId) {
                        setSelectedRunId(parentId);
                        setInspectorView(null);
                        setReportHtml(null);
                      }
                    }}
                  >
                    {t('loops.resumedFromLabel', {
                      runId: activeRun.resumed_from || activeInspect?.resumed_from || '',
                    })}
                  </button>
                )}
                {activeRun.worktree_path && <span>Worktree: {activeRun.worktree_path}</span>}
              </div>
              {activeRun.summary && <p className="loop-summary">{activeRun.summary}</p>}
              {activeRun.error && <p className="loop-error-text">{activeRun.error}</p>}
              {activeRun.files && activeRun.files.length > 0 && (
                <div className="loop-files-list">
                  <span className="loop-files-label">{t('loops.changedFiles')}:</span>
                  {activeRun.files.map((f) => (
                    <button
                      key={f}
                      type="button"
                      className="loop-file-chip loop-file-chip-btn"
                      title={t('loops.openFileTooltip', { file: f })}
                      onClick={() => handleOpenChangedFile(f)}
                    >
                      <code>{f}</code>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {activeInspect && (
              <div data-testid="loop-inspect-card" className="loop-inspect-card">
                <div className="loop-inspect-card-header">
                  <div className="loop-inspect-title-row">
                    <strong>{t('loops.inspectTitle')}</strong>
                    <span className="stage-chip">
                      {activeInspect.source === 'cli'
                        ? 'tchelvis inspect'
                        : t('loops.inspectFallbackSource')}
                    </span>
                    {activeInspect.last_stage && (
                      <span className="loop-inspect-meta">
                        {activeInspect.last_stage}
                        {activeInspect.last_outcome ? ` · ${activeInspect.last_outcome}` : ''}
                      </span>
                    )}
                    {activeInspect.sandbox && (
                      <span className="loop-inspect-meta">sandbox: {activeInspect.sandbox}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    disabled={loadingInspect}
                    onClick={() => void loadRunInspect(activeRun.run_id)}
                  >
                    {loadingInspect ? t('loops.inspectRefreshing') : t('loops.inspectRefresh')}
                  </button>
                </div>

                {activeInspect.stop?.reason && (
                  <div className="loop-inspect-stop-row">
                    <span className="stage-chip">{activeInspect.stop.reason}</span>
                    {activeInspect.stop.process?.exit_code != null && (
                      <span className="loop-inspect-meta">
                        exit: {activeInspect.stop.process.exit_code}
                      </span>
                    )}
                    {activeInspect.stop.tool_signal?.signal && (
                      <span className="loop-inspect-meta">
                        {activeInspect.stop.tool_signal.category
                          ? `${activeInspect.stop.tool_signal.category}: `
                          : ''}
                        {activeInspect.stop.tool_signal.signal}
                      </span>
                    )}
                  </div>
                )}

                {activeInspect.artifacts.length > 0 && (
                  <div className="loop-files-list">
                    <span className="loop-files-label">{t('loops.inspectArtifacts')}:</span>
                    {activeInspect.artifacts.map((art) => (
                      <button
                        key={art.name}
                        type="button"
                        className="loop-file-chip loop-file-chip-btn"
                        data-testid={`loop-artifact-btn-${art.name}`}
                        onClick={() => void handleLoadArtifact(activeRun.run_id, art.name)}
                      >
                        <code>{art.name}</code>
                      </button>
                    ))}
                  </div>
                )}

                {activeInspect.logs.length > 0 && (
                  <div className="loop-files-list">
                    <span className="loop-files-label">{t('loops.inspectLogs')}:</span>
                    {activeInspect.logs.map((lg) => (
                      <button
                        key={lg.name}
                        type="button"
                        className="loop-file-chip loop-file-chip-btn"
                        onClick={() =>
                          void handleLoadArtifact(activeRun.run_id, `logs/${lg.name}`)
                        }
                      >
                        <code>
                          {lg.cycle ? `c${lg.cycle} · ` : ''}
                          {lg.stage_id ?? lg.name}
                        </code>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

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
              {activeRun.status === 'running' && !isTauriEnv() && (
                <button
                  type="button"
                  className="btn-ghost-sm"
                  data-testid="simulate-escalate-btn"
                  disabled={busy}
                  onClick={() => void handleSimulateEscalate()}
                >
                  {t('loops.simulateEscalate')}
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
                    ? previewStatus.degraded_reason ?? t('loops.captureUnavailable')
                    : t('loops.captureTooltip')
                }
                onClick={() => void handleCapture()}
              >
                {t('loops.captureFrame')}
              </button>
              {canIntegrate && activeRun.branch && (
                <button
                  type="button"
                  className="btn-ghost-sm"
                  data-testid="continue-from-ref-btn"
                  disabled={busy}
                  onClick={handleContinueFromBranch}
                >
                  {t('loops.continueFromBranch')}
                </button>
              )}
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
                const verdictLower = (stage.verdict ?? '').trim().toLowerCase();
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
                    {stage.verdict && (
                      <span
                        className={`stage-verdict ${
                          verdictLower === 'escalate'
                            ? 'verdict-escalate'
                            : verdictLower === 'reject' ||
                                verdictLower === 'retry' ||
                                verdictLower === 'changes_requested'
                              ? 'verdict-reject'
                              : ''
                        }`}
                      >
                        {stage.verdict}
                      </span>
                    )}
                    {dur && <span className="stage-duration">{dur}</span>}
                    {stage.summary && <span className="stage-summary">{stage.summary}</span>}
                    <button
                      type="button"
                      className="stage-log-btn"
                      onClick={() => void handleLoadLogs(activeRun.run_id, stage.name)}
                    >
                      {t('loops.stageLogsBtn')}
                    </button>
                  </div>
                );
              })}
            </div>

            {(loadingInspector || inspectorView) && (
              <div data-testid="loop-inspector-box" className="loop-inspector-box">
                <div className="loop-inspector-header">
                  <strong>
                    {loadingInspector ? t('loops.loadingInspector') : inspectorView?.title}
                  </strong>
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    onClick={() => setInspectorView(null)}
                  >
                    {t('loops.closeReport')}
                  </button>
                </div>
                {inspectorView && (
                  <pre className="loop-inspector-pre">{inspectorView.content}</pre>
                )}
              </div>
            )}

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
        initialFromRef={draftData.fromRef}
        onClose={handleCloseLoopModal}
        onOpenCreateWorkflow={() => setWorkflowModalOpen(true)}
        onCreated={(run) => {
          const sourceCardId = draftData.cardId;
          setSelectedRunId(run.run_id);
          setDraftData({});
          setActionError(null);
          const startedText = t('loops.startedMsg', { runId: run.run_id, status: run.status });
          setActionMessage(startedText);
          pushToast({ kind: 'success', title: startedText });
          if (sourceCardId) {
            void ipc
              .kanbanUpdateCard({ id: sourceCardId, loop_run_id: run.run_id })
              .then(async (updatedCard) => {
                await refreshKanbanBoard();
                pushToast({
                  kind: 'info',
                  title: t('kanban.loopLinkedToast', { title: updatedCard.title }),
                });
              })
              .catch(() => {
                // Keep loop created even if linking card fails
              });
          }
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
