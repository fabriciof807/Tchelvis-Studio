import React, { useEffect, useState } from 'react';
import { ipc, listenEvent, type FsChangedPayload, type PiEventPayload } from './types/ipc';
import { useWorkspaceStore } from './store/workspaceStore';
import { useI18n } from './i18n/useI18n';
import { DockManager } from './docking/DockManager';
import { SettingsModal } from './components/SettingsModal';
import { getMediaKind } from './panels/mediaUtils';
import {
  clearMediaBlobCache,
  invalidateMediaBlobCache,
} from './panels/MediaViewerPanel';
import { FolderIcon, FolderSearchIcon, SettingsIcon } from './components/Icons';

export const App: React.FC = () => {
  const { locale, t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recentWorkspaces = useWorkspaceStore((s) => s.recentWorkspaces);
  const loadRecentWorkspaces = useWorkspaceStore((s) => s.loadRecentWorkspaces);
  const openWorkspace = useWorkspaceStore((s) => s.openWorkspace);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const toggleBottom = useWorkspaceStore((s) => s.toggleBottom);
  const startPreview = useWorkspaceStore((s) => s.startPreview);
  const setPreviewLightboxOpen = useWorkspaceStore((s) => s.setPreviewLightboxOpen);
  const handlePiEvent = useWorkspaceStore((s) => s.handlePiEvent);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const refreshFileTree = useWorkspaceStore((s) => s.refreshFileTree);
  const refreshLenses = useWorkspaceStore((s) => s.refreshLenses);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const refreshGitBranches = useWorkspaceStore((s) => s.refreshGitBranches);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const hasRunningLoops = useWorkspaceStore((s) =>
    s.loopRuns.some((r) => r.status === 'running')
  );

  const [manualPath, setManualPath] = useState('');
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    void loadRecentWorkspaces();
  }, [loadRecentWorkspaces]);

  // Window-scoped keyboard shortcuts (Ctrl+B, Ctrl+L, Ctrl+J, F5)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!useWorkspaceStore.getState().workspace) return;

      if (e.key === 'F5') {
        e.preventDefault();
        const status = useWorkspaceStore.getState().previewStatus;
        if (status?.running && status.engine === 'web') {
          setPreviewLightboxOpen(true);
        } else {
          void startPreview('main');
        }
        return;
      }

      if (e.ctrlKey && !e.altKey && !e.shiftKey) {
        const key = e.key.toLowerCase();
        if (key === 'b') {
          e.preventDefault();
          toggleLeft();
        } else if (key === 'l') {
          e.preventDefault();
          toggleRight();
        } else if (key === 'j') {
          e.preventDefault();
          toggleBottom();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleLeft, toggleRight, toggleBottom, startPreview, setPreviewLightboxOpen]);

  // Global Tauri / Mock event subscriptions
  useEffect(() => {
    if (!workspace) return;

    let disposed = false;
    const unlisteners: Array<() => void> = [];
    let fsTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingFs = {
      tree: false,
      lenses: false,
      loops: false,
      kanban: false,
    };

    const scheduleFsFlush = () => {
      if (fsTimer !== null) return;
      fsTimer = setTimeout(() => {
        fsTimer = null;
        if (disposed) return;
        if (pendingFs.tree) {
          pendingFs.tree = false;
          void refreshFileTree();
        }
        if (pendingFs.lenses) {
          pendingFs.lenses = false;
          void refreshLenses();
        }
        if (pendingFs.loops) {
          pendingFs.loops = false;
          void refreshLoopRuns();
        }
        if (pendingFs.kanban) {
          pendingFs.kanban = false;
          void refreshKanbanBoard();
        }
      }, 50);
    };

    void listenEvent<PiEventPayload>('pi://event', (payload) => {
      handlePiEvent(payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listenEvent('loops://updated', () => {
      void refreshLoopRuns();
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listenEvent('kanban://updated', () => {
      void refreshKanbanBoard();
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listenEvent('git://branch-changed', () => {
      void Promise.all([
        refreshGitBranches(),
        refreshFileTree(),
        refreshKanbanBoard(),
        refreshLoopRuns(),
        refreshLenses(),
      ]);
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listenEvent<FsChangedPayload>('fs://changed', (payload) => {
      let dirty = false;
      if (payload.rel_path && (payload.kind === 'modify' || payload.kind === 'remove')) {
        invalidateMediaBlobCache(payload.rel_path);
      }
      if (payload.kind === 'create' || payload.kind === 'remove') {
        pendingFs.tree = true;
        dirty = true;
      }
      if (payload.rel_path?.startsWith('.hub/views/')) {
        pendingFs.lenses = true;
        dirty = true;
      }
      if (payload.rel_path?.startsWith('.loops/')) {
        pendingFs.loops = true;
        dirty = true;
      }
      if (payload.rel_path === '.hub/kanban.json') {
        pendingFs.kanban = true;
        dirty = true;
      }
      if (dirty) {
        scheduleFsFlush();
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    void listenEvent<{ path: string; panel_type?: string }>('hub://ui_open', (payload) => {
      const pType =
        payload.panel_type === 'loops' ||
        payload.panel_type === 'terminal' ||
        payload.panel_type === 'lens' ||
        payload.panel_type === 'kanban'
          ? payload.panel_type
          : 'markdown';
      const title = payload.path.split('/').pop() ?? payload.path;
      if (pType === 'lens') {
        requestOpenPanel('lens', title, { lensId: payload.path, title });
      } else if (pType === 'loops') {
        requestOpenPanel('loops', 'Loops', { runId: payload.path });
      } else if (pType === 'terminal') {
        requestOpenPanel('terminal', 'Terminal', {});
      } else if (pType === 'kanban') {
        requestOpenPanel('kanban', 'Kanban', {});
      } else {
        const mediaKind = getMediaKind(payload.path);
        if (mediaKind) {
          requestOpenPanel('media', title, { relPath: payload.path, mediaKind });
        } else {
          requestOpenPanel('markdown', title, { relPath: payload.path });
        }
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });

    return () => {
      disposed = true;
      clearMediaBlobCache();
      if (fsTimer !== null) {
        clearTimeout(fsTimer);
        fsTimer = null;
      }
      for (const fn of unlisteners) fn();
    };
  }, [
    workspace,
    handlePiEvent,
    refreshLoopRuns,
    refreshFileTree,
    refreshLenses,
    refreshKanbanBoard,
    refreshGitBranches,
    requestOpenPanel,
  ]);

  // Safety refresh while a loop is actively running so elapsed/stage updates never stall
  useEffect(() => {
    if (!workspace || !hasRunningLoops) return;
    const id = window.setInterval(() => {
      void refreshLoopRuns();
    }, 3000);
    return () => window.clearInterval(id);
  }, [workspace, hasRunningLoops, refreshLoopRuns]);

  const handleOpenPath = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    setOpening(true);
    setOpenError(null);
    try {
      await openWorkspace(trimmed);
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(false);
    }
  };

  const handlePickFolder = async () => {
    setOpenError(null);
    try {
      const selected = await ipc.pickWorkspaceDirectory();
      if (selected) {
        setManualPath(selected);
        await handleOpenPath(selected);
      }
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    }
  };

  if (!workspace) {
    return (
      <div className="welcome-screen">
        <div className="welcome-card">
          <div className="welcome-header">
            <div className="welcome-top-row">
              <span className="brand-mark">Tchelvis Game Studio</span>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => setSettingsOpen(true)}
                title={t('app.settingsTooltip')}
              >
                <SettingsIcon size={14} />
                <span>{t('app.settings')}</span>
              </button>
            </div>
            <h1>{t('app.subtitle')}</h1>
            <p className="muted-text">{t('app.welcomeDesc')}</p>
          </div>

          <div className="welcome-picker-row">
            <button
              type="button"
              className="btn-primary-md inline-icon-btn"
              onClick={() => void handlePickFolder()}
              disabled={opening}
            >
              <FolderSearchIcon size={16} />
              <span>{opening ? t('app.opening') : t('app.pickFolder')}</span>
            </button>

            <form
              className="welcome-open-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleOpenPath(manualPath);
              }}
            >
              <input
                type="text"
                className="welcome-input"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder={t('app.pathPlaceholder')}
              />
              <button
                type="submit"
                className="btn-ghost-sm"
                disabled={opening || !manualPath.trim()}
              >
                {t('app.open')}
              </button>
            </form>
          </div>

          {openError && <div className="banner-error">{openError}</div>}

          <div className="recent-section">
            <h2>{t('app.recentProjects')}</h2>
            {recentWorkspaces.length === 0 ? (
              <p className="muted-text">{t('app.noRecentProjects')}</p>
            ) : (
              <div className="recent-list">
                {recentWorkspaces.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className="recent-item"
                    onClick={() => void handleOpenPath(item.path)}
                  >
                    <div className="recent-item-left">
                      <FolderIcon size={16} className="recent-folder-icon" />
                      <div>
                        <div className="recent-name">{item.name}</div>
                        <div className="recent-path">{item.path}</div>
                      </div>
                    </div>
                    <span className="recent-date">
                      {new Date(item.last_opened).toLocaleDateString(locale)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </div>
    );
  }

  return <DockManager />;
};

export default App;
