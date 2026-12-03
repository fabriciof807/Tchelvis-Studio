import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ipc,
  type LoopCheckResult,
  type LoopRunState,
  type LoopWorkflowDetails,
  type LoopWorkflowInfo,
  type LoopWorkflowStageInfo,
  type PiSetupStatus,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { CloseIcon } from './Icons';

type StageCliMode = 'default' | 'pi' | 'claude' | 'agy' | 'opencode' | 'custom';

interface StageModelSelection {
  mode: StageCliMode;
  piModel: string;
  cliModel: string;
  customSpec: string;
}

const DEFAULT_WORKFLOW = 'worker-gate-review';
const FALLBACK_WORKER_MODEL = 'pi:opencode-go/deepseek-v4.1-flash';
const FALLBACK_GATE_MODEL = 'pi:opencode-go/hy4-flash-free';
const CUSTOM_PI_OPTION = '__custom_pi__';

function isCommandStage(stage: LoopWorkflowStageInfo): boolean {
  return Boolean(stage.is_command) || stage.role === 'command';
}

export interface LoopCreateModalProps {
  open: boolean;
  workflows: LoopWorkflowInfo[];
  initialWorkflow?: string;
  initialTitle?: string;
  initialSpec?: string;
  onClose: () => void;
  onOpenCreateWorkflow?: () => void;
  onCreated: (run: LoopRunState) => void;
}

function collectPiModelOptions(piSetup: PiSetupStatus | null): string[] {
  const options: string[] = [];
  const seen = new Set<string>();
  const add = (val: string) => {
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    options.push(trimmed);
  };

  if (piSetup?.active_provider && piSetup.active_model) {
    add(`pi:${piSetup.active_provider}/${piSetup.active_model}`);
  }
  if (piSetup?.active_provider) {
    for (const m of piSetup.available_models ?? []) {
      add(`pi:${piSetup.active_provider}/${m}`);
    }
  }
  const providers = piSetup?.providers ?? [];
  const configuredFirst = [...providers].sort(
    (a, b) => Number(Boolean(b.configured)) - Number(Boolean(a.configured))
  );
  for (const prov of configuredFirst) {
    if (!prov.configured && piSetup?.configured_providers?.length) continue;
    for (const m of prov.suggested_models ?? []) {
      add(`pi:${prov.id}/${m}`);
    }
  }

  add(FALLBACK_WORKER_MODEL);
  add(FALLBACK_GATE_MODEL);
  return options;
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
      if (!m || m === CUSTOM_PI_OPTION) {
        return sel.customSpec.trim() || null;
      }
      return m;
    }
    case 'claude':
    case 'agy':
    case 'opencode': {
      const m = sel.cliModel.trim();
      return m ? `${sel.mode}:${m}` : sel.mode;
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
  onClose,
  onOpenCreateWorkflow,
  onCreated,
}) => {
  const { t } = useI18n();
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const setPiSetupOpen = useWorkspaceStore((s) => s.setPiSetupOpen);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);

  const [workflow, setWorkflow] = useState<string>(initialWorkflow || DEFAULT_WORKFLOW);
  const [title, setTitle] = useState<string>(initialTitle ?? '');
  const [specMarkdown, setSpecMarkdown] = useState<string>(initialSpec ?? '');
  const [maxCycles, setMaxCycles] = useState<number>(3);
  const [fromHead, setFromHead] = useState<boolean>(true);
  const [gateCmd, setGateCmd] = useState<string>('');

  const [details, setDetails] = useState<LoopWorkflowDetails | null>(null);
  const [inspecting, setInspecting] = useState<boolean>(false);
  const [stageSelections, setStageSelections] = useState<Record<string, StageModelSelection>>({});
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
  const inspectReqIdRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setFeedbackMsg(null);
    setErrorMsg(null);
    incrementModalCount();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      decrementModalCount();
    };
  }, [open, incrementModalCount, decrementModalCount]);

  useEffect(() => {
    if (!open) return;
    if (initialWorkflow) setWorkflow(initialWorkflow);
    setTitle(initialTitle ?? '');
    setSpecMarkdown(initialSpec ?? '');
    setGateCmd('');
  }, [open, initialWorkflow, initialTitle, initialSpec]);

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
    for (const stage of cachedStages) {
      if (isCommandStage(stage)) continue;
      seededSelections[stage.id] = buildInitialSelection(stage, piSetupStatus);
    }
    setStageSelections(seededSelections);

    try {
      const inspected = await ipc.inspectLoopWorkflow(targetWf);
      if (reqId !== inspectReqIdRef.current) return;
      setDetails(inspected);
      const nextSelections: Record<string, StageModelSelection> = {};
      for (const stage of inspected.workflow.stages ?? []) {
        if (isCommandStage(stage)) continue;
        nextSelections[stage.id] = buildInitialSelection(stage, piSetupStatus);
      }
      setStageSelections(nextSelections);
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

  const piModelOptions = useMemo(() => collectPiModelOptions(piSetupStatus), [piSetupStatus]);

  if (!open) return null;

  const matchedDetails = details?.workflow.name === workflow ? details : null;
  const activeStages: LoopWorkflowStageInfo[] =
    matchedDetails?.workflow.stages ??
    workflows.find((w) => w.name === workflow)?.stages ??
    [];

  const buildUseOverrides = (): string[] => {
    const overrides: string[] = [];
    for (const stage of activeStages) {
      if (isCommandStage(stage)) continue;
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
    const cleanTitle = title.trim() || cleanSpec.split('\n')[0]?.slice(0, 60) || workflow;

    setDispatching(true);
    setErrorMsg(null);
    try {
      const trimmedGateCmd = gateCmd.trim();
      const run = await ipc.dispatchLoop(workflow, cleanTitle, cleanSpec, {
        use_overrides: buildUseOverrides(),
        max_cycles: Math.max(1, Math.min(20, Number(maxCycles) || 3)),
        from_head: fromHead,
        gate_cmds: trimmedGateCmd ? [trimmedGateCmd] : undefined,
      });
      await refreshLoopRuns().catch(() => {});
      setTitle('');
      setSpecMarkdown('');
      setGateCmd('');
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

  return (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('loops.newLoop')}
      onClick={onClose}
    >
      <div className="settings-modal loop-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-header">
          <div className="lightbox-title-group">
            <span className="lightbox-title">+ {t('loops.newLoop')}</span>
          </div>
          <div className="lightbox-actions">
            {onOpenCreateWorkflow && (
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

        <form className="settings-body" onSubmit={(e) => void handleSubmit(e)}>
          {feedbackMsg && <div className="banner-info">{feedbackMsg}</div>}
          {errorMsg && <div className="banner-error">{errorMsg}</div>}

          <div className="loop-launcher-grid">
            <label className="loop-field">
              <span>{t('loops.workflow')}</span>
              <select
                className="select-sm"
                value={workflow}
                onChange={(e) => setWorkflow(e.target.value)}
              >
                {workflowList.map((wf) => (
                  <option key={wf.name} value={wf.name}>
                    {wf.name} [{wf.source}]
                  </option>
                ))}
              </select>
            </label>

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
              {inspecting && <span className="muted-text">{t('loops.stageModelsLoading')}</span>}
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
                if (isCommandStage(stage)) {
                  const cmdPreview = stage.command?.trim()
                    ? stage.command.trim().length > 80
                      ? `${stage.command.trim().slice(0, 77)}...`
                      : stage.command.trim()
                    : null;
                  return (
                    <div
                      key={stage.id}
                      data-testid={`stage-model-row-${stage.id}`}
                      className="stage-model-row"
                    >
                      <div className="stage-model-header">
                        <div className="stage-model-title">
                          <strong>{stage.id}</strong>
                          <span className="stage-chip">{t('loops.stageCommandBadge')}</span>
                          <span className="stage-chip">{t('loops.stageGateBadge')}</span>
                        </div>
                        <span className="stage-model-hint">
                          {cmdPreview ? (
                            <>
                              {t('loops.stageCommandHint')} · <code>{cmdPreview}</code>
                            </>
                          ) : (
                            t('loops.stageCommandHint')
                          )}
                        </span>
                      </div>
                    </div>
                  );
                }

                const sel = stageSelections[stage.id] ?? buildInitialSelection(stage, piSetupStatus);
                const isCustomPi =
                  sel.mode === 'pi' &&
                  (sel.piModel === CUSTOM_PI_OPTION || !piModelOptions.includes(sel.piModel));

                return (
                  <div
                    key={stage.id}
                    data-testid={`stage-model-row-${stage.id}`}
                    className="stage-model-row"
                  >
                    <div className="stage-model-header">
                      <div className="stage-model-title">
                        <strong>{stage.id}</strong>
                        <span className="stage-chip">{stage.role}</span>
                        {stage.edits && (
                          <span className="stage-chip">{t('loops.stageEditsBadge')}</span>
                        )}
                        {stage.verdict_gate && (
                          <span className="stage-chip">{t('loops.stageGateBadge')}</span>
                        )}
                      </div>
                      <span className="stage-model-hint">
                        {stage.default_model
                          ? t('loops.configuredDefaultHint', { model: stage.default_model })
                          : t('loops.missingDefaultHint')}
                      </span>
                    </div>

                    <div className="stage-model-controls">
                      <select
                        className="select-sm"
                        aria-label={`${stage.id} CLI`}
                        value={sel.mode}
                        onChange={(e) => {
                          const nextMode = e.target.value as StageCliMode;
                          setStageSelections((prev) => ({
                            ...prev,
                            [stage.id]: { ...sel, mode: nextMode },
                          }));
                        }}
                      >
                        {stage.default_model && (
                          <option value="default">{t('loops.modelModeDefault')}</option>
                        )}
                        <option value="pi">{t('loops.modelModePi')}</option>
                        <option value="claude">Claude Code (claude)</option>
                        <option value="agy">Antigravity (agy)</option>
                        <option value="opencode">OpenCode (opencode)</option>
                        <option value="custom">{t('loops.modelModeCustom')}</option>
                      </select>

                      {sel.mode === 'pi' && (
                        <>
                          <select
                            className="select-sm"
                            aria-label={`${stage.id} model`}
                            value={isCustomPi ? CUSTOM_PI_OPTION : sel.piModel}
                            onChange={(e) => {
                              const val = e.target.value;
                              setStageSelections((prev) => ({
                                ...prev,
                                [stage.id]: {
                                  ...sel,
                                  piModel: val,
                                  customSpec:
                                    val === CUSTOM_PI_OPTION ? sel.customSpec : val,
                                },
                              }));
                            }}
                          >
                            {piModelOptions.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                            <option value={CUSTOM_PI_OPTION}>{t('loops.modelModeCustom')}</option>
                          </select>
                          {isCustomPi && (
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
                        </>
                      )}

                      {(sel.mode === 'claude' ||
                        sel.mode === 'agy' ||
                        sel.mode === 'opencode') && (
                        <input
                          type="text"
                          className="loop-input-sm"
                          placeholder={t('loops.optionalModelPlaceholder')}
                          value={sel.cliModel}
                          onChange={(e) =>
                            setStageSelections((prev) => ({
                              ...prev,
                              [stage.id]: { ...sel, cliModel: e.target.value },
                            }))
                          }
                        />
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
                  </div>
                );
              })}
            </div>
          </div>

          {activeStages.some(isCommandStage) && (
            <label className="loop-field">
              <span>{t('loops.gateCmdLabel')}</span>
              <input
                type="text"
                className="loop-input-sm"
                placeholder={t('loops.gateCmdPlaceholder')}
                value={gateCmd}
                onChange={(e) => setGateCmd(e.target.value)}
              />
            </label>
          )}

          <div className="loop-launcher-footer">
            <div className="loop-launcher-toggles">
              <label className="loop-checkbox">
                <input
                  type="checkbox"
                  checked={fromHead}
                  onChange={(e) => setFromHead(e.target.checked)}
                />
                <span>{t('loops.fromHead')}</span>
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
      </div>
    </div>
  );
};
