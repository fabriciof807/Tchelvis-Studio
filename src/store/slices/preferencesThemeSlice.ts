import { getInitialLocale, LOCALE_STORAGE_KEY } from '../../i18n';
import {
  applyThemeState,
  getInitialCustomThemePresets,
  getInitialThemeOverrides,
  getInitialThemeSelection,
  normalizeHexColor,
  resolveBaseTheme,
  resolveEffectivePalette,
  saveCustomThemePresetsToStorage,
  type CustomThemePreset,
  type ThemeColorOverrides,
  type ThemeSelection,
} from '../../themes';
import { ipc, type NvimAvailability, type UpdateChannel } from '../../types/ipc';
import type { PreferencesThemeSlice, WorkspaceSliceCreator } from './types';

const UPDATE_CHANNEL_KEY = 'game-hub:update-channel';
const DEFAULT_TEXT_EDITOR_KEY = 'game-hub:default-text-editor';
const OPEN_MARKDOWN_IN_NEOVIM_KEY = 'game-hub:open-markdown-in-neovim';
const VIM_MODE_KEY = 'game-hub:editor-vim-mode';
const REL_LINE_NUMBERS_KEY = 'game-hub:editor-relative-line-numbers';
const VIM_POINTER_INDICATOR_KEY = 'game-hub:editor-vim-pointer-indicator';

function getInitialDefaultTextEditor(): 'neovim' | 'builtin' {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(DEFAULT_TEXT_EDITOR_KEY);
      if (saved === 'neovim' || saved === 'builtin') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'neovim';
}

function getInitialBoolPref(key: string, fallback: boolean): boolean {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(key);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
  }
  return fallback;
}

function getInitialUpdateChannel(): UpdateChannel {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(UPDATE_CHANNEL_KEY);
      if (saved === 'nightly' || saved === 'stable') return saved;
    } catch {
      // ignore storage errors
    }
  }
  return 'stable';
}

export const createPreferencesThemeSlice: WorkspaceSliceCreator<PreferencesThemeSlice> = (
  set,
  get
) => ({
  locale: getInitialLocale(),
  setLocale: (locale) => {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore storage errors
    }
    set({ locale });
  },

  theme: getInitialThemeSelection(getInitialCustomThemePresets()),
  customThemeColors: getInitialThemeOverrides(),
  customThemePresets: getInitialCustomThemePresets(),

  setTheme: (theme) => {
    const presets = get().customThemePresets;
    applyThemeState(theme, {}, presets);
    set({ theme, customThemeColors: {} });
  },

  setCustomThemeColor: (key, hex) => {
    const normalized = normalizeHexColor(hex);
    if (!normalized) return;
    const { theme, customThemeColors, customThemePresets } = get();
    const nextOverrides: ThemeColorOverrides = {
      ...customThemeColors,
      [key]: normalized,
    };
    applyThemeState(theme, nextOverrides, customThemePresets);
    set({ customThemeColors: nextOverrides });
  },

  resetCustomThemeColor: (key) => {
    const { theme, customThemeColors, customThemePresets } = get();
    if (!(key in customThemeColors)) return;
    const nextOverrides: ThemeColorOverrides = { ...customThemeColors };
    delete nextOverrides[key];
    applyThemeState(theme, nextOverrides, customThemePresets);
    set({ customThemeColors: nextOverrides });
  },

  resetCustomThemeColors: () => {
    const { theme, customThemePresets } = get();
    applyThemeState(theme, {}, customThemePresets);
    set({ customThemeColors: {} });
  },

  saveCustomThemePreset: (name) => {
    const cleanName = name.trim();
    if (!cleanName) return null;
    const { theme, customThemeColors, customThemePresets } = get();
    const baseTheme = resolveBaseTheme(theme, customThemePresets);
    const colors = resolveEffectivePalette(theme, customThemeColors, customThemePresets);
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const id = `${slug || 'preset'}-${Date.now().toString(36)}`;
    const preset: CustomThemePreset = {
      id,
      name: cleanName,
      baseTheme,
      colors,
      swatches: [colors.bg, colors.surface, colors.accent],
      createdAt: new Date().toISOString(),
    };
    const nextPresets = [...customThemePresets, preset];
    saveCustomThemePresetsToStorage(nextPresets);
    const nextSelection: ThemeSelection = `custom:${id}`;
    applyThemeState(nextSelection, {}, nextPresets);
    set({
      customThemePresets: nextPresets,
      theme: nextSelection,
      customThemeColors: {},
    });
    return preset;
  },

  deleteCustomThemePreset: (id) => {
    const { theme, customThemeColors, customThemePresets } = get();
    const target = customThemePresets.find((p) => p.id === id);
    if (!target) return;
    const nextPresets = customThemePresets.filter((p) => p.id !== id);
    saveCustomThemePresetsToStorage(nextPresets);
    if (theme === `custom:${id}`) {
      const fallback: ThemeSelection = target.baseTheme;
      applyThemeState(fallback, {}, nextPresets);
      set({
        customThemePresets: nextPresets,
        theme: fallback,
        customThemeColors: {},
      });
    } else {
      applyThemeState(theme, customThemeColors, nextPresets);
      set({ customThemePresets: nextPresets });
    }
  },

  updateChannel: getInitialUpdateChannel(),
  setUpdateChannel: (updateChannel) => {
    try {
      window.localStorage.setItem(UPDATE_CHANNEL_KEY, updateChannel);
    } catch {
      // ignore storage errors
    }
    set({ updateChannel });
  },

  defaultTextEditor: getInitialDefaultTextEditor(),
  openMarkdownInNeovim: getInitialBoolPref(OPEN_MARKDOWN_IN_NEOVIM_KEY, false),
  nvimAvailability: null,

  setDefaultTextEditor: (engine) => {
    try {
      window.localStorage.setItem(DEFAULT_TEXT_EDITOR_KEY, engine);
    } catch {
      // ignore storage errors
    }
    set({ defaultTextEditor: engine });
  },

  setOpenMarkdownInNeovim: (enabled) => {
    try {
      window.localStorage.setItem(OPEN_MARKDOWN_IN_NEOVIM_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ openMarkdownInNeovim: enabled });
  },

  refreshNvimAvailability: async () => {
    try {
      const status = await ipc.checkNvimAvailable();
      set({ nvimAvailability: status });
      return status;
    } catch {
      const fallback: NvimAvailability = {
        available: false,
        editor_name: null,
        bin_path: null,
        version: null,
        fallback_used: false,
      };
      set({ nvimAvailability: fallback });
      return fallback;
    }
  },

  editorVimMode: getInitialBoolPref(VIM_MODE_KEY, false),
  editorRelativeLineNumbers: getInitialBoolPref(REL_LINE_NUMBERS_KEY, false),
  editorVimPointerIndicator: getInitialBoolPref(VIM_POINTER_INDICATOR_KEY, true),

  setEditorVimMode: (enabled) => {
    try {
      window.localStorage.setItem(VIM_MODE_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorVimMode: enabled });
  },

  toggleEditorVimMode: () => {
    const next = !get().editorVimMode;
    get().setEditorVimMode(next);
  },

  setEditorRelativeLineNumbers: (enabled) => {
    try {
      window.localStorage.setItem(REL_LINE_NUMBERS_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorRelativeLineNumbers: enabled });
  },

  setEditorVimPointerIndicator: (enabled) => {
    try {
      window.localStorage.setItem(VIM_POINTER_INDICATOR_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    set({ editorVimPointerIndicator: enabled });
  },
});
