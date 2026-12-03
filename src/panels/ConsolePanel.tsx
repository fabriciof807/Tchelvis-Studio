import React, { useMemo, useState } from 'react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import type { ConsoleLogLevel } from '../types/ipc';
import { TrashIcon } from '../components/Icons';

type FilterLevel = 'all' | ConsoleLogLevel;

function formatTime(iso: string, locale: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

export const ConsolePanel: React.FC = () => {
  const { locale, t } = useI18n();
  const logs = useWorkspaceStore((s) => s.consoleLogs);
  const clearConsoleLogs = useWorkspaceStore((s) => s.clearConsoleLogs);

  const [level, setLevel] = useState<FilterLevel>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((entry) => {
      if (level !== 'all' && entry.level !== level) return false;
      if (!q) return true;
      const hay = `${entry.source} ${entry.message} ${entry.detail ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [logs, level, query]);

  return (
    <div className="console-panel">
      <div className="console-toolbar">
        <div className="explorer-mode-tabs" role="group" aria-label={t('console.filterLevelAria')}>
          {(
            [
              ['all', t('console.all')],
              ['info', t('console.info')],
              ['success', t('console.ok')],
              ['warn', t('console.warn')],
              ['error', t('console.error')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`filter-seg-btn ${level === id ? 'active' : ''}`}
              onClick={() => setLevel(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="text"
            className="explorer-search-input"
            style={{ width: 200 }}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('console.filterPlaceholder')}
          />
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={clearConsoleLogs}
            title={t('console.clearTitle')}
          >
            <TrashIcon size={12} />
            <span>{t('console.clear')}</span>
          </button>
        </div>
      </div>

      <div className="console-list" role="log" aria-live="polite">
        {filtered.length === 0 ? (
          <div className="empty-tree-msg">{t('console.empty')}</div>
        ) : (
          filtered.map((entry) => (
            <div key={entry.id} className="console-row">
              <span className="console-time">{formatTime(entry.timestamp, locale)}</span>
              <span className={`console-level-${entry.level}`}>
                {entry.level.toUpperCase()}
              </span>
              <span className="console-source">{entry.source}</span>
              <span className="console-msg">
                {entry.message}
                {entry.detail && <span className="console-detail">{entry.detail}</span>}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
