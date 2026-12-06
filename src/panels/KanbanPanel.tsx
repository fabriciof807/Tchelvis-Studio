import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IDockviewPanelProps } from 'dockview-react';
import {
  ipc,
  type KanbanCard,
  type KanbanColumn,
  type KanbanPriority,
  type LoopRunState,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BoxIcon,
  CloseIcon,
  CodeIcon,
  FileTextIcon,
  ImageIcon,
  MessageSquareIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshIcon,
  RepeatIcon,
  SlidersIcon,
  TrashIcon,
} from '../components/Icons';
import {
  getFileKind,
  getLanguageLabel,
  getMediaKind,
  resolvePanelForWorkspaceFile,
} from './mediaUtils';
import {
  collectMentionCandidates,
  extractValidAtMentions,
  findActiveAtMention,
  isTicketFilePath,
  partitionMentionMatches,
  type MentionFileCandidate,
} from '../utils/workspaceMentions';

const PRIORITIES: KanbanPriority[] = ['low', 'medium', 'high', 'urgent'];
const EMPTY_CARDS: KanbanCard[] = [];

type TranslateFn = ReturnType<typeof useI18n>['t'];

function renderFileKindIcon(relPath: string, size = 12): React.ReactNode {
  const kind = getFileKind(relPath);
  if (kind === 'image') return <ImageIcon size={size} />;
  if (kind === 'model3d') return <BoxIcon size={size} />;
  if (kind === 'data') return <SlidersIcon size={size} />;
  if (kind === 'code') return <CodeIcon size={size} />;
  return <FileTextIcon size={size} />;
}

export interface KanbanPanelParams {
  focusCardId?: string;
}

interface KanbanCardItemProps {
  card: KanbanCard;
  linkedLoopRun?: LoopRunState;
  prevColId: string | null;
  nextColId: string | null;
  isKeyboardSelected: boolean;
  isEditing: boolean;
  editTitle: string;
  editDescription: string;
  editPriority: string;
  editLabels: string;
  editLinkedFiles: string[];
  mentionCandidates: MentionFileCandidate[];
  busy: boolean;
  t: TranslateFn;
  onEditTitleChange: (val: string) => void;
  onEditDescriptionChange: (val: string) => void;
  onEditPriorityChange: (val: string) => void;
  onEditLabelsChange: (val: string) => void;
  onEditLinkedFilesChange: (files: string[]) => void;
  onOpenProjectFile: (relPath: string) => void;
  onStartEdit: (card: KanbanCard) => void;
  onSaveEdit: (e: React.FormEvent) => void;
  onCancelEdit: () => void;
  onDeleteCard: (cardId: string) => void;
  onSendToLoop: (card: KanbanCard) => void;
  onDiscussInChat: (card: KanbanCard) => void;
  onOpenLoopRun: (runId: string) => void;
  onMoveCard: (cardId: string, targetColId: string) => void;
  onDragStartCard: (cardId: string) => void;
  onDragEndCard: () => void;
}

const KanbanCardItem: React.FC<KanbanCardItemProps> = memo(({
  card,
  linkedLoopRun,
  prevColId,
  nextColId,
  isKeyboardSelected,
  isEditing,
  editTitle,
  editDescription,
  editPriority,
  editLabels,
  editLinkedFiles,
  mentionCandidates,
  busy,
  t,
  onEditTitleChange,
  onEditDescriptionChange,
  onEditPriorityChange,
  onEditLabelsChange,
  onEditLinkedFilesChange,
  onOpenProjectFile,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteCard,
  onSendToLoop,
  onDiscussInChat,
  onOpenLoopRun,
  onMoveCard,
  onDragStartCard,
  onDragEndCard,
}) => {
  const descRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [activeMentionIdx, setActiveMentionIdx] = useState(0);

  const activeMention = useMemo(() => {
    if (!isEditing) return null;
    const found = findActiveAtMention(editDescription, cursorPos);
    if (!found) return null;
    if (mentionDismissedAt === found.start) return null;
    return found;
  }, [isEditing, editDescription, cursorPos, mentionDismissedAt]);

  const mentionPartition = useMemo(() => {
    if (!activeMention) return { tickets: [], otherFiles: [], flat: [] };
    return partitionMentionMatches(mentionCandidates, activeMention.query, {
      maxTickets: 8,
      maxOthers: 8,
    });
  }, [activeMention, mentionCandidates]);

  const mentionMatches = mentionPartition.flat;

  useEffect(() => {
    setActiveMentionIdx(0);
  }, [activeMention?.query, activeMention?.start]);

  const handleSelectMention = useCallback(
    (file: MentionFileCandidate) => {
      const inserted = `@${file.rel_path} `;
      let nextText = editDescription;
      let nextCaret = editDescription.length;
      if (activeMention) {
        nextText =
          editDescription.slice(0, activeMention.start) +
          inserted +
          editDescription.slice(activeMention.end);
        nextCaret = activeMention.start + inserted.length;
      } else {
        const needsSpace = editDescription.length > 0 && !/\s$/.test(editDescription);
        nextText = `${editDescription}${needsSpace ? ' ' : ''}${inserted}`;
        nextCaret = nextText.length;
      }
      onEditDescriptionChange(nextText);
      setCursorPos(nextCaret);
      setMentionDismissedAt(null);

      if (!editLinkedFiles.includes(file.rel_path)) {
        onEditLinkedFilesChange([...editLinkedFiles, file.rel_path]);
      }

      window.setTimeout(() => {
        const ta = descRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(nextCaret, nextCaret);
        }
      }, 0);
    },
    [
      activeMention,
      editDescription,
      editLinkedFiles,
      onEditDescriptionChange,
      onEditLinkedFilesChange,
    ]
  );

  const handleTriggerAttachAt = useCallback(() => {
    const ta = descRef.current;
    const pos = ta?.selectionStart ?? editDescription.length;
    const before = editDescription.slice(0, pos);
    const after = editDescription.slice(pos);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const prefix = needsSpace ? ' @' : '@';
    const nextText = `${before}${prefix}${after}`;
    const nextCaret = pos + prefix.length;
    onEditDescriptionChange(nextText);
    setCursorPos(nextCaret);
    setMentionDismissedAt(null);
    window.setTimeout(() => {
      const el = descRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    }, 0);
  }, [editDescription, onEditDescriptionChange]);

  const handleRemoveLinkedFile = useCallback(
    (relPath: string) => {
      onEditLinkedFilesChange(editLinkedFiles.filter((p) => p !== relPath));
    },
    [editLinkedFiles, onEditLinkedFilesChange]
  );

  const handleDescKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (activeMention && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveMentionIdx((idx) => (idx + 1) % mentionMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveMentionIdx((idx) => (idx - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionMatches[activeMentionIdx] ?? mentionMatches[0];
        if (chosen) handleSelectMention(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionDismissedAt(activeMention.start);
        return;
      }
    } else if (activeMention && e.key === 'Escape') {
      e.preventDefault();
      setMentionDismissedAt(activeMention.start);
    }
  };

  if (isEditing) {
    return (
      <form
        className="kanban-card kanban-card-editing"
        onSubmit={onSaveEdit}
      >
        <input
          type="text"
          className="loop-input-sm"
          value={editTitle}
          onChange={(e) => onEditTitleChange(e.target.value)}
          placeholder={t('kanban.cardTitle')}
          required
        />
        <div className="kanban-desc-editor-wrap">
          <textarea
            ref={descRef}
            className="loop-textarea"
            data-testid="kanban-edit-description"
            rows={4}
            value={editDescription}
            onChange={(e) => {
              onEditDescriptionChange(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
              setMentionDismissedAt(null);
            }}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? editDescription.length)}
            onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? editDescription.length)}
            onKeyDown={handleDescKeyDown}
            placeholder={t('kanban.cardDescriptionMentionPlaceholder')}
          />

          {activeMention && (
            <div
              className="kanban-mention-popover"
              role="listbox"
              aria-label={t('kanban.mentionAria')}
              data-testid="kanban-mention-popover"
            >
              <div className="chat-mention-header">
                <span>{t('kanban.mentionTitle')}</span>
                <span className="muted-text">↑↓ · Enter · Esc</span>
              </div>
              {mentionMatches.length === 0 ? (
                <div className="chat-mention-empty">
                  {t('chat.mentionEmpty', { query: activeMention.query })}
                </div>
              ) : (
                <div className="chat-mention-list">
                  {mentionPartition.tickets.length > 0 && (
                    <div className="mention-group-label" data-testid="kanban-mention-tickets-group">
                      {t('mention.ticketsGroup')}
                    </div>
                  )}
                  {mentionPartition.tickets.map((file, idx) => (
                    <button
                      key={file.rel_path}
                      type="button"
                      role="option"
                      aria-selected={idx === activeMentionIdx}
                      className={`chat-mention-item ${idx === activeMentionIdx ? 'active' : ''}`}
                      onMouseEnter={() => setActiveMentionIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectMention(file);
                      }}
                    >
                      <span className="chat-mention-icon">
                        {renderFileKindIcon(file.rel_path, 12)}
                      </span>
                      <span className="chat-mention-name">{file.name}</span>
                      <span className="chat-mention-path" title={file.rel_path}>
                        {file.dirLabel}
                      </span>
                      <span className="chat-mention-lang">
                        {file.featureName ? file.featureName : 'ticket'}
                      </span>
                    </button>
                  ))}

                  {mentionPartition.otherFiles.length > 0 && (
                    <div className="mention-group-label" data-testid="kanban-mention-others-group">
                      {t('mention.projectFilesGroup')}
                    </div>
                  )}
                  {mentionPartition.otherFiles.map((file, relIdx) => {
                    const idx = mentionPartition.tickets.length + relIdx;
                    return (
                      <button
                        key={file.rel_path}
                        type="button"
                        role="option"
                        aria-selected={idx === activeMentionIdx}
                        className={`chat-mention-item ${idx === activeMentionIdx ? 'active' : ''}`}
                        onMouseEnter={() => setActiveMentionIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectMention(file);
                        }}
                      >
                        <span className="chat-mention-icon">
                          {renderFileKindIcon(file.rel_path, 12)}
                        </span>
                        <span className="chat-mention-name">{file.name}</span>
                        <span className="chat-mention-path" title={file.rel_path}>
                          {file.dirLabel}
                        </span>
                        <span className="chat-mention-lang">{getLanguageLabel(file.rel_path)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="kanban-edit-files-section">
          <div className="kanban-edit-files-header">
            <span className="muted-text" style={{ fontSize: 11 }}>
              {t('kanban.linkedFilesLabel')}
            </span>
            <button
              type="button"
              className="btn-ghost-xs inline-icon-btn"
              data-testid="kanban-attach-file-btn"
              onClick={handleTriggerAttachAt}
              title={t('kanban.attachFileTooltip')}
            >
              <PaperclipIcon size={11} />
              <span>{t('kanban.attachFileBtn')}</span>
            </button>
          </div>
          {editLinkedFiles.length > 0 && (
            <div className="kanban-card-files editing">
              {editLinkedFiles.map((relPath) => {
                const shortName = relPath.split('/').pop() ?? relPath;
                const isTicket = isTicketFilePath(relPath);
                return (
                  <span
                    key={relPath}
                    className={`kanban-file-chip editable ${isTicket ? 'is-ticket' : ''}`}
                    title={relPath}
                  >
                    {renderFileKindIcon(relPath, 11)}
                    <span className="truncate-text">{shortName}</span>
                    <button
                      type="button"
                      className="chip-remove"
                      onClick={() => handleRemoveLinkedFile(relPath)}
                      aria-label={t('kanban.removeFileTooltip', { path: relPath })}
                    >
                      <CloseIcon size={10} />
                    </button>
                  </span>
                );
              })}
            </div>
          )}
        </div>

        <div className="kanban-edit-row">
          <select
            className="select-sm"
            value={editPriority}
            onChange={(e) => onEditPriorityChange(e.target.value)}
          >
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(`kanban.priority.${p}`)}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="loop-input-sm"
            value={editLabels}
            onChange={(e) => onEditLabelsChange(e.target.value)}
            placeholder={t('kanban.labelsPlaceholder')}
          />
        </div>
        <div className="kanban-edit-actions">
          <button type="submit" className="btn-primary-sm" disabled={busy}>
            {t('kanban.save')}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() =>
              onSendToLoop({
                ...card,
                title: editTitle.trim() || card.title,
                description: editDescription,
                linked_files: editLinkedFiles,
              })
            }
          >
            {t('kanban.sendToLoop')}
          </button>
          <button
            type="button"
            className="btn-danger-sm"
            disabled={busy}
            onClick={() => onDeleteCard(card.id)}
          >
            {t('kanban.delete')}
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={onCancelEdit}
          >
            {t('kanban.cancel')}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div
      className={`kanban-card ${isKeyboardSelected ? 'keyboard-selected' : ''}`}
      draggable
      onDragStart={(e) => {
        onDragStartCard(card.id);
        e.dataTransfer.setData('text/plain', card.id);
      }}
      onDragEnd={onDragEndCard}
      onClick={() => onStartEdit(card)}
    >
      <div className="kanban-card-top">
        <span className={`kanban-priority-badge priority-${card.priority}`}>
          {card.priority === 'low' ||
          card.priority === 'medium' ||
          card.priority === 'high' ||
          card.priority === 'urgent'
            ? t(`kanban.priority.${card.priority}`)
            : card.priority}
        </span>
        <div
          className="kanban-card-move"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="btn-icon-xs"
            disabled={!prevColId}
            onClick={() => prevColId && onMoveCard(card.id, prevColId)}
            title={t('kanban.moveLeft')}
            aria-label={t('kanban.moveLeft')}
          >
            <ArrowLeftIcon size={12} />
          </button>
          <button
            type="button"
            className="btn-icon-xs"
            disabled={!nextColId}
            onClick={() => nextColId && onMoveCard(card.id, nextColId)}
            title={t('kanban.moveRight')}
            aria-label={t('kanban.moveRight')}
          >
            <ArrowRightIcon size={12} />
          </button>
        </div>
      </div>

      <div className="kanban-card-title">{card.title}</div>
      {card.description && (
        <div className="kanban-card-desc">{card.description}</div>
      )}
      {card.linked_files && card.linked_files.length > 0 && (
        <div
          className="kanban-card-files"
          onClick={(e) => e.stopPropagation()}
          data-testid={`kanban-card-files-${card.id}`}
        >
          {card.linked_files.map((relPath) => {
            const shortName = relPath.split('/').pop() ?? relPath;
            const isTicket = isTicketFilePath(relPath);
            return (
              <button
                key={relPath}
                type="button"
                className={`kanban-file-chip ${isTicket ? 'is-ticket' : ''}`}
                title={t('chat.openFileTooltip', { path: relPath })}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenProjectFile(relPath);
                }}
              >
                {renderFileKindIcon(relPath, 11)}
                <span className="truncate-text">{shortName}</span>
              </button>
            );
          })}
        </div>
      )}
      {card.labels.length > 0 && (
        <div className="kanban-card-labels">
          {card.labels.map((label) => (
            <span key={label} className="kanban-label-chip">
              {label}
            </span>
          ))}
        </div>
      )}

      {card.loop_run_id && (
        <div
          className="kanban-card-loop-row"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`kanban-loop-badge status-${linkedLoopRun?.status ?? 'unavailable'}`}
            data-testid={`kanban-card-loop-badge-${card.id}`}
            title={
              linkedLoopRun
                ? t('kanban.linkedLoopOpen', {
                    runId: card.loop_run_id,
                    status: linkedLoopRun.raw_status ?? linkedLoopRun.status,
                  })
                : t('kanban.linkedLoopMissing', { runId: card.loop_run_id })
            }
            onClick={(e) => {
              e.stopPropagation();
              if (card.loop_run_id) {
                onOpenLoopRun(card.loop_run_id);
              }
            }}
          >
            <RepeatIcon size={11} />
            <span className="kanban-loop-status-label">
              {linkedLoopRun ? (linkedLoopRun.raw_status ?? linkedLoopRun.status) : 'unavailable'}
            </span>
            <span className="kanban-loop-run-id tabular-num">
              {card.loop_run_id.slice(0, 14)}
            </span>
          </button>
        </div>
      )}

      <div
        className="kanban-card-quick-actions"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="kanban-quick-btn"
          data-testid={`kanban-discuss-chat-${card.id}`}
          title={t('kanban.discussInChat')}
          onClick={(e) => {
            e.stopPropagation();
            onDiscussInChat(card);
          }}
        >
          <MessageSquareIcon size={11} />
          <span>{t('kanban.discussInChat')}</span>
        </button>
        <button
          type="button"
          className="kanban-quick-btn"
          data-testid={`kanban-send-loop-${card.id}`}
          title={t('kanban.sendToLoop')}
          onClick={(e) => {
            e.stopPropagation();
            onSendToLoop(card);
          }}
        >
          <RepeatIcon size={11} />
          <span>{t('kanban.sendToLoopShort')}</span>
        </button>
      </div>
    </div>
  );
});

KanbanCardItem.displayName = 'KanbanCardItem';

interface KanbanColumnViewProps {
  col: KanbanColumn;
  colCards: KanbanCard[];
  loopRunsById: Map<string, LoopRunState>;
  prevColId: string | null;
  nextColId: string | null;
  isDropTarget: boolean;
  selectedCardId: string | null;
  editingCardId: string | null;
  editTitle: string;
  editDescription: string;
  editPriority: string;
  editLabels: string;
  editLinkedFiles: string[];
  mentionCandidates: MentionFileCandidate[];
  busy: boolean;
  canDeleteColumn: boolean;
  t: TranslateFn;
  onQuickAdd: (columnId: string, title: string) => Promise<boolean>;
  onRequestDeleteColumn: (col: KanbanColumn) => void;
  onDragOverCol: (columnId: string) => void;
  onDragLeaveCol: (columnId: string) => void;
  onDropCol: (columnId: string, transferredId: string) => void;
  onEditTitleChange: (val: string) => void;
  onEditDescriptionChange: (val: string) => void;
  onEditPriorityChange: (val: string) => void;
  onEditLabelsChange: (val: string) => void;
  onEditLinkedFilesChange: (files: string[]) => void;
  onOpenProjectFile: (relPath: string) => void;
  onStartEdit: (card: KanbanCard) => void;
  onSaveEdit: (e: React.FormEvent) => void;
  onCancelEdit: () => void;
  onDeleteCard: (cardId: string) => void;
  onSendToLoop: (card: KanbanCard) => void;
  onDiscussInChat: (card: KanbanCard) => void;
  onOpenLoopRun: (runId: string) => void;
  onMoveCard: (cardId: string, targetColId: string) => void;
  onDragStartCard: (cardId: string) => void;
  onDragEndCard: () => void;
}

const KanbanColumnView: React.FC<KanbanColumnViewProps> = memo(({
  col,
  colCards,
  loopRunsById,
  prevColId,
  nextColId,
  isDropTarget,
  selectedCardId,
  editingCardId,
  editTitle,
  editDescription,
  editPriority,
  editLabels,
  editLinkedFiles,
  mentionCandidates,
  busy,
  canDeleteColumn,
  t,
  onQuickAdd,
  onRequestDeleteColumn,
  onDragOverCol,
  onDragLeaveCol,
  onDropCol,
  onEditTitleChange,
  onEditDescriptionChange,
  onEditPriorityChange,
  onEditLabelsChange,
  onEditLinkedFilesChange,
  onOpenProjectFile,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteCard,
  onSendToLoop,
  onDiscussInChat,
  onOpenLoopRun,
  onMoveCard,
  onDragStartCard,
  onDragEndCard,
}) => {
  const [quickAddText, setQuickAddText] = useState('');

  const submitQuickAdd = async () => {
    const trimmed = quickAddText.trim();
    if (!trimmed) return;
    const ok = await onQuickAdd(col.id, trimmed);
    if (ok) {
      setQuickAddText('');
    }
  };

  return (
    <div
      className={`kanban-column ${isDropTarget ? 'drop-target' : ''}`}
      data-testid={`kanban-column-${col.id}`}
      onDragOver={(e) => {
        e.preventDefault();
        onDragOverCol(col.id);
      }}
      onDragLeave={() => onDragLeaveCol(col.id)}
      onDrop={(e) => {
        e.preventDefault();
        const transferredId = e.dataTransfer.getData('text/plain');
        onDropCol(col.id, transferredId);
      }}
    >
      <div className="kanban-column-header">
        <span className="kanban-column-title">{col.title}</span>
        <div className="kanban-column-header-actions">
          <span className="kanban-count-badge tabular-num">{colCards.length}</span>
          <button
            type="button"
            className="btn-icon-xs kanban-col-delete-btn"
            data-testid={`delete-column-btn-${col.id}`}
            disabled={busy || !canDeleteColumn}
            title={
              canDeleteColumn
                ? t('kanban.deleteColumnTooltip', { title: col.title })
                : t('kanban.cannotDeleteLastColumn')
            }
            aria-label={t('kanban.deleteColumnTooltip', { title: col.title })}
            onClick={() => onRequestDeleteColumn(col)}
          >
            <TrashIcon size={12} />
          </button>
        </div>
      </div>

      <div className="kanban-quick-add">
        <input
          type="text"
          className="loop-input-sm"
          value={quickAddText}
          onChange={(e) => setQuickAddText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void submitQuickAdd();
            }
          }}
          placeholder={t('kanban.quickAddPlaceholder')}
        />
        <button
          type="button"
          className="btn-icon-xs"
          onClick={() => void submitQuickAdd()}
          title={t('kanban.addCard')}
          aria-label={t('kanban.addCard')}
        >
          <PlusIcon size={13} />
        </button>
      </div>

      <div className="kanban-cards-list">
        {colCards.length === 0 ? (
          <div className="kanban-empty-col">{t('kanban.emptyColumnHint')}</div>
        ) : (
          colCards.map((card) => {
            const isEditing = editingCardId === card.id;
            return (
              <KanbanCardItem
                key={card.id}
                card={card}
                linkedLoopRun={card.loop_run_id ? loopRunsById.get(card.loop_run_id) : undefined}
                prevColId={prevColId}
                nextColId={nextColId}
                isKeyboardSelected={selectedCardId === card.id}
                isEditing={isEditing}
                editTitle={isEditing ? editTitle : ''}
                editDescription={isEditing ? editDescription : ''}
                editPriority={isEditing ? editPriority : 'medium'}
                editLabels={isEditing ? editLabels : ''}
                editLinkedFiles={isEditing ? editLinkedFiles : []}
                mentionCandidates={mentionCandidates}
                busy={busy}
                t={t}
                onEditTitleChange={onEditTitleChange}
                onEditDescriptionChange={onEditDescriptionChange}
                onEditPriorityChange={onEditPriorityChange}
                onEditLabelsChange={onEditLabelsChange}
                onEditLinkedFilesChange={onEditLinkedFilesChange}
                onOpenProjectFile={onOpenProjectFile}
                onStartEdit={onStartEdit}
                onSaveEdit={onSaveEdit}
                onCancelEdit={onCancelEdit}
                onDeleteCard={onDeleteCard}
                onSendToLoop={onSendToLoop}
                onDiscussInChat={onDiscussInChat}
                onOpenLoopRun={onOpenLoopRun}
                onMoveCard={onMoveCard}
                onDragStartCard={onDragStartCard}
                onDragEndCard={onDragEndCard}
              />
            );
          })
        )}
      </div>
    </div>
  );
});

KanbanColumnView.displayName = 'KanbanColumnView';

export const KanbanPanel: React.FC<IDockviewPanelProps<KanbanPanelParams>> = ({ params }) => {
  const { t } = useI18n();
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const openChatWithDraft = useWorkspaceStore((s) => s.openChatWithDraft);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);
  const persistedPriority = useWorkspaceStore((s) => s.workspaceFilters.kanbanPriority);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);

  const [searchQuery, setSearchQuery] = useState('');
  const priorityFilter = persistedPriority || 'all';
  const setPriorityFilter = useCallback(
    (next: string) => {
      updateWorkspaceFilters({ kanbanPriority: next });
    },
    [updateWorkspaceFilters]
  );
  const dragCardIdRef = useRef<string | null>(null);
  const [dropTargetColId, setDropTargetColId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(params?.focusCardId ?? null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<string>('medium');
  const [editLabels, setEditLabels] = useState('');
  const [editLinkedFiles, setEditLinkedFiles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const loopRunsById = useMemo(() => {
    const map = new Map<string, LoopRunState>();
    for (const run of loopRuns) {
      map.set(run.run_id, run);
    }
    return map;
  }, [loopRuns]);

  useEffect(() => {
    if (params?.focusCardId) {
      setSelectedCardId(params.focusCardId);
    }
  }, [params?.focusCardId]);
  const [error, setError] = useState<string | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnTitle, setNewColumnTitle] = useState('');
  const [columnToDelete, setColumnToDelete] = useState<KanbanColumn | null>(null);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const mentionCandidates = useMemo(() => collectMentionCandidates(fileTree), [fileTree]);
  const validProjectPaths = useMemo(
    () => new Set(mentionCandidates.map((c) => c.rel_path)),
    [mentionCandidates]
  );

  useEffect(() => {
    if (!columnToDelete) return;
    incrementModalCount();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColumnToDelete(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      decrementModalCount();
    };
  }, [columnToDelete, incrementModalCount, decrementModalCount]);

  useEffect(() => {
    if (!kanbanBoard) {
      void refreshKanbanBoard().catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
    }
  }, [kanbanBoard, refreshKanbanBoard]);

  const columns = kanbanBoard?.columns ?? [];
  const cards = kanbanBoard?.cards ?? [];

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((card) => {
      if (priorityFilter !== 'all' && card.priority !== priorityFilter) {
        return false;
      }
      if (!q) return true;
      const inTitle = card.title.toLowerCase().includes(q);
      const inDesc = card.description.toLowerCase().includes(q);
      const inLabels = card.labels.some((l) => l.toLowerCase().includes(q));
      const inFiles = (card.linked_files ?? []).some((f) => f.toLowerCase().includes(q));
      return inTitle || inDesc || inLabels || inFiles;
    });
  }, [cards, searchQuery, priorityFilter]);

  const cardsByColumn = useMemo(() => {
    const map = new Map<string, KanbanCard[]>();
    for (const col of columns) {
      map.set(col.id, []);
    }
    for (const card of filteredCards) {
      const list = map.get(card.column_id);
      if (list) {
        list.push(card);
      } else {
        map.set(card.column_id, [card]);
      }
    }
    return map;
  }, [columns, filteredCards]);

  const handleOpenProjectFile = useCallback(
    (relPath: string) => {
      const name = relPath.split('/').pop() ?? relPath;
      setSelectedExplorerPath(relPath);
      const { openMarkdownInNeovim, nvimAvailability } = useWorkspaceStore.getState();
      const targetPanel = resolvePanelForWorkspaceFile(relPath, {
        openMarkdownInNeovim,
        nvimAvailable: Boolean(nvimAvailability?.available),
      });
      if (targetPanel === 'media') {
        const mediaKind = getMediaKind(relPath) ?? 'image';
        requestOpenPanel('media', name, { relPath, mediaKind });
      } else {
        requestOpenPanel(targetPanel, name, { relPath });
      }
    },
    [requestOpenPanel, setSelectedExplorerPath]
  );

  const handleQuickAdd = useCallback(async (columnId: string, raw: string): Promise<boolean> => {
    if (!raw || busy) return false;
    setBusy(true);
    setError(null);
    try {
      const mentionedInTitle = extractValidAtMentions(raw, validProjectPaths);
      await ipc.kanbanCreateCard({
        title: raw,
        description: '',
        column_id: columnId,
        priority: 'medium',
        labels: [],
        linked_files: mentionedInTitle,
      });
      await refreshKanbanBoard();
      pushToast({
        kind: 'success',
        title: t('kanban.cardCreatedToast', { title: raw }),
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, validProjectPaths, refreshKanbanBoard, pushToast, t]);

  const handleMoveCard = useCallback(async (cardId: string, targetColumnId: string) => {
    setError(null);
    try {
      const updatedBoard = await ipc.kanbanMoveCard(cardId, targetColumnId);
      if (updatedBoard && Array.isArray(updatedBoard.columns) && Array.isArray(updatedBoard.cards)) {
        useWorkspaceStore.setState({ kanbanBoard: updatedBoard });
      } else {
        await refreshKanbanBoard();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [refreshKanbanBoard]);

  const startEditing = useCallback((card: KanbanCard) => {
    setEditingCardId(card.id);
    setEditTitle(card.title);
    setEditDescription(card.description);
    setEditPriority(card.priority || 'medium');
    setEditLabels(card.labels.join(', '));
    setEditLinkedFiles(card.linked_files ? [...card.linked_files] : []);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingCardId(null);
  }, []);

  const handleSaveEdit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCardId || !editTitle.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const labels = editLabels
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean);
      const mentionedPaths = extractValidAtMentions(editDescription, validProjectPaths);
      const mergedLinkedFiles = Array.from(new Set([...editLinkedFiles, ...mentionedPaths]));
      await ipc.kanbanUpdateCard({
        id: editingCardId,
        title: editTitle.trim(),
        description: editDescription,
        priority: editPriority,
        labels,
        linked_files: mergedLinkedFiles,
      });
      setEditingCardId(null);
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [
    editingCardId,
    editTitle,
    editDescription,
    editPriority,
    editLabels,
    editLinkedFiles,
    validProjectPaths,
    busy,
    refreshKanbanBoard,
  ]);

  const handleDeleteCard = useCallback(async (cardId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await ipc.kanbanDeleteCard(cardId);
      setEditingCardId((prev) => (prev === cardId ? null : prev));
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [busy, refreshKanbanBoard]);

  const handleCreateColumn = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      const clean = newColumnTitle.trim();
      if (!clean || busy) return;
      setBusy(true);
      setError(null);
      try {
        const updated = await ipc.kanbanCreateColumn(clean);
        if (updated && Array.isArray(updated.columns)) {
          useWorkspaceStore.setState({ kanbanBoard: updated });
        } else {
          await refreshKanbanBoard();
        }
        setNewColumnTitle('');
        setAddingColumn(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [newColumnTitle, busy, refreshKanbanBoard]
  );

  const handleConfirmDeleteColumn = useCallback(async () => {
    if (!columnToDelete || busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await ipc.kanbanDeleteColumn(columnToDelete.id);
      if (updated && Array.isArray(updated.columns)) {
        useWorkspaceStore.setState({ kanbanBoard: updated });
      } else {
        await refreshKanbanBoard();
      }
      setColumnToDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [columnToDelete, busy, refreshKanbanBoard]);

  const handleSendToLoop = useCallback((card: KanbanCard) => {
    const descTrimmed = card.description.trim();
    const linked = Array.from(
      new Set([
        ...(card.linked_files ?? []),
        ...extractValidAtMentions(descTrimmed, validProjectPaths),
      ])
    );
    const missingFromDesc = linked.filter((relPath) => !descTrimmed.includes(`@${relPath}`));
    const filesSection =
      missingFromDesc.length > 0
        ? `\n\n## Arquivos / Tickets Vinculados\n${missingFromDesc.map((p) => `- @${p}`).join('\n')}`
        : '';
    const spec = descTrimmed
      ? `# ${card.title}\n\n${descTrimmed}${filesSection}`
      : `# ${card.title}${filesSection}`;
    requestOpenPanel('loops', 'Loops', {
      draftTitle: card.title,
      draftSpec: spec,
      draftCardId: card.id,
    });
  }, [requestOpenPanel, validProjectPaths]);

  const handleDiscussInChat = useCallback(
    (card: KanbanCard) => {
      const descTrimmed = card.description.trim();
      const linked = Array.from(
        new Set([
          ...(card.linked_files ?? []),
          ...extractValidAtMentions(descTrimmed, validProjectPaths),
        ])
      );
      const attachments = linked.map((relPath) => ({
        type: 'project_file' as const,
        image_path: relPath,
        user_note: card.title,
      }));
      const refsLine =
        linked.length > 0 ? `\n${linked.map((p) => `@${p}`).join(' ')}` : '';
      const draft = descTrimmed
        ? `Kanban [${card.priority}] "${card.title}":\n${descTrimmed}${refsLine}`
        : `Kanban [${card.priority}] "${card.title}"${refsLine}`;
      openChatWithDraft({
        draft,
        mode: 'replace',
        attachments,
        focus: true,
      });
    },
    [openChatWithDraft, validProjectPaths]
  );

  const handleOpenLoopRun = useCallback(
    (runId: string) => {
      requestOpenPanel('loops', 'Loops', { runId });
    },
    [requestOpenPanel]
  );

  const handleDragStartCard = useCallback((cardId: string) => {
    dragCardIdRef.current = cardId;
  }, []);

  const handleDragEndCard = useCallback(() => {
    dragCardIdRef.current = null;
    setDropTargetColId(null);
  }, []);

  const handleDragOverCol = useCallback((colId: string) => {
    setDropTargetColId((prev) => (prev === colId ? prev : colId));
  }, []);

  const handleDragLeaveCol = useCallback((colId: string) => {
    setDropTargetColId((prev) => (prev === colId ? null : prev));
  }, []);

  const handleDropCol = useCallback((colId: string, transferredId: string) => {
    setDropTargetColId(null);
    const droppedId = transferredId || dragCardIdRef.current;
    dragCardIdRef.current = null;
    if (droppedId) {
      void handleMoveCard(droppedId, colId);
    }
  }, [handleMoveCard]);

  const orderedVisibleCards = useMemo(() => {
    const out: KanbanCard[] = [];
    for (const col of columns) {
      const list = cardsByColumn.get(col.id) ?? EMPTY_CARDS;
      out.push(...list);
    }
    return out;
  }, [columns, cardsByColumn]);

  const handleBoardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      editingCardId ||
      (target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT'))
    ) {
      return;
    }
    if (orderedVisibleCards.length === 0) return;

    const currentIdx = orderedVisibleCards.findIndex((c) => c.id === selectedCardId);
    const key = e.key.toLowerCase();

    if (key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % orderedVisibleCards.length;
      setSelectedCardId(orderedVisibleCards[nextIdx].id);
    } else if (key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prevIdx =
        currentIdx < 0
          ? orderedVisibleCards.length - 1
          : (currentIdx - 1 + orderedVisibleCards.length) % orderedVisibleCards.length;
      setSelectedCardId(orderedVisibleCards[prevIdx].id);
    } else if (e.key === 'Enter' && currentIdx >= 0) {
      e.preventDefault();
      startEditing(orderedVisibleCards[currentIdx]);
    } else if ((e.key === '[' || e.key === ']') && currentIdx >= 0) {
      e.preventDefault();
      const card = orderedVisibleCards[currentIdx];
      const colIdx = columns.findIndex((c) => c.id === card.column_id);
      if (colIdx >= 0) {
        const targetCol = e.key === '[' ? columns[colIdx - 1] : columns[colIdx + 1];
        if (targetCol) void handleMoveCard(card.id, targetCol.id);
      }
    } else if (e.key === 'Escape') {
      setSelectedCardId(null);
    }
  };

  return (
    <div
      className="panel-shell kanban-panel"
      tabIndex={0}
      onKeyDown={handleBoardKeyDown}
    >
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <span className="file-badge">{t('kanban.title')}</span>
          <input
            type="text"
            className="loop-input-sm kanban-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('kanban.searchPlaceholder')}
          />
          <select
            className="select-sm"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            aria-label={t('kanban.priorityFilter')}
          >
            <option value="all">{t('kanban.allPriorities')}</option>
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {t(`kanban.priority.${p}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="panel-toolbar-right">
          <button
            type="button"
            className="btn-primary-sm inline-icon-btn"
            data-testid="kanban-add-column-toolbar-btn"
            onClick={() => setAddingColumn(true)}
          >
            <PlusIcon size={13} />
            <span>{t('kanban.addColumn')}</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => void refreshKanbanBoard()}
          >
            <RefreshIcon size={13} />
            <span>{t('loops.refresh')}</span>
          </button>
        </div>
      </div>

      {error && <div className="banner-error">{error}</div>}

      <div className="kanban-board">
        {columns.map((col, colIndex) => {
          const colCards = cardsByColumn.get(col.id) ?? EMPTY_CARDS;
          const prevColId = colIndex > 0 ? columns[colIndex - 1].id : null;
          const nextColId = colIndex < columns.length - 1 ? columns[colIndex + 1].id : null;
          const hasEditingCard =
            editingCardId !== null && colCards.some((c) => c.id === editingCardId);
          return (
            <KanbanColumnView
              key={col.id}
              col={col}
              colCards={colCards}
              loopRunsById={loopRunsById}
              prevColId={prevColId}
              nextColId={nextColId}
              isDropTarget={dropTargetColId === col.id}
              selectedCardId={selectedCardId}
              editingCardId={hasEditingCard ? editingCardId : null}
              editTitle={hasEditingCard ? editTitle : ''}
              editDescription={hasEditingCard ? editDescription : ''}
              editPriority={hasEditingCard ? editPriority : 'medium'}
              editLabels={hasEditingCard ? editLabels : ''}
              editLinkedFiles={hasEditingCard ? editLinkedFiles : []}
              mentionCandidates={mentionCandidates}
              busy={busy}
              canDeleteColumn={columns.length > 1}
              t={t}
              onQuickAdd={handleQuickAdd}
              onRequestDeleteColumn={setColumnToDelete}
              onDragOverCol={handleDragOverCol}
              onDragLeaveCol={handleDragLeaveCol}
              onDropCol={handleDropCol}
              onEditTitleChange={setEditTitle}
              onEditDescriptionChange={setEditDescription}
              onEditPriorityChange={setEditPriority}
              onEditLabelsChange={setEditLabels}
              onEditLinkedFilesChange={setEditLinkedFiles}
              onOpenProjectFile={handleOpenProjectFile}
              onStartEdit={startEditing}
              onSaveEdit={handleSaveEdit}
              onCancelEdit={handleCancelEdit}
              onDeleteCard={handleDeleteCard}
              onSendToLoop={handleSendToLoop}
              onDiscussInChat={handleDiscussInChat}
              onOpenLoopRun={handleOpenLoopRun}
              onMoveCard={handleMoveCard}
              onDragStartCard={handleDragStartCard}
              onDragEndCard={handleDragEndCard}
            />
          );
        })}

        <div className="kanban-add-column-slot">
          {addingColumn ? (
            <form
              className="kanban-new-column-form"
              data-testid="kanban-new-column-form"
              onSubmit={(e) => void handleCreateColumn(e)}
            >
              <div className="kanban-new-column-header">
                <span>{t('kanban.newColumnTitle')}</span>
                <button
                  type="button"
                  className="btn-icon-xs"
                  onClick={() => {
                    setAddingColumn(false);
                    setNewColumnTitle('');
                  }}
                  aria-label={t('kanban.cancel')}
                >
                  <CloseIcon size={12} />
                </button>
              </div>
              <input
                type="text"
                className="loop-input-sm"
                data-testid="kanban-new-column-input"
                autoFocus
                value={newColumnTitle}
                onChange={(e) => setNewColumnTitle(e.target.value)}
                placeholder={t('kanban.newColumnPlaceholder')}
              />
              <div className="kanban-new-column-actions">
                <button
                  type="submit"
                  className="btn-primary-sm"
                  data-testid="kanban-new-column-submit"
                  disabled={busy || !newColumnTitle.trim()}
                >
                  {t('kanban.createColumnBtn')}
                </button>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={() => {
                    setAddingColumn(false);
                    setNewColumnTitle('');
                  }}
                >
                  {t('kanban.cancel')}
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              className="kanban-add-column-btn"
              onClick={() => setAddingColumn(true)}
            >
              <PlusIcon size={14} />
              <span>{t('kanban.addColumn')}</span>
            </button>
          )}
        </div>
      </div>

      <div className="kanban-shortcuts-bar">{t('kanban.shortcutsHint')}</div>

      {columnToDelete &&
        (() => {
          const cardsInColCount = cards.filter((c) => c.column_id === columnToDelete.id).length;
          const modalNode = (
            <div
              className="lightbox-backdrop"
              role="dialog"
              aria-modal="true"
              aria-label={t('kanban.deleteColumnConfirmTitle')}
              data-testid="kanban-delete-column-modal"
              onClick={() => setColumnToDelete(null)}
            >
              <div
                className="settings-modal kanban-confirm-modal"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="lightbox-header">
                  <div className="lightbox-title-group">
                    <span className="lightbox-title">
                      {t('kanban.deleteColumnConfirmTitle')}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={() => setColumnToDelete(null)}
                    aria-label={t('kanban.cancel')}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
                <div className="settings-body">
                  <p className="kanban-confirm-body">
                    {cardsInColCount > 0
                      ? t('kanban.deleteColumnConfirmWithCards', {
                          title: columnToDelete.title,
                          count: cardsInColCount,
                        })
                      : t('kanban.deleteColumnConfirmEmpty', {
                          title: columnToDelete.title,
                        })}
                  </p>
                  <div className="kanban-confirm-actions">
                    <button
                      type="button"
                      className="btn-ghost-sm"
                      disabled={busy}
                      onClick={() => setColumnToDelete(null)}
                    >
                      {t('kanban.cancel')}
                    </button>
                    <button
                      type="button"
                      className="btn-danger-sm"
                      data-testid="confirm-delete-column-btn"
                      disabled={busy}
                      onClick={() => void handleConfirmDeleteColumn()}
                    >
                      {t('kanban.deleteColumnConfirmBtn')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
          return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
        })()}
    </div>
  );
};
