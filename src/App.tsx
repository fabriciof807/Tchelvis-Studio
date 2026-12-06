import React, { useEffect, useState } from 'react';
import {
  ENGINE_PROFILES,
  getEngineProfile,
  ipc,
  listenEvent,
  type FsChangedPayload,
  type GameEngineId,
  type PiEventPayload,
} from './types/ipc';
import { useWorkspaceStore } from './store/workspaceStore';
import { useI18n } from './i18n/useI18n';
import { DockManager } from './docking/DockManager';
import { SettingsModal } from './components/SettingsModal';
import { ToastViewport } from './components/ToastViewport';
import { getFileKind, getMediaKind } from './panels/mediaUtils';
import {
  clearMediaBlobCache,
  invalidateMediaBlobCache,
} from './panels/MediaViewerPanel';
import {
  FolderIcon,
  FolderPlusIcon,
  FolderSearchIcon,
  GamepadIcon,
  SettingsIcon,
} from './components/Icons';

export const App: React.FC = () => {
  const { locale, t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const recentWorkspaces = useWorkspaceStore((s) => s.recentWorkspaces);
  const loadRecentWorkspaces = useWorkspaceStore((s) => s.loadRecentWorkspaces);
  const openWorkspace = useWorkspaceStore((s) => s.openWorkspace);
  const createProject = useWorkspaceStore((s) => s.createProject);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const toggleBottom = useWorkspaceStore((s) => s.toggleBottom);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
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

  // Welcome screen inline project creator & keyboard list focus
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectEngine, setNewProjectEngine] = useState<GameEngineId>('web');
  const [customRunCommand, setCustomRunCommand] = useState('');
  const [selectedRecentIdx, setSelectedRecentIdx] = useState(0);

  useEffect(() => {
    void loadRecentWorkspaces();
  }, [loadRecentWorkspaces]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  useEffect(() => {
    if (selectedRecentIdx >= recentWorkspaces.length) {
      setSelectedRecentIdx(0);
    }
  }, [recentWorkspaces.length, selectedRecentIdx]);

  // Welcome screen keyboard navigation for recent projects
  useEffect(() => {
    if (workspace || settingsOpen || showCreateProject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (recentWorkspaces.length === 0) return;
      if (e.key === 'ArrowDown' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setSelectedRecentIdx((i) => (i + 1) % recentWorkspaces.length);
      } else if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSelectedRecentIdx(
          (i) => (i - 1 + recentWorkspaces.length) % recentWorkspaces.length
        );
      } else if (e.key === 'Enter') {
        const chosen = recentWorkspaces[selectedRecentIdx];
        if (chosen) {
          e.preventDefault();
          void handleOpenPath(chosen.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [workspace, settingsOpen, showCreateProject, recentWorkspaces, selectedRecentIdx]);

  // Window-scoped keyboard shortcuts (Ctrl/Cmd+K, Ctrl/Cmd+B, Ctrl/Cmd+L, Ctrl/Cmd+J, F5)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const store = useWorkspaceStore.getState();
      if (!store.workspace) return;

      const isMod = e.ctrlKey || e.metaKey;
      const targetEl = e.target instanceof Element ? e.target : null;
      const insideNeovim = Boolean(targetEl?.closest('.nvim-editor-shell'));

      if (isMod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        if (store.activeModalCount > 0 && !store.commandPaletteOpen) return;
        e.preventDefault();
        setCommandPaletteOpen(!store.commandPaletteOpen);
        return;
      }

      if (store.activeModalCount > 0) return;

      if (e.key === 'F5') {
        e.preventDefault();
        requestOpenPanel('preview', t('playtest.tabTitle'), {});
        return;
      }

      if (insideNeovim) return;

      if (isMod && !e.altKey && !e.shiftKey) {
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
  }, [toggleLeft, toggleRight, toggleBottom, setCommandPaletteOpen, requestOpenPanel, t]);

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
        payload.panel_type === 'kanban' ||
        payload.panel_type === 'preview' ||
        payload.panel_type === 'assets' ||
        payload.panel_type === 'gamedata' ||
        payload.panel_type === 'code' ||
        payload.panel_type === 'mcp'
          ? payload.panel_type
          : 'auto';
      const title = payload.path.split('/').pop() ?? payload.path;
      if (pType === 'lens') {
        requestOpenPanel('lens', title, { lensId: payload.path, title });
      } else if (pType === 'loops') {
        requestOpenPanel('loops', 'Loops', { runId: payload.path });
      } else if (pType === 'terminal') {
        requestOpenPanel('terminal', 'Terminal', {});
      } else if (pType === 'kanban') {
        requestOpenPanel('kanban', t('kanban.tabTitle'), {});
      } else if (pType === 'preview') {
        requestOpenPanel('preview', t('playtest.tabTitle'), {});
      } else if (pType === 'assets') {
        requestOpenPanel('assets', t('assets.tabTitle'), {});
      } else if (pType === 'gamedata') {
        requestOpenPanel('gamedata', title, { relPath: payload.path });
      } else if (pType === 'code') {
        requestOpenPanel('code', title, { relPath: payload.path });
      } else if (pType === 'mcp') {
        requestOpenPanel('mcp', t('mcp.tabTitle'), {});
      } else {
        const kind = getFileKind(payload.path);
        if (kind === 'image' || kind === 'model3d') {
          const mediaKind = getMediaKind(payload.path) ?? 'image';
          requestOpenPanel('media', title, { relPath: payload.path, mediaKind });
        } else if (kind === 'data') {
          requestOpenPanel('gamedata', title, { relPath: payload.path });
        } else if (kind === 'code') {
          requestOpenPanel('code', title, { relPath: payload.path });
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
    t,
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

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed) return;
    setOpening(true);
    setOpenError(null);
    try {
      await createProject(trimmed, newProjectEngine, customRunCommand.trim() || undefined);
      setNewProjectName('');
      setCustomRunCommand('');
      setShowCreateProject(false);
    } catch (err) {
      setOpenError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(false);
    }
  };

  const selectedEngineProfile = getEngineProfile(newProjectEngine);
  const engineDescKey = `engine.${selectedEngineProfile.id}.desc` as const;

  if (!workspace) {
    return (
      <div className="welcome-screen">
        <div className="welcome-card">
          <div className="welcome-header">
            <div className="welcome-top-row">
              <span className="brand-mark inline-icon-text">
                <GamepadIcon size={15} />
                <span>Tchelvis Game Studio</span>
              </span>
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
            <h1>{t('welcome.headline')}</h1>
            <p className="muted-text">{t('welcome.description')}</p>
          </div>

          <div className="welcome-picker-row">
            <div className="welcome-actions-grid">
              <button
                type="button"
                className="btn-primary-md inline-icon-btn"
                onClick={() => void handlePickFolder()}
                disabled={opening}
              >
                <FolderSearchIcon size={16} />
                <span>{opening ? t('app.opening') : t('app.pickFolder')}</span>
              </button>

              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => setShowCreateProject((v) => !v)}
                disabled={opening}
                style={{ justifyContent: 'center', padding: '9px 14px', fontSize: '13.5px' }}
              >
                <FolderPlusIcon size={16} />
                <span>
                  {showCreateProject
                    ? t('welcome.cancelCreateProject')
                    : t('welcome.createProject')}
                </span>
              </button>
            </div>

            {showCreateProject && (
              <form className="welcome-create-box" onSubmit={(e) => void handleCreateProject(e)}>
                <div className="welcome-create-row">
                  <input
                    type="text"
                    className="welcome-input"
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    placeholder={t('welcome.projectNamePlaceholder')}
                    autoFocus
                  />
                </div>
                <div
                  className="engine-profile-grid"
                  role="radiogroup"
                  aria-label={t('welcome.engineGroupAria')}
                >
                  {ENGINE_PROFILES.map((profile) => {
                    const active = newProjectEngine === profile.id;
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className={`engine-profile-card ${active ? 'active' : ''}`}
                        onClick={() => {
                          setNewProjectEngine(profile.id);
                          setCustomRunCommand('');
                        }}
                      >
                        <span className="engine-profile-title">{profile.label}</span>
                        <span className="engine-profile-meta">
                          {profile.language} · {profile.defaultRunCommand}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {newProjectEngine !== 'web' && (
                  <div className="welcome-create-row">
                    <input
                      type="text"
                      className="welcome-input mono-input"
                      value={customRunCommand}
                      onChange={(e) => setCustomRunCommand(e.target.value)}
                      placeholder={t('welcome.runCmdPlaceholder', {
                        cmd: selectedEngineProfile.defaultRunCommand,
                      })}
                    />
                  </div>
                )}
                <div className="welcome-create-row" style={{ justifyContent: 'space-between' }}>
                  <span className="muted-text" style={{ fontSize: '12px' }}>
                    {t(engineDescKey)}
                  </span>
                  <button
                    type="submit"
                    className="btn-primary-sm"
                    disabled={opening || !newProjectName.trim()}
                  >
                    {t('welcome.initProject')}
                  </button>
                </div>
              </form>
            )}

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
            <div className="recent-section-head">
              <h2>{t('app.recentProjects')}</h2>
              {recentWorkspaces.length > 0 && (
                <span className="kbd-hint">{t('welcome.kbdHint')}</span>
              )}
            </div>
            {recentWorkspaces.length === 0 ? (
              <p className="muted-text">{t('app.noRecentProjects')}</p>
            ) : (
              <div className="recent-list">
                {recentWorkspaces.map((item, idx) => (
                  <button
                    key={item.path}
                    type="button"
                    className={`recent-item ${idx === selectedRecentIdx ? 'selected' : ''}`}
                    onMouseEnter={() => setSelectedRecentIdx(idx)}
                    onClick={() => void handleOpenPath(item.path)}
                  >
                    <div className="recent-item-left">
                      <FolderIcon size={16} className="recent-folder-icon" />
                      <div style={{ minWidth: 0 }}>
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
        <ToastViewport />
      </div>
    );
  }

  return (
    <>
      <DockManager />
      <ToastViewport />
    </>
  );
};

export default App;
