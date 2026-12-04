import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MANUAL_CATEGORIES,
  STUDIO_MANUAL_ITEMS,
  type ManualCategoryId,
} from '../chat/studioManual';
import { useI18n } from '../i18n/useI18n';
import { useWorkspaceStore } from '../store/workspaceStore';
import { BookOpenIcon, CloseIcon, SendIcon } from './Icons';

interface StudioManualModalProps {
  open: boolean;
  onClose: () => void;
  onInsertPrompt: (prompt: string) => void;
}

export const StudioManualModal: React.FC<StudioManualModalProps> = ({
  open,
  onClose,
  onInsertPrompt,
}) => {
  const { t, locale } = useI18n();
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const loopWorkflows = useWorkspaceStore((s) => s.loopWorkflows);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const [activeCategory, setActiveCategory] = useState<'all' | ManualCategoryId>('all');

  useEffect(() => {
    if (!open) return;
    incrementModalCount();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      decrementModalCount();
    };
  }, [open, onClose, incrementModalCount, decrementModalCount]);

  if (!open) return null;

  const filteredItems =
    activeCategory === 'all'
      ? STUDIO_MANUAL_ITEMS
      : STUDIO_MANUAL_ITEMS.filter((item) => item.category === activeCategory);

  const modalContent = (
    <div
      className="lightbox-backdrop studio-manual-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('manual.title')}
      data-testid="studio-manual-modal"
      onClick={onClose}
    >
      <div
        className="settings-modal studio-manual-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lightbox-header studio-manual-header">
          <div className="studio-manual-title-group">
            <BookOpenIcon size={16} className="studio-manual-title-icon" />
            <div>
              <h3 className="studio-manual-heading">{t('manual.title')}</h3>
              <p className="studio-manual-subtitle">{t('manual.subtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={onClose}
            aria-label={t('loops.closeModal')}
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className="studio-manual-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeCategory === 'all'}
            className={`studio-manual-tab ${activeCategory === 'all' ? 'active' : ''}`}
            onClick={() => setActiveCategory('all')}
          >
            {t('manual.allCategories')}
          </button>
          {MANUAL_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={activeCategory === cat.id}
              className={`studio-manual-tab ${activeCategory === cat.id ? 'active' : ''}`}
              onClick={() => setActiveCategory(cat.id)}
            >
              {cat.label[locale]}
            </button>
          ))}
        </div>

        <div className="studio-manual-body">
          <div className="studio-manual-context-bar">
            <span>
              <strong>{t('manual.activeBoards')}:</strong>{' '}
              {(kanbanBoard?.columns ?? []).map((c) => c.title).join(' · ') ||
                'Backlog · To Do · In Progress · Review · Done'}
            </span>
            <span>
              <strong>{t('manual.activeWorkflows')}:</strong>{' '}
              {loopWorkflows.map((w) => w.name).join(', ') || 'fast-worker-reviewer'}
            </span>
          </div>

          <div className="studio-manual-grid">
            {filteredItems.map((item) => (
              <div key={item.id} className="studio-manual-card">
                <div className="studio-manual-card-top">
                  <strong>{item.title[locale]}</strong>
                  {item.slashCommand && (
                    <code className="studio-manual-code">{item.slashCommand}</code>
                  )}
                </div>
                <p className="studio-manual-card-desc">{item.summary[locale]}</p>
                <div className="studio-manual-card-footer">
                  {item.hubAction ? (
                    <span className="studio-manual-action-tag">
                      hub-action: <code>{item.hubAction}</code>
                    </span>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="btn-ghost-sm inline-icon-btn studio-manual-use-btn"
                    onClick={() => {
                      onInsertPrompt(item.examplePrompt[locale]);
                      onClose();
                    }}
                  >
                    <SendIcon size={11} />
                    <span>{t('manual.useInChat')}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};
