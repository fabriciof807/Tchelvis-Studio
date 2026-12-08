import { isPlainObject, type JsonObject, type JsonValue } from './gameDataHelpers';

export interface FieldDiff {
  changed: boolean;
  baseValue: JsonValue | undefined;
  currentValue: JsonValue | undefined;
  numericDelta: number | null;
  percentDelta: number | null;
}

export interface RowDiff {
  status: 'unchanged' | 'modified' | 'added';
  baseRow: JsonObject | null;
  fields: Record<string, FieldDiff>;
  changedFieldCount: number;
}

export interface CollectionDiffResult {
  rowsByIndex: Record<number, RowDiff>;
  changedRowsCount: number;
  addedRowsCount: number;
  changedCellsCount: number;
}

export interface ObjectDiffResult {
  fields: Record<string, FieldDiff>;
  changedFieldsCount: number;
}

const UPPERCASE_ABBREVS = new Set([
  'hp',
  'mp',
  'sp',
  'xp',
  'atk',
  'def',
  'dps',
  'id',
  'aoe',
  'crit',
  'ai',
  'ui',
  'fps',
]);

/**
 * Formats raw JSON keys (e.g. `train_time_sec`, `hp`, `dashHeatCost`) into
 * clean human-readable labels for the side Entity Inspector.
 */
export function formatFieldLabel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return key;
  const lower = trimmed.toLowerCase();
  if (UPPERCASE_ABBREVS.has(lower)) {
    return lower.toUpperCase();
  }
  const spaced = trimmed
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  const words = spaced.split(/\s+/).filter(Boolean);
  if (words.length === 0) return trimmed;
  const hasSecSuffix = words.length > 1 && words[words.length - 1].toLowerCase() === 'sec';
  const mainWords = hasSecSuffix ? words.slice(0, -1) : words;
  const formatted = mainWords
    .map((w) => {
      const lw = w.toLowerCase();
      if (UPPERCASE_ABBREVS.has(lw)) return lw.toUpperCase();
      return lw.charAt(0).toUpperCase() + lw.slice(1);
    })
    .join(' ');
  return hasSecSuffix ? `${formatted} (s)` : formatted;
}

export function formatNumericValue(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const rounded = Number(val.toFixed(3));
  return String(rounded);
}

export function formatNumericDelta(delta: number): string {
  if (!Number.isFinite(delta) || delta === 0) return '0';
  const rounded = Number(delta.toFixed(3));
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function sliderBoundsForKey(
  key: string,
  currentVal: number,
  baseVal?: number
): { min: number; max: number; step: number } {
  const refVal = Math.max(Math.abs(currentVal), Math.abs(baseVal ?? 0));
  const lower = key.toLowerCase();
  if (
    lower.includes('multiplier') ||
    lower.includes('ratio') ||
    lower.includes('scale') ||
    lower.includes('chance') ||
    lower.includes('crit')
  ) {
    return { min: 0, max: Math.max(3, Math.ceil(refVal * 2)), step: 0.05 };
  }
  if (lower.includes('cooldown') || lower.includes('duration') || lower.includes('sec')) {
    return { min: 0, max: Math.max(30, Math.ceil(refVal * 2.5)), step: 0.1 };
  }
  if (lower.includes('range') || lower.includes('speed') || lower.includes('vel')) {
    return { min: 0, max: Math.max(20, Math.ceil(refVal * 2.5)), step: 0.1 };
  }
  const minVal = currentVal < 0 ? Math.floor(currentVal * 2) : 0;
  const maxBase = Math.max(100, Math.ceil(refVal * 2.5));
  const isFloat =
    !Number.isInteger(currentVal) || (baseVal !== undefined && !Number.isInteger(baseVal));
  return { min: minVal, max: maxBase, step: isFloat ? 0.1 : 1 };
}

function jsonDeepEqual(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) < 1e-9;
  }
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!jsonDeepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

export function compareFieldValues(
  currentVal: JsonValue | undefined,
  baseVal: JsonValue | undefined
): FieldDiff {
  const changed = !jsonDeepEqual(currentVal, baseVal);
  let numericDelta: number | null = null;
  let percentDelta: number | null = null;
  if (changed && typeof currentVal === 'number' && typeof baseVal === 'number') {
    const rawDelta = currentVal - baseVal;
    numericDelta = Number(rawDelta.toFixed(4));
    if (baseVal !== 0) {
      percentDelta = Math.round((rawDelta / Math.abs(baseVal)) * 100);
    }
  }
  return {
    changed,
    baseValue: baseVal,
    currentValue: currentVal,
    numericDelta,
    percentDelta,
  };
}

/**
 * Compares a collection of entity rows against a baseline collection (from `main`).
 * Rows are matched by `id`, then case-insensitive `name`, then index fallback.
 */
export function computeCollectionDiff(
  currentRows: JsonObject[],
  baseRows: JsonObject[] | null
): CollectionDiffResult | null {
  if (!baseRows) return null;

  const baseById = new Map<string, JsonObject>();
  const baseByName = new Map<string, JsonObject>();
  for (const row of baseRows) {
    if (typeof row.id === 'string' && row.id.trim()) {
      baseById.set(row.id.trim(), row);
    }
    if (typeof row.name === 'string' && row.name.trim()) {
      baseByName.set(row.name.trim().toLowerCase(), row);
    }
  }

  const rowsByIndex: Record<number, RowDiff> = {};
  let changedRowsCount = 0;
  let addedRowsCount = 0;
  let changedCellsCount = 0;

  currentRows.forEach((row, idx) => {
    let matchedBase: JsonObject | null = null;
    if (typeof row.id === 'string' && row.id.trim() && baseById.has(row.id.trim())) {
      matchedBase = baseById.get(row.id.trim()) ?? null;
    } else if (
      typeof row.name === 'string' &&
      row.name.trim() &&
      baseByName.has(row.name.trim().toLowerCase())
    ) {
      matchedBase = baseByName.get(row.name.trim().toLowerCase()) ?? null;
    } else if (
      idx < baseRows.length &&
      typeof row.id !== 'string' &&
      typeof row.name !== 'string'
    ) {
      matchedBase = baseRows[idx];
    }

    if (!matchedBase) {
      const fields: Record<string, FieldDiff> = {};
      for (const [k, v] of Object.entries(row)) {
        fields[k] = {
          changed: true,
          baseValue: undefined,
          currentValue: v,
          numericDelta: null,
          percentDelta: null,
        };
      }
      addedRowsCount += 1;
      rowsByIndex[idx] = {
        status: 'added',
        baseRow: null,
        fields,
        changedFieldCount: Object.keys(row).length,
      };
      return;
    }

    const allKeys = new Set<string>([...Object.keys(matchedBase), ...Object.keys(row)]);
    const fields: Record<string, FieldDiff> = {};
    let rowChanges = 0;
    for (const k of allKeys) {
      const diff = compareFieldValues(row[k], matchedBase[k]);
      fields[k] = diff;
      if (diff.changed) {
        rowChanges += 1;
      }
    }

    if (rowChanges > 0) {
      changedRowsCount += 1;
      changedCellsCount += rowChanges;
    }

    rowsByIndex[idx] = {
      status: rowChanges > 0 ? 'modified' : 'unchanged',
      baseRow: matchedBase,
      fields,
      changedFieldCount: rowChanges,
    };
  });

  return {
    rowsByIndex,
    changedRowsCount,
    addedRowsCount,
    changedCellsCount,
  };
}

export function computeObjectDiff(
  currentObj: JsonObject,
  baseObj: JsonObject | null
): ObjectDiffResult | null {
  if (!baseObj) return null;
  const allKeys = new Set<string>([...Object.keys(baseObj), ...Object.keys(currentObj)]);
  const fields: Record<string, FieldDiff> = {};
  let changedFieldsCount = 0;
  for (const k of allKeys) {
    const diff = compareFieldValues(currentObj[k], baseObj[k]);
    fields[k] = diff;
    if (diff.changed) changedFieldsCount += 1;
  }
  return { fields, changedFieldsCount };
}
