import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { ipc, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  EyeIcon,
  GamepadIcon,
  LayersIcon,
  PlusIcon,
  SlidersIcon,
  TrashIcon,
  UndoIcon,
} from '../components/Icons';
import { CodeEditorSurface } from './CodeEditorPanel';
import { ThemedSelect } from '../components/ThemedSelect';
import { GameDataBranchBar, type BalanceDiffSummary } from '../components/GameDataBranchBar';
import { GameDataEntityInspector } from '../components/GameDataEntityInspector';
import { useExternalFileSync } from '../hooks/useExternalFileSync';
import {
  createNewEntryFromSchema,
  deleteKeyAtPath,
  inferCollectionColumns,
  isObjectArray,
  isPlainObject,
  isStringArray,
  setValueAtPath,
  slugifyJsonFilePath,
  summarizeComplexValue,
  type FieldValueType,
  type InferredColumn,
  type JsonObject,
  type JsonValue,
} from '../utils/gameDataHelpers';
import {
  computeCollectionDiff,
  computeObjectDiff,
  formatNumericDelta,
  formatNumericValue,
  sliderBoundsForKey,
  type ObjectDiffResult,
} from '../utils/balanceDiff';

export interface GameDataPanelParams {
  relPath?: string;
  path?: string;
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

function parseInitialFieldValue(type: FieldValueType, raw: string): JsonValue {
  const trimmed = raw.trim();
  if (type === 'number') {
    const n = Number(trimmed.replace(',', '.'));
    return Number.isNaN(n) ? 0 : n;
  }
  if (type === 'boolean') {
    return trimmed === 'true' || trimmed === '1' || trimmed.toLowerCase() === 'sim';
  }
  if (type === 'string_array') {
    if (!trimmed) return [];
    return trimmed
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (type === 'array') return [];
  if (type === 'object') return {};
  return trimmed;
}

interface AddFieldInlineFormProps {
  onAdd: (fieldName: string, fieldType: FieldValueType, initialValue: JsonValue) => void;
  onCancel: () => void;
  placeholder: string;
  submitLabel: string;
  cancelLabel: string;
}

const AddFieldInlineForm: React.FC<AddFieldInlineFormProps> = ({
  onAdd,
  onCancel,
  placeholder,
  submitLabel,
  cancelLabel,
}) => {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [type, setType] = useState<FieldValueType>('number');
  const [rawDefault, setRawDefault] = useState('0');

  const handleTypeChange = (nextType: FieldValueType) => {
    setType(nextType);
    if (nextType === 'number') setRawDefault('0');
    else if (nextType === 'boolean') setRawDefault('false');
    else if (nextType === 'string') setRawDefault('');
    else if (nextType === 'string_array') setRawDefault('');
    else setRawDefault('');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = name.trim();
    if (!cleanKey) return;
    onAdd(cleanKey, type, parseInitialFieldValue(type, rawDefault));
    setName('');
  };

  return (
    <form className="gamedata-inline-form" onSubmit={handleSubmit} data-testid="gamedata-add-field-form">
      <input
        type="text"
        className="loop-input-sm"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={placeholder}
        autoFocus
        required
      />
      <ThemedSelect
        className="themed-select-sm"
        value={type}
        onChange={(v) => handleTypeChange(v as FieldValueType)}
        ariaLabel={t('gamedata.fieldTypeAria')}
        options={[
          { value: 'number', label: t('gamedata.typeNumber') },
          { value: 'string', label: t('gamedata.typeString') },
          { value: 'boolean', label: t('gamedata.typeBoolean') },
          { value: 'string_array', label: t('gamedata.typeTags') },
          { value: 'object', label: t('gamedata.typeObject') },
          { value: 'array', label: t('gamedata.typeArray') },
        ]}
      />
      {type === 'number' && (
        <input
          type="number"
          step="any"
          className="loop-input-sm tabular-num"
          style={{ width: 88 }}
          value={rawDefault}
          onChange={(e) => setRawDefault(e.target.value)}
        />
      )}
      {type === 'string' && (
        <input
          type="text"
          className="loop-input-sm"
          style={{ width: 120 }}
          value={rawDefault}
          onChange={(e) => setRawDefault(e.target.value)}
          placeholder={t('gamedata.defaultValuePlaceholder')}
        />
      )}
      {type === 'boolean' && (
        <ThemedSelect
          className="themed-select-sm"
          value={rawDefault}
          onChange={(v) => setRawDefault(v)}
          ariaLabel={t('gamedata.typeBoolean')}
          options={[
            { value: 'false', label: 'false' },
            { value: 'true', label: 'true' },
          ]}
        />
      )}
      {type === 'string_array' && (
        <input
          type="text"
          className="loop-input-sm"
          style={{ width: 130 }}
          value={rawDefault}
          onChange={(e) => setRawDefault(e.target.value)}
          placeholder="a, b, c"
        />
      )}
      <button type="submit" className="btn-primary-sm" disabled={!name.trim()}>
        {submitLabel}
      </button>
      <button type="button" className="btn-ghost-sm" onClick={onCancel}>
        {cancelLabel}
      </button>
    </form>
  );
};

interface NestedJsonEditorProps {
  value: JsonValue;
  path: Array<string | number>;
  depth?: number;
  onChangePath: (path: Array<string | number>, nextVal: JsonValue) => void;
  onDeletePath: (path: Array<string | number>) => void;
  objectDiff?: ObjectDiffResult | null;
  baseBranchName?: string;
  t: ReturnType<typeof useI18n>['t'];
}

const NestedJsonEditor: React.FC<NestedJsonEditorProps> = ({
  value,
  path,
  depth = 0,
  onChangePath,
  onDeletePath,
  objectDiff = null,
  baseBranchName = 'main',
  t,
}) => {
  const [collapsedKeys, setCollapsedKeys] = useState<Record<string, boolean>>({});
  const [addingField, setAddingField] = useState(false);
  const [newListItem, setNewListItem] = useState('');

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    return (
      <div className={`gamedata-nested-obj depth-${Math.min(depth, 3)}`}>
        {entries.length === 0 && !addingField && (
          <div className="gamedata-nested-empty muted-text">{t('gamedata.emptyObject')}</div>
        )}
        <div className={depth === 0 ? 'config-tuning-grid' : 'gamedata-nested-grid'}>
          {entries.map(([key, val]) => {
            const childPath = [...path, key];
            const fDiff = depth === 0 ? objectDiff?.fields[key] : undefined;
            const isModified = Boolean(fDiff?.changed);
            if (typeof val === 'number') {
              const baseNum = typeof fDiff?.baseValue === 'number' ? fDiff.baseValue : undefined;
              const bounds = sliderBoundsForKey(key, val, baseNum);
              const delta = fDiff?.numericDelta ?? null;
              return (
                <div key={key} className={`config-tuning-row ${isModified ? 'is-modified' : ''}`}>
                  <div className="config-tuning-head">
                    <div className="config-tuning-key-group">
                      <span className="config-tuning-key">{key}</span>
                      {isModified && delta !== null && delta !== 0 && (
                        <span
                          className={`gamedata-delta-tag tabular-num ${delta > 0 ? 'pos' : 'neg'}`}
                          title={`${baseBranchName}: ${formatNumericValue(baseNum ?? 0)} → ${formatNumericValue(val)}`}
                        >
                          {formatNumericDelta(delta)}
                        </span>
                      )}
                    </div>
                    <div className="gamedata-field-controls">
                      {isModified && fDiff?.baseValue !== undefined && (
                        <button
                          type="button"
                          className="btn-icon-xs"
                          title={t('gamedata.revertFieldTooltip', { base: baseBranchName })}
                          onClick={() => onChangePath(childPath, fDiff.baseValue as JsonValue)}
                        >
                          <UndoIcon size={11} />
                        </button>
                      )}
                      <input
                        type="number"
                        step={bounds.step}
                        className="table-inline-input num tabular-num"
                        value={val}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          onChangePath(childPath, Number.isNaN(n) ? 0 : n);
                        }}
                      />
                      <button
                        type="button"
                        className="btn-icon-xs"
                        title={t('gamedata.removeFieldTooltip', { key })}
                        onClick={() => onDeletePath(childPath)}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    className="config-slider"
                    min={bounds.min}
                    max={bounds.max}
                    step={bounds.step}
                    value={Math.min(bounds.max, Math.max(bounds.min, val))}
                    onChange={(e) => onChangePath(childPath, Number(e.target.value))}
                  />
                </div>
              );
            }

            if (typeof val === 'boolean') {
              return (
                <div key={key} className={`config-tuning-row ${isModified ? 'is-modified' : ''}`}>
                  <div className="config-tuning-head">
                    <span className="config-tuning-key">{key}</span>
                    <div className="gamedata-field-controls">
                      <label className="gamedata-bool-toggle">
                        <input
                          type="checkbox"
                          checked={val}
                          onChange={(e) => onChangePath(childPath, e.target.checked)}
                        />
                        <span className="muted-text tabular-num">{val ? 'true' : 'false'}</span>
                      </label>
                      <button
                        type="button"
                        className="btn-icon-xs"
                        title={t('gamedata.removeFieldTooltip', { key })}
                        onClick={() => onDeletePath(childPath)}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            if (typeof val === 'string' || val === null) {
              return (
                <div key={key} className="config-tuning-row">
                  <div className="config-tuning-head">
                    <span className="config-tuning-key">{key}</span>
                    <button
                      type="button"
                      className="btn-icon-xs"
                      title={t('gamedata.removeFieldTooltip', { key })}
                      onClick={() => onDeletePath(childPath)}
                    >
                      <CloseIcon size={11} />
                    </button>
                  </div>
                  <input
                    type="text"
                    className="explorer-search-input"
                    value={val ?? ''}
                    onChange={(e) => onChangePath(childPath, e.target.value)}
                  />
                </div>
              );
            }

            // Nested object or array section
            const isCollapsed = Boolean(collapsedKeys[key]);
            const summary = summarizeComplexValue(val);
            return (
              <div key={key} className="gamedata-nested-section">
                <div className="gamedata-nested-section-head">
                  <button
                    type="button"
                    className="gamedata-section-toggle"
                    onClick={() => toggleCollapse(key)}
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
                    <span className="config-tuning-key">{key}</span>
                    <span className="gamedata-section-meta muted-text">{summary}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    title={t('gamedata.removeFieldTooltip', { key })}
                    onClick={() => onDeletePath(childPath)}
                  >
                    <TrashIcon size={11} />
                  </button>
                </div>
                {!isCollapsed && (
                  <div className="gamedata-nested-section-body">
                    <NestedJsonEditor
                      value={val}
                      path={childPath}
                      depth={depth + 1}
                      onChangePath={onChangePath}
                      onDeletePath={onDeletePath}
                      t={t}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="gamedata-nested-footer">
          {addingField ? (
            <AddFieldInlineForm
              placeholder={t('gamedata.fieldNamePlaceholder')}
              submitLabel={t('gamedata.addFieldConfirm')}
              cancelLabel={t('kanban.cancel')}
              onCancel={() => setAddingField(false)}
              onAdd={(fieldName, _type, initialVal) => {
                onChangePath([...path, fieldName], initialVal);
                setAddingField(false);
              }}
            />
          ) : (
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              onClick={() => setAddingField(true)}
            >
              <PlusIcon size={12} />
              <span>{t('gamedata.addField')}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  if (Array.isArray(value)) {
    const isStrings = isStringArray(value);
    return (
      <div className="gamedata-array-editor">
        {value.length === 0 ? (
          <div className="gamedata-nested-empty muted-text">{t('gamedata.emptyArray')}</div>
        ) : isStrings ? (
          <div className="gamedata-string-array-items">
            {value.map((item, idx) => (
              <span key={`${item}-${idx}`} className="gamedata-tag-item">
                <input
                  type="text"
                  className="gamedata-tag-input"
                  value={String(item)}
                  onChange={(e) => onChangePath([...path, idx], e.target.value)}
                />
                <button
                  type="button"
                  className="btn-icon-xs"
                  onClick={() => onDeletePath([...path, idx])}
                  aria-label={t('gamedata.removeItemTooltip')}
                >
                  <CloseIcon size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : (
          <div className="gamedata-array-rows">
            {value.map((item, idx) => (
              <div key={idx} className="gamedata-array-row">
                <span className="gamedata-array-index tabular-num">#{idx + 1}</span>
                <div className="gamedata-array-row-content">
                  {typeof item === 'number' ? (
                    <input
                      type="number"
                      step="any"
                      className="table-inline-input num tabular-num"
                      value={item}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        onChangePath([...path, idx], Number.isNaN(n) ? 0 : n);
                      }}
                    />
                  ) : typeof item === 'boolean' ? (
                    <input
                      type="checkbox"
                      checked={item}
                      onChange={(e) => onChangePath([...path, idx], e.target.checked)}
                    />
                  ) : typeof item === 'string' || item === null ? (
                    <input
                      type="text"
                      className="table-inline-input"
                      value={item ?? ''}
                      onChange={(e) => onChangePath([...path, idx], e.target.value)}
                    />
                  ) : (
                    <NestedJsonEditor
                      value={item}
                      path={[...path, idx]}
                      depth={depth + 1}
                      onChangePath={onChangePath}
                      onDeletePath={onDeletePath}
                      t={t}
                    />
                  )}
                </div>
                <button
                  type="button"
                  className="btn-icon-xs"
                  onClick={() => onDeletePath([...path, idx])}
                  title={t('gamedata.removeItemTooltip')}
                >
                  <TrashIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="gamedata-array-add-row">
          <input
            type="text"
            className="loop-input-sm"
            style={{ maxWidth: 200 }}
            value={newListItem}
            onChange={(e) => setNewListItem(e.target.value)}
            placeholder={t('gamedata.newItemPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const raw = newListItem.trim();
                let nextItem: JsonValue = raw;
                if (!isStrings && raw) {
                  if (raw === 'true') nextItem = true;
                  else if (raw === 'false') nextItem = false;
                  else if (!Number.isNaN(Number(raw))) nextItem = Number(raw);
                } else if (!raw && value.length > 0 && isPlainObject(value[0])) {
                  const templateObj: JsonObject = {};
                  for (const [k, v] of Object.entries(value[0])) {
                    templateObj[k] =
                      typeof v === 'number' ? 0 : typeof v === 'boolean' ? false : '';
                  }
                  nextItem = templateObj;
                }
                onChangePath(path, [...value, nextItem]);
                setNewListItem('');
              }
            }}
          />
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => {
              const raw = newListItem.trim();
              let nextItem: JsonValue = raw;
              if (!raw && value.length > 0 && isPlainObject(value[0])) {
                const templateObj: JsonObject = {};
                for (const [k, v] of Object.entries(value[0])) {
                  templateObj[k] =
                    typeof v === 'number' ? 0 : typeof v === 'boolean' ? false : '';
                }
                nextItem = templateObj;
              } else if (!isStrings && raw) {
                if (raw === 'true') nextItem = true;
                else if (raw === 'false') nextItem = false;
                else if (!Number.isNaN(Number(raw))) nextItem = Number(raw);
              }
              onChangePath(path, [...value, nextItem]);
              setNewListItem('');
            }}
          >
            <PlusIcon size={12} />
            <span>{t('gamedata.addItem')}</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => onChangePath(path, [...value, {}])}
            title={t('gamedata.addNestedObjectItem')}
          >
            + {'{ }'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <input
      type="text"
      className="explorer-search-input"
      value={String(value ?? '')}
      onChange={(e) => onChangePath(path, e.target.value)}
    />
  );
};

export const GameDataPanel: React.FC<IDockviewPanelProps<GameDataPanelParams>> = ({
  params,
  api,
}) => {
  const { t } = useI18n();
  const panelRootRef = useRef<HTMLDivElement | null>(null);
  const columnsMenuRef = useRef<HTMLDivElement | null>(null);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const dataVersion = useWorkspaceStore((s) => s.dataVersion);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const refreshGitBranches = useWorkspaceStore((s) => s.refreshGitBranches);
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  const refreshFileTree = useWorkspaceStore((s) => s.refreshFileTree);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const markDirty = useWorkspaceStore((s) => s.markDirty);

  const paramPath = params?.relPath || params?.path;

  const jsonFiles = useMemo(() => {
    const found = collectJsonFiles(fileTree).filter((p) => !p.startsWith('.'));
    if (found.length === 0) return ['data/entities.json', 'data/heat-config.json'];
    return found;
  }, [fileTree]);

  const [activePath, setActivePath] = useState<string>(
    paramPath && paramPath.toLowerCase().endsWith('.json')
      ? paramPath
      : jsonFiles[0] ?? 'data/entities.json'
  );
  const [viewMode, setViewMode] = useState<'visual' | 'raw'>('visual');
  const [rawText, setRawText] = useState('');
  const [parsedData, setParsedData] = useState<JsonValue | null>(null);
  const [baseParsedData, setBaseParsedData] = useState<JsonValue | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const savedSha256Ref = useRef<string>('');

  // Dynamic table & inspector state
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [selectedOriginalIndex, setSelectedOriginalIndex] = useState<number>(0);
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(true);
  const [expandedRowIndices, setExpandedRowIndices] = useState<Record<number, boolean>>({});
  const [addingColumn, setAddingColumn] = useState(false);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc' | null>(null);
  const [showIdColumn, setShowIdColumn] = useState(false);
  const [hiddenColumns, setHiddenColumns] = useState<Record<string, boolean>>({});
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);

  // Create new JSON file inline state
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFileKind, setNewFileKind] = useState<'collection' | 'config'>('collection');

  useEffect(() => {
    if (paramPath && paramPath.toLowerCase().endsWith('.json') && paramPath !== activePath) {
      setActivePath(paramPath);
    }
  }, [paramPath, activePath]);

  useEffect(() => {
    if (!columnsMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (columnsMenuRef.current && !columnsMenuRef.current.contains(ev.target as Node)) {
        setColumnsMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [columnsMenuOpen]);

  const displayedJsonFiles = useMemo(() => {
    if (!activePath || jsonFiles.includes(activePath)) return jsonFiles;
    return [activePath, ...jsonFiles];
  }, [jsonFiles, activePath]);

  const baseBranchName = useMemo(() => {
    const locals = (gitBranches?.branches ?? []).filter((b) => !b.is_remote);
    if (locals.some((b) => b.name === 'main')) return 'main';
    if (locals.some((b) => b.name === 'master')) return 'master';
    return 'main';
  }, [gitBranches]);

  const currentBranch = gitBranches?.current_branch ?? null;
  const isComparingBranch = Boolean(
    gitBranches?.is_git_repo && currentBranch && currentBranch !== baseBranchName
  );

  const loadFile = useCallback(
    async (path: string) => {
      setLoading(true);
      setParseError(null);
      try {
        const res = await ipc.readMarkdownFile(path);
        const content = res.content;
        savedSha256Ref.current = res.sha256;
        setRawText(content);
        const parsed = JSON.parse(content) as JsonValue;
        setParsedData(parsed);
        setDirty(false);
        setCategoryFilter('all');
        setExpandedRowIndices({});
        markDirty(path, false);
      } catch (err) {
        setParseError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [markDirty]
  );

  // Load baseline file from main/master whenever on an experimental branch
  useEffect(() => {
    if (!isComparingBranch) {
      setBaseParsedData(null);
      return;
    }
    let cancelled = false;
    void ipc
      .gitReadFileAtRef(baseBranchName, activePath)
      .then((raw) => {
        if (cancelled) return;
        if (!raw) {
          setBaseParsedData(null);
          return;
        }
        try {
          setBaseParsedData(JSON.parse(raw) as JsonValue);
        } catch {
          setBaseParsedData(null);
        }
      })
      .catch(() => {
        if (!cancelled) setBaseParsedData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isComparingBranch, baseBranchName, activePath, currentBranch, dataVersion]);

  const { externalConflict, clearConflict } = useExternalFileSync({
    relPath: activePath,
    enabled: viewMode === 'visual',
    isDirty: dirty,
    savedSha256Ref,
    onReloadFromDisk: () => loadFile(activePath),
  });

  useEffect(() => {
    void loadFile(activePath);
  }, [activePath, dataVersion, loadFile]);

  const commitParsed = useCallback(
    (next: JsonValue) => {
      setParsedData(next);
      setRawText(JSON.stringify(next, null, 2));
      setParseError(null);
      setDirty(true);
      markDirty(activePath, true);
    },
    [activePath, markDirty]
  );

  const handleSave = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    try {
      let textToSave = rawText;
      if (viewMode === 'raw') {
        const parsed = JSON.parse(rawText) as JsonValue;
        setParsedData(parsed);
        textToSave = JSON.stringify(parsed, null, 2);
        setRawText(textToSave);
      } else {
        textToSave = JSON.stringify(parsedData, null, 2);
        setRawText(textToSave);
      }
      const ack = await ipc.writeMarkdownFile(activePath, textToSave);
      savedSha256Ref.current = ack.sha256;
      setDirty(false);
      setParseError(null);
      markDirty(activePath, false);
      clearConflict();
      bumpDataVersion();
      void refreshGitBranches().catch(() => {});
      appendConsoleLog('success', 'data', t('gamedata.logSaved', { path: activePath }));
      pushToast({
        kind: 'success',
        title: t('toast.savedFile', { path: activePath }),
        durationMs: 2200,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setParseError(msg);
      appendConsoleLog('error', 'data', t('gamedata.logSaveError', { path: activePath }), msg);
      return false;
    } finally {
      setSaving(false);
    }
  }, [
    activePath,
    rawText,
    parsedData,
    viewMode,
    markDirty,
    clearConflict,
    bumpDataVersion,
    refreshGitBranches,
    appendConsoleLog,
    pushToast,
    t,
  ]);

  const handleTestInGame = useCallback(async () => {
    if (dirty) {
      const savedOk = await handleSave();
      if (!savedOk) return;
    }
    requestOpenPanel('preview', t('playtest.tabTitle'), {});
  }, [dirty, handleSave, requestOpenPanel, t]);

  const handleSwitchViewMode = useCallback(
    async (nextMode: 'visual' | 'raw') => {
      if (nextMode === viewMode) return;
      if (nextMode === 'raw' && dirty) {
        await handleSave();
      }
      setViewMode(nextMode);
      if (nextMode === 'visual') {
        await loadFile(activePath);
      }
    },
    [viewMode, dirty, handleSave, loadFile, activePath]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && dirty)) return;
      const root = panelRootRef.current;
      const targetNode = e.target instanceof Node ? e.target : null;
      const insidePanel = Boolean(
        root && ((targetNode && root.contains(targetNode)) || root.contains(document.activeElement))
      );
      const isDockActive = Boolean(api?.isActive);
      const insideOtherEditor = Boolean(
        document.activeElement?.closest('.cm-editor, .nvim-editor-shell, .chat-composer')
      );
      if (!insidePanel && (!isDockActive || insideOtherEditor)) return;
      e.preventDefault();
      void handleSave();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dirty, handleSave, api]);

  const handleCreateNewFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetPath = slugifyJsonFilePath(newFileName || 'custom-balance');
    const initialContent: JsonValue =
      newFileKind === 'collection'
        ? [{ id: 'entity_1', name: t('gamedata.newEntityDefault', { n: 1 }), hp: 100, mana: 20, speed: 5 }]
        : { hp: 100, mana: 20, speed: 5 };
    try {
      await ipc.writeMarkdownFile(targetPath, JSON.stringify(initialContent, null, 2));
      await refreshFileTree();
      void refreshGitBranches().catch(() => {});
      bumpDataVersion();
      setCreatingFile(false);
      setNewFileName('');
      setActivePath(targetPath);
      appendConsoleLog('success', 'data', t('gamedata.logSaved', { path: targetPath }));
    } catch (err) {
      setParseError(err instanceof Error ? err.message : String(err));
    }
  };

  const isCollection = useMemo(() => isObjectArray(parsedData), [parsedData]);
  const rows = useMemo<JsonObject[]>(() => {
    if (!isCollection || !Array.isArray(parsedData)) return [];
    return parsedData as JsonObject[];
  }, [isCollection, parsedData]);

  const columns = useMemo<InferredColumn[]>(() => inferCollectionColumns(rows), [rows]);

  const primaryIdentityKey = useMemo(() => {
    const found = columns.find((c) => c.key === 'name' || c.key === 'title');
    return found?.key ?? columns[0]?.key ?? null;
  }, [columns]);

  const hasConsolidatedId = useMemo(
    () =>
      Boolean(
        primaryIdentityKey &&
          primaryIdentityKey !== 'id' &&
          columns.some((c) => c.key === 'id') &&
          !showIdColumn
      ),
    [primaryIdentityKey, columns, showIdColumn]
  );

  const visibleColumns = useMemo(
    () =>
      columns.filter((col) => {
        if (col.key === primaryIdentityKey) return true;
        if (col.key === 'id' && hasConsolidatedId) return false;
        return !hiddenColumns[col.key];
      }),
    [columns, primaryIdentityKey, hasConsolidatedId, hiddenColumns]
  );

  // Clamp selectedOriginalIndex when rows shrink
  useEffect(() => {
    if (rows.length === 0) {
      setSelectedOriginalIndex(0);
    } else if (selectedOriginalIndex >= rows.length) {
      setSelectedOriginalIndex(rows.length - 1);
    }
  }, [rows.length, selectedOriginalIndex]);

  const collectionDiff = useMemo(() => {
    if (!isComparingBranch || !isCollection || !isObjectArray(baseParsedData)) return null;
    return computeCollectionDiff(rows, baseParsedData as JsonObject[]);
  }, [isComparingBranch, isCollection, baseParsedData, rows]);

  const isPlainConfigObject = isPlainObject(parsedData);

  const objectDiff = useMemo(() => {
    if (!isComparingBranch || !isPlainConfigObject || !isPlainObject(parsedData) || !isPlainObject(baseParsedData)) {
      return null;
    }
    return computeObjectDiff(parsedData, baseParsedData);
  }, [isComparingBranch, isPlainConfigObject, parsedData, baseParsedData]);

  const diffSummary = useMemo<BalanceDiffSummary | null>(() => {
    if (collectionDiff) {
      return {
        changedRowsCount: collectionDiff.changedRowsCount,
        addedRowsCount: collectionDiff.addedRowsCount,
        changedCellsCount: collectionDiff.changedCellsCount,
      };
    }
    if (objectDiff) {
      return {
        changedRowsCount: objectDiff.changedFieldsCount > 0 ? 1 : 0,
        addedRowsCount: 0,
        changedCellsCount: objectDiff.changedFieldsCount,
      };
    }
    return null;
  }, [collectionDiff, objectDiff]);

  // Dynamic categorical filter column (prefers role, category, type, rarity if present with 2..8 distinct values)
  const filterDimension = useMemo(() => {
    const preferred = ['role', 'category', 'type', 'rarity'];
    for (const candidateKey of preferred) {
      if (!columns.some((c) => c.key === candidateKey)) continue;
      const values = new Set<string>();
      for (const row of rows) {
        const v = row[candidateKey];
        if (typeof v === 'string' && v.trim()) values.add(v.trim());
      }
      if (values.size >= 2 && values.size <= 8) {
        return { key: candidateKey, values: ['all', ...Array.from(values)] };
      }
    }
    return null;
  }, [columns, rows]);

  const filteredAndSortedRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows
      .map((item, originalIndex) => ({ item, originalIndex }))
      .filter(({ item }) => {
        if (
          filterDimension &&
          categoryFilter !== 'all' &&
          String(item[filterDimension.key] ?? '') !== categoryFilter
        ) {
          return false;
        }
        if (!q) return true;
        return JSON.stringify(item).toLowerCase().includes(q);
      });

    if (!sortKey || !sortDir) return filtered;

    return [...filtered].sort((a, b) => {
      const av = a.item[sortKey];
      const bv = b.item[sortKey];
      if (av === bv) return a.originalIndex - b.originalIndex;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av;
      }
      const as = String(av).toLowerCase();
      const bs = String(bv).toLowerCase();
      return sortDir === 'asc' ? as.localeCompare(bs) : bs.localeCompare(as);
    });
  }, [rows, search, filterDimension, categoryFilter, sortKey, sortDir]);

  const handleToggleSort = (colKey: string) => {
    if (sortKey !== colKey) {
      setSortKey(colKey);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortKey(null);
      setSortDir(null);
    }
  };

  const handleRowCellChange = (originalIndex: number, key: string, value: JsonValue) => {
    const next = rows.map((row, idx) =>
      idx === originalIndex ? { ...row, [key]: value } : row
    );
    commitParsed(next);
  };

  const handleRevertFieldToBase = (
    originalIndex: number,
    key: string,
    baseValue: JsonValue | undefined
  ) => {
    const next = rows.map((row, idx) => {
      if (idx !== originalIndex) return row;
      const copy: JsonObject = { ...row };
      if (baseValue === undefined) {
        delete copy[key];
      } else {
        copy[key] = JSON.parse(JSON.stringify(baseValue)) as JsonValue;
      }
      return copy;
    });
    commitParsed(next);
  };

  const handleRevertEntityToBase = (originalIndex: number, baseRow: JsonObject) => {
    const cloned = JSON.parse(JSON.stringify(baseRow)) as JsonObject;
    const next = rows.map((row, idx) => (idx === originalIndex ? cloned : row));
    commitParsed(next);
  };

  const handleAddCollectionColumn = (fieldName: string, _type: FieldValueType, initialVal: JsonValue) => {
    if (rows.length === 0) {
      commitParsed([
        {
          id: 'entry_1',
          name: t('gamedata.newEntityDefault', { n: 1 }),
          [fieldName]: initialVal,
        },
      ]);
    } else {
      const next = rows.map((row) => ({
        ...row,
        [fieldName]:
          fieldName in row
            ? row[fieldName]
            : Array.isArray(initialVal)
              ? [...initialVal]
              : isPlainObject(initialVal)
                ? { ...initialVal }
                : initialVal,
      }));
      commitParsed(next);
    }
    setAddingColumn(false);
  };

  const handleRemoveCollectionColumn = (colKey: string) => {
    const next = rows.map((row) => {
      const copy: JsonObject = {};
      for (const [k, v] of Object.entries(row)) {
        if (k !== colKey) copy[k] = v;
      }
      return copy;
    });
    commitParsed(next);
  };

  const handleAddEntry = () => {
    const count = rows.length + 1;
    const newItem = createNewEntryFromSchema(
      rows,
      columns,
      t('gamedata.newEntityDefault', { n: count })
    );
    commitParsed([...rows, newItem]);
    setSelectedOriginalIndex(rows.length);
  };

  const handleDuplicateEntry = (originalIndex: number) => {
    const source = rows[originalIndex];
    if (!source) return;
    const copy = JSON.parse(JSON.stringify(source)) as JsonObject;
    if (typeof copy.id === 'string') copy.id = `${copy.id}_copy`;
    if (typeof copy.name === 'string') copy.name = `${copy.name} ${t('gamedata.copySuffix')}`;
    const next = [...rows];
    next.splice(originalIndex + 1, 0, copy);
    commitParsed(next);
    setSelectedOriginalIndex(originalIndex + 1);
  };

  const handleDeleteEntry = (originalIndex: number) => {
    const next = rows.filter((_, idx) => idx !== originalIndex);
    commitParsed(next);
    setSelectedOriginalIndex((prev) => Math.max(0, Math.min(prev, next.length - 1)));
  };

  const handlePathChange = useCallback(
    (path: Array<string | number>, nextVal: JsonValue) => {
      if (parsedData === null) return;
      commitParsed(setValueAtPath(parsedData, path, nextVal));
    },
    [parsedData, commitParsed]
  );

  const handlePathDelete = useCallback(
    (path: Array<string | number>) => {
      if (parsedData === null) return;
      commitParsed(deleteKeyAtPath(parsedData, path));
    },
    [parsedData, commitParsed]
  );

  const toggleRowExpanded = (originalIndex: number) => {
    setExpandedRowIndices((prev) => ({
      ...prev,
      [originalIndex]: !prev[originalIndex],
    }));
  };

  const selectedRow = rows[selectedOriginalIndex] ?? null;
  const selectedRowDiff = collectionDiff?.rowsByIndex[selectedOriginalIndex] ?? null;

  const getColumnWidthClass = (col: InferredColumn): string => {
    if (col.key === primaryIdentityKey) return 'gamedata-col-identity gamedata-sticky-col';
    if (col.key === 'id') return 'gamedata-col-id';
    if (col.kind === 'number') return 'num gamedata-col-num';
    if (col.kind === 'boolean') return 'gamedata-col-bool';
    if (col.kind === 'enum' || col.key === 'category' || col.key === 'role' || col.key === 'type') {
      return 'gamedata-col-category';
    }
    if (col.kind === 'complex') return 'gamedata-col-complex';
    return 'gamedata-col-text';
  };

  const renderCell = (item: JsonObject, originalIndex: number, col: InferredColumn) => {
    const val = item[col.key];
    const rowDiff = collectionDiff?.rowsByIndex[originalIndex];
    const fieldDiff = rowDiff?.fields[col.key];
    const isCellModified = Boolean(fieldDiff?.changed && rowDiff?.status === 'modified');

    if (col.key === primaryIdentityKey) {
      const idVal = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null;
      const isRowAdded = rowDiff?.status === 'added';
      const isRowModified = rowDiff?.status === 'modified';
      return (
        <div className="gamedata-identity-cell">
          <div className="gamedata-identity-main">
            <input
              type="text"
              className="table-inline-input gamedata-identity-input"
              aria-label={col.key}
              value={val === undefined || val === null ? '' : String(val)}
              onChange={(e) => handleRowCellChange(originalIndex, col.key, e.target.value)}
            />
            {isRowAdded && (
              <span className="gamedata-row-status-text added">
                {t('gamedata.rowAddedShort')}
              </span>
            )}
            {isRowModified && (
              <span
                className="gamedata-row-status-text modified tabular-num"
                title={t('gamedata.inspectorChangedFields', {
                  count: rowDiff?.changedFieldCount ?? 0,
                  base: baseBranchName,
                })}
              >
                Δ{rowDiff?.changedFieldCount}
              </span>
            )}
          </div>
          {hasConsolidatedId && idVal && (
            <span className="gamedata-identity-subid" title={`id: ${idVal}`}>
              {idVal}
            </span>
          )}
        </div>
      );
    }

    if (
      col.kind === 'complex' ||
      (val !== undefined &&
        val !== null &&
        (isPlainObject(val) || (Array.isArray(val) && !isStringArray(val))))
    ) {
      const expanded = Boolean(expandedRowIndices[originalIndex]);
      return (
        <button
          type="button"
          className={`gamedata-complex-cell-btn ${expanded ? 'active' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleRowExpanded(originalIndex);
          }}
          title={t('gamedata.expandNestedTooltip')}
        >
          <span className="truncate-text">{summarizeComplexValue(val ?? {})}</span>
        </button>
      );
    }

    if (col.kind === 'boolean' || typeof val === 'boolean') {
      return (
        <label className="gamedata-cell-checkbox" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={Boolean(val)}
            onChange={(e) => handleRowCellChange(originalIndex, col.key, e.target.checked)}
          />
        </label>
      );
    }

    if (col.kind === 'number' || typeof val === 'number') {
      const numVal = typeof val === 'number' ? val : Number(val ?? 0);
      const safeNum = Number.isNaN(numVal) ? 0 : numVal;
      const delta = isCellModified ? fieldDiff?.numericDelta ?? null : null;
      const baseNum = typeof fieldDiff?.baseValue === 'number' ? fieldDiff.baseValue : null;
      return (
        <div
          className="gamedata-num-cell-inner"
          title={
            isCellModified && baseNum !== null
              ? `${baseBranchName}: ${formatNumericValue(baseNum)} → ${formatNumericValue(safeNum)}`
              : undefined
          }
        >
          <input
            type="number"
            step="any"
            aria-label={`${typeof item.name === 'string' ? item.name : originalIndex} ${col.key}`}
            className="table-inline-input num tabular-num gamedata-clean-num-input"
            value={safeNum}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              handleRowCellChange(originalIndex, col.key, Number.isNaN(parsed) ? 0 : parsed);
            }}
          />
          {delta !== null && delta !== 0 && (
            <span
              className={`gamedata-cell-delta tabular-num ${delta > 0 ? 'pos' : 'neg'}`}
              data-testid={`gamedata-cell-delta-${originalIndex}-${col.key}`}
            >
              {formatNumericDelta(delta)}
            </span>
          )}
        </div>
      );
    }

    if (col.kind === 'enum' && col.options) {
      const strVal = typeof val === 'string' ? val : col.options[0] ?? '';
      return (
        <ThemedSelect
          className="themed-select-sm table-inline-select"
          value={strVal}
          onChange={(v) => handleRowCellChange(originalIndex, col.key, v)}
          ariaLabel={col.key}
          options={col.options.map((opt) => ({ value: opt, label: opt }))}
        />
      );
    }

    if (col.kind === 'string_array' || isStringArray(val)) {
      const arr = Array.isArray(val) ? val.map(String) : [];
      return (
        <input
          type="text"
          className="table-inline-input"
          value={arr.join(', ')}
          placeholder="tag1, tag2"
          onChange={(e) =>
            handleRowCellChange(
              originalIndex,
              col.key,
              e.target.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            )
          }
        />
      );
    }

    return (
      <input
        type="text"
        className={`table-inline-input ${col.key === 'id' ? 'gamedata-mono-input' : ''}`}
        title={
          isCellModified && fieldDiff?.baseValue !== undefined
            ? `${baseBranchName}: ${String(fieldDiff.baseValue)}`
            : undefined
        }
        value={val === undefined || val === null ? '' : String(val)}
        onChange={(e) => handleRowCellChange(originalIndex, col.key, e.target.value)}
      />
    );
  };

  return (
    <div ref={panelRootRef} className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <SlidersIcon size={14} />
          <div
            className="explorer-mode-tabs gamedata-file-tabs"
            role="tablist"
            aria-label={t('gamedata.jsonFilesAria')}
          >
            {displayedJsonFiles.map((file) => {
              const short = file.split('/').pop() ?? file;
              return (
                <button
                  key={file}
                  type="button"
                  role="tab"
                  aria-selected={activePath === file}
                  title={file}
                  className={`filter-seg-btn ${activePath === file ? 'active' : ''}`}
                  onClick={() => setActivePath(file)}
                >
                  {short}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            data-testid="gamedata-new-file-btn"
            onClick={() => setCreatingFile((prev) => !prev)}
            title={t('gamedata.newFileTooltip')}
          >
            <PlusIcon size={12} />
            <span>{t('gamedata.newFileBtn')}</span>
          </button>
          {dirty && <span className="dirty-dot" title={t('gamedata.unsaved')} />}
        </div>

        <div className="panel-toolbar-right">
          <div className="explorer-mode-tabs" role="group" aria-label={t('gamedata.editModeAria')}>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'visual' ? 'active' : ''}`}
              onClick={() => void handleSwitchViewMode('visual')}
            >
              {t('gamedata.visual')}
            </button>
            <button
              type="button"
              className={`filter-seg-btn ${viewMode === 'raw' ? 'active' : ''}`}
              data-testid="gamedata-raw-tab-btn"
              onClick={() => void handleSwitchViewMode('raw')}
            >
              {t('gamedata.rawJson')}
            </button>
          </div>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => void handleTestInGame()}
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
          {viewMode === 'visual' && (
            <button
              type="button"
              className="btn-primary-sm"
              data-testid="gamedata-save-btn"
              onClick={() => void handleSave()}
              disabled={saving || !dirty}
            >
              {saving ? t('gamedata.saving') : t('gamedata.saveAndApply')}
            </button>
          )}
        </div>
      </div>

      <GameDataBranchBar
        activePath={activePath}
        dirty={dirty}
        baseBranchName={baseBranchName}
        diffSummary={diffSummary}
        onSaveBeforeAction={handleSave}
        onResetDirtyAfterDiscard={() => {
          setDirty(false);
          markDirty(activePath, false);
        }}
        onTestInGame={handleTestInGame}
      />

      {creatingFile && (
        <form
          className="gamedata-new-file-bar"
          data-testid="gamedata-new-file-form"
          onSubmit={(e) => void handleCreateNewFile(e)}
        >
          <input
            type="text"
            className="loop-input-sm"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            placeholder={t('gamedata.newFilePlaceholder')}
            autoFocus
            required
          />
          <ThemedSelect
            className="themed-select-sm"
            value={newFileKind}
            onChange={(v) => setNewFileKind(v as 'collection' | 'config')}
            ariaLabel={t('gamedata.newFileBtn')}
            options={[
              { value: 'collection', label: t('gamedata.templateCollection') },
              { value: 'config', label: t('gamedata.templateConfig') },
            ]}
          />
          <button type="submit" className="btn-primary-sm">
            {t('gamedata.createFileConfirm')}
          </button>
          <button type="button" className="btn-ghost-sm" onClick={() => setCreatingFile(false)}>
            {t('kanban.cancel')}
          </button>
        </form>
      )}

      {externalConflict && viewMode === 'visual' && (
        <div className="banner-warning" data-testid="external-conflict-banner">
          <span>{t('md.externalConflict')}</span>
          <div className="banner-actions">
            <button
              type="button"
              className="btn-warn-sm"
              onClick={() => {
                clearConflict();
                void loadFile(activePath);
              }}
            >
              {t('md.reloadFromDisk')}
            </button>
            <button type="button" className="btn-ghost-sm" onClick={clearConflict}>
              {t('md.keepBuffer')}
            </button>
          </div>
        </div>
      )}

      {parseError && <div className="banner-error">{parseError}</div>}

      <div
        className={`gamedata-body ${viewMode === 'raw' ? 'gamedata-body-raw' : ''} ${
          viewMode === 'visual' && isCollection ? 'gamedata-body-collection' : ''
        }`}
      >
        {loading ? (
          <div className="panel-loading">{t('gamedata.loading')}</div>
        ) : viewMode === 'raw' ? (
          <CodeEditorSurface
            relPath={activePath}
            embedded
            onSaved={(savedText) => {
              setRawText(savedText);
              setDirty(false);
              try {
                setParsedData(JSON.parse(savedText) as JsonValue);
                setParseError(null);
              } catch (err) {
                setParseError(err instanceof Error ? err.message : t('editor.invalidJson'));
              }
            }}
            onExternalDiskChange={() => {
              void loadFile(activePath);
            }}
          />
        ) : isCollection ? (
          <>
            <div className="assets-filter-strip gamedata-collection-controls">
              <div className="gamedata-controls-group">
                <input
                  type="text"
                  className="explorer-search-input gamedata-search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('gamedata.filterPlaceholder')}
                />
                {filterDimension && (
                  <div className="explorer-mode-tabs">
                    {filterDimension.values.map((val) => (
                      <button
                        key={val}
                        type="button"
                        className={`filter-seg-btn ${categoryFilter === val ? 'active' : ''}`}
                        onClick={() => setCategoryFilter(val)}
                      >
                        {val === 'all' ? t('gamedata.all') : val}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="gamedata-controls-group">
                <span className="muted-text tabular-num gamedata-count-label">
                  {t('gamedata.countOf', {
                    shown: filteredAndSortedRows.length,
                    total: rows.length,
                  })}
                </span>

                <div ref={columnsMenuRef} className="gamedata-col-menu-wrap">
                  <button
                    type="button"
                    className={`btn-ghost-sm inline-icon-btn ${columnsMenuOpen ? 'active' : ''}`}
                    data-testid="gamedata-columns-btn"
                    onClick={() => setColumnsMenuOpen((prev) => !prev)}
                    title={t('gamedata.columnsTooltip')}
                  >
                    <EyeIcon size={12} />
                    <span>{t('gamedata.columnsBtn')}</span>
                  </button>
                  {columnsMenuOpen && (
                    <div className="gamedata-columns-popover" role="dialog" aria-label={t('gamedata.columnsBtn')}>
                      {columns.map((col) => {
                        if (col.key === primaryIdentityKey) return null;
                        const isIdCol = col.key === 'id' && primaryIdentityKey !== 'id';
                        const isVisible = isIdCol ? showIdColumn : !hiddenColumns[col.key];
                        return (
                          <label key={col.key} className="gamedata-col-toggle-item">
                            <input
                              type="checkbox"
                              checked={isVisible}
                              onChange={() => {
                                if (isIdCol) {
                                  setShowIdColumn((prev) => !prev);
                                } else {
                                  setHiddenColumns((prev) => ({
                                    ...prev,
                                    [col.key]: !prev[col.key],
                                  }));
                                }
                              }}
                            />
                            <span className="gamedata-col-toggle-name">{col.key}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className={`btn-ghost-sm inline-icon-btn ${inspectorOpen ? 'active' : ''}`}
                  data-testid="gamedata-toggle-inspector-btn"
                  onClick={() => setInspectorOpen((prev) => !prev)}
                  title={t('gamedata.toggleInspectorTooltip')}
                >
                  <LayersIcon size={12} />
                  <span>{t('gamedata.inspectorBtn')}</span>
                </button>

                <button
                  type="button"
                  className="btn-ghost-sm inline-icon-btn"
                  data-testid="gamedata-add-column-btn"
                  onClick={() => setAddingColumn((prev) => !prev)}
                >
                  <PlusIcon size={12} />
                  <span>{t('gamedata.addField')}</span>
                </button>
                <button
                  type="button"
                  className="btn-primary-sm inline-icon-btn"
                  data-testid="gamedata-new-entry-btn"
                  onClick={handleAddEntry}
                >
                  <PlusIcon size={13} />
                  <span>{t('gamedata.newEntity')}</span>
                </button>
              </div>
            </div>

            {addingColumn && (
              <div className="gamedata-add-column-strip">
                <AddFieldInlineForm
                  placeholder={t('gamedata.fieldNamePlaceholder')}
                  submitLabel={t('gamedata.addFieldConfirm')}
                  cancelLabel={t('kanban.cancel')}
                  onAdd={handleAddCollectionColumn}
                  onCancel={() => setAddingColumn(false)}
                />
              </div>
            )}

            {rows.length === 0 ? (
              <div className="gamedata-empty-state">
                <p className="muted-text">{t('gamedata.emptyCollectionHint')}</p>
                <button
                  type="button"
                  className="btn-primary-sm inline-icon-btn"
                  onClick={handleAddEntry}
                >
                  <PlusIcon size={13} />
                  <span>{t('gamedata.newEntity')}</span>
                </button>
              </div>
            ) : (
              <div className={`gamedata-split-layout ${inspectorOpen && selectedRow ? 'has-inspector' : ''}`}>
                <div className="gamedata-table-pane">
                  {filteredAndSortedRows.length === 0 ? (
                    <div className="gamedata-empty-state">
                      <p className="muted-text">{t('gamedata.noMatchingEntities')}</p>
                      <button
                        type="button"
                        className="btn-ghost-sm"
                        onClick={() => {
                          setSearch('');
                          setCategoryFilter('all');
                        }}
                      >
                        {t('gamedata.clearFilters')}
                      </button>
                    </div>
                  ) : (
                    <div className="gamedata-table-wrap">
                      <table className="gamedata-table" data-testid="gamedata-dynamic-table">
                        <thead>
                          <tr>
                            <th className="gamedata-col-expand gamedata-sticky-expand" aria-label="Expand" />
                            {visibleColumns.map((col) => {
                              const isSorted = sortKey === col.key && sortDir !== null;
                              return (
                                <th key={col.key} className={getColumnWidthClass(col)}>
                                  <div className={`gamedata-th-inner ${col.kind === 'number' ? 'num' : ''}`}>
                                    <button
                                      type="button"
                                      className={`gamedata-th-sort-btn ${isSorted ? 'sorted' : ''}`}
                                      onClick={() => handleToggleSort(col.key)}
                                      title={t('gamedata.sortColumnTooltip', { key: col.key })}
                                    >
                                      <span>{col.key}</span>
                                      {isSorted && (
                                        <span className="gamedata-sort-arrow" aria-hidden="true">
                                          {sortDir === 'asc' ? '↑' : '↓'}
                                        </span>
                                      )}
                                    </button>
                                    {!col.isCoreIdentity && (
                                      <button
                                        type="button"
                                        className="gamedata-col-remove-btn"
                                        title={t('gamedata.removeFieldTooltip', { key: col.key })}
                                        aria-label={t('gamedata.removeFieldTooltip', { key: col.key })}
                                        onClick={() => handleRemoveCollectionColumn(col.key)}
                                      >
                                        <CloseIcon size={10} />
                                      </button>
                                    )}
                                  </div>
                                </th>
                              );
                            })}
                            <th className="gamedata-col-actions" aria-label="Actions" />
                          </tr>
                        </thead>
                        <tbody>
                          {filteredAndSortedRows.map(({ item, originalIndex }) => {
                            const isExpanded = Boolean(expandedRowIndices[originalIndex]);
                            const isSelected = originalIndex === selectedOriginalIndex;
                            const rowDiff = collectionDiff?.rowsByIndex[originalIndex];
                            const rowDiffClass =
                              rowDiff?.status === 'added'
                                ? 'gamedata-row-added'
                                : rowDiff?.status === 'modified'
                                  ? 'gamedata-row-modified'
                                  : '';
                            const rowKey =
                              typeof item.id === 'string' && item.id
                                ? `${item.id}-${originalIndex}`
                                : `row-${originalIndex}`;
                            return (
                              <React.Fragment key={rowKey}>
                                <tr
                                  className={`${isSelected ? 'selected' : ''} ${rowDiffClass}`}
                                  onClick={() => setSelectedOriginalIndex(originalIndex)}
                                >
                                  <td className="gamedata-col-expand gamedata-sticky-expand">
                                    <button
                                      type="button"
                                      className="btn-icon-xs"
                                      aria-expanded={isExpanded}
                                      title={t('gamedata.expandNestedTooltip')}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleRowExpanded(originalIndex);
                                      }}
                                    >
                                      {isExpanded ? (
                                        <ChevronDownIcon size={12} />
                                      ) : (
                                        <ChevronRightIcon size={12} />
                                      )}
                                    </button>
                                  </td>
                                  {visibleColumns.map((col) => {
                                    const fDiff = rowDiff?.fields[col.key];
                                    const isModifiedCell = Boolean(
                                      fDiff?.changed && rowDiff?.status === 'modified'
                                    );
                                    const deltaDirClass =
                                      isModifiedCell && fDiff?.numericDelta
                                        ? fDiff.numericDelta > 0
                                          ? 'delta-pos'
                                          : 'delta-neg'
                                        : '';
                                    return (
                                      <td
                                        key={col.key}
                                        className={`${getColumnWidthClass(col)} ${
                                          isModifiedCell ? 'gamedata-cell-changed' : ''
                                        } ${deltaDirClass}`}
                                      >
                                        {renderCell(item, originalIndex, col)}
                                      </td>
                                    );
                                  })}
                                  <td className="gamedata-col-actions">
                                    <div className="gamedata-row-actions">
                                      <button
                                        type="button"
                                        className="btn-icon-xs"
                                        title={t('gamedata.duplicateTooltip')}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleDuplicateEntry(originalIndex);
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
                                          handleDeleteEntry(originalIndex);
                                        }}
                                      >
                                        <TrashIcon size={12} />
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="gamedata-expanded-row">
                                    <td colSpan={visibleColumns.length + 2}>
                                      <div
                                        className="gamedata-expanded-drawer"
                                        data-testid={`gamedata-row-drawer-${originalIndex}`}
                                      >
                                        <NestedJsonEditor
                                          value={item}
                                          path={[originalIndex]}
                                          depth={1}
                                          onChangePath={handlePathChange}
                                          onDeletePath={handlePathDelete}
                                          t={t}
                                        />
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {inspectorOpen && selectedRow && (
                  <GameDataEntityInspector
                    row={selectedRow}
                    originalIndex={selectedOriginalIndex}
                    columns={columns}
                    rowDiff={selectedRowDiff}
                    baseBranchName={baseBranchName}
                    onChangeField={handleRowCellChange}
                    onRevertFieldToBase={handleRevertFieldToBase}
                    onRevertEntityToBase={handleRevertEntityToBase}
                    onDuplicate={handleDuplicateEntry}
                    onDelete={handleDeleteEntry}
                    onClose={() => setInspectorOpen(false)}
                    renderNestedValue={(key, value) => (
                      <NestedJsonEditor
                        value={value}
                        path={[selectedOriginalIndex, key]}
                        depth={2}
                        onChangePath={handlePathChange}
                        onDeletePath={handlePathDelete}
                        t={t}
                      />
                    )}
                  />
                )}
              </div>
            )}
          </>
        ) : isPlainConfigObject && parsedData !== null ? (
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

            <NestedJsonEditor
              value={parsedData}
              path={[]}
              depth={0}
              objectDiff={objectDiff}
              baseBranchName={baseBranchName}
              onChangePath={handlePathChange}
              onDeletePath={handlePathDelete}
              t={t}
            />
          </>
        ) : Array.isArray(parsedData) ? (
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
            <NestedJsonEditor
              value={parsedData}
              path={[]}
              depth={0}
              onChangePath={handlePathChange}
              onDeletePath={handlePathDelete}
              t={t}
            />
          </>
        ) : (
          <div className="empty-tree-msg">{t('gamedata.customJsonHint')}</div>
        )}
      </div>
    </div>
  );
};
