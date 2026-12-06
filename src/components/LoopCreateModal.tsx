import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ipc,
  type LoopCheckResult,
  type LoopRunState,
  type LoopWorkflowDetails,
  type LoopWorkflowInfo,
  type LoopWorkflowStageInfo,
  type PiSetupStatus,
  type StageProviderId,
} from '../types/ipc';
import { useWorkspaceStore, type ProviderDiscoveryEntry } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  buildProviderCatalogEntries,
  collectTchelvisWorkflowDefaults,
  FALLBACK_GATE_MODEL,
  FALLBACK_WORKER_MODEL,
  STAGE_PROVIDER_IDS,
  type CatalogModelSource,
} from '../utils/loopModelCatalog';
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  PlusIcon,
  RefreshIcon,
  SlidersIcon,
} from './Icons';
import { ThemedSelect, type ThemedSelectOption } from './ThemedSelect';
import { LoopModelsManager } from './LoopModelsManager';

type StageCliMode = 'default' | StageProviderId | 'custom';

interface StageModelSelection {
  mode: StageCliMode;
  piModel: string;
  cliModel: string;
  customSpec: string;
}

const DEFAULT_WORKFLOW = 'worker-reviewer';
const CUSTOM_MODEL_OPTION = '__custom_model__';

function isDiscoverableProvider(mode: StageCliMode): mode is StageProviderId {
  return mode === 'pi' || mode === 'claude' || mode === 'agy' || mode === 'opencode';
}

function isValidGitBranchName(name: string): boolean {
  if (!name || name.length > 200 || name.trim() !== name) return false;
  if (name === 'HEAD' || name === '@') return false;
  if (/^[-./]/.test(name)) return false;
  if (name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  if (name.includes('..') || name.includes('//') || name.includes('@{') || name.includes('\\')) {
    return false;
  }
  if (/[\s\u0000-\u001f\u007f~^:?*[\]]/.test(name)) return false;
  return true;
}

export interface LoopCreateModalProps {
  open: boolean;
  workflows: LoopWorkflowInfo[];
  initialWorkflow?: string;
  initialTitle?: string;
  initialSpec?: string;
  initialFromRef?: string;
  onClose: () => void;
  onOpenCreateWorkflow?: () => void;
  onCreated: (run: LoopRunState) => void;
}

function buildInitialSelection(
  stage: LoopWorkflowStageInfo,
  piSetup: PiSetupStatus | null
): StageModelSelection {
  if (stage.default_model) {
    return {
      mode: 'default',
      piModel: stage.default_model.startsWith('pi:')
        ? stage.default_model
        : FALLBACK_WORKER_MODEL,
      cliModel: '',
      customSpec: stage.default_model,
    };
  }
  const activePi =
    piSetup?.provider_ready && piSetup.active_provider && piSetup.active_model
      ? `pi:${piSetup.active_provider}/${piSetup.active_model}`
      : null;
  const isGate =
    Boolean(stage.verdict_gate) || stage.role === 'reviewer' || stage.role === 'critic';
  const defaultPi = activePi ?? (isGate ? FALLBACK_GATE_MODEL : FALLBACK_WORKER_MODEL);
  return {
    mode: 'pi',
    piModel: defaultPi,
    cliModel: '',
    customSpec: defaultPi,
  };
}

function resolveSelectionSpec(sel: StageModelSelection): string | null {
  switch (sel.mode) {
    case 'default':
      return null;
    case 'pi': {
      const m = sel.piModel.trim();
      if (!m || m === CUSTOM_MODEL_OPTION) {
        return sel.customSpec.trim() || null;
      }
      return m;
    }
    case 'claude':
    case 'agy':
    case 'opencode': {
      if (sel.cliModel === CUSTOM_MODEL_OPTION) {
        const custom = sel.customSpec.trim();
        if (!custom) return sel.mode;
        return custom.startsWith(`${sel.mode}:`) ? custom : `${sel.mode}:${custom}`;
      }
      const m = sel.cliModel.trim();
      if (!m) return sel.mode;
      return m.startsWith(`${sel.mode}:`) ? m : `${sel.mode}:${m}`;
    }
    case 'custom':
      return sel.customSpec.trim() || null;
  }
}

export const LoopCreateModal: React.FC<LoopCreateModalProps> = ({
  open,
  workflows,
  initialWorkflow,
  initialTitle,
  initialSpec,
  initialFromRef,
  onClose,
  onOpenCreateWorkflow,
  onCreated,
}) => {
  const { t } = useI18n();
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const refreshGitBranches = useWorkspaceStore((s) => s.refreshGitBranches);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const setPiSetupOpen = useWorkspaceStore((s) => s.setPiSetupOpen);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const loopModelPrefs = useWorkspaceStore((s) => s.loopModelPrefs);
  const providerDiscovery = useWorkspaceStore((s) => s.providerDiscoveryCache);
  const discoverModelsForProvider = useWorkspaceStore((s) => s.discoverProviderModels);

  const [workflow, setWorkflow] = useState<string>(initialWorkflow || DEFAULT_WORKFLOW);
  const [title, setTitle] = useState<string>(initialTitle ?? '');
  const [specMarkdown, setSpecMarkdown] = useState<string>(initialSpec ?? '');
  const [maxCycles, setMaxCycles] = useState<number>(3);
  const [fromHead, setFromHead] = useState<boolean>(!initialFromRef);
  const [fromRef, setFromRef] = useState<string>(initialFromRef ?? '');
  const [branchDropdownOpen, setBranchDropdownOpen] = useState<boolean>(false);
  const [branchHighlightIdx, setBranchHighlightIdx] = useState<number>(0);
  const [commitOnPass, setCommitOnPass] = useState<boolean>(false);

  const [details, setDetails] = useState<LoopWorkflowDetails | null>(null);
  const [inspecting, setInspecting] = useState<boolean>(false);
  const [stageSelections, setStageSelections] = useState<Record<string, StageModelSelection>>({});
  const [expandedStages, setExpandedStages] = useState<Record<string, boolean>>({});
  const [modelsManagerProvider, setModelsManagerProvider] = useState<StageProviderId | null>(null);
  const [liveCheck, setLiveCheck] = useState<boolean>(false);
  const [checking, setChecking] = useState<boolean>(false);
  const [checkResult, setCheckResult] = useState<LoopCheckResult | null>(null);
  const [showRawOutput, setShowRawOutput] = useState<boolean>(true);
  const [confirmingModels, setConfirmingModels] = useState<boolean>(false);
  const [dispatching, setDispatching] = useState<boolean>(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const fromRefContainerRef = useRef<HTMLLabelElement | null>(null);
  const branchDropdownOpenRef = useRef(false);
  branchDropdownOpenRef.current = branchDropdownOpen;
  const modelsManagerOpenRef = useRef(false);
  modelsManagerOpenRef.current = modelsManagerProvider !== null;
  const inspectReqIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setFeedbackMsg(null);
    setErrorMsg(null);
    setBranchDropdownOpen(false);
    setModelsManagerProvider(null);
    incrementModalCount();
    void refreshGitBranches().catch(() => {});
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (branchDropdownOpenRef.current) {
          setBranchDropdownOpen(false);
          return;
        }
        if (modelsManagerOpenRef.current) {
          setModelsManagerProvider(null);
          return;
        }
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      decrementModalCount();
    };
  }, [open, incrementModalCount, decrementModalCount, refreshGitBranches]);

  useEffect(() => {
    if (!branchDropdownOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        fromRefContainerRef.current &&
        !fromRefContainerRef.current.contains(e.target as Node)
      ) {
        setBranchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [branchDropdownOpen]);

  useLayoutEffect(() => {
    if (!open) return;
    if (initialWorkflow) setWorkflow(initialWorkflow);
    setTitle(initialTitle ?? '');
    setSpecMarkdown(initialSpec ?? '');
    const cleanRef = (initialFromRef ?? '').trim();
    setFromRef(cleanRef);
    setFromHead(!cleanRef);
  }, [open, initialWorkflow, initialTitle, initialSpec, initialFromRef]);

  useEffect(() => {
    if (!open || workflows.length === 0) return;
    if (!workflows.some((w) => w.name === workflow)) {
      setWorkflow(workflows[0].name);
    }
  }, [open, workflows, workflow]);

  const loadWorkflowDetails = async (targetWf: string) => {
    const reqId = ++inspectReqIdRef.current;
    setInspecting(true);
    setDetails(null);
    setCheckResult(null);
    setErrorMsg(null);

    const cachedStages = workflows.find((w) => w.name === targetWf)?.stages ?? [];
    const seededSelections: Record<string, StageModelSelection> = {};
    const seededExpanded: Record<string, boolean> = {};
    for (const stage of cachedStages) {
      if (stage.role === 'command') continue;
      seededSelections[stage.id] = buildInitialSelection(stage, piSetupStatus);
      seededExpanded[stage.id] = !stage.default_model;
    }
    setStageSelections(seededSelections);
    setExpandedStages(seededExpanded);

    try {
      const inspected = await ipc.inspectLoopWorkflow(targetWf);
      if (reqId !== inspectReqIdRef.current) return;
      setDetails(inspected);
      const nextSelections: Record<string, StageModelSelection> = {};
      const nextExpanded: Record<string, boolean> = {};
      for (const stage of inspected.workflow.stages ?? []) {
        if (stage.role === 'command') continue;
        nextSelections[stage.id] = buildInitialSelection(stage, piSetupStatus);
        nextExpanded[stage.id] = !stage.default_model;
      }
      setStageSelections(nextSelections);
      setExpandedStages(nextExpanded);
    } catch {
      if (reqId !== inspectReqIdRef.current) return;
      setDetails(null);
    } finally {
      if (reqId === inspectReqIdRef.current) {
        setInspecting(false);
      }
    }
  };

  useEffect(() => {
    if (!open || !workflow) return;
    void loadWorkflowDetails(workflow);
  }, [open, workflow]);

  // Automatically trigger discovery for every provider currently selected across stages
  useEffect(() => {
    if (!open) return;
    const providersToProbe = new Set<StageProviderId>();
    for (const sel of Object.values(stageSelections)) {
      if (isDiscoverableProvider(sel.mode)) {
        providersToProbe.add(sel.mode);
      }
    }
    for (const prov of providersToProbe) {
      void discoverModelsForProvider(prov);
    }
  }, [open, stageSelections, discoverModelsForProvider]);

  const matchedDetails = details?.workflow.name === workflow ? details : null;
  const activeStages: LoopWorkflowStageInfo[] = useMemo(
    () =>
      matchedDetails?.workflow.stages ??
      workflows.find((w) => w.name === workflow)?.stages ??
      [],
    [matchedDetails, workflows, workflow]
  );

  const activeStageDefaultSpecs = useMemo(
    () => activeStages.map((stage) => stage.default_model),
    [activeStages]
  );

  const tchelvisDefaultsByProvider = useMemo(
    () => collectTchelvisWorkflowDefaults(workflows, activeStageDefaultSpecs),
    [workflows, activeStageDefaultSpecs]
  );

  const catalogByProvider = useMemo(() => {
    const map = {} as Record<StageProviderId, ReturnType<typeof buildProviderCatalogEntries>>;
    for (const prov of STAGE_PROVIDER_IDS) {
      map[prov] = buildProviderCatalogEntries({
        provider: prov,
        prefs: loopModelPrefs,
        discovery: providerDiscovery[prov]?.result ?? null,
        piSetup: prov === 'pi' ? piSetupStatus : null,
        tchelvisDefaults: tchelvisDefaultsByProvider[prov],
      });
    }
    return map;
  }, [loopModelPrefs, providerDiscovery, piSetupStatus, tchelvisDefaultsByProvider]);

  const enabledPiEntries = useMemo(
    () => catalogByProvider.pi.filter((entry) => entry.enabled),
    [catalogByProvider.pi]
  );

  const enabledPiIds = useMemo(
    () => enabledPiEntries.map((entry) => entry.id),
    [enabledPiEntries]
  );

  const sortedBranches = useMemo(() => {
    const raw = gitBranches?.branches ?? [];
    const seen = new Set<string>();
    const unique = raw.filter((b) => {
      if (!b.name || seen.has(b.name)) return false;
      seen.add(b.name);
      return true;
    });
    return unique.sort((a, b) => {
      if (a.is_remote !== b.is_remote) return a.is_remote ? 1 : -1;
      if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [gitBranches]);

  const trimmedFromRef = fromRef.trim();
  const filteredBranches = useMemo(() => {
    const q = trimmedFromRef.toLowerCase();
    if (!q) return sortedBranches;
    return sortedBranches.filter((b) => b.name.toLowerCase().includes(q));
  }, [sortedBranches, trimmedFromRef]);

  const exactBranchMatch = useMemo(
    () => sortedBranches.some((b) => b.name === trimmedFromRef),
    [sortedBranches, trimmedFromRef]
  );

  const isCommitLikeRef =
    /^[0-9a-f]{7,40}$/i.test(trimmedFromRef) ||
    trimmedFromRef === 'HEAD' ||
    trimmedFromRef.startsWith('HEAD~') ||
    trimmedFromRef.startsWith('HEAD^');

  const isBranchSyntaxValid =
    !trimmedFromRef || exactBranchMatch || isCommitLikeRef || isValidGitBranchName(trimmedFromRef);

  const willAutoCreateBranch =
    Boolean(trimmedFromRef) && !exactBranchMatch && !isCommitLikeRef && isBranchSyntaxValid;

  const branchOptionCount = filteredBranches.length + (willAutoCreateBranch ? 1 : 0);

  if (!open) return null;

  const formatCatalogHint = (source: CatalogModelSource): string | undefined => {
    switch (source) {
      case 'tchelvis':
        return t('loops.manageModelsSourceTchelvis');
      case 'custom':
        return t('loops.manageModelsSourceCustom');
      default:
        return undefined;
    }
  };

  const firstActiveProvider: StageProviderId = (() => {
    for (const stage of activeStages) {
      if (stage.role === 'command') continue;
      const sel = stageSelections[stage.id];
      if (sel && isDiscoverableProvider(sel.mode)) {
        return sel.mode;
      }
    }
    return 'pi';
  })();

  const formatDiscoveryBadge = (entry: ProviderDiscoveryEntry | undefined): {
    label: string;
    isLive: boolean;
    isLoading: boolean;
  } | null => {
    if (!entry) return null;
    if (entry.loading) {
      return { label: t('loops.discoveringModels'), isLive: false, isLoading: true };
    }
    if (!entry.result) return null;
    const sourceMap: Record<string, string> = {
      cli: t('loops.discoverySourceCli'),
      config: t('loops.discoverySourceConfig'),
      hybrid: t('loops.discoverySourceHybrid'),
      fallback: t('loops.discoverySourceFallback'),
    };
    const sourceLabel = sourceMap[entry.result.source] ?? entry.result.source;
    return {
      label: t('loops.modelsDiscoveredBadge', {
        source: sourceLabel,
        count: entry.result.models.length,
      }),
      isLive: entry.result.source !== 'fallback',
      isLoading: false,
    };
  };

  const buildUseOverrides = (): string[] => {
    const overrides: string[] = [];
    for (const stage of activeStages) {
      if (stage.role === 'command') continue;
      const sel = stageSelections[stage.id];
      if (!sel) continue;
      const spec = resolveSelectionSpec(sel);
      if (spec) {
        overrides.push(`${stage.id}=${spec}`);
      }
    }
    return overrides;
  };

  const handleConfirmModels = async () => {
    setConfirmingModels(true);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      await ipc.confirmLoopModels(workflow);
      setFeedbackMsg(t('loops.modelsConfirmedMsg', { workflow }));
      await loadWorkflowDetails(workflow);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirmingModels(false);
    }
  };

  const handleCheck = async () => {
    setChecking(true);
    setErrorMsg(null);
    setCheckResult(null);
    try {
      const overrides = buildUseOverrides();
      const res = liveCheck
        ? await ipc.checkLoop(workflow, overrides, true)
        : await ipc.checkLoop(workflow, overrides);
      setCheckResult(res);
      setShowRawOutput(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSpec = specMarkdown.trim();
    if (!cleanSpec || dispatching) return;
    const cleanFromRef = fromRef.trim();
    if (cleanFromRef && !isBranchSyntaxValid) {
      setErrorMsg(t('loops.fromRefInvalidBranch'));
      return;
    }
    const cleanTitle = title.trim() || cleanSpec.split('\n')[0]?.slice(0, 60) || workflow;

    setDispatching(true);
    setErrorMsg(null);
    setBranchDropdownOpen(false);
    try {
      const run = await ipc.dispatchLoop(workflow, cleanTitle, cleanSpec, {
        use_overrides: buildUseOverrides(),
        max_cycles: Math.max(1, Math.min(20, Number(maxCycles) || 3)),
        from_head: cleanFromRef ? false : fromHead,
        from_ref: cleanFromRef || null,
        ...(commitOnPass ? { commit_on_pass: true } : {}),
      });
      await Promise.all([
        refreshLoopRuns().catch(() => {}),
        cleanFromRef ? refreshGitBranches().catch(() => {}) : Promise.resolve(),
      ]);
      setTitle('');
      setSpecMarkdown('');
      setFromRef('');
      setFromHead(true);
      setCommitOnPass(false);
      setCheckResult(null);
      onCreated(run);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDispatching(false);
    }
  };

  const handleOpenPiSetup = () => {
    setPiSetupOpen(true);
    if (rightCollapsed) {
      toggleRight();
    }
    onClose();
  };

  const workflowList =
    workflows.length > 0
      ? workflows
      : [{ name: DEFAULT_WORKFLOW, source: 'preset', description: '' }];

  const workflowSelectOptions: ThemedSelectOption[] = workflowList.map((wf) => ({
    value: wf.name,
    label: `${wf.name} [${wf.source}]`,
  }));

  const modalNode = (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('loops.newLoop')}
      data-testid="loop-create-modal-backdrop"
      onClick={onClose}
    >
      <div className="settings-modal loop-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-header">
          <div className="lightbox-title-group">
            {modelsManagerProvider ? (
              <button
                type="button"
                className="btn-ghost-sm loop-models-back-btn"
                data-testid="models-manager-back-btn"
                onClick={() => setModelsManagerProvider(null)}
              >
                <ArrowLeftIcon size={13} />
                <span>{t('loops.manageModelsBack')}</span>
              </button>
            ) : (
              <span className="lightbox-title">+ {t('loops.newLoop')}</span>
            )}
          </div>
          <div className="lightbox-actions">
            {!modelsManagerProvider && onOpenCreateWorkflow && (
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => {
                  onClose();
                  onOpenCreateWorkflow();
                }}
              >
                + {t('loops.newWorkflow')}
              </button>
            )}
            <button
              type="button"
              className="btn-icon-xs"
              onClick={onClose}
              title={t('loops.closeModal')}
              aria-label={t('loops.closeModal')}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        </div>

        {modelsManagerProvider ? (
          <div className="settings-body">
            <LoopModelsManager
              initialProvider={modelsManagerProvider}
              extraDefaultSpecs={activeStageDefaultSpecs}
              compact
            />
          </div>
        ) : (
        <form className="settings-body" onSubmit={(e) => void handleSubmit(e)}>
          {feedbackMsg && <div className="banner-info">{feedbackMsg}</div>}
          {errorMsg && <div className="banner-error">{errorMsg}</div>}

          <div className="loop-launcher-grid">
            <div className="loop-field">
              <span>{t('loops.workflow')}</span>
              <ThemedSelect
                ariaLabel={t('loops.workflow')}
                testId="loop-workflow-select"
                value={workflow}
                options={workflowSelectOptions}
                onChange={(nextWf) => setWorkflow(nextWf)}
                searchable={workflowSelectOptions.length > 6}
                searchPlaceholder={t('loops.dropdownSearchPlaceholder')}
                emptyLabel={t('loops.dropdownNoMatches')}
                footerAction={
                  onOpenCreateWorkflow
                    ? {
                        label: t('loops.newLoop'),
                        icon: <PlusIcon size={12} />,
                        testId: 'workflow-select-create-btn',
                        onClick: () => {
                          onClose();
                          onOpenCreateWorkflow();
                        },
                      }
                    : undefined
                }
              />
            </div>

            <label className="loop-field">
              <span>{t('loops.maxCycles')}</span>
              <input
                type="number"
                min={1}
                max={20}
                className="loop-input-sm"
                value={maxCycles}
                onChange={(e) => setMaxCycles(Number(e.target.value) || 1)}
              />
            </label>
          </div>

          <label className="loop-field">
            <span>{t('loops.titleLabel')}</span>
            <input
              type="text"
              className="loop-input-sm"
              placeholder={t('loops.titlePlaceholder')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>

          <label className="loop-field">
            <span>{t('loops.promptLabel')}</span>
            <textarea
              className="loop-textarea"
              rows={4}
              placeholder={t('loops.promptPlaceholder')}
              value={specMarkdown}
              onChange={(e) => setSpecMarkdown(e.target.value)}
            />
          </label>

          <div className="loop-field">
            <div className="stage-models-section-header">
              <span>{t('loops.stageModelsTitle')}</span>
              <div className="stage-models-header-actions">
                {inspecting && <span className="muted-text">{t('loops.stageModelsLoading')}</span>}
                {(() => {
                  const editableStages = activeStages.filter((st) => st.role !== 'command');
                  if (editableStages.length === 0) return null;
                  const allExpanded = editableStages.every((st) => Boolean(expandedStages[st.id]));
                  return (
                    <button
                      type="button"
                      className="btn-ghost-xs"
                      data-testid="toggle-all-stages-btn"
                      onClick={() => {
                        const next: Record<string, boolean> = {};
                        for (const st of editableStages) {
                          next[st.id] = !allExpanded;
                        }
                        setExpandedStages(next);
                      }}
                    >
                      {allExpanded ? t('loops.collapseAllStages') : t('loops.expandAllStages')}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  className="btn-ghost-xs inline-icon-btn"
                  data-testid="open-models-manager-btn"
                  onClick={() => setModelsManagerProvider(firstActiveProvider)}
                >
                  <SlidersIcon size={12} />
                  <span>{t('loops.manageModelsBtn')}</span>
                </button>
              </div>
            </div>

            {matchedDetails?.pending_confirmation && (
              <div className="banner-warning">
                <span>{t('loops.pendingConfirmWarning')}</span>
                <button
                  type="button"
                  className="btn-warn-sm"
                  disabled={confirmingModels}
                  onClick={() => void handleConfirmModels()}
                >
                  {confirmingModels
                    ? t('loops.confirmingModels')
                    : t('loops.confirmRepoModels')}
                </button>
              </div>
            )}

            <div className="stage-model-list">
              {activeStages.map((stage) => {
                if (stage.role === 'command') {
                  return (
                    <div
                      key={stage.id}
                      data-testid={`stage-model-row-${stage.id}`}
                      className="stage-model-row stage-command-row"
                    >
                      <div className="stage-model-header stage-model-header-static">
                        <div className="stage-model-title">
                          <strong>{stage.id}</strong>
                          <span className="stage-model-meta-line">{t('loops.stageCommandBadge')}</span>
                        </div>
                        <div className="stage-model-meta-right">
                          <span className="stage-model-hint">
                            {stage.default_model
                              ? stage.default_model
                              : t('loops.stageCommandAutoHint')}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                }

                const sel = stageSelections[stage.id] ?? buildInitialSelection(stage, piSetupStatus);
                const isExpanded = Boolean(expandedStages[stage.id]);
                const discoveryEntry = isDiscoverableProvider(sel.mode)
                  ? providerDiscovery[sel.mode]
                  : undefined;
                const discoveryBadge = formatDiscoveryBadge(discoveryEntry);
                const resolvedSpec = resolveSelectionSpec(sel);
                const effectiveSummary =
                  sel.mode === 'default'
                    ? stage.default_model ?? t('loops.modelModeDefault')
                    : resolvedSpec ?? stage.default_model ?? t('loops.missingDefaultHint');
                const metaParts = [
                  stage.role,
                  ...(stage.edits ? [t('loops.stageEditsBadge')] : []),
                  ...(stage.verdict_gate ? [t('loops.stageGateBadge')] : []),
                ];

                const isCustomPi =
                  sel.mode === 'pi' &&
                  (sel.piModel === CUSTOM_MODEL_OPTION || !enabledPiIds.includes(sel.piModel));

                const enabledCliEntries =
                  sel.mode === 'claude' || sel.mode === 'agy' || sel.mode === 'opencode'
                    ? catalogByProvider[sel.mode].filter((entry) => entry.enabled)
                    : [];
                const enabledCliIds = enabledCliEntries.map((entry) => entry.id);
                const isCustomCli =
                  (sel.mode === 'claude' || sel.mode === 'agy' || sel.mode === 'opencode') &&
                  (sel.cliModel === CUSTOM_MODEL_OPTION ||
                    (sel.cliModel !== '' && !enabledCliIds.includes(sel.cliModel)));

                const cliModeOptions: ThemedSelectOption[] = [
                  ...(stage.default_model
                    ? [{ value: 'default', label: t('loops.modelModeDefault') }]
                    : []),
                  { value: 'pi', label: t('loops.modelModePi') },
                  { value: 'claude', label: 'Claude Code (claude)' },
                  { value: 'agy', label: 'Antigravity (agy)' },
                  { value: 'opencode', label: 'OpenCode (opencode)' },
                  {
                    value: 'custom',
                    label: t('loops.modelModeCustom'),
                    dividerBefore: true,
                  },
                ];

                const piSelectOptions: ThemedSelectOption[] = [
                  ...enabledPiEntries.map((entry) => ({
                    value: entry.id,
                    label: entry.id,
                    hint: formatCatalogHint(entry.source),
                    mono: true,
                  })),
                  {
                    value: CUSTOM_MODEL_OPTION,
                    label: t('loops.modelModeCustom'),
                    mono: false,
                    dividerBefore: enabledPiEntries.length > 0,
                  },
                ];

                const cliSelectOptions: ThemedSelectOption[] =
                  sel.mode === 'claude' || sel.mode === 'agy' || sel.mode === 'opencode'
                    ? [
                        {
                          value: '',
                          label: t('loops.cliDefaultModelOption', { cli: sel.mode }),
                          mono: false,
                        },
                        ...enabledCliEntries.map((entry) => ({
                          value: entry.id,
                          label: entry.id,
                          hint: formatCatalogHint(entry.source),
                          mono: true,
                        })),
                        {
                          value: CUSTOM_MODEL_OPTION,
                          label: t('loops.modelModeCustom'),
                          mono: false,
                          dividerBefore: true,
                        },
                      ]
                    : [];

                return (
                  <div
                    key={stage.id}
                    data-testid={`stage-model-row-${stage.id}`}
                    className={`stage-model-row ${isExpanded ? 'is-expanded' : 'is-collapsed'}`}
                  >
                    <button
                      type="button"
                      className="stage-model-toggle"
                      data-testid={`stage-model-toggle-${stage.id}`}
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedStages((prev) => ({
                          ...prev,
                          [stage.id]: !prev[stage.id],
                        }))
                      }
                    >
                      <div className="stage-model-title">
                        <span className="stage-model-chevron" aria-hidden="true">
                          {isExpanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                        </span>
                        <strong>{stage.id}</strong>
                        <span className="stage-model-meta-line">{metaParts.join(' · ')}</span>
                      </div>
                      <div className="stage-model-meta-right">
                        {discoveryBadge && (
                          <span
                            data-testid={`stage-discovery-badge-${stage.id}`}
                            className={`stage-discovery-badge ${
                              discoveryBadge.isLoading
                                ? 'is-loading'
                                : discoveryBadge.isLive
                                  ? 'is-live'
                                  : ''
                            }`}
                            title={discoveryEntry?.result?.note ?? undefined}
                          >
                            {discoveryBadge.label}
                          </span>
                        )}
                        <code className="stage-model-active-summary" title={effectiveSummary}>
                          {effectiveSummary}
                        </code>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="stage-model-body">
                        <div className="stage-model-controls">
                          <ThemedSelect
                            ariaLabel={`${stage.id} CLI`}
                            testId={`stage-cli-select-${stage.id}`}
                            value={sel.mode}
                            options={cliModeOptions}
                            onOpen={() => {
                              if (isDiscoverableProvider(sel.mode)) {
                                void discoverModelsForProvider(sel.mode);
                              }
                            }}
                            onChange={(rawMode) => {
                              const nextMode = rawMode as StageCliMode;
                              setStageSelections((prev) => {
                                const nextPiModel =
                                  nextMode === 'pi' &&
                                  sel.piModel !== CUSTOM_MODEL_OPTION &&
                                  !enabledPiIds.includes(sel.piModel) &&
                                  enabledPiIds.length > 0
                                    ? enabledPiIds[0]
                                    : sel.piModel;
                                return {
                                  ...prev,
                                  [stage.id]: {
                                    ...sel,
                                    mode: nextMode,
                                    piModel: nextPiModel,
                                    cliModel:
                                      nextMode === 'claude' ||
                                      nextMode === 'agy' ||
                                      nextMode === 'opencode'
                                        ? ''
                                        : sel.cliModel,
                                  },
                                };
                              });
                              if (isDiscoverableProvider(nextMode)) {
                                void discoverModelsForProvider(nextMode);
                              }
                            }}
                          />

                          {sel.mode === 'pi' && (
                            <>
                              <div className="stage-model-picker-group">
                                <ThemedSelect
                                  ariaLabel={`${stage.id} model`}
                                  testId={`stage-model-select-${stage.id}`}
                                  value={isCustomPi ? CUSTOM_MODEL_OPTION : sel.piModel}
                                  options={piSelectOptions}
                                  mono
                                  searchable
                                  searchPlaceholder={t('loops.dropdownSearchPlaceholder')}
                                  emptyLabel={t('loops.dropdownNoMatches')}
                                  onOpen={() => void discoverModelsForProvider('pi')}
                                  onChange={(val) => {
                                    setStageSelections((prev) => ({
                                      ...prev,
                                      [stage.id]: {
                                        ...sel,
                                        piModel: val,
                                        customSpec:
                                          val === CUSTOM_MODEL_OPTION ? sel.customSpec : val,
                                      },
                                    }));
                                  }}
                                  footerAction={{
                                    label: t('loops.manageModelsBtn'),
                                    icon: <SlidersIcon size={12} />,
                                    testId: `stage-manage-models-action-${stage.id}`,
                                    onClick: () => setModelsManagerProvider('pi'),
                                  }}
                                />
                                <button
                                  type="button"
                                  className="btn-icon-xs"
                                  disabled={Boolean(discoveryEntry?.loading)}
                                  onClick={() => void discoverModelsForProvider('pi', true)}
                                  title={t('loops.refreshModelsTooltip')}
                                  aria-label={`${stage.id} ${t('loops.refreshModelsTooltip')}`}
                                >
                                  <RefreshIcon
                                    size={13}
                                    className={discoveryEntry?.loading ? 'spin' : undefined}
                                  />
                                </button>
                              </div>
                              {isCustomPi && (
                                <input
                                  type="text"
                                  className="loop-input-sm stage-model-custom-input"
                                  placeholder={t('loops.customModelPlaceholder')}
                                  value={sel.customSpec}
                                  onChange={(e) =>
                                    setStageSelections((prev) => ({
                                      ...prev,
                                      [stage.id]: { ...sel, customSpec: e.target.value },
                                    }))
                                  }
                                />
                              )}
                            </>
                          )}

                          {(sel.mode === 'claude' ||
                            sel.mode === 'agy' ||
                            sel.mode === 'opencode') && (
                            <>
                              <div className="stage-model-picker-group">
                                <ThemedSelect
                                  ariaLabel={`${stage.id} model`}
                                  testId={`stage-model-select-${stage.id}`}
                                  value={isCustomCli ? CUSTOM_MODEL_OPTION : sel.cliModel}
                                  options={cliSelectOptions}
                                  mono={sel.cliModel !== '' && !isCustomCli}
                                  searchable
                                  searchPlaceholder={t('loops.dropdownSearchPlaceholder')}
                                  emptyLabel={t('loops.dropdownNoMatches')}
                                  onOpen={() =>
                                    void discoverModelsForProvider(sel.mode as StageProviderId)
                                  }
                                  onChange={(val) => {
                                    setStageSelections((prev) => ({
                                      ...prev,
                                      [stage.id]: {
                                        ...sel,
                                        cliModel: val,
                                        customSpec:
                                          val === CUSTOM_MODEL_OPTION ? sel.customSpec : val,
                                      },
                                    }));
                                  }}
                                  footerAction={{
                                    label: t('loops.manageModelsBtn'),
                                    icon: <SlidersIcon size={12} />,
                                    testId: `stage-manage-models-action-${stage.id}`,
                                    onClick: () =>
                                      setModelsManagerProvider(sel.mode as StageProviderId),
                                  }}
                                />
                                <button
                                  type="button"
                                  className="btn-icon-xs"
                                  disabled={Boolean(discoveryEntry?.loading)}
                                  onClick={() =>
                                    void discoverModelsForProvider(sel.mode as StageProviderId, true)
                                  }
                                  title={t('loops.refreshModelsTooltip')}
                                  aria-label={`${stage.id} ${t('loops.refreshModelsTooltip')}`}
                                >
                                  <RefreshIcon
                                    size={13}
                                    className={discoveryEntry?.loading ? 'spin' : undefined}
                                  />
                                </button>
                              </div>
                              {isCustomCli && (
                                <input
                                  type="text"
                                  className="loop-input-sm stage-model-custom-input"
                                  placeholder={t('loops.optionalModelPlaceholder')}
                                  value={
                                    sel.cliModel === CUSTOM_MODEL_OPTION ? sel.customSpec : sel.cliModel
                                  }
                                  onChange={(e) =>
                                    setStageSelections((prev) => ({
                                      ...prev,
                                      [stage.id]: {
                                        ...sel,
                                        cliModel: CUSTOM_MODEL_OPTION,
                                        customSpec: e.target.value,
                                      },
                                    }))
                                  }
                                />
                              )}
                            </>
                          )}

                          {sel.mode === 'custom' && (
                            <input
                              type="text"
                              className="loop-input-sm"
                              placeholder={t('loops.customModelPlaceholder')}
                              value={sel.customSpec}
                              onChange={(e) =>
                                setStageSelections((prev) => ({
                                  ...prev,
                                  [stage.id]: { ...sel, customSpec: e.target.value },
                                }))
                              }
                            />
                          )}
                        </div>
                        {stage.default_model && (
                          <div className="stage-model-default-note">
                            {t('loops.configuredDefaultHint', { model: stage.default_model })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <label
            className="loop-field loop-branch-autocomplete"
            ref={fromRefContainerRef}
          >
            <span>{t('loops.fromRefLabel')}</span>
            <input
              type="text"
              className="loop-input-sm"
              data-testid="loop-from-ref-input"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={branchDropdownOpen && branchOptionCount > 0}
              aria-controls="loop-from-ref-listbox"
              autoComplete="off"
              placeholder={t('loops.fromRefPlaceholder')}
              value={fromRef}
              onFocus={() => {
                setBranchDropdownOpen(true);
                setBranchHighlightIdx(0);
              }}
              onClick={() => {
                setBranchDropdownOpen(true);
              }}
              onChange={(e) => {
                const val = e.target.value;
                setFromRef(val);
                setBranchDropdownOpen(true);
                setBranchHighlightIdx(0);
                if (val.trim()) {
                  setFromHead(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (!branchDropdownOpen) {
                    setBranchDropdownOpen(true);
                    setBranchHighlightIdx(0);
                  } else if (branchOptionCount > 0) {
                    setBranchHighlightIdx((prev) => (prev + 1) % branchOptionCount);
                  }
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (!branchDropdownOpen) {
                    setBranchDropdownOpen(true);
                    setBranchHighlightIdx(Math.max(0, branchOptionCount - 1));
                  } else if (branchOptionCount > 0) {
                    setBranchHighlightIdx(
                      (prev) => (prev - 1 + branchOptionCount) % branchOptionCount
                    );
                  }
                } else if (e.key === 'Enter' && branchDropdownOpen && branchOptionCount > 0) {
                  e.preventDefault();
                  const clamped = Math.min(branchHighlightIdx, branchOptionCount - 1);
                  if (clamped < filteredBranches.length) {
                    const picked = filteredBranches[clamped];
                    setFromRef(picked.name);
                    setFromHead(false);
                  } else if (willAutoCreateBranch) {
                    setFromRef(trimmedFromRef);
                    setFromHead(false);
                  }
                  setBranchDropdownOpen(false);
                } else if (e.key === 'Escape' && branchDropdownOpen) {
                  e.preventDefault();
                  e.stopPropagation();
                  setBranchDropdownOpen(false);
                } else if (e.key === 'Tab') {
                  setBranchDropdownOpen(false);
                }
              }}
            />

            {branchDropdownOpen && branchOptionCount > 0 && (
              <div
                id="loop-from-ref-listbox"
                role="listbox"
                className="loop-branch-dropdown"
                data-testid="loop-from-ref-dropdown"
              >
                {filteredBranches.map((b, idx) => (
                  <button
                    key={b.name}
                    type="button"
                    role="option"
                    aria-selected={branchHighlightIdx === idx}
                    data-testid={`loop-from-ref-option-${b.name}`}
                    className={`loop-branch-option ${branchHighlightIdx === idx ? 'is-active' : ''}`}
                    onMouseEnter={() => setBranchHighlightIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setFromRef(b.name);
                      setFromHead(false);
                      setBranchDropdownOpen(false);
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  >
                    <span className="loop-branch-option-main">
                      <span className="loop-branch-option-name">{b.name}</span>
                      {b.is_current && (
                        <span className="stage-chip">{t('loops.fromRefCurrentTag')}</span>
                      )}
                      {b.is_remote && <span className="stage-chip">remote</span>}
                    </span>
                    {b.last_commit_short && (
                      <code className="loop-branch-option-sha">{b.last_commit_short}</code>
                    )}
                  </button>
                ))}

                {willAutoCreateBranch && (
                  <button
                    type="button"
                    role="option"
                    aria-selected={branchHighlightIdx === filteredBranches.length}
                    data-testid="loop-from-ref-create-option"
                    className={`loop-branch-option loop-branch-option-create ${
                      branchHighlightIdx === filteredBranches.length ? 'is-active' : ''
                    }`}
                    onMouseEnter={() => setBranchHighlightIdx(filteredBranches.length)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setFromRef(trimmedFromRef);
                      setFromHead(false);
                      setBranchDropdownOpen(false);
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                  >
                    <span className="loop-branch-option-main">
                      <span>+ {t('loops.fromRefCreateOption', { branch: trimmedFromRef })}</span>
                    </span>
                  </button>
                )}
              </div>
            )}

            {willAutoCreateBranch && (
              <span className="loop-branch-hint" data-testid="loop-from-ref-autocreate-hint">
                + {t('loops.fromRefAutoCreateHint', { branch: trimmedFromRef })}
              </span>
            )}
            {trimmedFromRef && !isBranchSyntaxValid && (
              <span className="loop-branch-hint is-error" data-testid="loop-from-ref-invalid-hint">
                {t('loops.fromRefInvalidBranch')}
              </span>
            )}
          </label>

          <div className="loop-launcher-footer">
            <div className="loop-launcher-toggles">
              <label className="loop-checkbox">
                <input
                  type="checkbox"
                  checked={fromHead && !fromRef.trim()}
                  onChange={(e) => {
                    setFromHead(e.target.checked);
                    if (e.target.checked) {
                      setFromRef('');
                    }
                  }}
                />
                <span>{t('loops.fromHead')}</span>
              </label>

              <label className="loop-checkbox">
                <input
                  type="checkbox"
                  data-testid="loop-commit-on-pass-checkbox"
                  checked={commitOnPass}
                  onChange={(e) => setCommitOnPass(e.target.checked)}
                />
                <span>{t('loops.commitOnPassLabel')}</span>
              </label>

              <label className="loop-checkbox">
                <input
                  type="checkbox"
                  checked={liveCheck}
                  onChange={(e) => setLiveCheck(e.target.checked)}
                />
                <span>{t('loops.liveCheckLabel')}</span>
              </label>
            </div>

            <div className="loop-launcher-actions">
              <button
                type="button"
                className="btn-ghost-sm"
                disabled={inspecting || checking || dispatching}
                onClick={() => void handleCheck()}
              >
                {checking ? t('loops.checking') : t('loops.check')}
              </button>
              <button
                type="submit"
                className="btn-primary-sm"
                disabled={dispatching || inspecting || !specMarkdown.trim()}
              >
                {dispatching ? t('loops.starting') : t('loops.start')}
              </button>
            </div>
          </div>

          {checkResult && (
            <div className={`loop-check-box ${checkResult.ok ? 'check-ok' : 'check-fail'}`}>
              <div className="loop-check-header">
                <strong>
                  {checkResult.ok ? 'OK' : 'Erro'} · {checkResult.workflow}
                </strong>
                <div className="loop-check-badges">
                  <span className="stage-chip">
                    {checkResult.tchelvis_available
                      ? t('loops.tchelvisAvailable')
                      : t('loops.tchelvisMissing')}
                  </span>
                  {checkResult.auto_approve_enabled !== null &&
                    checkResult.auto_approve_enabled !== undefined && (
                      <span className="stage-chip">
                        {checkResult.auto_approve_enabled
                          ? t('loops.sandboxApproveOn')
                          : t('loops.sandboxApproveOff')}
                      </span>
                    )}
                  <button
                    type="button"
                    className="btn-ghost-sm"
                    onClick={() => setShowRawOutput((v) => !v)}
                  >
                    {showRawOutput ? t('loops.hideRawOutput') : t('loops.showRawOutput')}
                  </button>
                </div>
              </div>
              {!checkResult.ok &&
                (checkResult.output.toLowerCase().includes('pi') ||
                  checkResult.output.toLowerCase().includes('auth')) && (
                  <div style={{ marginBottom: 6 }}>
                    <button
                      type="button"
                      className="btn-ghost-sm"
                      onClick={handleOpenPiSetup}
                    >
                      {t('loops.openPiSetup')}
                    </button>
                  </div>
                )}
              {showRawOutput && <pre className="loop-check-output">{checkResult.output}</pre>}
            </div>
          )}
        </form>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
