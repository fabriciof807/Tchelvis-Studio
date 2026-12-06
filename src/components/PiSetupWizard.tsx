import React, { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_LOCAL_LLM_URLS,
  ipc,
  type LocalLlmProviderId,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { CloseIcon, CpuIcon, RefreshIcon } from './Icons';
import { ThemedSelect } from './ThemedSelect';

const CUSTOM_PROVIDER_VALUE = '__custom__';
const CUSTOM_LOCAL_MODEL_VALUE = '__custom_local_model__';

const LOCAL_PROVIDER_LIST: Array<{ id: LocalLlmProviderId; label: string }> = [
  { id: 'ollama', label: 'Ollama' },
  { id: 'lmstudio', label: 'LM Studio' },
  { id: 'llamacpp', label: 'llama.cpp' },
];

export const PiSetupWizard: React.FC = () => {
  const { t } = useI18n();
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const configurePiProvider = useWorkspaceStore((s) => s.configurePiProvider);
  const logoutPiProvider = useWorkspaceStore((s) => s.logoutPiProvider);
  const skipPiSetup = useWorkspaceStore((s) => s.skipPiSetup);
  const refreshPiSetupStatus = useWorkspaceStore((s) => s.refreshPiSetupStatus);
  const launchPiInteractiveLogin = useWorkspaceStore((s) => s.launchPiInteractiveLogin);
  const setPiSetupOpen = useWorkspaceStore((s) => s.setPiSetupOpen);

  const chatBackendMode = useWorkspaceStore((s) => s.chatBackendMode);
  const setChatBackendMode = useWorkspaceStore((s) => s.setChatBackendMode);
  const localLlmConfig = useWorkspaceStore((s) => s.localLlmConfig);
  const setLocalLlmConfig = useWorkspaceStore((s) => s.setLocalLlmConfig);
  const localLlmProviders = useWorkspaceStore((s) => s.localLlmProviders);
  const localLlmProbing = useWorkspaceStore((s) => s.localLlmProbing);
  const probeLocalLlmProviders = useWorkspaceStore((s) => s.probeLocalLlmProviders);

  const providers = piSetupStatus?.providers ?? [];
  const defaultProviderId =
    piSetupStatus?.active_provider ?? providers[0]?.id ?? 'opencode-go';

  const [wizardTab, setWizardTab] = useState<'cloud' | 'local'>(chatBackendMode);
  const [selectedOption, setSelectedOption] = useState<string>(defaultProviderId);
  const [customProvider, setCustomProvider] = useState('');
  const [authTab, setAuthTab] = useState<'api_key' | 'oauth'>('api_key');
  const [apiKey, setApiKey] = useState('');
  const [modelInput, setModelInput] = useState(piSetupStatus?.active_model ?? '');
  const [busy, setBusy] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Local LLM draft state
  const [localProvider, setLocalProvider] = useState<LocalLlmProviderId>(localLlmConfig.provider);
  const [localUrl, setLocalUrl] = useState<string>(
    localLlmConfig.baseUrls[localLlmConfig.provider] || DEFAULT_LOCAL_LLM_URLS[localLlmConfig.provider]
  );
  const [localModel, setLocalModel] = useState<string>(localLlmConfig.model);
  const [useCustomLocalModel, setUseCustomLocalModel] = useState<boolean>(false);

  const effectiveProvider =
    selectedOption === CUSTOM_PROVIDER_VALUE ? customProvider.trim() : selectedOption;

  const selectedEntry = useMemo(
    () => providers.find((p) => p.id === effectiveProvider) ?? null,
    [providers, effectiveProvider]
  );

  useEffect(() => {
    setWizardTab(chatBackendMode);
  }, [chatBackendMode]);

  useEffect(() => {
    if (wizardTab !== 'local') return;
    if (localLlmProviders.length === 0 && !localLlmProbing) {
      void probeLocalLlmProviders();
    }
  }, [wizardTab, localLlmProviders.length, localLlmProbing, probeLocalLlmProviders]);

  useEffect(() => {
    if (!piSetupStatus) return;
    if (piSetupStatus.active_provider) {
      const known = piSetupStatus.providers.some((p) => p.id === piSetupStatus.active_provider);
      if (known) {
        setSelectedOption(piSetupStatus.active_provider);
      } else {
        setSelectedOption(CUSTOM_PROVIDER_VALUE);
        setCustomProvider(piSetupStatus.active_provider);
      }
    }
    if (piSetupStatus.active_model) {
      setModelInput(piSetupStatus.active_model);
    }
  }, [piSetupStatus?.active_provider, piSetupStatus?.active_model]);

  useEffect(() => {
    if (!selectedEntry) return;
    if (!selectedEntry.supports_api_key && selectedEntry.supports_oauth) {
      setAuthTab('oauth');
    } else if (selectedEntry.supports_api_key && !selectedEntry.supports_oauth) {
      setAuthTab('api_key');
    }
    if (!modelInput && selectedEntry.suggested_models.length > 0) {
      setModelInput(selectedEntry.suggested_models[0]);
    }
  }, [selectedEntry]);

  const modelOptions = useMemo(() => {
    const set = new Set<string>();
    for (const m of piSetupStatus?.available_models ?? []) set.add(m);
    for (const m of selectedEntry?.suggested_models ?? []) set.add(m);
    return Array.from(set);
  }, [piSetupStatus?.available_models, selectedEntry]);

  const activeLocalStatus = useMemo(
    () => localLlmProviders.find((st) => st.provider === localProvider) ?? null,
    [localLlmProviders, localProvider]
  );

  const discoveredLocalModels = activeLocalStatus?.models ?? [];

  useEffect(() => {
    if (
      !useCustomLocalModel &&
      !localModel.trim() &&
      discoveredLocalModels.length > 0
    ) {
      setLocalModel(discoveredLocalModels[0]);
    }
  }, [discoveredLocalModels, localModel, useCustomLocalModel]);

  if (!piSetupStatus && wizardTab === 'cloud') return null;

  const canCloseWizard =
    Boolean(piSetupStatus?.first_run_completed) ||
    (chatBackendMode === 'local' && localLlmConfig.model.trim().length > 0);

  const handleProviderChange = (val: string) => {
    setSelectedOption(val);
    setFeedback(null);
    if (val !== CUSTOM_PROVIDER_VALUE) {
      const entry = providers.find((p) => p.id === val);
      if (entry && entry.suggested_models.length > 0) {
        setModelInput(entry.suggested_models[0]);
      }
    }
  };

  const handleSaveKeyAndConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveProvider) return;
    setBusy(true);
    setFeedback(null);
    try {
      setChatBackendMode('cloud');
      await configurePiProvider({
        provider: effectiveProvider,
        model: modelInput.trim() || null,
        api_key: apiKey.trim() || null,
        mark_completed: true,
      });
      setApiKey('');
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUseDetected = async () => {
    if (!piSetupStatus?.active_provider) return;
    setBusy(true);
    setFeedback(null);
    try {
      setChatBackendMode('cloud');
      await configurePiProvider({
        provider: piSetupStatus.active_provider,
        model: piSetupStatus.active_model ?? (modelInput.trim() || null),
        mark_completed: true,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAuth = async () => {
    if (!effectiveProvider) return;
    setCheckingAuth(true);
    setFeedback(null);
    try {
      const res = await ipc.piCheckProvider(effectiveProvider);
      await refreshPiSetupStatus();
      if (res.status === 'ready') {
        setFeedback({
          kind: 'ok',
          text: t('piSetup.authReadyMsg', { provider: effectiveProvider }),
        });
      } else {
        setFeedback({
          kind: 'err',
          text: t('piSetup.authNotReadyMsg', {
            provider: effectiveProvider,
            reason: res.reason ?? 'not_ready',
          }),
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCheckingAuth(false);
    }
  };

  const handleLogout = async () => {
    if (!effectiveProvider) return;
    setBusy(true);
    setFeedback(null);
    try {
      await logoutPiProvider(effectiveProvider);
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSkipOffline = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      setChatBackendMode('cloud');
      await skipPiSetup();
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSelectLocalProvider = (nextProv: LocalLlmProviderId) => {
    setLocalProvider(nextProv);
    setFeedback(null);
    const savedUrl = localLlmConfig.baseUrls[nextProv] || DEFAULT_LOCAL_LLM_URLS[nextProv];
    setLocalUrl(savedUrl);
    const matched = localLlmProviders.find((p) => p.provider === nextProv);
    if (matched && matched.models.length > 0) {
      setLocalModel(matched.models[0]);
      setUseCustomLocalModel(false);
    } else if (nextProv === localLlmConfig.provider && localLlmConfig.model) {
      setLocalModel(localLlmConfig.model);
    } else {
      setLocalModel('');
    }
  };

  const handleProbeLocal = async () => {
    setFeedback(null);
    const trimmedUrl = localUrl.trim() || DEFAULT_LOCAL_LLM_URLS[localProvider];
    setLocalLlmConfig({ providerUrl: { provider: localProvider, url: trimmedUrl } });
    const statuses = await probeLocalLlmProviders({ [localProvider]: trimmedUrl });
    const current = statuses.find((s) => s.provider === localProvider);
    if (current?.online) {
      if (current.models.length > 0 && !localModel.trim()) {
        setLocalModel(current.models[0]);
        setUseCustomLocalModel(false);
      }
      setFeedback({
        kind: 'ok',
        text: t('localLlm.probeFound', {
          provider: current.label,
          count: current.models.length,
        }),
      });
    } else {
      setFeedback({
        kind: 'err',
        text: t('localLlm.probeOffline', {
          provider: current?.label ?? localProvider,
          url: trimmedUrl,
        }),
      });
    }
  };

  const handleSaveLocalConfig = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = localUrl.trim() || DEFAULT_LOCAL_LLM_URLS[localProvider];
    const cleanModel = localModel.trim();
    if (!cleanModel) {
      setFeedback({ kind: 'err', text: t('localLlm.modelRequired') });
      return;
    }
    setLocalLlmConfig({
      provider: localProvider,
      providerUrl: { provider: localProvider, url: cleanUrl },
      model: cleanModel,
    });
    setChatBackendMode('local');
    setPiSetupOpen(false);
  };

  const isSelectCustomLocal =
    useCustomLocalModel ||
    (localModel.trim().length > 0 && !discoveredLocalModels.includes(localModel.trim()));

  return (
    <div className="pi-setup-card" role="region" aria-label={t('piSetup.title')}>
      <div className="pi-setup-header">
        <div>
          <div className="pi-setup-title">{t('piSetup.title')}</div>
          <div className="pi-setup-subtitle">{t('piSetup.subtitle')}</div>
        </div>
        {canCloseWizard && (
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() => setPiSetupOpen(false)}
            title={t('piSetup.closeBtn')}
            aria-label={t('piSetup.closeBtn')}
          >
            <CloseIcon size={13} />
          </button>
        )}
      </div>

      <div className="pi-auth-tabs pi-mode-tabs" role="tablist" aria-label={t('localLlm.modeLabel')}>
        <button
          type="button"
          role="tab"
          data-testid="chat-backend-mode-cloud"
          aria-selected={wizardTab === 'cloud'}
          className={`pi-auth-tab ${wizardTab === 'cloud' ? 'active' : ''}`}
          onClick={() => {
            setWizardTab('cloud');
            setFeedback(null);
          }}
        >
          {t('localLlm.cloudTab')}
        </button>
        <button
          type="button"
          role="tab"
          data-testid="chat-backend-mode-local"
          aria-selected={wizardTab === 'local'}
          className={`pi-auth-tab inline-icon-btn ${wizardTab === 'local' ? 'active' : ''}`}
          onClick={() => {
            setWizardTab('local');
            setFeedback(null);
          }}
        >
          <CpuIcon size={12} />
          <span>{t('localLlm.localTab')}</span>
        </button>
      </div>

      {wizardTab === 'local' ? (
        <form className="pi-setup-form" onSubmit={handleSaveLocalConfig}>
          <div className="local-llm-provider-grid">
            {LOCAL_PROVIDER_LIST.map((item) => {
              const status = localLlmProviders.find((p) => p.provider === item.id);
              const isSelected = localProvider === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`local-provider-card-${item.id}`}
                  className={`local-llm-provider-btn ${isSelected ? 'active' : ''}`}
                  onClick={() => handleSelectLocalProvider(item.id)}
                >
                  <span className="local-llm-provider-top">
                    <span
                      className={`pi-status-dot ${status?.online ? 'ready' : 'offline'}`}
                      aria-hidden="true"
                    />
                    <strong>{item.label}</strong>
                  </span>
                  <span className="local-llm-provider-meta tabular-num">
                    {status
                      ? status.online
                        ? t('localLlm.modelsCount', { count: status.models.length })
                        : t('localLlm.offlineShort')
                      : t('localLlm.notChecked')}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pi-setup-field">
            <label className="pi-setup-label" htmlFor="local-llm-url-input">
              {t('localLlm.baseUrlLabel')}
            </label>
            <div className="pi-setup-key-row">
              <input
                id="local-llm-url-input"
                data-testid="local-llm-url-input"
                type="text"
                className="pi-setup-input"
                value={localUrl}
                onChange={(e) => setLocalUrl(e.target.value)}
                placeholder={DEFAULT_LOCAL_LLM_URLS[localProvider]}
              />
              <button
                type="button"
                className="btn-ghost-xs inline-icon-btn"
                data-testid="local-llm-probe-btn"
                disabled={localLlmProbing}
                onClick={() => void handleProbeLocal()}
              >
                <RefreshIcon size={12} />
                <span>{localLlmProbing ? t('localLlm.probing') : t('localLlm.detectBtn')}</span>
              </button>
            </div>
          </div>

          <div className="pi-setup-field">
            <label className="pi-setup-label" htmlFor="local-llm-model-select">
              {t('localLlm.modelLabel')}
            </label>
            {discoveredLocalModels.length > 0 && (
              <ThemedSelect
                id="local-llm-model-select"
                testId="local-llm-model-select"
                ariaLabel={t('localLlm.modelLabel')}
                className="themed-select-sm pi-setup-select"
                value={isSelectCustomLocal ? CUSTOM_LOCAL_MODEL_VALUE : localModel}
                onChange={(val) => {
                  if (val === CUSTOM_LOCAL_MODEL_VALUE) {
                    setUseCustomLocalModel(true);
                  } else {
                    setUseCustomLocalModel(false);
                    setLocalModel(val);
                  }
                }}
                options={[
                  ...discoveredLocalModels.map((m) => ({ value: m, label: m })),
                  { value: CUSTOM_LOCAL_MODEL_VALUE, label: t('localLlm.customModelOption') },
                ]}
              />
            )}

            {(discoveredLocalModels.length === 0 || isSelectCustomLocal) && (
              <input
                type="text"
                data-testid="local-llm-model-input"
                className="pi-setup-input"
                value={localModel}
                onChange={(e) => {
                  setLocalModel(e.target.value);
                  setUseCustomLocalModel(true);
                }}
                placeholder={t('localLlm.modelPlaceholder')}
              />
            )}
          </div>

          {feedback && (
            <div className={feedback.kind === 'ok' ? 'banner-info' : 'banner-error'}>
              {feedback.text}
            </div>
          )}

          <div className="pi-setup-footer">
            <button
              type="submit"
              className="btn-primary-xs"
              data-testid="local-llm-save-btn"
              disabled={!localModel.trim()}
            >
              {t('localLlm.saveConnectBtn')}
            </button>
            <span className="muted-text local-llm-no-key-hint">{t('localLlm.noKeyHint')}</span>
          </div>
        </form>
      ) : (
        <>
          {piSetupStatus && !piSetupStatus.pi_available && (
            <div className="banner-warning">{t('piSetup.piMissingHint')}</div>
          )}

          {piSetupStatus?.provider_ready &&
            !piSetupStatus.first_run_completed &&
            piSetupStatus.active_provider && (
              <div className="pi-setup-detected-banner">
                <span>
                  {t('piSetup.readyBanner', { provider: piSetupStatus.active_provider })}
                </span>
                <button
                  type="button"
                  className="btn-primary-xs"
                  disabled={busy}
                  onClick={() => void handleUseDetected()}
                >
                  {t('piSetup.useDetectedBtn', { provider: piSetupStatus.active_provider })}
                </button>
              </div>
            )}

          <form className="pi-setup-form" onSubmit={(e) => void handleSaveKeyAndConnect(e)}>
            <div className="pi-setup-field">
              <label className="pi-setup-label" htmlFor="pi-provider-select">
                {t('piSetup.providerLabel')}
              </label>
              <ThemedSelect
                id="pi-provider-select"
                testId="pi-provider-select"
                ariaLabel={t('piSetup.providerLabel')}
                className="themed-select-sm pi-setup-select"
                value={selectedOption}
                onChange={handleProviderChange}
                options={[
                  ...providers.map((p) => ({
                    value: p.id,
                    label: `${p.label}${p.configured ? ` (${t('piSetup.configuredBadge')})` : ''}`,
                  })),
                  { value: CUSTOM_PROVIDER_VALUE, label: t('piSetup.customProviderOption') },
                ]}
              />

              {selectedOption === CUSTOM_PROVIDER_VALUE && (
                <input
                  type="text"
                  className="pi-setup-input"
                  value={customProvider}
                  onChange={(e) => setCustomProvider(e.target.value)}
                  placeholder={t('piSetup.customProviderPlaceholder')}
                />
              )}

              {selectedEntry && (
                <div className="pi-setup-badges">
                  {selectedEntry.supports_api_key && (
                    <span className="pi-capability-badge">API Key</span>
                  )}
                  {selectedEntry.supports_oauth && (
                    <span className="pi-capability-badge">OAuth</span>
                  )}
                  {selectedEntry.configured && (
                    <span className="pi-capability-badge configured">
                      {t('piSetup.configuredBadge')}
                      {selectedEntry.auth_type ? ` (${selectedEntry.auth_type})` : ''}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="pi-auth-tabs" role="tablist">
              {(!selectedEntry || selectedEntry.supports_api_key) && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={authTab === 'api_key'}
                  className={`pi-auth-tab ${authTab === 'api_key' ? 'active' : ''}`}
                  onClick={() => setAuthTab('api_key')}
                >
                  {t('piSetup.authApiKeyTab')}
                </button>
              )}
              {(!selectedEntry || selectedEntry.supports_oauth) && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={authTab === 'oauth'}
                  className={`pi-auth-tab ${authTab === 'oauth' ? 'active' : ''}`}
                  onClick={() => setAuthTab('oauth')}
                >
                  {t('piSetup.authOAuthTab')}
                </button>
              )}
            </div>

            {authTab === 'api_key' ? (
              <div className="pi-setup-field">
                <label className="pi-setup-label" htmlFor="pi-api-key-input">
                  {t('piSetup.apiKeyLabel')}
                </label>
                <div className="pi-setup-key-row">
                  <input
                    id="pi-api-key-input"
                    type="password"
                    autoComplete="off"
                    className="pi-setup-input"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      selectedEntry?.env_var_hint
                        ? `${selectedEntry.env_var_hint} ...`
                        : t('piSetup.apiKeyPlaceholder')
                    }
                  />
                  <button
                    type="submit"
                    className="btn-primary-xs"
                    disabled={busy || !effectiveProvider}
                  >
                    {t('piSetup.saveKeyBtn')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="pi-setup-oauth-box">
                <p className="muted-text">{t('piSetup.oauthHint')}</p>
                <div className="pi-setup-oauth-actions">
                  <button
                    type="button"
                    className="btn-primary-xs"
                    disabled={!effectiveProvider}
                    onClick={() => launchPiInteractiveLogin(effectiveProvider)}
                  >
                    {t('piSetup.openTerminalLoginBtn')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-xs"
                    disabled={checkingAuth || !effectiveProvider}
                    onClick={() => void handleVerifyAuth()}
                  >
                    {checkingAuth ? t('piSetup.checking') : t('piSetup.verifyAuthBtn')}
                  </button>
                </div>
              </div>
            )}

            <div className="pi-setup-field">
              <label className="pi-setup-label" htmlFor="pi-model-input">
                {t('piSetup.modelLabel')}
              </label>
              <input
                id="pi-model-input"
                type="text"
                list="pi-model-suggestions"
                className="pi-setup-input"
                value={modelInput}
                onChange={(e) => setModelInput(e.target.value)}
                placeholder={t('piSetup.modelPlaceholder')}
              />
              <datalist id="pi-model-suggestions">
                {modelOptions.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            {feedback && (
              <div className={feedback.kind === 'ok' ? 'banner-info' : 'banner-error'}>
                {feedback.text}
              </div>
            )}

            <div className="pi-setup-footer">
              <button
                type="submit"
                className="btn-primary-xs"
                disabled={busy || !effectiveProvider}
              >
                {t('piSetup.saveConnectBtn')}
              </button>
              <button
                type="button"
                className="btn-ghost-xs"
                disabled={busy}
                onClick={() => void handleSkipOffline()}
              >
                {t('piSetup.skipOfflineBtn')}
              </button>
              {selectedEntry?.configured && (
                <button
                  type="button"
                  className="btn-ghost-xs pi-logout-btn"
                  disabled={busy}
                  onClick={() => void handleLogout()}
                >
                  {t('piSetup.logoutBtn')}
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </div>
  );
};

