import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { ipc, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { PANEL_COMPONENTS } from './panelRegistry';
import { PresetsBar } from './PresetsBar';
import { ChatPanel } from '../panels/ChatPanel';
import { TerminalPanel } from '../panels/TerminalPanel';
import { PreviewLightbox } from '../panels/PreviewLightbox';
import { SettingsModal } from '../components/SettingsModal';
import { getMediaKind } from '../panels/mediaUtils';
import {
  BoxIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CloseIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  KanbanIcon,
  LayersIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  RepeatIcon,
  SettingsIcon,
  TerminalIcon,
} from '../components/Icons';

const DRAWER_SIZES_KEY = 'game-hub:drawer-sizes';

interface DrawerSizes {
  left: number;
  right: number;
  bottom: number;
}

const DEFAULT_DRAWER_SIZES: DrawerSizes = { left: 240, right: 340, bottom: 220 };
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
      left: typeof parsed.left === 'number' ? clamp(parsed.left, 160, 520) : 240,
      right: typeof parsed.right === 'number' ? clamp(parsed.right, 220, 680) : 340,
      bottom: typeof parsed.bottom === 'number' ? clamp(parsed.bottom, 100, 600) : 220,
    };
  } catch {
    return DEFAULT_DRAWER_SIZES;
  }
}

interface TreeExpandSignal {
  expanded: boolean;
  version: number;
}

const FileTreeItem: React.FC<{
  node: FileTreeNode;
  depth: number;
  unsavedLabel: string;
  expandSignal: TreeExpandSignal | null;
  onOpenFile: (relPath: string, name: string) => void;
}> = memo(({ node, depth, unsavedLabel, expandSignal, onOpenFile }) => {
  const [expanded, setExpanded] = useState(depth < 1);
  const isDirty = useWorkspaceStore((s) => !node.is_dir && s.dirtyFilesSet.has(node.rel_path));

  useEffect(() => {
    if (expandSignal && expandSignal.version > 0) {
      setExpanded(expandSignal.expanded);
    }
  }, [expandSignal]);

  if (node.is_dir) {
    return (
      <div className="tree-node-group">
        <button
          type="button"
          className="tree-row tree-dir"
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          onClick={() => setExpanded((e) => !e)}
        >
          <span className="tree-caret">
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </span>
          <span className="tree-label">{node.name}</span>
        </button>
        {expanded &&
          node.children?.map((child) => (
            <FileTreeItem
              key={child.rel_path}
              node={child}
              depth={depth + 1}
              unsavedLabel={unsavedLabel}
              expandSignal={expandSignal}
              onOpenFile={onOpenFile}
            />
          ))}
      </div>
    );
  }

  const mediaKind = getMediaKind(node.rel_path);

  return (
    <button
      type="button"
      className="tree-row tree-file"
      style={{ paddingLeft: `${18 + depth * 12}px` }}
      onClick={() => onOpenFile(node.rel_path, node.name)}
      title={node.rel_path}
    >
      {mediaKind === 'image' ? (
        <ImageIcon size={13} className="tree-file-icon" />
      ) : mediaKind === 'model3d' ? (
        <BoxIcon size={13} className="tree-file-icon" />
      ) : (
        <FileTextIcon size={13} className="tree-file-icon" />
      )}
      <span className="tree-label">{node.name}</span>
      {isDirty && <span className="tree-dirty-dot" title={unsavedLabel} />}
    </button>
  );
});

FileTreeItem.displayName = 'FileTreeItem';

export const DockManager: React.FC = () => {
  const { t } = useI18n();
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const lenses = useWorkspaceStore((s) => s.lenses);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const bottomCollapsed = useWorkspaceStore((s) => s.bottomCollapsed);
  const activeLeftSection = useWorkspaceStore((s) => s.activeLeftSection);
  const pendingPanelRequest = useWorkspaceStore((s) => s.pendingPanelRequest);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);

  const setActiveLeftSection = useWorkspaceStore((s) => s.setActiveLeftSection);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const toggleBottom = useWorkspaceStore((s) => s.toggleBottom);
  const setFocusedPanel = useWorkspaceStore((s) => s.setFocusedPanel);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const clearPendingPanelRequest = useWorkspaceStore((s) => s.clearPendingPanelRequest);
  const startPreview = useWorkspaceStore((s) => s.startPreview);
  const setPreviewLightboxOpen = useWorkspaceStore((s) => s.setPreviewLightboxOpen);
  const refreshFileTree = useWorkspaceStore((s) => s.refreshFileTree);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [allFoldersExpanded, setAllFoldersExpanded] = useState(false);
  const [treeExpandSignal, setTreeExpandSignal] = useState<TreeExpandSignal | null>(null);

  const handleToggleAllFolders = useCallback(() => {
    setAllFoldersExpanded((prev) => {
      const next = !prev;
      setTreeExpandSignal((sig) => ({
        expanded: next,
        version: (sig?.version ?? 0) + 1,
      }));
      return next;
    });
  }, []);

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

  const openDefaultPanels = useCallback((api: DockviewApi) => {
    let firstMd: FileTreeNode | undefined;
    for (const n of fileTree) {
      if (!n.is_dir && n.rel_path.endsWith('.md')) {
        firstMd = n;
        break;
      }
      if (n.is_dir && n.children) {
        for (const c of n.children) {
          if (!c.is_dir && c.rel_path.endsWith('.md')) {
            firstMd = c;
            break;
          }
        }
        if (firstMd) break;
      }
    }

    if (firstMd) {
      api.addPanel({
        id: `md:${firstMd.rel_path}`,
        component: 'markdown',
        title: firstMd.name,
        params: { relPath: firstMd.rel_path },
      });
    } else {
      api.addPanel({
        id: 'loops:main',
        component: 'loops',
        title: 'Loops (Tchelvis)',
        params: {},
      });
    }
  }, [fileTree]);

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

  // Handle panel open requests from store (wikilinks, explorer, loops, lenses, media, ui_open)
  useEffect(() => {
    if (!pendingPanelRequest || !dockApiRef.current) return;
    const api = dockApiRef.current;
    const { panelType, title, params } = pendingPanelRequest;

    let panelId = `${panelType}:default`;
    if (panelType === 'markdown' && typeof params.relPath === 'string') {
      panelId = `md:${params.relPath}`;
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
    } else if ((panelType as string) === 'browser') {
      panelId = 'browser:main';
    }

    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      if (panelType === 'loops' && (params.runId || params.draftTitle || params.draftSpec)) {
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

  const handleOpenKanbanPanel = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const panelId = 'kanban:main';
    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
    } else {
      api.addPanel({
        id: panelId,
        component: 'kanban',
        title: t('kanban.tabTitle'),
        params: {},
      });
    }
  }, [t]);

  const handleOpenBrowserPanel = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const panelId = 'browser:main';
    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
    } else {
      api.addPanel({
        id: panelId,
        component: 'browser',
        title: t('browser.tabTitle'),
        params: { initialUrl: 'https://labs.google/fx/tools/flow' },
      });
    }
  }, [t]);

  const handleOpenFile = useCallback(
    (relPath: string, name: string) => {
      const mediaKind = getMediaKind(relPath);
      if (mediaKind) {
        requestOpenPanel('media', name, { relPath, mediaKind });
      } else {
        requestOpenPanel('markdown', name, { relPath });
      }
    },
    [requestOpenPanel]
  );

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

  return (
    <div ref={hubRootRef} className="hub-root">
      <PresetsBar
        onApplyPresetLayout={handleApplyPresetLayout}
        onResetDefaultLayout={handleResetDefaultLayout}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="hub-workspace-body">
        {/* ~42px Activity Bar */}
        <aside className="activity-bar" aria-label="Activity Bar">
          <button
            type="button"
            className={`activity-btn ${!leftCollapsed && activeLeftSection === 'explorer' ? 'active' : ''}`}
            onClick={() => handleActivityClick('explorer')}
            title={t('activity.explorer')}
          >
            <FolderIcon size={17} />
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
            <RepeatIcon size={17} />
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
            <LayersIcon size={17} />
          </button>

          <div className="activity-spacer" />

          <button
            type="button"
            className="activity-btn"
            onClick={handleOpenKanbanPanel}
            title={t('activity.kanban')}
          >
            <KanbanIcon size={16} />
          </button>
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
            className={`activity-btn ${previewStatus?.running ? 'active' : ''}`}
            onClick={() =>
              previewStatus?.running
                ? setPreviewLightboxOpen(true)
                : void startPreview('main')
            }
            title={t('activity.preview')}
          >
            <PlayIcon size={16} />
          </button>
          <button
            type="button"
            className={`activity-btn ${!bottomCollapsed ? 'active' : ''}`}
            onClick={toggleBottom}
            title={t('activity.terminal')}
          >
            <TerminalIcon size={16} />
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

        {/* Left Collapsible Drawer (kept mounted for instant Zen Mode) */}
        <aside className={`left-drawer ${leftCollapsed ? 'drawer-collapsed' : ''}`}>
          {activeLeftSection === 'explorer' && (
            <div className="drawer-section">
              <div className="drawer-header">
                <span>{t('drawer.explorer')}</span>
                <div className="drawer-header-actions">
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={handleToggleAllFolders}
                    title={allFoldersExpanded ? t('drawer.collapseAll') : t('drawer.expandAll')}
                    aria-label={allFoldersExpanded ? t('drawer.collapseAll') : t('drawer.expandAll')}
                  >
                    {allFoldersExpanded ? (
                      <ChevronsDownUpIcon size={13} />
                    ) : (
                      <ChevronsUpDownIcon size={13} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={() => void refreshFileTree()}
                    title={t('drawer.refreshTree')}
                  >
                    <RefreshIcon size={13} />
                  </button>
                </div>
              </div>
              <div className="drawer-scroll">
                {fileTree.length === 0 ? (
                  <div className="drawer-empty">{t('drawer.emptyWorkspace')}</div>
                ) : (
                  fileTree.map((node) => (
                    <FileTreeItem
                      key={node.rel_path}
                      node={node}
                      depth={0}
                      unsavedLabel={t('drawer.unsaved')}
                      expandSignal={treeExpandSignal}
                      onOpenFile={handleOpenFile}
                    />
                  ))
                )}
              </div>
            </div>
          )}

          {activeLeftSection === 'loops' && (
            <div className="drawer-section">
              <div className="drawer-header">
                <span>{t('drawer.loops')}</span>
                <div className="drawer-header-actions">
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={() => requestOpenPanel('loops', 'Loops', {})}
                    title={t('loops.newLoop')}
                    aria-label={t('loops.newLoop')}
                  >
                    <PlusIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={() => void refreshLoopRuns()}
                    title={t('loops.refresh')}
                    aria-label={t('loops.refresh')}
                  >
                    <RefreshIcon size={13} />
                  </button>
                </div>
              </div>
              <div className="drawer-scroll">
                {loopRuns.length === 0 ? (
                  <div className="drawer-empty">
                    <div>{t('drawer.noLoops')}</div>
                    <button
                      type="button"
                      className="btn-primary-sm"
                      style={{ marginTop: 8 }}
                      onClick={() => requestOpenPanel('loops', 'Loops', {})}
                    >
                      + {t('loops.newLoop')}
                    </button>
                  </div>
                ) : (
                  loopRuns.map((run) => (
                    <button
                      key={run.run_id}
                      type="button"
                      className="drawer-list-item"
                      onClick={() =>
                        requestOpenPanel('loops', 'Loops', { runId: run.run_id })
                      }
                    >
                      <div className="drawer-item-title">{run.title}</div>
                      <span className={`loop-status-pill status-${run.status}`}>
                        {run.status}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {activeLeftSection === 'lenses' && (
            <div className="drawer-section">
              <div className="drawer-header">
                <span>{t('drawer.lenses')}</span>
              </div>
              <div className="drawer-scroll">
                {lenses.length === 0 ? (
                  <div className="drawer-empty">{t('drawer.noLenses')}</div>
                ) : (
                  lenses.map((lens) => (
                    <button
                      key={lens.lens_id}
                      type="button"
                      className="drawer-list-item"
                      onClick={() =>
                        requestOpenPanel('lens', lens.title, {
                          lensId: lens.lens_id,
                          title: lens.title,
                        })
                      }
                    >
                      <div className="drawer-item-title">{lens.title}</div>
                      <span className="muted-text">{lens.lens_id}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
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

        {/* Center Dockview Grid + Bottom Terminal Drawer */}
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
            <div className="drawer-header">
              <span>{t('drawer.terminal')}</span>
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
              <TerminalPanel visible={!bottomCollapsed} />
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

        {/* Right Collapsible Chat Drawer (kept mounted for instant Zen Mode) */}
        <aside className={`right-drawer ${rightCollapsed ? 'drawer-collapsed' : ''}`}>
          <ChatPanel />
        </aside>
      </div>

      <PreviewLightbox />
      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
};
