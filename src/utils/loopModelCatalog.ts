import type {
  LoopWorkflowInfo,
  PiSetupStatus,
  ProviderModelsDiscovery,
  StageProviderId,
} from '../types/ipc';

export const STAGE_PROVIDER_IDS: readonly StageProviderId[] = [
  'pi',
  'opencode',
  'claude',
  'agy',
] as const;

export const LOOP_MODEL_PREFS_STORAGE_KEY = 'game-hub:loop-model-prefs';

export const FALLBACK_WORKER_MODEL = 'pi:opencode-go/deepseek-v4.1-flash';
export const FALLBACK_GATE_MODEL = 'pi:opencode-go/hy4-flash-free';

export interface LoopModelPrefs {
  disabledModels: Record<StageProviderId, string[]>;
  customModels: Record<StageProviderId, string[]>;
}

export type CatalogModelSource = 'tchelvis' | 'custom' | 'cli' | 'config' | 'hybrid' | 'fallback';

export interface CatalogModelEntry {
  id: string;
  provider: StageProviderId;
  source: CatalogModelSource;
  enabled: boolean;
  isCustom: boolean;
}

export function createEmptyLoopModelPrefs(): LoopModelPrefs {
  return {
    disabledModels: { pi: [], claude: [], agy: [], opencode: [] },
    customModels: { pi: [], claude: [], agy: [], opencode: [] },
  };
}

export function normalizeModelIdForProvider(provider: StageProviderId, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (provider === 'pi') {
    return trimmed.startsWith('pi:') ? trimmed : `pi:${trimmed}`;
  }
  const prefix = `${provider}:`;
  if (trimmed.startsWith(prefix)) {
    return trimmed.slice(prefix.length).trim();
  }
  return trimmed;
}

export function parseDefaultModelSpec(
  spec: string | null | undefined
): { provider: StageProviderId; modelId: string } | null {
  const trimmed = (spec ?? '').trim();
  if (!trimmed) return null;
  for (const prov of STAGE_PROVIDER_IDS) {
    const prefix = `${prov}:`;
    if (trimmed.startsWith(prefix)) {
      const normalized = normalizeModelIdForProvider(prov, trimmed);
      if (!normalized || normalized === 'pi:') return null;
      return { provider: prov, modelId: normalized };
    }
  }
  return null;
}

function dedupeStrings(items: unknown, provider: StageProviderId): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const normalized = normalizeModelIdForProvider(provider, item);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function loadLoopModelPrefs(): LoopModelPrefs {
  const empty = createEmptyLoopModelPrefs();
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(LOOP_MODEL_PREFS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<LoopModelPrefs>;
    return {
      disabledModels: {
        pi: dedupeStrings(parsed.disabledModels?.pi, 'pi'),
        claude: dedupeStrings(parsed.disabledModels?.claude, 'claude'),
        agy: dedupeStrings(parsed.disabledModels?.agy, 'agy'),
        opencode: dedupeStrings(parsed.disabledModels?.opencode, 'opencode'),
      },
      customModels: {
        pi: dedupeStrings(parsed.customModels?.pi, 'pi'),
        claude: dedupeStrings(parsed.customModels?.claude, 'claude'),
        agy: dedupeStrings(parsed.customModels?.agy, 'agy'),
        opencode: dedupeStrings(parsed.customModels?.opencode, 'opencode'),
      },
    };
  } catch {
    return empty;
  }
}

export function saveLoopModelPrefs(prefs: LoopModelPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOOP_MODEL_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

export function collectTchelvisWorkflowDefaults(
  workflows: LoopWorkflowInfo[],
  extraDefaultSpecs: Array<string | null | undefined> = []
): Record<StageProviderId, string[]> {
  const result: Record<StageProviderId, string[]> = {
    pi: [],
    claude: [],
    agy: [],
    opencode: [],
  };
  const seen: Record<StageProviderId, Set<string>> = {
    pi: new Set(),
    claude: new Set(),
    agy: new Set(),
    opencode: new Set(),
  };

  const addSpec = (spec: string | null | undefined) => {
    const parsed = parseDefaultModelSpec(spec);
    if (!parsed) return;
    if (seen[parsed.provider].has(parsed.modelId)) return;
    seen[parsed.provider].add(parsed.modelId);
    result[parsed.provider].push(parsed.modelId);
  };

  for (const spec of extraDefaultSpecs) {
    addSpec(spec);
  }
  for (const wf of workflows) {
    for (const stage of wf.stages ?? []) {
      if (stage.role === 'command') continue;
      addSpec(stage.default_model);
    }
  }
  return result;
}

export function buildProviderCatalogEntries(args: {
  provider: StageProviderId;
  prefs: LoopModelPrefs;
  discovery?: ProviderModelsDiscovery | null;
  piSetup?: PiSetupStatus | null;
  tchelvisDefaults?: string[];
}): CatalogModelEntry[] {
  const { provider, prefs, discovery, piSetup, tchelvisDefaults = [] } = args;
  const disabledSet = new Set(prefs.disabledModels[provider] ?? []);
  const customSet = new Set(prefs.customModels[provider] ?? []);

  const entries: CatalogModelEntry[] = [];
  const seen = new Set<string>();

  const push = (rawId: string, source: CatalogModelSource) => {
    const id = normalizeModelIdForProvider(provider, rawId);
    if (!id || id === 'pi:' || seen.has(id)) return;
    seen.add(id);
    entries.push({
      id,
      provider,
      source,
      enabled: !disabledSet.has(id),
      isCustom: customSet.has(id),
    });
  };

  // 1. User-added custom models first (highest priority)
  for (const id of prefs.customModels[provider] ?? []) {
    push(id, 'custom');
  }

  // 2. tchelvis config.toml / workflow default models
  for (const id of tchelvisDefaults) {
    push(id, 'tchelvis');
  }

  // 3. For Pi, include active / available models from Pi Setup
  if (provider === 'pi' && piSetup) {
    if (piSetup.active_provider && piSetup.active_model) {
      push(`pi:${piSetup.active_provider}/${piSetup.active_model}`, 'config');
    }
    if (piSetup.active_provider) {
      for (const m of piSetup.available_models ?? []) {
        push(`pi:${piSetup.active_provider}/${m}`, 'config');
      }
    }
  }

  // 4. Discovered models from backend CLI / config / cache
  const discoverySource: CatalogModelSource =
    discovery?.source === 'cli' ||
    discovery?.source === 'config' ||
    discovery?.source === 'hybrid' ||
    discovery?.source === 'fallback'
      ? discovery.source
      : 'fallback';
  for (const m of discovery?.models ?? []) {
    push(m, discoverySource);
  }

  // 5. For Pi, include configured provider suggested models + safe fallbacks
  if (provider === 'pi') {
    const providers = piSetup?.providers ?? [];
    const configuredFirst = [...providers].sort(
      (a, b) => Number(Boolean(b.configured)) - Number(Boolean(a.configured))
    );
    for (const prov of configuredFirst) {
      if (!prov.configured && piSetup?.configured_providers?.length) continue;
      for (const m of prov.suggested_models ?? []) {
        push(`pi:${prov.id}/${m}`, 'fallback');
      }
    }
    push(FALLBACK_WORKER_MODEL, 'fallback');
    push(FALLBACK_GATE_MODEL, 'fallback');
  }

  return entries;
}
