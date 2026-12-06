import React, { useEffect, useState } from 'react';
import { getEngineProfile, ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  GamepadIcon,
  MaximizeIcon,
  MinimizeIcon,
  SearchIcon,
  StudioLogoIcon,
} from '../components/Icons';
import { BranchSelector } from '../components/BranchSelector';
import { ThemedSelect } from '../components/ThemedSelect';

interface PresetsBarProps {
  onApplyPresetLayout: (layoutJson: string) => void;
  onResetDefaultLayout: () => void;
  onOpenSettings?: () => void;
}

export const PresetsBar: React.FC<PresetsBarProps> = ({
  onApplyPresetLayout,
  onResetDefaultLayout,
}) => {
  const { t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const zenMode = useWorkspaceStore((s) => s.zenMode);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const closeWorkspace = useWorkspaceStore((s) => s.closeWorkspace);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);

  const runningRuns = loopRuns.filter((r) => r.status === 'running');
  const firstRunning = runningRuns[0];

  const [presets, setPresets] = useState<string[]>([]);

  useEffect(() => {
    if (!workspace) return;
    void ipc.listPresets().then(setPresets).catch(() => setPresets([]));
  }, [workspace]);

  const handleSelectPreset = async (name: string) => {
    if (!name) return;
    if (name === '__default__') {
      onResetDefaultLayout();
    } else {
      const json = await ipc.loadPreset(name);
      if (json) onApplyPresetLayout(json);
    }
  };

  const engineId = workspace?.project_config?.engine ?? 'web';
  const engineProfile = getEngineProfile(engineId);
  const runCtaLabel = previewStatus?.running
    ? t('bar.previewActive')
    : engineId === 'web'
      ? t('bar.playtest')
      : t('bar.runEngine', { engine: engineProfile.label });

  const handlePlaytestClick = () => {
    const tabTitle =
      engineId === 'web' ? t('playtest.tabTitle') : `Runner (${engineProfile.label})`;
    requestOpenPanel('preview', tabTitle, {});
  };

  return (
    <header className="presets-bar">
      <div className="presets-bar-left">
        <span className="brand-lockup" data-testid="studio-brand-lockup">
          <StudioLogoIcon size={20} className="brand-logo-svg" />
          <span className="brand-mark">
            <span className="brand-name-primary">Tchelvis</span>{' '}
            <span className="brand-name-accent">Game Studio</span>
          </span>
        </span>
        {workspace && (
          <>
            <span className="workspace-pill" title={workspace.root_path}>
              {workspace.name}
            </span>
            <BranchSelector />
            {workspace.project_config && (
              <span className="engine-pill">{workspace.project_config.engine}</span>
            )}
          </>
        )}
      </div>

      <div className="presets-bar-center">
        <button
          type="button"
          className="cmd-trigger-btn"
          onClick={() => setCommandPaletteOpen(true)}
          title={t('bar.searchTooltip')}
        >
          <span className="cmd-trigger-left">
            <SearchIcon size={13} />
            <span>{t('bar.searchPlaceholder')}</span>
          </span>
          <span className="cmd-shortcut">Ctrl+K</span>
        </button>
      </div>

      <div className="presets-bar-right">
        {firstRunning && (
          <button
            type="button"
            data-testid="running-loops-pill"
            className="running-loops-pill"
            onClick={() => requestOpenPanel('loops', 'Loops', { runId: firstRunning.run_id })}
            title={`${firstRunning.title}${firstRunning.current_stage ? ` · ${firstRunning.current_stage}` : ''}`}
          >
            <span className="running-pulse-dot" aria-hidden="true" />
            <span>
              {runningRuns.length === 1
                ? t('loops.runningBadgeSingle')
                : t('loops.runningBadgeMulti', { count: runningRuns.length })}
            </span>
            {runningRuns.length === 1 && firstRunning.current_stage && (
              <span className="running-pill-stage">· {firstRunning.current_stage}</span>
            )}
          </button>
        )}

        {presets.length > 0 && (
          <ThemedSelect
            className="themed-select-sm presets-layout-select"
            testId="presets-layout-select"
            ariaLabel={t('bar.layoutPreset')}
            placeholder={t('bar.layoutPreset')}
            value=""
            onChange={(val) => void handleSelectPreset(val)}
            options={[
              { value: '__default__', label: t('bar.defaultLayout') },
              ...presets.map((p) => ({ value: p, label: p })),
            ]}
          />
        )}

        <button
          type="button"
          className="btn-primary-sm inline-icon-btn"
          onClick={handlePlaytestClick}
          title={t('activity.playtest')}
        >
          <GamepadIcon size={13} />
          <span>{runCtaLabel}</span>
        </button>

        <button
          type="button"
          className={`${zenMode ? 'btn-primary-sm' : 'btn-ghost-sm'} inline-icon-btn`}
          onClick={toggleZenMode}
          title={t('bar.toggleZenTooltip')}
        >
          {zenMode ? <MinimizeIcon size={13} /> : <MaximizeIcon size={13} />}
          <span>{zenMode ? t('bar.exitZen') : t('bar.zenMode')}</span>
        </button>

        <button type="button" className="btn-ghost-sm" onClick={closeWorkspace}>
          {t('bar.switchProject')}
        </button>
      </div>
    </header>
  );
};
