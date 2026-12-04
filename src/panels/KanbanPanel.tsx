import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IDockviewPanelProps } from 'dockview-react';
import { ipc, type KanbanCard, type KanbanColumn, type KanbanPriority } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
} from '../components/Icons';

const PRIORITIES: KanbanPriority[] = ['low', 'medium', 'high', 'urgent'];
const EMPTY_CARDS: KanbanCard[] = [];

type TranslateFn = ReturnType<typeof useI18n>['t'];

interface KanbanCardItemProps {
  card: KanbanCard;
  prevColId: string | null;
  nextColId: string | null;
  isKeyboardSelected: boolean;
  isEditing: boolean;
  editTitle: string;
  editDescription: string;
  editPriority: string;
  editLabels: string;
  busy: boolean;
  t: TranslateFn;
  onEditTitleChange: (val: string) => void;
  onEditDescriptionChange: (val: string) => void;
  onEditPriorityChange: (val: string) => void;
  onEditLabelsChange: (val: string) => void;
  onStartEdit: (card: KanbanCard) => void;
  onSaveEdit: (e: React.FormEvent) => void;
  onCancelEdit: () => void;
  onDeleteCard: (cardId: string) => void;
  onSendToLoop: (card: KanbanCard) => void;
  onMoveCard: (cardId: string, targetColId: string) => void;
  onDragStartCard: (cardId: string) => void;
  onDragEndCard: () => void;
}

const KanbanCardItem: React.FC<KanbanCardItemProps> = memo(({
  card,
  prevColId,
  nextColId,
  isKeyboardSelected,
  isEditing,
  editTitle,
  editDescription,
  editPriority,
  editLabels,
  busy,
  t,
  onEditTitleChange,
  onEditDescriptionChange,
  onEditPriorityChange,
  onEditLabelsChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteCard,
  onSendToLoop,
  onMoveCard,
  onDragStartCard,
  onDragEndCard,
}) => {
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
        <textarea
          className="loop-textarea"
          rows={3}
          value={editDescription}
          onChange={(e) => onEditDescriptionChange(e.target.value)}
          placeholder={t('kanban.cardDescription')}
        />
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
            onClick={() => onSendToLoop(card)}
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
      {card.labels.length > 0 && (
        <div className="kanban-card-labels">
          {card.labels.map((label) => (
            <span key={label} className="kanban-label-chip">
              {label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
});

KanbanCardItem.displayName = 'KanbanCardItem';

interface KanbanColumnViewProps {
  col: KanbanColumn;
  colCards: KanbanCard[];
  prevColId: string | null;
  nextColId: string | null;
  isDropTarget: boolean;
  selectedCardId: string | null;
  editingCardId: string | null;
  editTitle: string;
  editDescription: string;
  editPriority: string;
  editLabels: string;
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
  onStartEdit: (card: KanbanCard) => void;
  onSaveEdit: (e: React.FormEvent) => void;
  onCancelEdit: () => void;
  onDeleteCard: (cardId: string) => void;
  onSendToLoop: (card: KanbanCard) => void;
  onMoveCard: (cardId: string, targetColId: string) => void;
  onDragStartCard: (cardId: string) => void;
  onDragEndCard: () => void;
}

const KanbanColumnView: React.FC<KanbanColumnViewProps> = memo(({
  col,
  colCards,
  prevColId,
  nextColId,
  isDropTarget,
  selectedCardId,
  editingCardId,
  editTitle,
  editDescription,
  editPriority,
  editLabels,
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
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteCard,
  onSendToLoop,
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
        {colCards.map((card) => {
          const isEditing = editingCardId === card.id;
          return (
            <KanbanCardItem
              key={card.id}
              card={card}
              prevColId={prevColId}
              nextColId={nextColId}
              isKeyboardSelected={selectedCardId === card.id}
              isEditing={isEditing}
              editTitle={isEditing ? editTitle : ''}
              editDescription={isEditing ? editDescription : ''}
              editPriority={isEditing ? editPriority : 'medium'}
              editLabels={isEditing ? editLabels : ''}
              busy={busy}
              t={t}
              onEditTitleChange={onEditTitleChange}
              onEditDescriptionChange={onEditDescriptionChange}
              onEditPriorityChange={onEditPriorityChange}
              onEditLabelsChange={onEditLabelsChange}
              onStartEdit={onStartEdit}
              onSaveEdit={onSaveEdit}
              onCancelEdit={onCancelEdit}
              onDeleteCard={onDeleteCard}
              onSendToLoop={onSendToLoop}
              onMoveCard={onMoveCard}
              onDragStartCard={onDragStartCard}
              onDragEndCard={onDragEndCard}
            />
          );
        })}
      </div>
    </div>
  );
});

KanbanColumnView.displayName = 'KanbanColumnView';

export const KanbanPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);

  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const dragCardIdRef = useRef<string | null>(null);
  const [dropTargetColId, setDropTargetColId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<string>('medium');
  const [editLabels, setEditLabels] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnTitle, setNewColumnTitle] = useState('');
  const [columnToDelete, setColumnToDelete] = useState<KanbanColumn | null>(null);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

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
      return inTitle || inDesc || inLabels;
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

  const handleQuickAdd = useCallback(async (columnId: string, raw: string): Promise<boolean> => {
    if (!raw || busy) return false;
    setBusy(true);
    setError(null);
    try {
      await ipc.kanbanCreateCard({
        title: raw,
        description: '',
        column_id: columnId,
        priority: 'medium',
        labels: [],
        linked_files: [],
      });
      await refreshKanbanBoard();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, refreshKanbanBoard]);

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
      await ipc.kanbanUpdateCard({
        id: editingCardId,
        title: editTitle.trim(),
        description: editDescription,
        priority: editPriority,
        labels,
      });
      setEditingCardId(null);
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [editingCardId, editTitle, editDescription, editPriority, editLabels, busy, refreshKanbanBoard]);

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
    const spec = card.description.trim()
      ? `# ${card.title}\n\n${card.description}`
      : card.title;
    requestOpenPanel('loops', 'Loops', {
      draftTitle: card.title,
      draftSpec: spec,
    });
  }, [requestOpenPanel]);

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
              prevColId={prevColId}
              nextColId={nextColId}
              isDropTarget={dropTargetColId === col.id}
              selectedCardId={selectedCardId}
              editingCardId={hasEditingCard ? editingCardId : null}
              editTitle={hasEditingCard ? editTitle : ''}
              editDescription={hasEditingCard ? editDescription : ''}
              editPriority={hasEditingCard ? editPriority : 'medium'}
              editLabels={hasEditingCard ? editLabels : ''}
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
              onStartEdit={startEditing}
              onSaveEdit={handleSaveEdit}
              onCancelEdit={handleCancelEdit}
              onDeleteCard={handleDeleteCard}
              onSendToLoop={handleSendToLoop}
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
