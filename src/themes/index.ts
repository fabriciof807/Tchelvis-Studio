export type ThemeId =
  | 'studio-graphite'
  | 'tokyo-night'
  | 'gruvbox'
  | 'kanagawa'
  | 'github-dark';

export type ThemeSelection = ThemeId | `custom:${string}`;

export type ThemeColorKey = 'bg' | 'surface' | 'accent' | 'border' | 'text';

export type ThemeColorPalette = Record<ThemeColorKey, string>;

export type ThemeColorOverrides = Partial<ThemeColorPalette>;

export interface CustomThemePreset {
  id: string;
  name: string;
  baseTheme: ThemeId;
  colors: ThemeColorPalette;
  swatches: [string, string, string];
  createdAt: string;
}

export const THEME_STORAGE_KEY = 'game-hub:theme';
export const THEME_OVERRIDES_STORAGE_KEY = 'game-hub:theme-overrides';
export const THEME_PRESETS_STORAGE_KEY = 'game-hub:theme-presets';

export const THEME_BASE_PALETTES: Record<ThemeId, ThemeColorPalette> = {
  'studio-graphite': {
    bg: '#0e0f12',
    surface: '#14161b',
    accent: '#6e8bff',
    border: '#262932',
    text: '#d6dae3',
  },
  'tokyo-night': {
    bg: '#161722',
    surface: '#1b1d2b',
    accent: '#7aa2f7',
    border: '#2d324a',
    text: '#c0caf5',
  },
  gruvbox: {
    bg: '#1a1c1d',
    surface: '#232526',
    accent: '#fe8019',
    border: '#3c3836',
    text: '#ebdbb2',
  },
  kanagawa: {
    bg: '#181820',
    surface: '#1f1f28',
    accent: '#7e9cd8',
    border: '#343446',
    text: '#dcd7ba',
  },
  'github-dark': {
    bg: '#0d1117',
    surface: '#131820',
    accent: '#58a6ff',
    border: '#262e39',
    text: '#e6edf3',
  },
};

export const THEME_OPTIONS: Array<{
  id: ThemeId;
  name: string;
  swatches: [string, string, string];
}> = [
  { id: 'studio-graphite', name: 'Studio Graphite', swatches: ['#0e0f12', '#14161b', '#6e8bff'] },
  { id: 'tokyo-night', name: 'Tokyo Night', swatches: ['#161722', '#1b1d2b', '#7aa2f7'] },
  { id: 'gruvbox', name: 'Gruvbox', swatches: ['#1a1c1d', '#232526', '#fe8019'] },
  { id: 'kanagawa', name: 'Kanagawa', swatches: ['#181820', '#1f1f28', '#7e9cd8'] },
  { id: 'github-dark', name: 'GitHub Dark', swatches: ['#0d1117', '#131820', '#58a6ff'] },
];

const MANAGED_CSS_VARS = [
  '--hub-bg',
  '--hub-bg-elevated',
  '--hub-surface',
  '--hub-surface-2',
  '--hub-surface-3',
  '--hub-border',
  '--hub-border-subtle',
  '--hub-text',
  '--hub-text-bright',
  '--hub-muted',
  '--hub-accent',
  '--hub-accent-hover',
  '--hub-accent-glow',
  '--hub-on-accent',
  '--hub-code-bg',
] as const;

export function isThemeId(value: string | null | undefined): value is ThemeId {
  return (
    value === 'studio-graphite' ||
    value === 'tokyo-night' ||
    value === 'gruvbox' ||
    value === 'kanagawa' ||
    value === 'github-dark'
  );
}

export function isCustomThemeSelection(value: string | null | undefined): value is `custom:${string}` {
  return typeof value === 'string' && value.startsWith('custom:') && value.length > 7;
}

export function normalizeHexColor(input: string): string | null {
  const cleaned = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((ch) => ch + ch)
      .join('');
    return `#${expanded.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  return null;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const normalized = normalizeHexColor(hex) ?? '#000000';
  const raw = normalized.slice(1);
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(
    a.r * (1 - w) + b.r * w,
    a.g * (1 - w) + b.g * w,
    a.b * (1 - w) + b.b * w
  );
}

function rgbaFromHex(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${clamped})`;
}

export function deriveCustomCssVariables(
  overrides: ThemeColorOverrides,
  baseTheme: ThemeId
): Record<string, string> {
  const vars: Record<string, string> = {};
  const basePalette = THEME_BASE_PALETTES[baseTheme];
  const effectiveSurface = overrides.surface ?? basePalette.surface;
  const isLightSurface = relativeLuminance(effectiveSurface) > 0.58;

  if (overrides.bg) {
    vars['--hub-bg'] = overrides.bg;
    vars['--hub-code-bg'] = mixHex(overrides.bg, '#000000', isLightSurface ? 0.04 : 0.18);
  }

  if (overrides.surface) {
    vars['--hub-surface'] = overrides.surface;
    vars['--hub-bg-elevated'] = overrides.surface;
    const stepTarget = isLightSurface ? '#000000' : '#ffffff';
    vars['--hub-surface-2'] = mixHex(overrides.surface, stepTarget, isLightSurface ? 0.05 : 0.055);
    vars['--hub-surface-3'] = mixHex(overrides.surface, stepTarget, isLightSurface ? 0.1 : 0.11);
  }

  if (overrides.accent) {
    vars['--hub-accent'] = overrides.accent;
    const accentLum = relativeLuminance(overrides.accent);
    const hoverTarget = accentLum > 0.45 ? '#000000' : '#ffffff';
    vars['--hub-accent-hover'] = mixHex(overrides.accent, hoverTarget, 0.14);
    vars['--hub-accent-glow'] = rgbaFromHex(overrides.accent, 0.18);
    vars['--hub-on-accent'] = accentLum > 0.56 ? '#111318' : '#ffffff';
  }

  if (overrides.border) {
    vars['--hub-border'] = overrides.border;
    vars['--hub-border-subtle'] = rgbaFromHex(overrides.border, 0.5);
  }

  if (overrides.text) {
    vars['--hub-text'] = overrides.text;
    const brightTarget = relativeLuminance(overrides.text) > 0.4 ? '#ffffff' : '#000000';
    vars['--hub-text-bright'] = mixHex(overrides.text, brightTarget, 0.45);
    vars['--hub-muted'] = mixHex(overrides.text, effectiveSurface, 0.42);
  }

  return vars;
}

export function getInitialCustomThemePresets(): CustomThemePreset[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(THEME_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: CustomThemePreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : '';
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : '';
      const baseTheme: ThemeId = isThemeId(obj.baseTheme as string)
        ? (obj.baseTheme as ThemeId)
        : 'studio-graphite';
      const rawColors = obj.colors as Record<string, unknown> | undefined;
      if (!id || !name || !rawColors) continue;
      const base = THEME_BASE_PALETTES[baseTheme];
      const colors: ThemeColorPalette = {
        bg: normalizeHexColor(String(rawColors.bg ?? '')) ?? base.bg,
        surface: normalizeHexColor(String(rawColors.surface ?? '')) ?? base.surface,
        accent: normalizeHexColor(String(rawColors.accent ?? '')) ?? base.accent,
        border: normalizeHexColor(String(rawColors.border ?? '')) ?? base.border,
        text: normalizeHexColor(String(rawColors.text ?? '')) ?? base.text,
      };
      valid.push({
        id,
        name,
        baseTheme,
        colors,
        swatches: [colors.bg, colors.surface, colors.accent],
        createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
      });
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveCustomThemePresetsToStorage(presets: CustomThemePreset[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // ignore storage errors
  }
}

export function getInitialThemeOverrides(): ThemeColorOverrides {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(THEME_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: ThemeColorOverrides = {};
    for (const key of ['bg', 'surface', 'accent', 'border', 'text'] as ThemeColorKey[]) {
      const hex = typeof parsed[key] === 'string' ? normalizeHexColor(parsed[key]) : null;
      if (hex) clean[key] = hex;
    }
    return clean;
  } catch {
    return {};
  }
}

export function findCustomPreset(
  selection: ThemeSelection,
  presets: CustomThemePreset[]
): CustomThemePreset | null {
  if (!isCustomThemeSelection(selection)) return null;
  const presetId = selection.slice('custom:'.length);
  return presets.find((p) => p.id === presetId) ?? null;
}

export function resolveBaseTheme(
  selection: ThemeSelection,
  presets: CustomThemePreset[]
): ThemeId {
  if (isThemeId(selection)) return selection;
  const preset = findCustomPreset(selection, presets);
  return preset ? preset.baseTheme : 'studio-graphite';
}

export function resolveEffectivePalette(
  selection: ThemeSelection,
  overrides: ThemeColorOverrides,
  presets: CustomThemePreset[]
): ThemeColorPalette {
  const preset = findCustomPreset(selection, presets);
  const base = preset ? preset.colors : THEME_BASE_PALETTES[resolveBaseTheme(selection, presets)];
  return {
    bg: overrides.bg ?? base.bg,
    surface: overrides.surface ?? base.surface,
    accent: overrides.accent ?? base.accent,
    border: overrides.border ?? base.border,
    text: overrides.text ?? base.text,
  };
}

export function getInitialThemeSelection(presets?: CustomThemePreset[]): ThemeSelection {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (isThemeId(saved)) {
        return saved;
      }
      if (isCustomThemeSelection(saved)) {
        const list = presets ?? getInitialCustomThemePresets();
        if (findCustomPreset(saved, list)) {
          return saved;
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return 'studio-graphite';
}

export function getInitialTheme(): ThemeId {
  const presets = getInitialCustomThemePresets();
  return resolveBaseTheme(getInitialThemeSelection(presets), presets);
}

export function applyThemeState(
  selection: ThemeSelection,
  overrides: ThemeColorOverrides,
  presets: CustomThemePreset[]
): void {
  const preset = findCustomPreset(selection, presets);
  const baseTheme = preset ? preset.baseTheme : isThemeId(selection) ? selection : 'studio-graphite';
  const mergedOverrides: ThemeColorOverrides = preset
    ? { ...preset.colors, ...overrides }
    : overrides;

  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = baseTheme;

    for (const varName of MANAGED_CSS_VARS) {
      root.style.removeProperty(varName);
    }

    const derived = deriveCustomCssVariables(mergedOverrides, baseTheme);
    for (const [varName, value] of Object.entries(derived)) {
      root.style.setProperty(varName, value);
    }

    const effectiveBg = mergedOverrides.bg ?? THEME_BASE_PALETTES[baseTheme].bg;
    root.style.colorScheme = relativeLuminance(effectiveBg) > 0.58 ? 'light' : 'dark';
  }

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preset ? selection : baseTheme);
      if (Object.keys(overrides).length > 0) {
        window.localStorage.setItem(THEME_OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
      } else {
        window.localStorage.removeItem(THEME_OVERRIDES_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function applyTheme(theme: ThemeId): void {
  applyThemeState(theme, {}, []);
}

export function hydrateInitialTheme(): void {
  const presets = getInitialCustomThemePresets();
  const selection = getInitialThemeSelection(presets);
  const overrides = getInitialThemeOverrides();
  applyThemeState(selection, overrides, presets);
}
