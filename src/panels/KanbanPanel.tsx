import React, { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { ipc, type KanbanCard, type KanbanPriority } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { ArrowLeftIcon, ArrowRightIcon, PlusIcon, RefreshIcon } from '../components/Icons';

const PRIORITIES: KanbanPriority[] = ['low', 'medium', 'high', 'urgent'];

export const KanbanPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);

  const [searchQuery, setSearchQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [quickAddByCol, setQuickAddByCol] = useState<Record<string, string>>({});
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropTargetColId, setDropTargetColId] = useState<string | null>(null);
  const [editingCardId, setEditingCardId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState<string>('medium');
  const [editLabels, setEditLabels] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const handleQuickAdd = async (columnId: string) => {
    const raw = (quickAddByCol[columnId] ?? '').trim();
    if (!raw || busy) return;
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
      setQuickAddByCol((prev) => ({ ...prev, [columnId]: '' }));
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMoveCard = async (cardId: string, targetColumnId: string) => {
    setError(null);
    try {
      await ipc.kanbanMoveCard(cardId, targetColumnId);
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const startEditing = (card: KanbanCard) => {
    setEditingCardId(card.id);
    setEditTitle(card.title);
    setEditDescription(card.description);
    setEditPriority(card.priority || 'medium');
    setEditLabels(card.labels.join(', '));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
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
  };

  const handleDeleteCard = async (cardId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await ipc.kanbanDeleteCard(cardId);
      if (editingCardId === cardId) setEditingCardId(null);
      await refreshKanbanBoard();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendToLoop = (card: KanbanCard) => {
    const spec = card.description.trim()
      ? `# ${card.title}\n\n${card.description}`
      : card.title;
    requestOpenPanel('loops', 'Loops', {
      draftTitle: card.title,
      draftSpec: spec,
    });
  };

  return (
    <div className="panel-shell kanban-panel">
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
          const colCards = filteredCards.filter((c) => c.column_id === col.id);
          const isDropTarget = dropTargetColId === col.id;
          return (
            <div
              key={col.id}
              className={`kanban-column ${isDropTarget ? 'drop-target' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                if (dropTargetColId !== col.id) setDropTargetColId(col.id);
              }}
              onDragLeave={() => {
                if (dropTargetColId === col.id) setDropTargetColId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDropTargetColId(null);
                const droppedId = e.dataTransfer.getData('text/plain') || dragCardId;
                setDragCardId(null);
                if (droppedId) {
                  void handleMoveCard(droppedId, col.id);
                }
              }}
            >
              <div className="kanban-column-header">
                <span className="kanban-column-title">{col.title}</span>
                <span className="kanban-count-badge">{colCards.length}</span>
              </div>

              <div className="kanban-quick-add">
                <input
                  type="text"
                  className="loop-input-sm"
                  value={quickAddByCol[col.id] ?? ''}
                  onChange={(e) =>
                    setQuickAddByCol((prev) => ({ ...prev, [col.id]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleQuickAdd(col.id);
                    }
                  }}
                  placeholder={t('kanban.quickAddPlaceholder')}
                />
                <button
                  type="button"
                  className="btn-icon-xs"
                  onClick={() => void handleQuickAdd(col.id)}
                  title={t('kanban.addCard')}
                  aria-label={t('kanban.addCard')}
                >
                  <PlusIcon size={13} />
                </button>
              </div>

              <div className="kanban-cards-list">
                {colCards.map((card) => {
                  const isEditing = editingCardId === card.id;
                  const prevCol = colIndex > 0 ? columns[colIndex - 1] : null;
                  const nextCol = colIndex < columns.length - 1 ? columns[colIndex + 1] : null;

                  if (isEditing) {
                    return (
                      <form
                        key={card.id}
                        className="kanban-card kanban-card-editing"
                        onSubmit={(e) => void handleSaveEdit(e)}
                      >
                        <input
                          type="text"
                          className="loop-input-sm"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          placeholder={t('kanban.cardTitle')}
                          required
                        />
                        <textarea
                          className="loop-textarea"
                          rows={3}
                          value={editDescription}
                          onChange={(e) => setEditDescription(e.target.value)}
                          placeholder={t('kanban.cardDescription')}
                        />
                        <div className="kanban-edit-row">
                          <select
                            className="select-sm"
                            value={editPriority}
                            onChange={(e) => setEditPriority(e.target.value)}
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
                            onChange={(e) => setEditLabels(e.target.value)}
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
                            onClick={() => handleSendToLoop(card)}
                          >
                            {t('kanban.sendToLoop')}
                          </button>
                          <button
                            type="button"
                            className="btn-danger-sm"
                            disabled={busy}
                            onClick={() => void handleDeleteCard(card.id)}
                          >
                            {t('kanban.delete')}
                          </button>
                          <button
                            type="button"
                            className="btn-ghost-sm"
                            onClick={() => setEditingCardId(null)}
                          >
                            {t('kanban.cancel')}
                          </button>
                        </div>
                      </form>
                    );
                  }

                  return (
                    <div
                      key={card.id}
                      className="kanban-card"
                      draggable
                      onDragStart={(e) => {
                        setDragCardId(card.id);
                        e.dataTransfer.setData('text/plain', card.id);
                      }}
                      onDragEnd={() => {
                        setDragCardId(null);
                        setDropTargetColId(null);
                      }}
                      onClick={() => startEditing(card)}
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
                            disabled={!prevCol}
                            onClick={() => prevCol && void handleMoveCard(card.id, prevCol.id)}
                            title={t('kanban.moveLeft')}
                            aria-label={t('kanban.moveLeft')}
                          >
                            <ArrowLeftIcon size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn-icon-xs"
                            disabled={!nextCol}
                            onClick={() => nextCol && void handleMoveCard(card.id, nextCol.id)}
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
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
