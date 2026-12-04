import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { SettingsModal } from '../components/SettingsModal';
import { useWorkspaceStore } from '../store/workspaceStore';
import {
  deriveCustomCssVariables,
  getInitialCustomThemePresets,
  normalizeHexColor,
  THEME_OVERRIDES_STORAGE_KEY,
  THEME_PRESETS_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from '../themes';

describe('Appearance tab, live color customization, and saved theme presets', () => {
  beforeEach(() => {
    window.localStorage.removeItem(THEME_STORAGE_KEY);
    window.localStorage.removeItem(THEME_OVERRIDES_STORAGE_KEY);
    window.localStorage.removeItem(THEME_PRESETS_STORAGE_KEY);
    document.documentElement.removeAttribute('style');
    document.documentElement.dataset.theme = 'studio-graphite';

    useWorkspaceStore.setState({
      locale: 'pt-BR',
      theme: 'studio-graphite',
      customThemeColors: {},
      customThemePresets: [],
      activeModalCount: 0,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('normalizes hex inputs and derives cohesive CSS tokens from the 5 core colors', () => {
    expect(normalizeHexColor('#f90')).toBe('#ff9900');
    expect(normalizeHexColor('6E8BFF')).toBe('#6e8bff');
    expect(normalizeHexColor('not-a-color')).toBeNull();

    const vars = deriveCustomCssVariables(
      {
        bg: '#101218',
        surface: '#191d26',
        accent: '#e87924',
        border: '#2e3444',
        text: '#e2e6ef',
      },
      'studio-graphite'
    );

    expect(vars['--hub-bg']).toBe('#101218');
    expect(vars['--hub-surface']).toBe('#191d26');
    expect(vars['--hub-bg-elevated']).toBe('#191d26');
    expect(vars['--hub-surface-2']).toBeTruthy();
    expect(vars['--hub-surface-3']).toBeTruthy();
    expect(vars['--hub-accent']).toBe('#e87924');
    expect(vars['--hub-accent-hover']).toBeTruthy();
    expect(vars['--hub-accent-glow']).toContain('rgba(');
    expect(vars['--hub-border']).toBe('#2e3444');
    expect(vars['--hub-border-subtle']).toContain('rgba(');
    expect(vars['--hub-text']).toBe('#e2e6ef');
    expect(vars['--hub-text-bright']).toBeTruthy();
    expect(vars['--hub-muted']).toBeTruthy();
  });

  it('renders General, Appearance, and Updates tabs and applies live color changes immediately', () => {
    const view = render(<SettingsModal open={true} onClose={() => {}} />);

    // Defaults to General tab (keeps Vim pointer toggle immediately accessible)
    expect(view.getByTestId('toggle-vim-pointer-indicator')).toBeTruthy();

    // Switch to Appearance tab
    fireEvent.click(view.getByTestId('settings-tab-appearance'));
    expect(view.getByTestId('appearance-theme-grid')).toBeTruthy();
    expect(view.getByTestId('appearance-preview-strip')).toBeTruthy();

    // Change accent color via color picker and background via hex input
    fireEvent.change(view.getByTestId('color-picker-accent'), {
      target: { value: '#e87924' },
    });
    fireEvent.change(view.getByTestId('color-hex-bg'), {
      target: { value: '#121016' },
    });

    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('#e87924');
    expect(document.documentElement.style.getPropertyValue('--hub-bg')).toBe('#121016');
    expect(useWorkspaceStore.getState().customThemeColors).toEqual({
      accent: '#e87924',
      bg: '#121016',
    });

    // Reset single color (bg)
    fireEvent.click(view.getByTestId('color-reset-bg'));
    expect(document.documentElement.style.getPropertyValue('--hub-bg')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('#e87924');

    // Reset all overrides back to base theme
    fireEvent.click(view.getByTestId('reset-theme-colors-btn'));
    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('');
    expect(useWorkspaceStore.getState().customThemeColors).toEqual({});

    // Switch to Updates tab
    fireEvent.click(view.getByTestId('settings-tab-updates'));
    expect(view.container.textContent).toContain('Stable');
  });

  it('saves custom presets alongside built-in themes, persists them, and falls back safely on delete', () => {
    const view = render(<SettingsModal open={true} onClose={() => {}} />);
    fireEvent.click(view.getByTestId('settings-tab-appearance'));

    // Start from Studio Graphite, customize accent + surface, and save as preset
    fireEvent.change(view.getByTestId('color-picker-accent'), {
      target: { value: '#22c55e' },
    });
    fireEvent.change(view.getByTestId('color-picker-surface'), {
      target: { value: '#16201c' },
    });

    fireEvent.change(view.getByTestId('preset-name-input'), {
      target: { value: 'Graphite Esmeralda' },
    });
    fireEvent.click(view.getByTestId('save-preset-btn'));

    const presets = useWorkspaceStore.getState().customThemePresets;
    expect(presets.length).toBe(1);
    const saved = presets[0];
    expect(saved.name).toBe('Graphite Esmeralda');
    expect(saved.baseTheme).toBe('studio-graphite');
    expect(saved.colors.accent).toBe('#22c55e');
    expect(saved.colors.surface).toBe('#16201c');
    expect(useWorkspaceStore.getState().theme).toBe(`custom:${saved.id}`);

    // Persisted in localStorage and visible in the same grid as Gruvbox / Tokyo Night
    expect(getInitialCustomThemePresets().map((p) => p.name)).toEqual(['Graphite Esmeralda']);
    expect(view.getByTestId(`theme-card-custom-${saved.id}`)).toBeTruthy();
    expect(view.getByTestId('theme-card-gruvbox')).toBeTruthy();
    expect(view.getByTestId('preset-saved-notice')).toBeTruthy();

    // Switch to Gruvbox, then switch back to the saved preset
    fireEvent.click(view.getByTestId('theme-card-gruvbox'));
    expect(document.documentElement.dataset.theme).toBe('gruvbox');
    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('');

    const presetCard = view.getByTestId(`theme-card-custom-${saved.id}`);
    fireEvent.click(presetCard.querySelector('.theme-card-select-area') as HTMLElement);
    expect(useWorkspaceStore.getState().theme).toBe(`custom:${saved.id}`);
    expect(document.documentElement.dataset.theme).toBe('studio-graphite');
    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('#22c55e');

    // Deleting active preset falls back safely to its baseTheme
    fireEvent.click(view.getByTestId(`delete-preset-${saved.id}`));
    expect(useWorkspaceStore.getState().customThemePresets.length).toBe(0);
    expect(useWorkspaceStore.getState().theme).toBe('studio-graphite');
    expect(document.documentElement.style.getPropertyValue('--hub-accent')).toBe('');
  });
});
