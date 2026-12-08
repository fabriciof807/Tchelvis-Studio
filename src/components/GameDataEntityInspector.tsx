import React from 'react';
import { useI18n } from '../i18n/useI18n';
import { ThemedSelect } from './ThemedSelect';
import { CloseIcon, CopyIcon, TrashIcon, UndoIcon } from './Icons';
import {
  isPlainObject,
  isStringArray,
  type InferredColumn,
  type JsonObject,
  type JsonValue,
} from '../utils/gameDataHelpers';
import {
  formatFieldLabel,
  formatNumericDelta,
  formatNumericValue,
  sliderBoundsForKey,
  type RowDiff,
} from '../utils/balanceDiff';

interface GameDataEntityInspectorProps {
  row: JsonObject;
  originalIndex: number;
  columns: InferredColumn[];
  rowDiff: RowDiff | null;
  baseBranchName: string;
  onChangeField: (originalIndex: number, key: string, value: JsonValue) => void;
  onRevertFieldToBase: (originalIndex: number, key: string, baseValue: JsonValue | undefined) => void;
  onRevertEntityToBase: (originalIndex: number, baseRow: JsonObject) => void;
  onDuplicate: (originalIndex: number) => void;
  onDelete: (originalIndex: number) => void;
  onClose: () => void;
  renderNestedValue: (key: string, value: JsonValue) => React.ReactNode;
}

const IDENTITY_KEYS = new Set(['name', 'title', 'id', 'category', 'role', 'type', 'rarity']);

export const GameDataEntityInspector: React.FC<GameDataEntityInspectorProps> = ({
  row,
  originalIndex,
  columns,
  rowDiff,
  baseBranchName,
  onChangeField,
  onRevertFieldToBase,
  onRevertEntityToBase,
  onDuplicate,
  onDelete,
  onClose,
  renderNestedValue,
}) => {
  const { t } = useI18n();

  const displayName =
    (typeof row.name === 'string' && row.name.trim()) ||
    (typeof row.title === 'string' && row.title.trim()) ||
    (typeof row.id === 'string' && row.id.trim()) ||
    `#${originalIndex + 1}`;

  const categoryVal =
    typeof row.category === 'string'
      ? row.category
      : typeof row.role === 'string'
        ? row.role
        : typeof row.type === 'string'
          ? row.type
          : null;

  const identityCols = columns.filter((c) => IDENTITY_KEYS.has(c.key));
  const numericCols = columns.filter(
    (c) => !IDENTITY_KEYS.has(c.key) && (c.kind === 'number' || typeof row[c.key] === 'number')
  );
  const otherSimpleCols = columns.filter(
    (c) =>
      !IDENTITY_KEYS.has(c.key) &&
      !numericCols.some((nc) => nc.key === c.key) &&
      c.kind !== 'complex' &&
      !(isPlainObject(row[c.key]) || (Array.isArray(row[c.key]) && !isStringArray(row[c.key])))
  );
  const complexCols = columns.filter(
    (c) =>
      !IDENTITY_KEYS.has(c.key) &&
      (c.kind === 'complex' ||
        isPlainObject(row[c.key]) ||
        (Array.isArray(row[c.key]) && !isStringArray(row[c.key])))
  );

  const nudgeNumber = (key: string, current: number, factor: number) => {
    if (current === 0) {
      const fallback = factor > 0 ? 1 : -1;
      onChangeField(originalIndex, key, fallback);
      return;
    }
    const delta = current * factor;
    const isInt = Number.isInteger(current) && Math.abs(current) >= 10;
    const next = isInt
      ? Math.round(current + delta)
      : Number((current + delta).toFixed(2));
    onChangeField(originalIndex, key, next);
  };

  const canRevertWholeEntity = Boolean(rowDiff && rowDiff.status === 'modified' && rowDiff.baseRow);

  return (
    <aside
      className="gamedata-inspector"
      data-testid="gamedata-entity-inspector"
      aria-label={t('gamedata.inspectorAria')}
    >
      <div className="gamedata-inspector-header">
        <div className="gamedata-inspector-title-block">
          <div className="gamedata-inspector-title" title={displayName}>
            {displayName}
          </div>
          <div className="gamedata-inspector-subtitle">
            {categoryVal && <span>{categoryVal}</span>}
            {categoryVal && typeof row.id === 'string' && row.id && (
              <span aria-hidden="true">·</span>
            )}
            {typeof row.id === 'string' && row.id && (
              <span className="gamedata-inspector-id">{row.id}</span>
            )}
            {rowDiff && rowDiff.status === 'modified' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="gamedata-inspector-diff-note">
                  {t('gamedata.inspectorChangedFields', {
                    count: rowDiff.changedFieldCount,
                    base: baseBranchName,
                  })}
                </span>
              </>
            )}
            {rowDiff && rowDiff.status === 'added' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="gamedata-inspector-added-note">
                  {t('gamedata.addedOnBranchLabel')}
                </span>
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          className="btn-icon-xs"
          onClick={onClose}
          title={t('gamedata.closeInspector')}
          aria-label={t('gamedata.closeInspector')}
        >
          <CloseIcon size={13} />
        </button>
      </div>

      <div className="gamedata-inspector-actions">
        <button
          type="button"
          className="btn-ghost-sm inline-icon-btn"
          onClick={() => onDuplicate(originalIndex)}
        >
          <CopyIcon size={12} />
          <span>{t('gamedata.duplicateShort')}</span>
        </button>
        {canRevertWholeEntity && rowDiff?.baseRow && (
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            data-testid="gamedata-inspector-revert-entity-btn"
            onClick={() => onRevertEntityToBase(originalIndex, rowDiff.baseRow!)}
            title={t('gamedata.revertEntityTooltip', { base: baseBranchName })}
          >
            <UndoIcon size={12} />
            <span>{t('gamedata.revertToBase', { base: baseBranchName })}</span>
          </button>
        )}
        <button
          type="button"
          className="btn-ghost-sm inline-icon-btn gamedata-inspector-delete-btn"
          onClick={() => onDelete(originalIndex)}
        >
          <TrashIcon size={12} />
          <span>{t('gamedata.deleteShort')}</span>
        </button>
      </div>

      <div className="gamedata-inspector-scroll">
        {identityCols.length > 0 && (
          <section className="gamedata-inspector-section">
            <div className="gamedata-inspector-section-title">
              {t('gamedata.sectionIdentity')}
            </div>
            <div className="gamedata-inspector-fields">
              {identityCols.map((col) => {
                const val = row[col.key];
                const fDiff = rowDiff?.fields[col.key];
                const isModified = Boolean(fDiff?.changed && rowDiff?.status === 'modified');
                return (
                  <div
                    key={col.key}
                    className={`gamedata-inspector-field ${isModified ? 'is-modified' : ''}`}
                  >
                    <div className="gamedata-inspector-field-head">
                      <label htmlFor={`insp-${originalIndex}-${col.key}`}>
                        {formatFieldLabel(col.key)}
                      </label>
                      {isModified && (
                        <div className="gamedata-inspector-field-meta">
                          <span className="gamedata-inspector-base-ref">
                            {baseBranchName}: {String(fDiff?.baseValue ?? '—')}
                          </span>
                          <button
                            type="button"
                            className="btn-icon-xs"
                            title={t('gamedata.revertFieldTooltip', { base: baseBranchName })}
                            onClick={() =>
                              onRevertFieldToBase(originalIndex, col.key, fDiff?.baseValue)
                            }
                          >
                            <UndoIcon size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                    {col.kind === 'enum' && col.options ? (
                      <ThemedSelect
                        className="themed-select-sm"
                        value={typeof val === 'string' ? val : col.options[0] ?? ''}
                        onChange={(v) => onChangeField(originalIndex, col.key, v)}
                        ariaLabel={formatFieldLabel(col.key)}
                        options={col.options.map((opt) => ({ value: opt, label: opt }))}
                      />
                    ) : (
                      <input
                        id={`insp-${originalIndex}-${col.key}`}
                        type="text"
                        className={`loop-input-sm ${col.key === 'id' ? 'gamedata-mono-input' : ''}`}
                        value={val === undefined || val === null ? '' : String(val)}
                        onChange={(e) => onChangeField(originalIndex, col.key, e.target.value)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {numericCols.length > 0 && (
          <section className="gamedata-inspector-section">
            <div className="gamedata-inspector-section-title">
              {t('gamedata.sectionStats')}
            </div>
            <div className="gamedata-inspector-stats">
              {numericCols.map((col) => {
                const rawVal = row[col.key];
                const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal ?? 0);
                const safeVal = Number.isNaN(numVal) ? 0 : numVal;
                const fDiff = rowDiff?.fields[col.key];
                const isModified = Boolean(fDiff?.changed && rowDiff?.status === 'modified');
                const baseNum = typeof fDiff?.baseValue === 'number' ? fDiff.baseValue : undefined;
                const bounds = sliderBoundsForKey(col.key, safeVal, baseNum);
                const delta = fDiff?.numericDelta ?? null;

                return (
                  <div
                    key={col.key}
                    className={`gamedata-inspector-stat ${isModified ? 'is-modified' : ''}`}
                    data-testid={`inspector-stat-${col.key}`}
                  >
                    <div className="gamedata-inspector-field-head">
                      <label htmlFor={`insp-num-${originalIndex}-${col.key}`}>
                        {formatFieldLabel(col.key)}
                      </label>
                      <div className="gamedata-inspector-field-meta">
                        {isModified && baseNum !== undefined && (
                          <span className="gamedata-inspector-base-ref tabular-num">
                            {baseBranchName}: {formatNumericValue(baseNum)}
                          </span>
                        )}
                        {isModified && delta !== null && delta !== 0 && (
                          <span
                            className={`gamedata-delta-tag tabular-num ${
                              delta > 0 ? 'pos' : 'neg'
                            }`}
                          >
                            {formatNumericDelta(delta)}
                          </span>
                        )}
                        {isModified && (
                          <button
                            type="button"
                            className="btn-icon-xs"
                            data-testid={`inspector-revert-${col.key}`}
                            title={t('gamedata.revertFieldTooltip', { base: baseBranchName })}
                            onClick={() =>
                              onRevertFieldToBase(originalIndex, col.key, fDiff?.baseValue)
                            }
                          >
                            <UndoIcon size={11} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="gamedata-inspector-stat-controls">
                      <input
                        type="range"
                        min={bounds.min}
                        max={bounds.max}
                        step={bounds.step}
                        value={Math.min(bounds.max, Math.max(bounds.min, safeVal))}
                        onChange={(e) =>
                          onChangeField(originalIndex, col.key, Number(e.target.value))
                        }
                        className="tuning-slider gamedata-inspector-slider"
                      />
                      <div className="gamedata-inspector-num-group">
                        <button
                          type="button"
                          className="gamedata-nudge-btn"
                          onClick={() => nudgeNumber(col.key, safeVal, -0.1)}
                          title="-10%"
                        >
                          -10%
                        </button>
                        <input
                          id={`insp-num-${originalIndex}-${col.key}`}
                          type="number"
                          step="any"
                          className="loop-input-sm gamedata-inspector-num-input tabular-num"
                          value={safeVal}
                          onChange={(e) => {
                            const parsed = Number(e.target.value);
                            onChangeField(
                              originalIndex,
                              col.key,
                              Number.isNaN(parsed) ? 0 : parsed
                            );
                          }}
                        />
                        <button
                          type="button"
                          className="gamedata-nudge-btn"
                          onClick={() => nudgeNumber(col.key, safeVal, 0.1)}
                          title="+10%"
                        >
                          +10%
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {otherSimpleCols.length > 0 && (
          <section className="gamedata-inspector-section">
            <div className="gamedata-inspector-section-title">
              {t('gamedata.sectionAttributes')}
            </div>
            <div className="gamedata-inspector-fields">
              {otherSimpleCols.map((col) => {
                const val = row[col.key];
                const fDiff = rowDiff?.fields[col.key];
                const isModified = Boolean(fDiff?.changed && rowDiff?.status === 'modified');
                return (
                  <div
                    key={col.key}
                    className={`gamedata-inspector-field ${isModified ? 'is-modified' : ''}`}
                  >
                    <div className="gamedata-inspector-field-head">
                      <label htmlFor={`insp-attr-${originalIndex}-${col.key}`}>
                        {formatFieldLabel(col.key)}
                      </label>
                      {isModified && (
                        <button
                          type="button"
                          className="btn-icon-xs"
                          title={t('gamedata.revertFieldTooltip', { base: baseBranchName })}
                          onClick={() =>
                            onRevertFieldToBase(originalIndex, col.key, fDiff?.baseValue)
                          }
                        >
                          <UndoIcon size={11} />
                        </button>
                      )}
                    </div>
                    {col.kind === 'boolean' || typeof val === 'boolean' ? (
                      <label className="gamedata-inspector-check">
                        <input
                          id={`insp-attr-${originalIndex}-${col.key}`}
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) =>
                            onChangeField(originalIndex, col.key, e.target.checked)
                          }
                        />
                        <span>{Boolean(val) ? 'true' : 'false'}</span>
                      </label>
                    ) : col.kind === 'string_array' || isStringArray(val) ? (
                      <input
                        id={`insp-attr-${originalIndex}-${col.key}`}
                        type="text"
                        className="loop-input-sm"
                        value={Array.isArray(val) ? val.map(String).join(', ') : ''}
                        placeholder="tag1, tag2"
                        onChange={(e) =>
                          onChangeField(
                            originalIndex,
                            col.key,
                            e.target.value
                              .split(',')
                              .map((s) => s.trim())
                              .filter(Boolean)
                          )
                        }
                      />
                    ) : (
                      <input
                        id={`insp-attr-${originalIndex}-${col.key}`}
                        type="text"
                        className="loop-input-sm"
                        value={val === undefined || val === null ? '' : String(val)}
                        onChange={(e) => onChangeField(originalIndex, col.key, e.target.value)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {complexCols.length > 0 && (
          <section className="gamedata-inspector-section">
            <div className="gamedata-inspector-section-title">
              {t('gamedata.sectionNested')}
            </div>
            <div className="gamedata-inspector-nested-list">
              {complexCols.map((col) => (
                <div key={col.key} className="gamedata-inspector-nested-item">
                  <div className="gamedata-inspector-nested-label">
                    {formatFieldLabel(col.key)}
                  </div>
                  {renderNestedValue(col.key, row[col.key] ?? {})}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
};
