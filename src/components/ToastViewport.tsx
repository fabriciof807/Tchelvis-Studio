import React, { useEffect, useState } from 'react';
import { useWorkspaceStore, type ToastItem } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { AlertCircleIcon, CheckCircleIcon, CloseIcon, InfoIcon } from './Icons';

const ToastCard: React.FC<{
  toast: ToastItem;
  onDismiss: (id: string) => void;
  dismissLabel: string;
}> = ({ toast, onDismiss, dismissLabel }) => {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused || toast.durationMs <= 0) return;
    const timer = window.setTimeout(() => {
      onDismiss(toast.id);
    }, toast.durationMs);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id, toast.durationMs, onDismiss]);

  const icon =
    toast.kind === 'success' ? (
      <CheckCircleIcon size={14} />
    ) : toast.kind === 'info' ? (
      <InfoIcon size={14} />
    ) : (
      <AlertCircleIcon size={14} />
    );

  return (
    <div
      className={`toast-card toast-kind-${toast.kind}`}
      role={toast.kind === 'error' ? 'alert' : 'status'}
      data-testid={`toast-item-${toast.kind}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className="toast-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="toast-body">
        <div className="toast-title">{toast.title}</div>
        {toast.detail && <div className="toast-detail">{toast.detail}</div>}
      </div>
      {toast.actionLabel && toast.onAction && (
        <button
          type="button"
          className="toast-action-btn"
          data-testid="toast-action-btn"
          onClick={() => {
            toast.onAction?.();
            onDismiss(toast.id);
          }}
        >
          {toast.actionLabel}
        </button>
      )}
      <button
        type="button"
        className="toast-close-btn"
        data-testid="toast-dismiss-btn"
        onClick={() => onDismiss(toast.id)}
        aria-label={dismissLabel}
        title={dismissLabel}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );
};

export const ToastViewport: React.FC = () => {
  const { t } = useI18n();
  const toasts = useWorkspaceStore((s) => s.toasts);
  const dismissToast = useWorkspaceStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  const visible = toasts.slice(-3);

  return (
    <div
      className="toast-viewport"
      data-testid="toast-viewport"
      aria-live="polite"
      aria-relevant="additions removals"
    >
      {visible.map((toast) => (
        <ToastCard
          key={toast.id}
          toast={toast}
          onDismiss={dismissToast}
          dismissLabel={t('toast.dismiss')}
        />
      ))}
    </div>
  );
};
