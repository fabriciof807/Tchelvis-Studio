import React, { useEffect, useMemo, useState } from 'react';
import type { StageProviderId } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  buildProviderCatalogEntries,
  collectTchelvisWorkflowDefaults,
  STAGE_PROVIDER_IDS,
  type CatalogModelSource,
} from '../utils/loopModelCatalog';
import { InfoIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon } from './Icons';

export interface LoopModelsManagerProps {
  initialProvider?: StageProviderId;
  extraDefaultSpecs?: Array<string | null | undefined>;
  compact?: boolean;
}

const PROVIDER_LABELS: Record<StageProviderId, string> = {
  pi: 'Pi Durable (pi)',
  opencode: 'OpenCode',
  claude: 'Claude Code',
  agy: 'Antigravity',
};

export const LoopModelsManager: React.FC<LoopModelsManagerProps> = ({
  initialProvider = 'pi',
  extraDefaultSpecs = [],
  compact = false,
}) => {
  const { t } = useI18n();
  const loopWorkflows = useWorkspaceStore((s) => s.loopWorkflows);
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const loopModelPrefs = useWorkspaceStore((s) => s.loopModelPrefs);
  const providerDiscoveryCache = useWorkspaceStore((s) => s.providerDiscoveryCache);
  const discoverProviderModels = useWorkspaceStore((s) => s.discoverProviderModels);
  const toggleLoopModelEnabled = useWorkspaceStore((s) => s.toggleLoopModelEnabled);
  const setLoopModelsEnabledBatch = useWorkspaceStore((s) => s.setLoopModelsEnabledBatch);
  const addCustomLoopModel = useWorkspaceStore((s) => s.addCustomLoopModel);
  const removeCustomLoopModel = useWorkspaceStore((s) => s.removeCustomLoopModel);
  const resetLoopModelPrefs = useWorkspaceStore((s) => s.resetLoopModelPrefs);

  const [activeProvider, setActiveProvider] = useState<StageProviderId>(initialProvider);
  const [searchQuery, setSearchQuery] = useState('');
  const [customDraft, setCustomDraft] = useState('');

  useEffect(() => {
    setActiveProvider(initialProvider);
  }, [initialProvider]);

  useEffect(() => {
    void discoverProviderModels(activeProvider);
  }, [activeProvider, discoverProviderModels]);

  const tchelvisDefaultsByProvider = useMemo(
    () => collectTchelvisWorkflowDefaults(loopWorkflows, extraDefaultSpecs),
    [loopWorkflows, extraDefaultSpecs]
  );

  const entriesByProvider = useMemo(() => {
    const map = {} as Record<
      StageProviderId,
      ReturnType<typeof buildProviderCatalogEntries>
    >;
    for (const prov of STAGE_PROVIDER_IDS) {
      map[prov] = buildProviderCatalogEntries({
        provider: prov,
        prefs: loopModelPrefs,
        discovery: providerDiscoveryCache[prov]?.result ?? null,
        piSetup: prov === 'pi' ? piSetupStatus : null,
        tchelvisDefaults: tchelvisDefaultsByProvider[prov],
      });
    }
    return map;
  }, [loopModelPrefs, providerDiscoveryCache, piSetupStatus, tchelvisDefaultsByProvider]);

  const activeEntries = entriesByProvider[activeProvider];
  const discoveryEntry = providerDiscoveryCache[activeProvider];

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeEntries;
    return activeEntries.filter(
      (entry) =>
        entry.id.toLowerCase().includes(q) || entry.source.toLowerCase().includes(q)
    );
  }, [activeEntries, searchQuery]);

  const enabledCount = useMemo(
    () => activeEntries.filter((e) => e.enabled).length,
    [activeEntries]
  );

  const hasProviderOverrides =
    (loopModelPrefs.disabledModels[activeProvider]?.length ?? 0) > 0 ||
    (loopModelPrefs.customModels[activeProvider]?.length ?? 0) > 0;

  const formatSourceLabel = (source: CatalogModelSource): string => {
    switch (source) {
      case 'tchelvis':
        return t('loops.manageModelsSourceTchelvis');
      case 'custom':
        return t('loops.manageModelsSourceCustom');
      case 'cli':
        return t('loops.discoverySourceCli');
      case 'config':
        return t('loops.discoverySourceConfig');
      case 'hybrid':
        return t('loops.discoverySourceHybrid');
      case 'fallback':
        return t('loops.discoverySourceFallback');
    }
  };

  const addPlaceholder =
    activeProvider === 'pi'
      ? t('loops.manageModelsAddPlaceholderPi')
      : activeProvider === 'claude'
        ? t('loops.manageModelsAddPlaceholderClaude')
        : activeProvider === 'opencode'
          ? t('loops.manageModelsAddPlaceholderOpencode')
          : t('loops.manageModelsAddPlaceholderAgy');

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const added = addCustomLoopModel(activeProvider, customDraft);
    if (added) {
      setCustomDraft('');
    }
  };

  return (
    <div
      className={`loop-models-manager ${compact ? 'is-compact' : ''}`}
      data-testid="loop-models-manager"
    >
      <div className="loop-models-intro">
        <div>
          <h3>{t('loops.manageModelsTitle')}</h3>
          <p className="muted-text">{t('loops.manageModelsSubtitle')}</p>
        </div>
      </div>

      <div
        className="loop-models-provider-tabs"
        role="tablist"
        aria-label={t('loops.manageModelsTitle')}
      >
        {STAGE_PROVIDER_IDS.map((prov) => {
          const list = entriesByProvider[prov];
          const onCount = list.filter((item) => item.enabled).length;
          const isSelected = activeProvider === prov;
          return (
            <button
              key={prov}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`models-provider-tab-${prov}`}
              className={`loop-models-provider-tab ${isSelected ? 'active' : ''}`}
              onClick={() => {
                setActiveProvider(prov);
                setSearchQuery('');
              }}
            >
              <span>{PROVIDER_LABELS[prov]}</span>
              <span className="loop-models-tab-count">
                {onCount}/{list.length}
              </span>
            </button>
          );
        })}
      </div>

      {activeProvider === 'claude' && (
        <div className="loop-models-info-note" data-testid="models-claude-hint">
          <InfoIcon size={13} />
          <span>{t('loops.manageModelsClaudeHint')}</span>
        </div>
      )}

      <div className="loop-models-toolbar">
        <div className="loop-models-search-box">
          <SearchIcon size={13} className="loop-models-search-icon" />
          <input
            type="text"
            className="loop-input-sm loop-models-search-input"
            data-testid="models-manager-search"
            placeholder={t('loops.manageModelsSearch')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <div className="loop-models-toolbar-actions">
          <button
            type="button"
            className="btn-ghost-xs inline-icon-btn"
            data-testid="models-manager-refresh-btn"
            disabled={Boolean(discoveryEntry?.loading)}
            onClick={() => void discoverProviderModels(activeProvider, true)}
            title={t('loops.refreshModelsTooltip')}
          >
            <RefreshIcon
              size={12}
              className={discoveryEntry?.loading ? 'spin' : undefined}
            />
            <span>{t('loops.refresh')}</span>
          </button>
          <button
            type="button"
            className="btn-ghost-xs"
            data-testid="models-manager-enable-all"
            disabled={filteredEntries.length === 0}
            onClick={() =>
              setLoopModelsEnabledBatch(
                activeProvider,
                filteredEntries.map((e) => e.id),
                true
              )
            }
          >
            {t('loops.manageModelsEnableAll')}
          </button>
          <button
            type="button"
            className="btn-ghost-xs"
            data-testid="models-manager-disable-all"
            disabled={filteredEntries.length === 0}
            onClick={() =>
              setLoopModelsEnabledBatch(
                activeProvider,
                filteredEntries.map((e) => e.id),
                false
              )
            }
          >
            {t('loops.manageModelsDisableAll')}
          </button>
        </div>
      </div>

      <form className="loop-models-add-form" onSubmit={handleAddCustom}>
        <input
          type="text"
          className="loop-input-sm loop-models-add-input"
          data-testid="models-manager-add-input"
          placeholder={addPlaceholder}
          value={customDraft}
          onChange={(e) => setCustomDraft(e.target.value)}
          spellCheck={false}
        />
        <button
          type="submit"
          className="btn-primary-sm inline-icon-btn"
          data-testid="models-manager-add-btn"
          disabled={!customDraft.trim()}
        >
          <PlusIcon size={13} />
          <span>{t('loops.manageModelsAddBtn')}</span>
        </button>
      </form>

      <div className="loop-models-list" data-testid="models-manager-list">
        {filteredEntries.length === 0 ? (
          <div className="loop-models-empty">{t('loops.manageModelsEmpty')}</div>
        ) : (
          filteredEntries.map((entry) => (
            <div
              key={entry.id}
              className={`loop-models-row ${entry.enabled ? '' : 'is-disabled'}`}
              data-testid={`model-catalog-row-${entry.id}`}
            >
              <div className="loop-models-row-main">
                <span className="loop-models-row-id" title={entry.id}>
                  {entry.id}
                </span>
                <span className="loop-models-row-source">
                  {formatSourceLabel(entry.source)}
                </span>
              </div>
              <div className="loop-models-row-actions">
                {entry.isCustom && (
                  <button
                    type="button"
                    className="btn-icon-xs loop-models-remove-btn"
                    data-testid={`remove-custom-model-${entry.id}`}
                    title={t('loops.manageModelsRemoveCustom')}
                    aria-label={t('loops.manageModelsRemoveCustom')}
                    onClick={() => removeCustomLoopModel(activeProvider, entry.id)}
                  >
                    <TrashIcon size={12} />
                  </button>
                )}
                <button
                  type="button"
                  role="switch"
                  aria-checked={entry.enabled}
                  aria-label={entry.id}
                  data-testid={`toggle-model-${entry.id}`}
                  className={`toggle-switch ${entry.enabled ? 'checked' : ''}`}
                  onClick={() => toggleLoopModelEnabled(activeProvider, entry.id)}
                  title={entry.enabled ? t('settings.toggleOn') : t('settings.toggleOff')}
                >
                  <span className="toggle-switch-track" aria-hidden="true">
                    <span className="toggle-switch-thumb" />
                  </span>
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="loop-models-footer">
        <span className="loop-models-summary" data-testid="models-manager-summary">
          {t('loops.manageModelsCountSummary', {
            enabled: enabledCount,
            total: activeEntries.length,
          })}
        </span>
        {hasProviderOverrides && (
          <button
            type="button"
            className="btn-ghost-xs"
            data-testid="models-manager-reset-btn"
            onClick={() => resetLoopModelPrefs(activeProvider)}
          >
            {t('loops.manageModelsReset')}
          </button>
        )}
      </div>
    </div>
  );
};
