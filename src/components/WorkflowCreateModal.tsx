import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ipc, type LoopWorkflowInfo } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { CloseIcon } from './Icons';

const TCHELVIS_ROLES = ['planner', 'designer', 'worker', 'reviewer', 'tester', 'critic'] as const;

export interface WorkflowCreateModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (workflow: LoopWorkflowInfo) => void;
}

export const WorkflowCreateModal: React.FC<WorkflowCreateModalProps> = ({
  open,
  onClose,
  onCreated,
}) => {
  const { t } = useI18n();
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);
  const refreshLoopWorkflows = useWorkspaceStore((s) => s.refreshLoopWorkflows);

  const [wfName, setWfName] = useState('');
  const [wfDescription, setWfDescription] = useState('');
  const [wfStages, setWfStages] = useState<string[]>(['worker', 'reviewer']);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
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

  if (!open) return null;

  const cleanName = wfName.trim();
  const wfNameValid = /^[a-z0-9-]{1,64}$/.test(cleanName);
  const lastStage = wfStages[wfStages.length - 1];
  const lastStageIsGate = lastStage === 'reviewer' || lastStage === 'critic';
  const canSubmit = wfNameValid && wfStages.length > 0 && lastStageIsGate && !creating;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setCreating(true);
    setError(null);
    try {
      const created = await ipc.createLoopWorkflow(
        cleanName,
        wfStages,
        wfDescription.trim() || null
      );
      void refreshLoopWorkflows().catch(() => {});
      setWfName('');
      setWfDescription('');
      setWfStages(['worker', 'reviewer']);
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const modalNode = (
    <div
      className="lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('loops.newWorkflow')}
      data-testid="workflow-create-modal-backdrop"
      onClick={onClose}
    >
      <div className="settings-modal loop-modal" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-header">
          <div className="lightbox-title-group">
            <span className="lightbox-title">+ {t('loops.newWorkflow')}</span>
            <span className="loop-local-badge">
              {t('loops.localWorkflowBadge', { name: cleanName || '<name>' })}
            </span>
          </div>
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

        <form className="settings-body" onSubmit={(e) => void handleSubmit(e)}>
          {error && <div className="banner-error">{error}</div>}

          <div className="loop-launcher-grid">
            <label className="loop-field">
              <span>{t('loops.workflowName')}</span>
              <input
                type="text"
                className="loop-input-sm"
                value={wfName}
                onChange={(e) => setWfName(e.target.value.toLowerCase())}
                placeholder="fast-gameplay-loop"
                required
              />
              {wfName.length > 0 && !wfNameValid && (
                <span className="field-error-text">{t('loops.workflowNameInvalid')}</span>
              )}
            </label>

            <label className="loop-field">
              <span>{t('loops.workflowDescription')}</span>
              <input
                type="text"
                className="loop-input-sm"
                value={wfDescription}
                onChange={(e) => setWfDescription(e.target.value)}
                placeholder={t('loops.workflowDescriptionPlaceholder')}
              />
            </label>
          </div>

          <div className="loop-field">
            <span>{t('loops.workflowStages')}</span>
            <div className="workflow-preview-bar">
              {t('loops.stagePipelinePreview', { stages: wfStages.join(' → ') })}
            </div>

            <div className="workflow-stages-builder">
              {wfStages.map((stage, idx) => (
                <div key={`${stage}-${idx}`} className="workflow-stage-chip">
                  <span>
                    {idx + 1}. {stage}
                  </span>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    disabled={idx === 0}
                    onClick={() => {
                      const next = [...wfStages];
                      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                      setWfStages(next);
                    }}
                    title="Move up"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    disabled={idx === wfStages.length - 1}
                    onClick={() => {
                      const next = [...wfStages];
                      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                      setWfStages(next);
                    }}
                    title="Move down"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    disabled={wfStages.length <= 1}
                    onClick={() => setWfStages((prev) => prev.filter((_, i) => i !== idx))}
                    title="Remove"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="workflow-role-palette">
              {TCHELVIS_ROLES.map((role) => (
                <button
                  key={role}
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => setWfStages((prev) => [...prev, role])}
                >
                  + {role}
                </button>
              ))}
            </div>

            {!lastStageIsGate && (
              <div className="workflow-gate-warning">
                <span>{t('loops.verdictGateError')}</span>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => setWfStages((prev) => [...prev, 'reviewer'])}
                >
                  {t('loops.addReviewerGate')}
                </button>
              </div>
            )}
          </div>

          <div className="loop-launcher-footer">
            <span />
            <div className="loop-launcher-actions">
              <button type="button" className="btn-ghost-sm" onClick={onClose}>
                {t('kanban.cancel')}
              </button>
              <button type="submit" className="btn-primary-sm" disabled={!canSubmit}>
                {creating ? t('loops.creatingWorkflow') : t('loops.createWorkflowSubmit')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};
