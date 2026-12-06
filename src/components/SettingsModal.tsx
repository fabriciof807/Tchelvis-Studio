import React, { useEffect, useMemo, useRef, useState } from 'react';
import pkg from '../../package.json';
import {
  ipc,
  type UpdateApplyResult,
  type UpdateChannel,
  type UpdateCheckResult,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { LOCALE_OPTIONS, type Locale } from '../i18n';
import { useI18n } from '../i18n/useI18n';
import {
  normalizeHexColor,
  resolveEffectivePalette,
  THEME_OPTIONS,
  type ThemeColorKey,
} from '../themes';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CloseIcon,
  CodeIcon,
  DownloadIcon,
  GlobeIcon,
  PaletteIcon,
  PlusIcon,
  RefreshIcon,
  SettingsIcon,
  SlidersIcon,
  TerminalIcon,
  TrashIcon,
} from './Icons';
import { LoopModelsManager } from './LoopModelsManager';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

type SettingsTabId = 'general' | 'appearance' | 'models' | 'updates';

const COLOR_FIELDS: Array<{
  key: ThemeColorKey;
  labelKey:
    | 'settings.colorBg'
    | 'settings.colorSurface'
    | 'settings.colorAccent'
    | 'settings.colorBorder'
    | 'settings.colorText';
  descKey:
    | 'settings.colorBgDesc'
    | 'settings.colorSurfaceDesc'
    | 'settings.colorAccentDesc'
    | 'settings.colorBorderDesc'
    | 'settings.colorTextDesc';
}> = [
  { key: 'bg', labelKey: 'settings.colorBg', descKey: 'settings.colorBgDesc' },
  { key: 'surface', labelKey: 'settings.colorSurface', descKey: 'settings.colorSurfaceDesc' },
  { key: 'accent', labelKey: 'settings.colorAccent', descKey: 'settings.colorAccentDesc' },
  { key: 'border', labelKey: 'settings.colorBorder', descKey: 'settings.colorBorderDesc' },
  { key: 'text', labelKey: 'settings.colorText', descKey: 'settings.colorTextDesc' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const { locale, setLocale, t } = useI18n();
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);
  const updateChannel = useWorkspaceStore((s) => s.updateChannel);
  const setUpdateChannel = useWorkspaceStore((s) => s.setUpdateChannel);
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const theme = useWorkspaceStore((s) => s.theme);
  const customThemeColors = useWorkspaceStore((s) => s.customThemeColors);
  const customThemePresets = useWorkspaceStore((s) => s.customThemePresets);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const setCustomThemeColor = useWorkspaceStore((s) => s.setCustomThemeColor);
  const resetCustomThemeColor = useWorkspaceStore((s) => s.resetCustomThemeColor);
  const resetCustomThemeColors = useWorkspaceStore((s) => s.resetCustomThemeColors);
  const saveCustomThemePreset = useWorkspaceStore((s) => s.saveCustomThemePreset);
  const deleteCustomThemePreset = useWorkspaceStore((s) => s.deleteCustomThemePreset);
  const tchelvisSyncStatus = useWorkspaceStore((s) => s.tchelvisSyncStatus);
  const syncingTchelvis = useWorkspaceStore((s) => s.syncingTchelvis);
  const syncTchelvisLoops = useWorkspaceStore((s) => s.syncTchelvisLoops);
  const editorVimPointerIndicator = useWorkspaceStore((s) => s.editorVimPointerIndicator);
  const setEditorVimPointerIndicator = useWorkspaceStore((s) => s.setEditorVimPointerIndicator);
  const defaultTextEditor = useWorkspaceStore((s) => s.defaultTextEditor);
  const setDefaultTextEditor = useWorkspaceStore((s) => s.setDefaultTextEditor);
  const openMarkdownInNeovim = useWorkspaceStore((s) => s.openMarkdownInNeovim);
  const setOpenMarkdownInNeovim = useWorkspaceStore((s) => s.setOpenMarkdownInNeovim);
  const nvimAvailability = useWorkspaceStore((s) => s.nvimAvailability);
  const refreshNvimAvailability = useWorkspaceStore((s) => s.refreshNvimAvailability);

  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [presetName, setPresetName] = useState('');
  const [presetNotice, setPresetNotice] = useState<string | null>(null);
  const [hexDrafts, setHexDrafts] = useState<Partial<Record<ThemeColorKey, string>>>({});

  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [confirmingRestart, setConfirmingRestart] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [applyResult, setApplyResult] = useState<UpdateApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const checkRequestIdRef = useRef(0);
  const checkTimeoutRef = useRef<number | null>(null);

  const effectivePalette = useMemo(
    () => resolveEffectivePalette(theme, customThemeColors, customThemePresets),
    [theme, customThemeColors, customThemePresets]
  );

  const hasOverrides = Object.keys(customThemeColors).length > 0;

  useEffect(() => {
    setHexDrafts({});
  }, [theme]);

  const clearCheckTimer = () => {
    if (checkTimeoutRef.current !== null) {
      window.clearTimeout(checkTimeoutRef.current);
      checkTimeoutRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearCheckTimer();
      checkRequestIdRef.current += 1;
      void ipc.cancelUpdateCheck();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    incrementModalCount();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      decrementModalCount();
    };
  }, [open, onClose, incrementModalCount, decrementModalCount]);

  if (!open) return null;

  const runCheckForChannel = async (channel: UpdateChannel) => {
    clearCheckTimer();
    const reqId = ++checkRequestIdRef.current;
    setChecking(true);
    setError(null);
    setApplyResult(null);
    setConfirmingRestart(false);

    const UPDATE_CHECK_TIMEOUT_MS = 30_000;
    const timeoutPromise = new Promise<never>((_, reject) => {
      checkTimeoutRef.current = window.setTimeout(() => {
        void ipc.cancelUpdateCheck();
        reject(new Error(t('settings.checkTimeout')));
      }, UPDATE_CHECK_TIMEOUT_MS);
    });

    try {
      const res = await Promise.race([ipc.checkForUpdates(channel), timeoutPromise]);
      if (reqId !== checkRequestIdRef.current) return;
      setCheckResult(res);
    } catch (err) {
      if (reqId !== checkRequestIdRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      clearCheckTimer();
      if (reqId === checkRequestIdRef.current) {
        setChecking(false);
      }
    }
  };

  const handleCancelCheck = () => {
    clearCheckTimer();
    checkRequestIdRef.current += 1;
    void ipc.cancelUpdateCheck();
    setChecking(false);
    setError(t('settings.checkCancelled'));
  };

  const handleSelectChannel = (channel: UpdateChannel) => {
    setUpdateChannel(channel);
    setCheckResult(null);
    setApplyResult(null);
    setConfirmingRestart(false);
    setError(null);
    void runCheckForChannel(channel);
  };

  const handleCheckUpdates = () => runCheckForChannel(updateChannel);

  const handleApplyUpdate = async () => {
    setUpdating(true);
    setError(null);
    setConfirmingRestart(false);
    try {
      const res = await ipc.applyUpdate(updateChannel);
      setApplyResult(res);
      if (res.updated) {
        const refreshed = await ipc.checkForUpdates(updateChannel).catch(() => null);
        if (refreshed) setCheckResult(refreshed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdating(false);
    }
  };

  const handleConfirmRestart = async () => {
    try {
      await ipc.restartApp();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setConfirmingRestart(false);
    }
  };

  const handleColorPickerChange = (key: ThemeColorKey, value: string) => {
    setPresetNotice(null);
    setHexDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setCustomThemeColor(key, value);
  };

  const handleHexInputChange = (key: ThemeColorKey, rawValue: string) => {
    setPresetNotice(null);
    setHexDrafts((prev) => ({ ...prev, [key]: rawValue }));
    const normalized = normalizeHexColor(rawValue);
    if (normalized) {
      setCustomThemeColor(key, normalized);
    }
  };

  const handleHexInputBlur = (key: ThemeColorKey) => {
    setHexDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSavePreset = (e: React.FormEvent) => {
    e.preventDefault();
    const created = saveCustomThemePreset(presetName);
    if (created) {
      setPresetName('');
      setHexDrafts({});
      setPresetNotice(t('settings.presetSaved', { name: created.name }));
    }
  };

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div
        className="settings-modal settings-modal-tabbed"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.title')}
      >
        <div className="lightbox-header">
          <div className="lightbox-title-group">
            <SettingsIcon size={16} />
            <span className="lightbox-title">{t('settings.title')}</span>
            <span className="settings-version-meta">v{pkg.version}</span>
          </div>
          <button
            type="button"
            className="btn-icon-xs"
            onClick={onClose}
            title={t('settings.close')}
            aria-label={t('settings.close')}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="settings-tabs-bar" role="tablist" aria-label={t('settings.title')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'general'}
            data-testid="settings-tab-general"
            className={`settings-tab-btn ${activeTab === 'general' ? 'active' : ''}`}
            onClick={() => setActiveTab('general')}
          >
            <SettingsIcon size={13} />
            <span>{t('settings.tabGeneral')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'appearance'}
            data-testid="settings-tab-appearance"
            className={`settings-tab-btn ${activeTab === 'appearance' ? 'active' : ''}`}
            onClick={() => setActiveTab('appearance')}
          >
            <PaletteIcon size={13} />
            <span>{t('settings.tabAppearance')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'models'}
            data-testid="settings-tab-models"
            className={`settings-tab-btn ${activeTab === 'models' ? 'active' : ''}`}
            onClick={() => setActiveTab('models')}
          >
            <SlidersIcon size={13} />
            <span>{t('settings.tabModels')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'updates'}
            data-testid="settings-tab-updates"
            className={`settings-tab-btn ${activeTab === 'updates' ? 'active' : ''}`}
            onClick={() => setActiveTab('updates')}
          >
            <DownloadIcon size={13} />
            <span>{t('settings.tabUpdates')}</span>
          </button>
        </div>

        <div className="settings-body">
          {activeTab === 'general' && (
            <>
              {/* Language Section */}
              <section className="settings-section">
                <div className="settings-lang-row">
                  <div>
                    <h3 className="inline-icon-text">
                      <GlobeIcon size={15} />
                      <span>{t('settings.languageTitle')}</span>
                    </h3>
                    <p className="muted-text">{t('settings.languageDesc')}</p>
                  </div>
                  <select
                    className="select-sm"
                    aria-label={t('settings.languageLabel')}
                    value={locale}
                    onChange={(e) => setLocale(e.target.value as Locale)}
                  >
                    {LOCALE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </section>

              {/* Editor (Neovim PTY & Built-in) Section */}
              <section className="settings-section">
                <div className="settings-lang-row">
                  <div>
                    <h3 className="inline-icon-text">
                      <TerminalIcon size={15} />
                      <span>{t('settings.defaultEditorTitle')}</span>
                    </h3>
                    <p className="muted-text">{t('settings.defaultEditorDesc')}</p>
                    <p className="muted-text pi-settings-status" data-testid="settings-nvim-status">
                      {nvimAvailability?.available
                        ? t('settings.nvimDetected', {
                            version:
                              nvimAvailability.version ??
                              nvimAvailability.editor_name ??
                              'nvim',
                            path: nvimAvailability.bin_path ?? 'nvim',
                          })
                        : t('settings.nvimNotFound')}
                    </p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <select
                      className="select-sm"
                      aria-label={t('settings.defaultEditorTitle')}
                      data-testid="select-default-text-editor"
                      value={defaultTextEditor}
                      onChange={(e) =>
                        setDefaultTextEditor(e.target.value as 'neovim' | 'builtin')
                      }
                    >
                      <option value="neovim">{t('settings.editorOptionNeovim')}</option>
                      <option value="builtin">{t('settings.editorOptionBuiltin')}</option>
                    </select>
                    <button
                      type="button"
                      className="btn-icon-xs"
                      onClick={() => void refreshNvimAvailability()}
                      title={t('settings.recheckNvim')}
                      aria-label={t('settings.recheckNvim')}
                    >
                      <RefreshIcon size={13} />
                    </button>
                  </div>
                </div>

                <div className="settings-lang-row" style={{ marginTop: 12 }}>
                  <div>
                    <h3 className="inline-icon-text">
                      <CodeIcon size={15} />
                      <span>{t('settings.markdownInNeovimTitle')}</span>
                    </h3>
                    <p className="muted-text">{t('settings.markdownInNeovimDesc')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={openMarkdownInNeovim}
                    aria-label={t('settings.markdownInNeovimTitle')}
                    data-testid="toggle-markdown-in-neovim"
                    className={`toggle-switch ${openMarkdownInNeovim ? 'checked' : ''}`}
                    onClick={() => setOpenMarkdownInNeovim(!openMarkdownInNeovim)}
                    title={openMarkdownInNeovim ? t('settings.toggleOn') : t('settings.toggleOff')}
                  >
                    <span className="toggle-switch-track" aria-hidden="true">
                      <span className="toggle-switch-thumb" />
                    </span>
                  </button>
                </div>

                <div className="settings-lang-row" style={{ marginTop: 12 }}>
                  <div>
                    <h3 className="inline-icon-text">
                      <CodeIcon size={15} />
                      <span>{t('settings.vimPointerTitle')}</span>
                    </h3>
                    <p className="muted-text">{t('settings.vimPointerDesc')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editorVimPointerIndicator}
                    aria-label={t('settings.vimPointerTitle')}
                    data-testid="toggle-vim-pointer-indicator"
                    className={`toggle-switch ${editorVimPointerIndicator ? 'checked' : ''}`}
                    onClick={() => setEditorVimPointerIndicator(!editorVimPointerIndicator)}
                    title={
                      editorVimPointerIndicator
                        ? t('settings.toggleOn')
                        : t('settings.toggleOff')
                    }
                  >
                    <span className="toggle-switch-track" aria-hidden="true">
                      <span className="toggle-switch-thumb" />
                    </span>
                  </button>
                </div>
              </section>

              {/* Pi Durable Provider Section */}
              <section className="settings-section">
                <div className="settings-lang-row">
                  <div>
                    <h3>{t('piSetup.settingsTitle')}</h3>
                    <p className="muted-text">{t('piSetup.settingsDesc')}</p>
                    <p className="muted-text pi-settings-status">
                      {piSetupStatus?.provider_ready && piSetupStatus.active_provider
                        ? t('piSetup.settingsStatusReady', {
                            provider: piSetupStatus.active_provider,
                            model: piSetupStatus.active_model ?? 'default',
                          })
                        : t('piSetup.settingsStatusOffline')}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost-xs"
                    onClick={() => {
                      const st = useWorkspaceStore.getState();
                      if (st.rightCollapsed) {
                        st.toggleRight();
                      }
                      st.setPiSetupOpen(true);
                      onClose();
                    }}
                  >
                    {t('piSetup.settingsConfigureBtn')}
                  </button>
                </div>
              </section>
            </>
          )}

          {activeTab === 'appearance' && (
            <>
              {/* Unified Built-in Themes & Saved Presets Section */}
              <section className="settings-section">
                <div className="appearance-section-head">
                  <div>
                    <h3 className="inline-icon-text">
                      <PaletteIcon size={15} />
                      <span>{t('settings.themeTitle')}</span>
                      {hasOverrides && (
                        <span className="appearance-modified-meta">
                          · {t('settings.appearanceCustomModified')}
                        </span>
                      )}
                    </h3>
                    <p className="muted-text">{t('settings.themeDesc')}</p>
                  </div>
                </div>

                <div className="theme-grid" data-testid="appearance-theme-grid">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`theme-card-${opt.id}`}
                      className={`theme-card ${theme === opt.id ? 'active' : ''}`}
                      onClick={() => {
                        setPresetNotice(null);
                        setTheme(opt.id);
                      }}
                    >
                      <span className="theme-swatches" aria-hidden="true">
                        {opt.swatches.map((hex, i) => (
                          <span key={i} className="theme-swatch" style={{ backgroundColor: hex }} />
                        ))}
                      </span>
                      <span className="theme-name">{opt.name}</span>
                    </button>
                  ))}

                  {customThemePresets.map((preset) => {
                    const selectionId = `custom:${preset.id}` as const;
                    const isActive = theme === selectionId;
                    return (
                      <div
                        key={preset.id}
                        className={`theme-card theme-card-custom ${isActive ? 'active' : ''}`}
                        data-testid={`theme-card-custom-${preset.id}`}
                      >
                        <button
                          type="button"
                          className="theme-card-select-area"
                          onClick={() => {
                            setPresetNotice(null);
                            setTheme(selectionId);
                          }}
                        >
                          <span className="theme-swatches" aria-hidden="true">
                            {preset.swatches.map((hex, i) => (
                              <span
                                key={i}
                                className="theme-swatch"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </span>
                          <span className="theme-name">{preset.name}</span>
                        </button>
                        <button
                          type="button"
                          className="theme-card-delete-btn"
                          data-testid={`delete-preset-${preset.id}`}
                          aria-label={t('settings.deletePreset', { name: preset.name })}
                          title={t('settings.deletePreset', { name: preset.name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPresetNotice(null);
                            deleteCustomThemePreset(preset.id);
                          }}
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Live Color Customizer & Preset Saver */}
              <section className="settings-section">
                <div className="appearance-section-head">
                  <div>
                    <h3>{t('settings.appearanceColorsTitle')}</h3>
                    <p className="muted-text">{t('settings.appearanceColorsDesc')}</p>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost-xs inline-icon-btn"
                    data-testid="reset-theme-colors-btn"
                    disabled={!hasOverrides}
                    onClick={() => {
                      setPresetNotice(null);
                      setHexDrafts({});
                      resetCustomThemeColors();
                    }}
                  >
                    <RefreshIcon size={12} />
                    <span>{t('settings.resetBaseTheme')}</span>
                  </button>
                </div>

                {/* Live Mini Preview Strip */}
                <div
                  className="appearance-preview-strip"
                  data-testid="appearance-preview-strip"
                  style={{
                    backgroundColor: effectivePalette.bg,
                    borderColor: effectivePalette.border,
                    color: effectivePalette.text,
                  }}
                >
                  <div
                    className="appearance-preview-box"
                    style={{
                      backgroundColor: effectivePalette.surface,
                      borderColor: effectivePalette.border,
                    }}
                  >
                    <div className="appearance-preview-copy">
                      <span
                        className="appearance-preview-title"
                        style={{ color: effectivePalette.text }}
                      >
                        {t('settings.previewLabel')}
                      </span>
                      <span className="appearance-preview-meta">
                        {effectivePalette.bg.toUpperCase()} · {effectivePalette.surface.toUpperCase()} ·{' '}
                        {effectivePalette.accent.toUpperCase()}
                      </span>
                    </div>
                    <span
                      className="appearance-preview-cta"
                      style={{ backgroundColor: effectivePalette.accent }}
                    >
                      {t('settings.previewAction')}
                    </span>
                  </div>
                </div>

                <div className="appearance-color-list">
                  {COLOR_FIELDS.map((field) => {
                    const currentHex = effectivePalette[field.key];
                    const draft = hexDrafts[field.key];
                    const displayValue = draft !== undefined ? draft : currentHex.toUpperCase();
                    const isInvalid = draft !== undefined && normalizeHexColor(draft) === null;
                    const isModified = field.key in customThemeColors;

                    return (
                      <div key={field.key} className="appearance-color-row">
                        <div className="appearance-color-info">
                          <span className="appearance-color-label">{t(field.labelKey)}</span>
                          <span className="appearance-color-desc">{t(field.descKey)}</span>
                        </div>
                        <div className="appearance-color-controls">
                          <label className="appearance-swatch-trigger" aria-label={t(field.labelKey)}>
                            <input
                              type="color"
                              className="appearance-color-picker"
                              data-testid={`color-picker-${field.key}`}
                              value={currentHex}
                              onChange={(e) => handleColorPickerChange(field.key, e.target.value)}
                            />
                            <span
                              className="appearance-swatch-preview"
                              style={{ backgroundColor: currentHex }}
                            />
                          </label>
                          <input
                            type="text"
                            className={`appearance-hex-input ${isInvalid ? 'invalid' : ''}`}
                            data-testid={`color-hex-${field.key}`}
                            aria-label={`${t(field.labelKey)} hex`}
                            value={displayValue}
                            maxLength={7}
                            spellCheck={false}
                            onChange={(e) => handleHexInputChange(field.key, e.target.value)}
                            onBlur={() => handleHexInputBlur(field.key)}
                          />
                          <button
                            type="button"
                            className="btn-icon-xs appearance-color-reset-btn"
                            data-testid={`color-reset-${field.key}`}
                            disabled={!isModified}
                            title={t('settings.colorResetSingle')}
                            aria-label={t('settings.colorResetSingle')}
                            onClick={() => {
                              setHexDrafts((prev) => {
                                const next = { ...prev };
                                delete next[field.key];
                                return next;
                              });
                              resetCustomThemeColor(field.key);
                            }}
                          >
                            <RefreshIcon size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <form className="appearance-preset-form" onSubmit={handleSavePreset}>
                  <input
                    type="text"
                    className="welcome-input appearance-preset-input"
                    data-testid="preset-name-input"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder={t('settings.savePresetPlaceholder')}
                    maxLength={40}
                  />
                  <button
                    type="submit"
                    className="btn-primary-sm inline-icon-btn"
                    data-testid="save-preset-btn"
                    disabled={!presetName.trim()}
                  >
                    <PlusIcon size={13} />
                    <span>{t('settings.savePresetBtn')}</span>
                  </button>
                </form>

                {presetNotice && (
                  <div className="appearance-preset-notice inline-icon-text" data-testid="preset-saved-notice">
                    <CheckCircleIcon size={13} />
                    <span>{presetNotice}</span>
                  </div>
                )}
              </section>
            </>
          )}

          {activeTab === 'models' && (
            <section className="settings-section">
              <LoopModelsManager />
            </section>
          )}

          {activeTab === 'updates' && (
            <section className="settings-section">
              <div className="settings-section-header">
                <div>
                  <h3>{t('settings.updatesTitle')}</h3>
                  <p className="muted-text">{t('settings.updatesDesc')}</p>
                </div>

                <div className="channel-selector-block">
                  <div className="channel-selector-row">
                    <span className="muted-text">{t('settings.channelLabel')}</span>
                    <div className="segmented-control">
                      <button
                        type="button"
                        className={updateChannel === 'stable' ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => handleSelectChannel('stable')}
                        disabled={checking || updating}
                      >
                        {t('settings.channelStable')}
                      </button>
                      <button
                        type="button"
                        className={updateChannel === 'nightly' ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => handleSelectChannel('nightly')}
                        disabled={checking || updating}
                      >
                        {t('settings.channelNightly')}
                      </button>
                    </div>
                  </div>
                  <p className="muted-text">
                    {updateChannel === 'stable'
                      ? t('settings.channelStableDesc')
                      : t('settings.channelNightlyDesc')}
                  </p>
                </div>

                <div className="settings-actions-row">
                  <button
                    type="button"
                    className="btn-ghost-sm inline-icon-btn"
                    onClick={() => void handleCheckUpdates()}
                    disabled={checking || updating}
                  >
                    <RefreshIcon size={13} className={checking ? 'spin' : undefined} />
                    <span>{checking ? t('settings.checking') : t('settings.checkUpdates')}</span>
                  </button>
                  {checking && (
                    <button
                      type="button"
                      className="btn-ghost-sm inline-icon-btn"
                      onClick={handleCancelCheck}
                    >
                      <CloseIcon size={13} />
                      <span>{t('settings.cancelCheck')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary-sm inline-icon-btn"
                    onClick={() => void handleApplyUpdate()}
                    disabled={
                      checking || updating || (checkResult !== null && !checkResult.update_available)
                    }
                  >
                    <DownloadIcon size={13} />
                    <span>{updating ? t('settings.updating') : t('settings.applyUpdate')}</span>
                  </button>
                </div>
              </div>

              {error && (
                <div className="banner-error settings-banner">
                  <span className="inline-icon-text">
                    <AlertCircleIcon size={14} />
                    <span>{error}</span>
                  </span>
                </div>
              )}

              {checkResult && (
                <div className="update-status-card">
                  <div className="update-meta-grid">
                    <span className="sandbox-badge">
                      {checkResult.channel.toUpperCase()} ·{' '}
                      {checkResult.source === 'github-release'
                        ? t('settings.sourceRelease')
                        : t('settings.sourceGit')}
                    </span>
                    {checkResult.release_tag && (
                      <div>
                        <span className="muted-text">Tag:</span>{' '}
                        <code>{checkResult.release_tag}</code>
                      </div>
                    )}
                    <div>
                      <span className="muted-text">{t('settings.branch')}</span>{' '}
                      <code>{checkResult.branch}</code>
                    </div>
                    <div>
                      <span className="muted-text">{t('settings.local')}</span>{' '}
                      <code>{checkResult.current_commit}</code>
                    </div>
                    <div>
                      <span className="muted-text">{t('settings.remote')}</span>{' '}
                      <code>{checkResult.remote_commit}</code>
                    </div>
                  </div>
                  <div className="muted-text">
                    {t('settings.repo')} <code>{checkResult.repo_dir}</code>
                  </div>

                  {checkResult.update_available ? (
                    <div className="update-available-box">
                      <div className="inline-icon-text">
                        <DownloadIcon size={14} />
                        <strong>
                          {t('settings.updatesAvailable', { count: checkResult.commits_behind })}
                        </strong>
                      </div>
                      <ul className="update-changelog">
                        {checkResult.changelog.map((line, i) => (
                          <li key={i}>
                            <code>{line}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="update-uptodate-box inline-icon-text">
                      <CheckCircleIcon size={14} />
                      <span>{t('settings.upToDate')}</span>
                    </div>
                  )}
                </div>
              )}

              {applyResult && (
                <div className="update-apply-box">
                  <div className="update-apply-header">
                    <div className="inline-icon-text">
                      <CheckCircleIcon size={14} />
                      <span>{applyResult.message}</span>
                    </div>
                    {applyResult.updated && !confirmingRestart && (
                      <button
                        type="button"
                        className="btn-primary-sm inline-icon-btn"
                        onClick={() => setConfirmingRestart(true)}
                      >
                        <RefreshIcon size={13} />
                        <span>{t('settings.restartNow')}</span>
                      </button>
                    )}
                  </div>

                  {applyResult.updated && confirmingRestart && (
                    <div className="restart-confirm-box">
                      <span>{t('settings.restartConfirmPrompt')}</span>
                      <div className="banner-actions">
                        <button
                          type="button"
                          className="btn-primary-sm"
                          onClick={() => void handleConfirmRestart()}
                        >
                          {t('settings.restartConfirmBtn')}
                        </button>
                        <button
                          type="button"
                          className="btn-ghost-sm"
                          onClick={() => setConfirmingRestart(false)}
                        >
                          {t('settings.restartCancelBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {applyResult.changelog.length > 0 && (
                    <div className="update-applied-changelog">
                      <strong>{t('settings.appliedChanges')}</strong>
                      <ul className="update-changelog">
                        {applyResult.changelog.map((line, i) => (
                          <li key={i}>
                            <code>{line}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {applyResult.output_log && (
                    <details className="update-log-details">
                      <summary>{t('settings.viewLog')}</summary>
                      <pre className="update-log-pre">{applyResult.output_log}</pre>
                    </details>
                  )}
                </div>
              )}

              <div className="update-status-card">
                <div className="settings-section-header">
                  <div>
                    <h4>{t('settings.tchelvisEngineTitle')}</h4>
                    <p className="muted-text">{t('settings.tchelvisEngineDesc')}</p>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost-sm inline-icon-btn"
                    onClick={() => void syncTchelvisLoops(true)}
                    disabled={syncingTchelvis}
                  >
                    <RefreshIcon size={13} className={syncingTchelvis ? 'spin' : undefined} />
                    <span>
                      {syncingTchelvis ? t('loops.syncingTchelvis') : t('settings.tchelvisSyncNow')}
                    </span>
                  </button>
                </div>
                <div className="update-meta-grid">
                  <div>
                    <span className="muted-text">{t('settings.tchelvisInstalled')}</span>{' '}
                    <code>
                      {tchelvisSyncStatus?.installed_version
                        ? `v${tchelvisSyncStatus.installed_version}${
                            tchelvisSyncStatus.installed_commit
                              ? ` (${tchelvisSyncStatus.installed_commit})`
                              : ''
                          }`
                        : '—'}
                    </code>
                  </div>
                  <div>
                    <span className="muted-text">{t('settings.tchelvisInternal')}</span>{' '}
                    <code>
                      {tchelvisSyncStatus?.internal_synced_version
                        ? `v${tchelvisSyncStatus.internal_synced_version}${
                            tchelvisSyncStatus.internal_synced_commit
                              ? ` (${tchelvisSyncStatus.internal_synced_commit})`
                              : ''
                          }`
                        : '—'}
                    </code>
                  </div>
                </div>
                {tchelvisSyncStatus?.message && (
                  <div className="muted-text">{tchelvisSyncStatus.message}</div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
