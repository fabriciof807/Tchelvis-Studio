import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { getEngineProfile, ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { PANEL_COMPONENTS } from './panelRegistry';
import { PresetsBar } from './PresetsBar';
import { ExplorerDrawer } from './drawers/ExplorerDrawer';
import { LoopsDrawerSection } from './drawers/LoopsDrawer';
import { LensesDrawer } from './drawers/LensesDrawer';
import { ChatPanel } from '../panels/ChatPanel';
import { TerminalPanel } from '../panels/TerminalPanel';
import { ConsolePanel } from '../panels/ConsolePanel';
import { PreviewLightbox } from '../panels/PreviewLightbox';
import { SettingsModal } from '../components/SettingsModal';
import { BranchReviewModal } from '../components/BranchReviewModal';
import { CommandPalette } from '../components/CommandPalette';
import { getFileKind } from '../panels/mediaUtils';
import { flattenProjectFiles } from '../utils/workspaceMentions';
import {
  ActivityIcon,
  CloseIcon,
  FolderIcon,
  GamepadIcon,
  GlobeIcon,
  ImageIcon,
  KanbanIcon,
  LayersIcon,
  MessageSquareIcon,
  PlugIcon,
  RepeatIcon,
  SettingsIcon,
  SlidersIcon,
  TerminalIcon,
} from '../components/Icons';

export { LoopsDrawerSection } from './drawers/LoopsDrawer';

const DRAWER_SIZES_KEY = 'game-hub:drawer-sizes';

interface DrawerSizes {
  left: number;
  right: number;
  bottom: number;
}

const DEFAULT_DRAWER_SIZES: DrawerSizes = { left: 264, right: 340, bottom: 220 };
const ACTIVITY_BAR_WIDTH = 44;
const SPLITTER_WIDTH = 4;
const MIN_CENTER_WIDTH = 280;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function clampDrawerSizesForViewport(
  sizes: DrawerSizes,
  viewportWidth: number,
  options?: { leftCollapsed?: boolean; rightCollapsed?: boolean }
): DrawerSizes {
  let left = clamp(sizes.left, 160, 520);
  let right = clamp(sizes.right, 220, 680);
  const bottom = clamp(sizes.bottom, 100, 600);
  if (viewportWidth <= 0) {
    return { left, right, bottom };
  }
  const leftCollapsed = options?.leftCollapsed ?? false;
  const rightCollapsed = options?.rightCollapsed ?? false;
  const activeSplitters =
    (!leftCollapsed ? SPLITTER_WIDTH : 0) + (!rightCollapsed ? SPLITTER_WIDTH : 0);
  const available = Math.max(
    0,
    viewportWidth - ACTIVITY_BAR_WIDTH - activeSplitters - MIN_CENTER_WIDTH
  );

  if (leftCollapsed && !rightCollapsed) {
    right = Math.min(right, Math.max(220, available));
    return { left, right, bottom };
  }
  if (rightCollapsed && !leftCollapsed) {
    left = Math.min(left, Math.max(160, available));
    return { left, right, bottom };
  }
  if (leftCollapsed && rightCollapsed) {
    return { left, right, bottom };
  }

  if (left + right > available) {
    if (available >= 160 + 220) {
      const ratio = available / (left + right);
      left = clamp(Math.floor(left * ratio), 160, available - 220);
      right = clamp(available - left, 220, 680);
      if (left + right > available) {
        left = Math.max(160, available - right);
      }
    } else {
      left = Math.max(120, Math.floor(available * 0.42));
      right = Math.max(140, available - left);
    }
  }
  return { left, right, bottom };
}

function loadDrawerSizes(): DrawerSizes {
  try {
    const raw = window.localStorage.getItem(DRAWER_SIZES_KEY);
    if (!raw) return DEFAULT_DRAWER_SIZES;
    const parsed = JSON.parse(raw) as Partial<DrawerSizes>;
    return {
      left: typeof parsed.left === 'number' ? clamp(parsed.left, 160, 520) : 264,
      right: typeof parsed.right === 'number' ? clamp(parsed.right, 220, 680) : 340,
      bottom: typeof parsed.bottom === 'number' ? clamp(parsed.bottom, 100, 600) : 220,
    };
  } catch {
    return DEFAULT_DRAWER_SIZES;
  }
}

export const DockManager: React.FC = () => {
  const { t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const bottomCollapsed = useWorkspaceStore((s) => s.bottomCollapsed);
  const bottomTab = useWorkspaceStore((s) => s.bottomTab);
  const activeLeftSection = useWorkspaceStore((s) => s.activeLeftSection);
  const consoleLogs = useWorkspaceStore((s) => s.consoleLogs);
  const pendingPanelRequest = useWorkspaceStore((s) => s.pendingPanelRequest);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);

  const setActiveLeftSection = useWorkspaceStore((s) => s.setActiveLeftSection);
  const setBottomTab = useWorkspaceStore((s) => s.setBottomTab);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const toggleBottom = useWorkspaceStore((s) => s.toggleBottom);
  const setFocusedPanel = useWorkspaceStore((s) => s.setFocusedPanel);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const clearPendingPanelRequest = useWorkspaceStore((s) => s.clearPendingPanelRequest);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newFileTriggerNonce, setNewFileTriggerNonce] = useState(0);

  const hubRootRef = useRef<HTMLDivElement | null>(null);
  const sizesRef = useRef<DrawerSizes>(loadDrawerSizes());
  const dockApiRef = useRef<DockviewApi | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const syncDrawerVars = () => {
      const root = hubRootRef.current;
      if (!root) return;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const effective = clampDrawerSizesForViewport(sizesRef.current, vw, {
        leftCollapsed,
        rightCollapsed,
      });
      root.style.setProperty('--left-drawer-width', `${effective.left}px`);
      root.style.setProperty('--right-drawer-width', `${effective.right}px`);
      root.style.setProperty('--bottom-drawer-height', `${effective.bottom}px`);
    };
    syncDrawerVars();
    window.addEventListener('resize', syncDrawerVars);
    return () => window.removeEventListener('resize', syncDrawerVars);
  }, [leftCollapsed, rightCollapsed]);

  const startResize = useCallback(
    (which: 'left' | 'right' | 'bottom', e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const startX = e.clientX;
      const startY = e.clientY;
      const initial = { ...sizesRef.current };

      document.body.classList.add('is-resizing');
      document.body.dataset.resizeAxis = which === 'bottom' ? 'y' : 'x';

      let rafId: number | null = null;

      const applySize = (nextSize: number) => {
        sizesRef.current[which] = nextSize;
        if (rafId !== null) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          const root = hubRootRef.current;
          if (!root) return;
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
          const { leftCollapsed: lc, rightCollapsed: rc } = useWorkspaceStore.getState();
          const effective = clampDrawerSizesForViewport(sizesRef.current, vw, {
            leftCollapsed: lc,
            rightCollapsed: rc,
          });
          if (which === 'bottom') {
            root.style.setProperty('--bottom-drawer-height', `${effective.bottom}px`);
          } else {
            root.style.setProperty('--left-drawer-width', `${effective.left}px`);
            root.style.setProperty('--right-drawer-width', `${effective.right}px`);
          }
        });
      };

      const onMove = (ev: PointerEvent) => {
        if (which === 'left') {
          applySize(clamp(initial.left + (ev.clientX - startX), 160, 520));
        } else if (which === 'right') {
          applySize(clamp(initial.right - (ev.clientX - startX), 220, 680));
        } else {
          applySize(clamp(initial.bottom - (ev.clientY - startY), 100, 600));
        }
      };

      const onUp = () => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
        }
        document.body.classList.remove('is-resizing');
        delete document.body.dataset.resizeAxis;
        target.removeEventListener('pointermove', onMove);
        target.removeEventListener('pointerup', onUp);
        target.removeEventListener('pointercancel', onUp);
        try {
          window.localStorage.setItem(DRAWER_SIZES_KEY, JSON.stringify(sizesRef.current));
        } catch {
          // ignore storage errors
        }
      };

      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onUp);
    },
    []
  );

  const openDefaultPanels = useCallback(
    (api: DockviewApi) => {
      const files = flattenProjectFiles(fileTree);
      const firstMd = files.find((f) => f.rel_path.endsWith('.md'));
      const entitiesJson = files.find((f) => f.rel_path === 'data/entities.json');
      const engineProfile = getEngineProfile(workspace?.project_config?.engine);
      const entryCodeFile =
        engineProfile.id !== 'web'
          ? files.find((f) => f.rel_path === engineProfile.entryFile) ??
            files.find((f) => getFileKind(f.rel_path) === 'code')
          : undefined;

      let leftPanelId: string | null = null;
      if (entryCodeFile) {
        api.addPanel({
          id: `code:${entryCodeFile.rel_path}`,
          component: 'code',
          title: entryCodeFile.name,
          params: { relPath: entryCodeFile.rel_path },
        });
        leftPanelId = `code:${entryCodeFile.rel_path}`;
      }

      if (entitiesJson) {
        api.addPanel({
          id: `gamedata:${entitiesJson.rel_path}`,
          component: 'gamedata',
          title: t('gamedata.tabTitle'),
          params: { relPath: entitiesJson.rel_path },
          position: leftPanelId ? { referencePanel: leftPanelId, direction: 'within' } : undefined,
        });
        if (!leftPanelId) leftPanelId = `gamedata:${entitiesJson.rel_path}`;
      }

      if (firstMd) {
        api.addPanel({
          id: `md:${firstMd.rel_path}`,
          component: 'markdown',
          title: firstMd.name,
          params: { relPath: firstMd.rel_path },
          position: leftPanelId ? { referencePanel: leftPanelId, direction: 'within' } : undefined,
        });
        if (!leftPanelId) leftPanelId = `md:${firstMd.rel_path}`;
      }

      api.addPanel({
        id: 'preview:main',
        component: 'preview',
        title:
          engineProfile.id === 'web'
            ? t('playtest.tabTitle')
            : t('playtest.runnerTitle', { engine: engineProfile.label }),
        params: {},
        position: leftPanelId ? { referencePanel: leftPanelId, direction: 'right' } : undefined,
      });
    },
    [fileTree, workspace?.project_config?.engine, t]
  );

  const scheduleSaveLayout = useCallback((api: DockviewApi) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      try {
        const json = JSON.stringify(api.toJSON());
        void ipc.saveLayout(json);
      } catch (err) {
        console.error('Erro ao salvar layout:', err);
      }
    }, 350);
  }, []);

  const handleReady = async (event: DockviewReadyEvent) => {
    const api = event.api;
    dockApiRef.current = api;

    api.onDidActivePanelChange((panel) => {
      setFocusedPanel(panel ? panel.id : null);
    });

    api.onDidLayoutChange(() => {
      scheduleSaveLayout(api);
    });

    try {
      const saved = await ipc.loadLayout();
      if (saved) {
        api.fromJSON(JSON.parse(saved));
        return;
      }
    } catch (err) {
      console.warn('Layout salvo inválido, restaurando padrão:', err);
    }
    openDefaultPanels(api);
  };

  // Handle panel open requests from store
  useEffect(() => {
    if (!pendingPanelRequest || !dockApiRef.current) return;
    const api = dockApiRef.current;
    const { panelType, title, params } = pendingPanelRequest;

    let panelId = `${panelType}:default`;
    if (panelType === 'markdown' && typeof params.relPath === 'string') {
      panelId = `md:${params.relPath}`;
    } else if (panelType === 'code' && typeof params.relPath === 'string') {
      panelId = `code:${params.relPath}`;
    } else if (panelType === 'gamedata') {
      panelId =
        typeof params.relPath === 'string' ? `gamedata:${params.relPath}` : 'gamedata:main';
    } else if (panelType === 'assets') {
      panelId = 'assets:main';
    } else if (panelType === 'preview') {
      panelId = 'preview:main';
    } else if (panelType === 'media' && typeof params.relPath === 'string') {
      panelId = `media:${params.relPath}`;
    } else if (panelType === 'lens' && typeof params.lensId === 'string') {
      panelId = `lens:${params.lensId}`;
    } else if (panelType === 'loops') {
      panelId = 'loops:main';
    } else if (panelType === 'terminal') {
      panelId = 'terminal:main';
    } else if (panelType === 'kanban') {
      panelId = 'kanban:main';
    } else if (panelType === 'mcp') {
      panelId = 'mcp:main';
    } else if ((panelType as string) === 'browser') {
      panelId = 'browser:main';
    }

    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      if (
        (panelType === 'loops' &&
          (params.runId ||
            params.draftTitle ||
            params.draftSpec ||
            params.draftCardId ||
            params.openCreateModal)) ||
        (panelType === 'kanban' && params.focusCardId) ||
        (panelType === 'gamedata' && params.relPath)
      ) {
        existing.api.updateParameters(params);
      }
    } else {
      api.addPanel({
        id: panelId,
        component: panelType,
        title,
        params,
      });
    }

    clearPendingPanelRequest();
  }, [pendingPanelRequest, clearPendingPanelRequest]);

  const handleOpenBrowserPanel = useCallback(() => {
    requestOpenPanel('browser', t('browser.tabTitle'), {
      initialUrl: 'https://labs.google/fx/tools/flow',
    });
  }, [requestOpenPanel, t]);

  const handleApplyPresetLayout = (layoutJson: string) => {
    if (!dockApiRef.current) return;
    try {
      dockApiRef.current.fromJSON(JSON.parse(layoutJson));
    } catch (err) {
      console.error('Erro ao aplicar preset:', err);
    }
  };

  const handleResetDefaultLayout = () => {
    if (!dockApiRef.current) return;
    dockApiRef.current.clear();
    openDefaultPanels(dockApiRef.current);
  };

  const handleActivityClick = (section: 'explorer' | 'loops' | 'lenses') => {
    if (!leftCollapsed && activeLeftSection === section) {
      toggleLeft();
    } else {
      setActiveLeftSection(section);
    }
  };

  const runningLoopCount = loopRuns.filter((r) => r.status === 'running').length;
  const connectedMcpCount = mcpServers.filter((s) => s.enabled && s.status === 'connected').length;
  const errorLogCount = consoleLogs.filter((l) => l.level === 'error').length;

  return (
    <div ref={hubRootRef} className="hub-root">
      <PresetsBar
        onApplyPresetLayout={handleApplyPresetLayout}
        onResetDefaultLayout={handleResetDefaultLayout}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="hub-workspace-body">
        {/* 42px Slim Activity Bar */}
        <aside className="activity-bar" aria-label="Activity Bar">
          <button
            type="button"
            className={`activity-btn ${!leftCollapsed && activeLeftSection === 'explorer' ? 'active' : ''}`}
            onClick={() => handleActivityClick('explorer')}
            title={`${t('activity.explorer')} (Ctrl+B)`}
          >
            <FolderIcon size={17} />
          </button>
          <button
            type="button"
            className="activity-btn"
            onClick={() => requestOpenPanel('assets', t('assets.tabTitle'), {})}
            title={t('activity.assets')}
          >
            <ImageIcon size={17} />
          </button>
          <button
            type="button"
            className="activity-btn"
            onClick={() => requestOpenPanel('gamedata', t('gamedata.tabTitle'), {})}
            title={t('activity.gamedata')}
          >
            <SlidersIcon size={17} />
          </button>
          <button
            type="button"
            className="activity-btn"
            onClick={() => requestOpenPanel('kanban', t('kanban.tabTitle'), {})}
            title={t('activity.kanban')}
          >
            <KanbanIcon size={16} />
          </button>
          <button
            type="button"
            className={`activity-btn ${previewStatus?.running ? 'active' : ''}`}
            onClick={() => requestOpenPanel('preview', t('playtest.tabTitle'), {})}
            title={t('activity.playtest')}
          >
            <GamepadIcon size={17} />
          </button>
          <button
            type="button"
            className={`activity-btn ${!leftCollapsed && activeLeftSection === 'loops' ? 'active' : ''}`}
            onClick={() => handleActivityClick('loops')}
            title={
              runningLoopCount > 0
                ? `${t('activity.loops')} · ${runningLoopCount === 1 ? t('loops.runningBadgeSingle') : t('loops.runningBadgeMulti', { count: runningLoopCount })}`
                : t('activity.loops')
            }
          >
            <RepeatIcon size={16} />
            {runningLoopCount > 0 && (
              <span className="activity-badge-dot" aria-label={t('loops.runningBadgeSingle')} />
            )}
          </button>
          <button
            type="button"
            className={`activity-btn ${!leftCollapsed && activeLeftSection === 'lenses' ? 'active' : ''}`}
            onClick={() => handleActivityClick('lenses')}
            title={t('activity.lenses')}
          >
            <LayersIcon size={16} />
          </button>
          <button
            type="button"
            className={`activity-btn ${connectedMcpCount > 0 ? 'active' : ''}`}
            onClick={() => requestOpenPanel('mcp', t('mcp.tabTitle'), {})}
            title={
              connectedMcpCount > 0
                ? t('activity.mcpConnected', { count: connectedMcpCount })
                : t('activity.mcp')
            }
          >
            <PlugIcon size={16} />
            {connectedMcpCount > 0 && (
              <span
                className="activity-badge-dot"
                style={{ background: 'var(--hub-success)' }}
                aria-label={t('activity.mcpActiveAria')}
              />
            )}
          </button>

          <div className="activity-spacer" />

          <button
            type="button"
            className="activity-btn"
            onClick={handleOpenBrowserPanel}
            title={t('activity.browser')}
          >
            <GlobeIcon size={16} />
          </button>
          <button
            type="button"
            className={`activity-btn ${!bottomCollapsed ? 'active' : ''}`}
            onClick={toggleBottom}
            title={t('activity.consoleAndTerminal')}
          >
            <TerminalIcon size={16} />
            {errorLogCount > 0 && (
              <span
                className="activity-badge-dot"
                style={{ background: 'var(--hub-danger)' }}
                aria-label={t('activity.consoleErrorsAria')}
              />
            )}
          </button>
          <button
            type="button"
            className={`activity-btn ${!rightCollapsed ? 'active' : ''}`}
            onClick={toggleRight}
            title={t('activity.chat')}
          >
            <MessageSquareIcon size={16} />
          </button>
          <button
            type="button"
            className="activity-btn"
            onClick={() => setSettingsOpen(true)}
            title={t('activity.settings')}
          >
            <SettingsIcon size={16} />
          </button>
        </aside>

        {/* Left Collapsible Drawer */}
        <aside className={`left-drawer ${leftCollapsed ? 'drawer-collapsed' : ''}`}>
          {activeLeftSection === 'explorer' && (
            <ExplorerDrawer newFileTriggerNonce={newFileTriggerNonce} />
          )}
          {activeLeftSection === 'loops' && <LoopsDrawerSection />}
          {activeLeftSection === 'lenses' && <LensesDrawer />}
        </aside>

        {!leftCollapsed && (
          <div
            className="resize-handle-x"
            onPointerDown={(e) => startResize('left', e)}
            role="separator"
            aria-orientation="vertical"
            title={t('drawer.resizeLeft')}
          />
        )}

        {/* Center Dockview Grid + Hybrid Bottom Workbench (Console Visual + Terminal) */}
        <div className="center-column">
          <div className="dockview-container">
            <DockviewReact
              className="dockview-theme-abyss"
              components={PANEL_COMPONENTS}
              onReady={(ev) => void handleReady(ev)}
            />
          </div>

          {!bottomCollapsed && (
            <div
              className="resize-handle-y"
              onPointerDown={(e) => startResize('bottom', e)}
              role="separator"
              aria-orientation="horizontal"
              title={t('drawer.resizeBottom')}
            />
          )}

          <div className={`bottom-drawer ${bottomCollapsed ? 'drawer-collapsed' : ''}`}>
            <div className="bottom-tabs-header">
              <div className="bottom-tabs-left" role="tablist" aria-label={t('bottom.drawerAria')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={bottomTab === 'console'}
                  className={`bottom-tab-btn ${bottomTab === 'console' ? 'active' : ''}`}
                  onClick={() => setBottomTab('console')}
                >
                  <ActivityIcon size={13} />
                  <span>{t('bottom.consoleVisual')}</span>
                  <span className="tabular-num muted-text" style={{ fontSize: 10.5 }}>
                    {consoleLogs.length}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={bottomTab === 'terminal'}
                  className={`bottom-tab-btn ${bottomTab === 'terminal' ? 'active' : ''}`}
                  onClick={() => setBottomTab('terminal')}
                >
                  <TerminalIcon size={13} />
                  <span>{t('drawer.terminal')}</span>
                </button>
              </div>
              <button
                type="button"
                className="btn-icon-xs"
                onClick={toggleBottom}
                title={t('drawer.collapseTerminal')}
              >
                <CloseIcon size={13} />
              </button>
            </div>
            <div className="bottom-drawer-body">
              {bottomTab === 'console' && <ConsolePanel />}
              <div
                style={{
                  display: bottomTab === 'terminal' ? 'flex' : 'none',
                  width: '100%',
                  height: '100%',
                }}
              >
                <TerminalPanel visible={!bottomCollapsed && bottomTab === 'terminal'} />
              </div>
            </div>
          </div>
        </div>

        {!rightCollapsed && (
          <div
            className="resize-handle-x"
            onPointerDown={(e) => startResize('right', e)}
            role="separator"
            aria-orientation="vertical"
            title={t('drawer.resizeRight')}
          />
        )}

        {/* Right Collapsible AI Chat Drawer */}
        <aside className={`right-drawer ${rightCollapsed ? 'drawer-collapsed' : ''}`}>
          <ChatPanel />
        </aside>
      </div>

      <PreviewLightbox />
      <BranchReviewModal />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <CommandPalette
        onOpenSettings={() => setSettingsOpen(true)}
        onStartNewFile={() => {
          setActiveLeftSection('explorer');
          setNewFileTriggerNonce((n) => n + 1);
        }}
      />
    </div>
  );
};
