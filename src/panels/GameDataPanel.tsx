import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { ipc, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { CodeIcon, CopyIcon, GamepadIcon, PlusIcon, SlidersIcon, TrashIcon } from '../components/Icons';

export interface GameDataPanelParams {
  relPath?: string;
}

interface EntityRecord {
  id: string;
  name: string;
  role: string;
  hp: number;
  attack: number;
  speed: number;
  heatCost: number;
  rarity: string;
  tags: string[];
  [key: string]: unknown;
}

function collectJsonFiles(nodes: FileTreeNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.is_dir) {
      out.push(...collectJsonFiles(node.children ?? []));
    } else if (node.rel_path.toLowerCase().endsWith('.json')) {
      out.push(node.rel_path);
    }
  }
  return out;
}

function sliderBoundsForKey(key: string, currentVal: number): { min: number; max: number; step: number } {
  const lower = key.toLowerCase();
  if (lower.includes('multiplier') || lower.includes('ratio') || lower.includes('scale')) {
    return { min: 0.5, max: 3, step: 0.05 };
  }
  if (lower.includes('cooldown') || lower.includes('duration') || lower.includes('sec')) {
    return { min: 0.1, max: 30, step: 0.1 };
  }
  const maxBase = Math.max(100, Math.ceil(Math.abs(currentVal) * 2.5));
  return { min: 0, max: maxBase, step: currentVal % 1 === 0 ? 1 : 0.1 };
}

export const GameDataPanel: React.FC<IDockviewPanelProps<GameDataPanelParams>> = ({ params }) => {
  const { t } = useI18n();
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const dataVersion = useWorkspaceStore((s) => s.dataVersion);
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const markDirty = useWorkspaceStore((s) => s.markDirty);

  const jsonFiles = useMemo(() => {
    const found = collectJsonFiles(fileTree).filter((p) => !p.startsWith('.'));
    if (found.length === 0) return ['data/entities.json', 'data/heat-config.json'];
    return found;
  }, [fileTree]);

  const [activePath, setActivePath] = useState<string>(
    params?.relPath && params.relPath.endsWith('.json')
      ? params.relPath
      : jsonFiles[0] ?? 'data/entities.json'
  );
  const [viewMode, setViewMode] = useState<'visual' | 'raw'>('visual');
  const [rawText, setRawText] = useState('');
  const [parsedData, setParsedData] = useState<unknown>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Table filter & keyboard selection
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (params?.relPath && params.relPath !== activePath) {
      setActivePath(params.relPath);
    }
  }, [params?.relPath, activePath]);

  const loadFile = useCallback(async (path: string) => {
    setLoading(true);
    setParseError(null);
    try {
      const res = await ipc.readMarkdownFile(path);
      const content = res.content;
      setRawText(content);
      const parsed = JSON.parse(content) as unknown;
      setParsedData(parsed);
      setDirty(false);
      markDirty(path, false);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [markDirty]);

  useEffect(() => {
    void loadFile(activePath);
  }, [activePath, dataVersion, loadFile]);

  const commitParsed = useCallback(
    (next: unknown) => {
      setParsedData(next);
      setRawText(JSON.stringify(next, null, 2));
      setParseError(null);
      setDirty(true);
      markDirty(activePath, true);
    },
    [activePath, markDirty]
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      let textToSave = rawText;
      if (viewMode === 'raw') {
        const parsed = JSON.parse(rawText) as unknown;
        setParsedData(parsed);
        textToSave = JSON.stringify(parsed, null, 2);
        setRawText(textToSave);
      } else {
        textToSave = JSON.stringify(parsedData, null, 2);
        setRawText(textToSave);
      }
      await ipc.writeMarkdownFile(activePath, textToSave);
      setDirty(false);
      setParseError(null);
      markDirty(activePath, false);
      bumpDataVersion();
      appendConsoleLog('success', 'data', t('gamedata.logSaved', { path: activePath }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      appendConsoleLog('error', 'data', t('gamedata.logSaveError', { path: activePath }), msg);
    } finally {
      setSaving(false);
    }
  }, [activePath, rawText, parsedData, viewMode, markDirty, bumpDataVersion, appendConsoleLog, t]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirty) {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dirty, handleSave]);

  const isEntityArray = useMemo(
    () =>
      Array.isArray(parsedData) &&
      (parsedData.length === 0 ||
        (typeof parsedData[0] === 'object' && parsedData[0] !== null && 'hp' in parsedData[0])),
    [parsedData]
  );

  const entities = useMemo<EntityRecord[]>(() => {
    if (!isEntityArray || !Array.isArray(parsedData)) return [];
    return parsedData as EntityRecord[];
  }, [isEntityArray, parsedData]);

  const filteredEntities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entities
      .map((item, originalIndex) => ({ item, originalIndex }))
      .filter(({ item }) => {
        if (roleFilter !== 'all' && item.role !== roleFilter) return false;
        if (!q) return true;
        const hay = `${item.name} ${item.id} ${item.role} ${item.rarity} ${(item.tags ?? []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });
  }, [entities, search, roleFilter]);

  const handleEntityField = (
    originalIndex: number,
    field: keyof EntityRecord,
    value: string | number
  ) => {
    const next = entities.map((ent, idx) =>
      idx === originalIndex ? { ...ent, [field]: value } : ent
    );
    commitParsed(next);
  };

  const handleAddEntity = () => {
    const count = entities.length + 1;
    const newItem: EntityRecord = {
      id: `entity_${count}`,
      name: t('gamedata.newEntityDefault', { n: count }),
      role: 'enemy',
      hp: 100,
      attack: 16,
      speed: 3.5,
      heatCost: 12,
      rarity: 'common',
      tags: ['arena'],
    };
    commitParsed([...entities, newItem]);
    setSelectedIdx(filteredEntities.length);
  };

  const handleDuplicateEntity = (originalIndex: number) => {
    const source = entities[originalIndex];
    if (!source) return;
    const copy: EntityRecord = {
      ...source,
      id: `${source.id}_copy`,
      name: `${source.name} ${t('gamedata.copySuffix')}`,
    };
    const next = [...entities];
    next.splice(originalIndex + 1, 0, copy);
    commitParsed(next);
  };

  const handleDeleteEntity = (originalIndex: number) => {
    const next = entities.filter((_, idx) => idx !== originalIndex);
    commitParsed(next);
  };

  const handleConfigChange = (key: string, value: number | string | boolean) => {
    if (!parsedData || typeof parsedData !== 'object' || Array.isArray(parsedData)) return;
    commitParsed({ ...(parsedData as Record<string, unknown>), [key]: value });
  };

  const isPlainConfigObject =
    !Array.isArray(parsedData) && parsedData !== null && typeof parsedData === 'object';

  const roles = ['all', 'player', 'enemy', 'boss', 'relic'];

  return (
    <div className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <SlidersIcon size={14} />
          <div className="explorer-mode-tabs" role="tablist" aria-label={t('gamedata.jsonFilesAria')}>
            {jsonFiles.map((file) => {
              const short = file.split('/').pop() ?? file;
              return (
                <button
                  key={file}
                  type="button"
                  role="tab"
                  aria-selected={activePath === file}
                  className={`filter-seg-btn ${activePath === file ? 'active' : ''}`}
                  onClick={() => setActivePath(file)}
                >
                  {short}
                </button>
              );
            })}
          </div>
          {dirty && <span className="dirty-dot" title={t('gamedata.unsaved')} />}
        </div>

        <div className="panel-toolbar-right">
          <div className="explorer-mode-tabs" role="group" aria-label={t('gamedata.editModeAria')}>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'visual' ? 'active' : ''}`}
              onClick={() => setViewMode('visual')}
            >
              {t('gamedata.visual')}
            </button>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'raw' ? 'active' : ''}`}
              onClick={() => setViewMode('raw')}
            >
              {t('gamedata.rawJson')}
            </button>
          </div>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => requestOpenPanel('preview', t('playtest.tabTitle'), {})}
            title={t('gamedata.testTooltip')}
          >
            <GamepadIcon size={13} />
            <span>{t('gamedata.testBtn')}</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() =>
              requestOpenPanel('code', activePath.split('/').pop() ?? activePath, {
                relPath: activePath,
              })
            }
            title={t('gamedata.openCodeTooltip')}
          >
            <CodeIcon size={13} />
          </button>
          <button
            type="button"
            className="btn-primary-sm"
            onClick={() => void handleSave()}
            disabled={saving || !dirty}
          >
            {saving ? t('gamedata.saving') : t('gamedata.saveAndApply')}
          </button>
        </div>
      </div>

      {parseError && <div className="banner-error">{parseError}</div>}

      <div className="gamedata-body">
        {loading ? (
          <div className="panel-loading">{t('gamedata.loading')}</div>
        ) : viewMode === 'raw' ? (
          <textarea
            className="loop-textarea"
            style={{
              flex: 1,
              minHeight: 360,
              fontFamily: 'var(--hub-font-mono)',
              fontSize: 12.5,
              lineHeight: 1.55,
            }}
            value={rawText}
            onChange={(e) => {
              const nextVal = e.target.value;
              setRawText(nextVal);
              setDirty(true);
              markDirty(activePath, true);
              try {
                setParsedData(JSON.parse(nextVal));
                setParseError(null);
              } catch (err) {
                setParseError(err instanceof Error ? err.message : t('editor.invalidJson'));
              }
            }}
          />
        ) : isEntityArray ? (
          <>
            <div className="assets-filter-strip">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="explorer-search-input"
                  style={{ width: 220 }}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('gamedata.filterPlaceholder')}
                />
                <div className="explorer-mode-tabs">
                  {roles.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={`filter-seg-btn ${roleFilter === r ? 'active' : ''}`}
                      onClick={() => setRoleFilter(r)}
                    >
                      {r === 'all' ? t('gamedata.all') : r}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="muted-text tabular-num" style={{ fontSize: 12 }}>
                  {t('gamedata.countOf', { shown: filteredEntities.length, total: entities.length })}
                </span>
                <button
                  type="button"
                  className="btn-primary-sm inline-icon-btn"
                  onClick={handleAddEntity}
                >
                  <PlusIcon size={13} />
                  <span>{t('gamedata.newEntity')}</span>
                </button>
              </div>
            </div>

            <div className="gamedata-table-wrap">
              <table className="gamedata-table">
                <thead>
                  <tr>
                    <th>{t('gamedata.colName')}</th>
                    <th>{t('gamedata.colRole')}</th>
                    <th className="num">{t('gamedata.colHp')}</th>
                    <th className="num">{t('gamedata.colAttack')}</th>
                    <th className="num">{t('gamedata.colSpeed')}</th>
                    <th className="num">{t('gamedata.colHeat')}</th>
                    <th>{t('gamedata.colRarity')}</th>
                    <th style={{ width: 76 }} />
                  </tr>
                </thead>
                <tbody>
                  {filteredEntities.map(({ item, originalIndex }, rowIdx) => (
                    <tr
                      key={`${item.id}-${originalIndex}`}
                      className={rowIdx === selectedIdx ? 'selected' : ''}
                      onClick={() => setSelectedIdx(rowIdx)}
                    >
                      <td>
                        <input
                          type="text"
                          className="table-inline-input"
                          value={item.name ?? ''}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'name', e.target.value)
                          }
                        />
                      </td>
                      <td>
                        <select
                          className="table-inline-input"
                          value={item.role ?? 'enemy'}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'role', e.target.value)
                          }
                        >
                          <option value="player">player</option>
                          <option value="enemy">enemy</option>
                          <option value="boss">boss</option>
                          <option value="relic">relic</option>
                        </select>
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          className="table-inline-input num"
                          value={Number(item.hp ?? 0)}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'hp', Number(e.target.value))
                          }
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          className="table-inline-input num"
                          value={Number(item.attack ?? 0)}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'attack', Number(e.target.value))
                          }
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          step="0.1"
                          className="table-inline-input num"
                          value={Number(item.speed ?? 0)}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'speed', Number(e.target.value))
                          }
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          className="table-inline-input num"
                          value={Number(item.heatCost ?? 0)}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'heatCost', Number(e.target.value))
                          }
                        />
                      </td>
                      <td>
                        <select
                          className="table-inline-input"
                          value={item.rarity ?? 'common'}
                          onChange={(e) =>
                            handleEntityField(originalIndex, 'rarity', e.target.value)
                          }
                        >
                          <option value="core">core</option>
                          <option value="common">common</option>
                          <option value="rare">rare</option>
                          <option value="legendary">legendary</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
                          <button
                            type="button"
                            className="btn-icon-xs"
                            title={t('gamedata.duplicateTooltip')}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDuplicateEntity(originalIndex);
                            }}
                          >
                            <CopyIcon size={12} />
                          </button>
                          <button
                            type="button"
                            className="btn-icon-xs"
                            title={t('gamedata.deleteTooltip')}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteEntity(originalIndex);
                            }}
                          >
                            <TrashIcon size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : isPlainConfigObject ? (
          <>
            <div className="assets-filter-strip">
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--hub-text-bright)' }}>
                  {t('gamedata.paramsTitle', { path: activePath })}
                </div>
                <div className="muted-text" style={{ fontSize: 12 }}>
                  {t('gamedata.paramsHint')}
                </div>
              </div>
            </div>

            <div className="config-tuning-grid">
              {Object.entries(parsedData as Record<string, unknown>).map(([key, val]) => {
                if (typeof val === 'number') {
                  const bounds = sliderBoundsForKey(key, val);
                  return (
                    <div key={key} className="config-tuning-row">
                      <div className="config-tuning-head">
                        <span className="config-tuning-key">{key}</span>
                        <input
                          type="number"
                          step={bounds.step}
                          className="table-inline-input num"
                          value={val}
                          onChange={(e) => handleConfigChange(key, Number(e.target.value))}
                        />
                      </div>
                      <input
                        type="range"
                        className="config-slider"
                        min={bounds.min}
                        max={bounds.max}
                        step={bounds.step}
                        value={val}
                        onChange={(e) => handleConfigChange(key, Number(e.target.value))}
                      />
                    </div>
                  );
                }

                if (typeof val === 'boolean') {
                  return (
                    <div key={key} className="config-tuning-row">
                      <div className="config-tuning-head">
                        <span className="config-tuning-key">{key}</span>
                        <input
                          type="checkbox"
                          checked={val}
                          onChange={(e) => handleConfigChange(key, e.target.checked)}
                        />
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={key} className="config-tuning-row">
                    <div className="config-tuning-head">
                      <span className="config-tuning-key">{key}</span>
                    </div>
                    <input
                      type="text"
                      className="explorer-search-input"
                      value={typeof val === 'string' ? val : JSON.stringify(val)}
                      onChange={(e) => handleConfigChange(key, e.target.value)}
                    />
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div className="empty-tree-msg">{t('gamedata.customJsonHint')}</div>
        )}
      </div>
    </div>
  );
};
