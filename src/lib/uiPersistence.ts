export type PersistedLeftSection = 'explorer' | 'loops' | 'lenses';
export type PersistedExplorerViewMode = 'tree' | 'grid';
export type PersistedBottomTab = 'console' | 'terminal';

export interface PersistedLayoutPrefs {
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  bottomCollapsed: boolean;
  bottomTab: PersistedBottomTab;
  activeLeftSection: PersistedLeftSection;
  explorerViewMode: PersistedExplorerViewMode;
  showHiddenDirs: boolean;
}

export type PersistedFormatFilter = 'all' | 'media' | 'gamedata' | 'code' | 'markdown';
export type PersistedPlaytestViewMode = 'canvas' | 'runner' | '';

export interface PersistedWorkspaceFilters {
  explorerFormat: PersistedFormatFilter;
  kanbanPriority: string;
  assetFormat: PersistedFormatFilter;
  assetTag: string | null;
  playtestViewMode: PersistedPlaytestViewMode;
  playtestBranch: string;
}

export const LAYOUT_PREFS_STORAGE_KEY = 'hub.ui.layout.v1';
export const WORKSPACE_FILTERS_PREFIX = 'hub.ui.workspaceFilters.v1::';

export const DEFAULT_LAYOUT_PREFS: PersistedLayoutPrefs = {
  leftCollapsed: false,
  rightCollapsed: false,
  bottomCollapsed: true,
  bottomTab: 'console',
  activeLeftSection: 'explorer',
  explorerViewMode: 'tree',
  showHiddenDirs: false,
};

export const DEFAULT_WORKSPACE_FILTERS: PersistedWorkspaceFilters = {
  explorerFormat: 'all',
  kanbanPriority: 'all',
  assetFormat: 'all',
  assetTag: null,
  playtestViewMode: '',
  playtestBranch: '',
};

function parseFormatFilter(val: unknown): PersistedFormatFilter {
  if (
    val === 'all' ||
    val === 'media' ||
    val === 'gamedata' ||
    val === 'code' ||
    val === 'markdown'
  ) {
    return val;
  }
  return 'all';
}

function parsePlaytestViewMode(val: unknown): PersistedPlaytestViewMode {
  if (val === 'canvas' || val === 'runner') {
    return val;
  }
  return '';
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeWorkspaceStorageKey(rootPath: string | null | undefined): string {
  if (!rootPath || !rootPath.trim()) return 'default';
  return rootPath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function loadLayoutPrefs(): PersistedLayoutPrefs {
  const storage = getSafeStorage();
  if (!storage) return { ...DEFAULT_LAYOUT_PREFS };
  try {
    const raw = storage.getItem(LAYOUT_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LAYOUT_PREFS };
    const parsed = JSON.parse(raw) as Partial<PersistedLayoutPrefs>;
    return {
      leftCollapsed:
        typeof parsed.leftCollapsed === 'boolean'
          ? parsed.leftCollapsed
          : DEFAULT_LAYOUT_PREFS.leftCollapsed,
      rightCollapsed:
        typeof parsed.rightCollapsed === 'boolean'
          ? parsed.rightCollapsed
          : DEFAULT_LAYOUT_PREFS.rightCollapsed,
      bottomCollapsed:
        typeof parsed.bottomCollapsed === 'boolean'
          ? parsed.bottomCollapsed
          : DEFAULT_LAYOUT_PREFS.bottomCollapsed,
      bottomTab:
        parsed.bottomTab === 'console' || parsed.bottomTab === 'terminal'
          ? parsed.bottomTab
          : DEFAULT_LAYOUT_PREFS.bottomTab,
      activeLeftSection:
        parsed.activeLeftSection === 'explorer' ||
        parsed.activeLeftSection === 'loops' ||
        parsed.activeLeftSection === 'lenses'
          ? parsed.activeLeftSection
          : DEFAULT_LAYOUT_PREFS.activeLeftSection,
      explorerViewMode:
        parsed.explorerViewMode === 'tree' || parsed.explorerViewMode === 'grid'
          ? parsed.explorerViewMode
          : DEFAULT_LAYOUT_PREFS.explorerViewMode,
      showHiddenDirs:
        typeof parsed.showHiddenDirs === 'boolean'
          ? parsed.showHiddenDirs
          : DEFAULT_LAYOUT_PREFS.showHiddenDirs,
    };
  } catch {
    return { ...DEFAULT_LAYOUT_PREFS };
  }
}

export function saveLayoutPrefs(prefs: Partial<PersistedLayoutPrefs>): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const merged: PersistedLayoutPrefs = {
      ...loadLayoutPrefs(),
      ...prefs,
    };
    storage.setItem(LAYOUT_PREFS_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota / security errors gracefully
  }
}

export function loadWorkspaceFilters(
  rootPath: string | null | undefined
): PersistedWorkspaceFilters {
  const storage = getSafeStorage();
  if (!storage) return { ...DEFAULT_WORKSPACE_FILTERS };
  try {
    const key = `${WORKSPACE_FILTERS_PREFIX}${normalizeWorkspaceStorageKey(rootPath)}`;
    const raw = storage.getItem(key);
    if (!raw) return { ...DEFAULT_WORKSPACE_FILTERS };
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspaceFilters>;
    return {
      explorerFormat: parseFormatFilter(parsed.explorerFormat),
      kanbanPriority:
        typeof parsed.kanbanPriority === 'string'
          ? parsed.kanbanPriority
          : DEFAULT_WORKSPACE_FILTERS.kanbanPriority,
      assetFormat: parseFormatFilter(parsed.assetFormat),
      assetTag:
        typeof parsed.assetTag === 'string' && parsed.assetTag.trim() && parsed.assetTag !== 'all'
          ? parsed.assetTag
          : null,
      playtestViewMode: parsePlaytestViewMode(parsed.playtestViewMode),
      playtestBranch:
        typeof parsed.playtestBranch === 'string'
          ? parsed.playtestBranch
          : DEFAULT_WORKSPACE_FILTERS.playtestBranch,
    };
  } catch {
    return { ...DEFAULT_WORKSPACE_FILTERS };
  }
}

export function saveWorkspaceFilters(
  rootPath: string | null | undefined,
  patch: Partial<PersistedWorkspaceFilters>
): PersistedWorkspaceFilters {
  const merged: PersistedWorkspaceFilters = {
    ...loadWorkspaceFilters(rootPath),
    ...patch,
  };
  const storage = getSafeStorage();
  if (storage) {
    try {
      const key = `${WORKSPACE_FILTERS_PREFIX}${normalizeWorkspaceStorageKey(rootPath)}`;
      storage.setItem(key, JSON.stringify(merged));
    } catch {
      // Ignore storage quota / security errors gracefully
    }
  }
  return merged;
}
