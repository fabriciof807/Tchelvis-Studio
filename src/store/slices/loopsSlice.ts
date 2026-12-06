import { ipc } from '../../types/ipc';
import {
  createEmptyLoopModelPrefs,
  loadLoopModelPrefs,
  normalizeModelIdForProvider,
  saveLoopModelPrefs,
  type LoopModelPrefs,
} from '../../utils/loopModelCatalog';
import type { LoopsSlice, WorkspaceSliceCreator } from './types';

export const ARCHIVED_LOOPS_STORAGE_KEY = 'tchelvis.studio.archivedLoops.v1';

function readArchivedLoopsMap(): Record<string, string[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(ARCHIVED_LOOPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadArchivedLoopRunIds(workspaceRoot?: string | null): string[] {
  const key = workspaceRoot?.trim() || '__default__';
  const map = readArchivedLoopsMap();
  return map[key] ?? [];
}

export function saveArchivedLoopRunIds(
  workspaceRoot: string | null | undefined,
  ids: string[]
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const key = workspaceRoot?.trim() || '__default__';
    const map = readArchivedLoopsMap();
    if (ids.length === 0) {
      delete map[key];
    } else {
      map[key] = ids;
    }
    window.localStorage.setItem(ARCHIVED_LOOPS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export const createLoopsSlice: WorkspaceSliceCreator<LoopsSlice> = (set, get) => ({
  loopRuns: [],
  archivedLoopRunIds: loadArchivedLoopRunIds(null),
  loopWorkflows: [],
  tchelvisSyncStatus: null,
  syncingTchelvis: false,
  loopModelPrefs: loadLoopModelPrefs(),
  providerDiscoveryCache: {},

  archiveLoopRun: (runId: string) => {
    const trimmed = runId.trim();
    if (!trimmed) return;
    set((state) => {
      const target = state.loopRuns.find((r) => r.run_id === trimmed);
      if (target && target.status === 'running') return state;
      if (state.archivedLoopRunIds.includes(trimmed)) return state;
      const next = [...state.archivedLoopRunIds, trimmed];
      saveArchivedLoopRunIds(state.workspace?.root_path, next);
      return { archivedLoopRunIds: next };
    });
  },

  unarchiveLoopRun: (runId: string) => {
    const trimmed = runId.trim();
    if (!trimmed) return;
    set((state) => {
      if (!state.archivedLoopRunIds.includes(trimmed)) return state;
      const next = state.archivedLoopRunIds.filter((id) => id !== trimmed);
      saveArchivedLoopRunIds(state.workspace?.root_path, next);
      return { archivedLoopRunIds: next };
    });
  },

  refreshLoopRuns: async () => {
    const loopRuns = await ipc.listLoopRuns();
    set({ loopRuns });
  },

  refreshLoopWorkflows: async () => {
    const loopWorkflows = await ipc.listLoopWorkflows();
    set({ loopWorkflows });
  },

  syncTchelvisLoops: async (autoUpdate = true) => {
    set({ syncingTchelvis: true });
    try {
      const res = await ipc.syncTchelvisLoops(autoUpdate);
      set({ tchelvisSyncStatus: res });
      if (res.internal_loop_synced || res.auto_updated) {
        get().refreshLoopWorkflows().catch(() => {});
      }
      return res;
    } catch {
      return null;
    } finally {
      set({ syncingTchelvis: false });
    }
  },

  toggleLoopModelEnabled: (provider, modelId, enabled) => {
    const normalized = normalizeModelIdForProvider(provider, modelId);
    if (!normalized) return;
    set((state) => {
      const prevList = state.loopModelPrefs.disabledModels[provider] ?? [];
      const currentlyDisabled = prevList.includes(normalized);
      const nextEnabled = enabled !== undefined ? enabled : currentlyDisabled;
      const nextDisabled = nextEnabled
        ? prevList.filter((m) => m !== normalized)
        : currentlyDisabled
          ? prevList
          : [...prevList, normalized];
      const nextPrefs: LoopModelPrefs = {
        ...state.loopModelPrefs,
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: nextDisabled,
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },

  setLoopModelsEnabledBatch: (provider, modelIds, enabled) => {
    const normalizedSet = new Set(
      modelIds
        .map((id) => normalizeModelIdForProvider(provider, id))
        .filter((id) => Boolean(id) && id !== 'pi:')
    );
    if (normalizedSet.size === 0) return;
    set((state) => {
      const prevDisabled = new Set(state.loopModelPrefs.disabledModels[provider] ?? []);
      if (enabled) {
        for (const id of normalizedSet) {
          prevDisabled.delete(id);
        }
      } else {
        for (const id of normalizedSet) {
          prevDisabled.add(id);
        }
      }
      const nextPrefs: LoopModelPrefs = {
        ...state.loopModelPrefs,
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: Array.from(prevDisabled),
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },

  addCustomLoopModel: (provider, rawModelId) => {
    const normalized = normalizeModelIdForProvider(provider, rawModelId);
    if (!normalized || normalized === 'pi:') return null;
    set((state) => {
      const prevCustom = state.loopModelPrefs.customModels[provider] ?? [];
      const nextCustom = prevCustom.includes(normalized)
        ? prevCustom
        : [normalized, ...prevCustom];
      const nextDisabled = (state.loopModelPrefs.disabledModels[provider] ?? []).filter(
        (m) => m !== normalized
      );
      const nextPrefs: LoopModelPrefs = {
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: nextDisabled,
        },
        customModels: {
          ...state.loopModelPrefs.customModels,
          [provider]: nextCustom,
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
    return normalized;
  },

  removeCustomLoopModel: (provider, modelId) => {
    const normalized = normalizeModelIdForProvider(provider, modelId);
    if (!normalized) return;
    set((state) => {
      const nextPrefs: LoopModelPrefs = {
        disabledModels: {
          ...state.loopModelPrefs.disabledModels,
          [provider]: (state.loopModelPrefs.disabledModels[provider] ?? []).filter(
            (m) => m !== normalized
          ),
        },
        customModels: {
          ...state.loopModelPrefs.customModels,
          [provider]: (state.loopModelPrefs.customModels[provider] ?? []).filter(
            (m) => m !== normalized
          ),
        },
      };
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },

  resetLoopModelPrefs: (provider) => {
    set((state) => {
      const nextPrefs: LoopModelPrefs = provider
        ? {
            disabledModels: {
              ...state.loopModelPrefs.disabledModels,
              [provider]: [],
            },
            customModels: {
              ...state.loopModelPrefs.customModels,
              [provider]: [],
            },
          }
        : createEmptyLoopModelPrefs();
      saveLoopModelPrefs(nextPrefs);
      return { loopModelPrefs: nextPrefs };
    });
  },

  discoverProviderModels: async (provider, force = false) => {
    const existing = get().providerDiscoveryCache[provider];
    if (!force && existing && (existing.loading || existing.result)) {
      return existing.result;
    }
    set((state) => ({
      providerDiscoveryCache: {
        ...state.providerDiscoveryCache,
        [provider]: {
          loading: true,
          result: state.providerDiscoveryCache[provider]?.result ?? null,
          error: null,
        },
      },
    }));
    try {
      const result = await ipc.discoverProviderModels(provider);
      set((state) => ({
        providerDiscoveryCache: {
          ...state.providerDiscoveryCache,
          [provider]: {
            loading: false,
            result,
            error: null,
          },
        },
      }));
      return result;
    } catch (err) {
      set((state) => ({
        providerDiscoveryCache: {
          ...state.providerDiscoveryCache,
          [provider]: {
            loading: false,
            result: state.providerDiscoveryCache[provider]?.result ?? null,
            error: err instanceof Error ? err.message : String(err),
          },
        },
      }));
      return null;
    }
  },
});
