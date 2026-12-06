import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import {
  getEngineProfile,
  ipc,
  resolveAssetPreviewUrl,
  type FileTreeNode,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { PANEL_COMPONENTS } from './panelRegistry';
import { PresetsBar } from './PresetsBar';
import { ChatPanel } from '../panels/ChatPanel';
import { TerminalPanel } from '../panels/TerminalPanel';
import { ConsolePanel } from '../panels/ConsolePanel';
import { PreviewLightbox } from '../panels/PreviewLightbox';
import { SettingsModal } from '../components/SettingsModal';
import { BranchReviewModal } from '../components/BranchReviewModal';
import { CommandPalette } from '../components/CommandPalette';
import {
  getFileKind,
  getLanguageLabel,
  getMediaKind,
  resolvePanelForWorkspaceFile,
} from '../panels/mediaUtils';
import {
  ActivityIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  BoxIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  GamepadIcon,
  GlobeIcon,
  ImageIcon,
  KanbanIcon,
  LayersIcon,
  LayoutGridIcon,
  ListTreeIcon,
  MessageSquareIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  RepeatIcon,
  SettingsIcon,
  SlidersIcon,
  TerminalIcon,
  TrashIcon,
} from '../components/Icons';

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

type ExplorerFormatFilter = 'all' | 'media' | 'gamedata' | 'code' | 'markdown';
type NewFileTemplate = 'gdd' | 'ts' | 'gd' | 'lua' | 'rs' | 'c' | 'json' | 'txt';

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

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.is_dir) {
      out.push(...flattenFiles(node.children ?? []));
    } else {
      out.push(node);
    }
  }
  return out;
}

const HIDDEN_EXPLORER_DIRS = new Set([
  '.godot',
  '.hub',
  '.git',
  '.loops',
  'node_modules',
  'target',
  '__pycache__',
  '.vscode',
  '.idea',
]);

function filterTreeNodes(
  nodes: FileTreeNode[],
  query: string,
  format: ExplorerFormatFilter,
  assetTags: Record<string, { tags: string[]; notes?: string }>,
  showHidden: boolean
): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.is_dir) {
      if (
        !showHidden &&
        !query &&
        (HIDDEN_EXPLORER_DIRS.has(node.name) || node.name.startsWith('.'))
      ) {
        continue;
      }
      const children = filterTreeNodes(node.children ?? [], query, format, assetTags, showHidden);
      if (children.length > 0) {
        out.push({ ...node, children });
      }
    } else {
      const kind = getFileKind(node.rel_path);
      const matchesFormat =
        format === 'all' ||
        (format === 'media' && (kind === 'image' || kind === 'model3d')) ||
        (format === 'gamedata' && kind === 'data') ||
        (format === 'code' && kind === 'code') ||
        (format === 'markdown' && kind === 'markdown');
      if (!matchesFormat) continue;
      if (query) {
        const meta = assetTags[node.rel_path];
        const hay = `${node.name} ${node.rel_path} ${(meta?.tags ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      out.push(node);
    }
  }
  return out;
}

function buildTemplateContent(template: NewFileTemplate, relPath: string): string {
  const baseName = relPath.split('/').pop()?.replace(/\.[^.]+$/, '') ?? 'novo';
  if (template === 'gdd') {
    return `# ${baseName}\n\n## Objetivo\nDescreva a mecânica ou sistema de jogo.\n\n## Regras\n- Regra 1\n- Regra 2\n`;
  }
  if (template === 'ts') {
    return `export interface ${baseName.replace(/[^a-zA-Z0-9]/g, '') || 'System'}Config {\n  enabled: boolean;\n  power: number;\n}\n\nexport function updateSystem(dt: number, power: number): number {\n  return dt * power;\n}\n`;
  }
  if (template === 'gd') {
    return `extends Node2D\n\n@export var speed: float = 220.0\n\nfunc _physics_process(delta: float) -> void:\n\tpass\n`;
  }
  if (template === 'lua') {
    return `local ${baseName.replace(/[^a-zA-Z0-9_]/g, '_') || 'module'} = {}\n\nfunction ${baseName.replace(/[^a-zA-Z0-9_]/g, '_') || 'module'}.update(dt)\n  -- Lógica LÖVE / Lua\nend\n\nreturn ${baseName.replace(/[^a-zA-Z0-9_]/g, '_') || 'module'}\n`;
  }
  if (template === 'rs') {
    return `use bevy::prelude::*;\n\npub fn ${baseName.replace(/[^a-zA-Z0-9_]/g, '_') || 'system'}_tick(_time: Res<Time>) {\n    // Sistema Bevy\n}\n`;
  }
  if (template === 'c') {
    return `#include "raylib.h"\n\nvoid ${baseName.replace(/[^a-zA-Z0-9_]/g, '_') || 'update'}(float dt) {\n    (void)dt;\n}\n`;
  }
  if (template === 'txt') {
    return '';
  }
  return JSON.stringify(
    {
      name: baseName,
      enabled: true,
      multiplier: 1.0,
    },
    null,
    2
  );
}

function extensionForTemplate(template: NewFileTemplate): string {
  if (template === 'gdd') return 'md';
  return template;
}

function defaultFileNameForTemplate(template: NewFileTemplate): string {
  if (template === 'gdd') return 'novo-sistema.md';
  if (template === 'ts') return 'novoSistema.ts';
  if (template === 'gd') return 'novo_ator.gd';
  if (template === 'lua') return 'sistema.lua';
  if (template === 'rs') return 'sistema.rs';
  if (template === 'c') return 'sistema.c';
  if (template === 'txt') return 'notas.txt';
  return 'novo-config.json';
}

function defaultPathForTemplate(template: NewFileTemplate): string {
  if (template === 'gdd') return 'gdd/novo-sistema.md';
  if (template === 'ts') return 'game/src/novoSistema.ts';
  if (template === 'gd') return 'game/scripts/novo_ator.gd';
  if (template === 'lua') return 'src/sistema.lua';
  if (template === 'rs') return 'src/sistema.rs';
  if (template === 'c') return 'src/sistema.c';
  if (template === 'txt') return 'notas.txt';
  return 'data/novo-config.json';
}

function inferDefaultTemplateForFolder(dirRelPath: string, engine?: string): NewFileTemplate {
  const lower = dirRelPath.toLowerCase();
  const segments = lower.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? '';
  if (last === 'data' || segments.includes('data')) return 'json';
  if (
    last === 'gdd' ||
    last === 'tickets' ||
    last === 'docs' ||
    segments.includes('tickets') ||
    segments.includes('.loops')
  ) {
    return 'gdd';
  }
  if (engine === 'godot' || last === 'scripts') return 'gd';
  if (engine === 'love') return 'lua';
  if (engine === 'bevy') return 'rs';
  if (engine === 'raylib') return 'c';
  return 'ts';
}

function swapFilenameExtensionForTemplate(currentName: string, template: NewFileTemplate): string {
  const ext = extensionForTemplate(template);
  const trimmed = currentName.trim();
  if (!trimmed) return defaultFileNameForTemplate(template);
  const parts = trimmed.split('/');
  const leaf = parts[parts.length - 1] ?? '';
  if (!leaf) return `${trimmed}${defaultFileNameForTemplate(template)}`;
  const dotIdx = leaf.lastIndexOf('.');
  const nextLeaf = dotIdx > 0 ? `${leaf.slice(0, dotIdx)}.${ext}` : `${leaf}.${ext}`;
  parts[parts.length - 1] = nextLeaf;
  return parts.join('/');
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
  selectedPath: string | null;
  onSelectFile: (relPath: string) => void;
  onOpenFile: (relPath: string, name: string) => void;
  onDirContextMenu: (e: React.MouseEvent<HTMLButtonElement>, dirRelPath: string) => void;
}> = memo(
  ({
    node,
    depth,
    unsavedLabel,
    expandSignal,
    selectedPath,
    onSelectFile,
    onOpenFile,
    onDirContextMenu,
  }) => {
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
            onContextMenu={(e) => onDirContextMenu(e, node.rel_path)}
            data-dir-path={node.rel_path}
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
                selectedPath={selectedPath}
                onSelectFile={onSelectFile}
                onOpenFile={onOpenFile}
                onDirContextMenu={onDirContextMenu}
              />
            ))}
        </div>
      );
    }

  const fileKind = getFileKind(node.rel_path);
  const mediaKind = getMediaKind(node.rel_path);
  const isSelected = selectedPath === node.rel_path;

  return (
    <button
      type="button"
      className={`tree-row tree-file ${isSelected ? 'selected' : ''}`}
      style={{ paddingLeft: `${18 + depth * 12}px` }}
      onClick={() => {
        onSelectFile(node.rel_path);
        onOpenFile(node.rel_path, node.name);
      }}
      title={node.rel_path}
    >
      {mediaKind === 'image' ? (
        <ImageIcon size={13} className="tree-file-icon" />
      ) : mediaKind === 'model3d' ? (
        <BoxIcon size={13} className="tree-file-icon" />
      ) : fileKind === 'data' ? (
        <SlidersIcon size={13} className="tree-file-icon" />
      ) : fileKind === 'code' ? (
        <CodeIcon size={13} className="tree-file-icon" />
      ) : (
        <FileTextIcon size={13} className="tree-file-icon" />
      )}
      <span className="tree-label">{node.name}</span>
      {isDirty && <span className="tree-dirty-dot" title={unsavedLabel} />}
    </button>
  );
});

FileTreeItem.displayName = 'FileTreeItem';

export const LoopsDrawerSection: React.FC = () => {
  const { t } = useI18n();
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const archivedLoopRunIds = useWorkspaceStore((s) => s.archivedLoopRunIds);
  const archiveLoopRun = useWorkspaceStore((s) => s.archiveLoopRun);
  const unarchiveLoopRun = useWorkspaceStore((s) => s.unarchiveLoopRun);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const refreshLoopRuns = useWorkspaceStore((s) => s.refreshLoopRuns);
  const [archivedLoopsExpanded, setArchivedLoopsExpanded] = useState(false);

  const archivedLoopSet = useMemo(() => new Set(archivedLoopRunIds), [archivedLoopRunIds]);
  const activeLoopRuns = useMemo(
    () => loopRuns.filter((r) => r.status === 'running' || !archivedLoopSet.has(r.run_id)),
    [loopRuns, archivedLoopSet]
  );
  const archivedLoopRuns = useMemo(
    () => loopRuns.filter((r) => r.status !== 'running' && archivedLoopSet.has(r.run_id)),
    [loopRuns, archivedLoopSet]
  );

  return (
    <div className="drawer-section">
      <div className="drawer-header">
        <span>{t('drawer.loops')}</span>
        <div className="drawer-header-actions">
          <button
            type="button"
            className="btn-icon-xs"
            onClick={() =>
              requestOpenPanel('loops', 'Loops', {
                openCreateModal: true,
                openCreateModalNonce: Date.now(),
              })
            }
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
              onClick={() =>
                requestOpenPanel('loops', 'Loops', {
                  openCreateModal: true,
                  openCreateModalNonce: Date.now(),
                })
              }
            >
              + {t('loops.newLoop')}
            </button>
          </div>
        ) : activeLoopRuns.length === 0 ? (
          <div className="drawer-empty">{t('drawer.allLoopsArchived')}</div>
        ) : (
          activeLoopRuns.map((run) => (
            <div key={run.run_id} className="drawer-loop-row">
              <button
                type="button"
                className="drawer-list-item drawer-loop-main"
                onClick={() => requestOpenPanel('loops', 'Loops', { runId: run.run_id })}
              >
                <div className="drawer-item-title">{run.title}</div>
                <span className={`loop-status-pill status-${run.status}`}>
                  {run.raw_status ?? run.status}
                </span>
              </button>
              {run.status !== 'running' && (
                <button
                  type="button"
                  className="btn-icon-xs drawer-loop-archive-btn"
                  onClick={() => archiveLoopRun(run.run_id)}
                  title={t('drawer.archiveLoop')}
                  aria-label={`${t('drawer.archiveLoop')}: ${run.title}`}
                >
                  <ArchiveIcon size={13} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
      {loopRuns.length > 0 && (
        <div className={`drawer-archived-section ${archivedLoopsExpanded ? 'expanded' : ''}`}>
          <button
            type="button"
            className="drawer-archived-bar"
            aria-expanded={archivedLoopsExpanded}
            onClick={() => setArchivedLoopsExpanded((prev) => !prev)}
          >
            <span className="drawer-archived-bar-left">
              {archivedLoopsExpanded ? (
                <ChevronDownIcon size={12} />
              ) : (
                <ChevronRightIcon size={12} />
              )}
              <ArchiveIcon size={12} />
              <span>{t('drawer.archivedLoops')}</span>
            </span>
            <span className="drawer-archived-count">{archivedLoopRuns.length}</span>
          </button>
          {archivedLoopsExpanded && (
            <div className="drawer-archived-list">
              {archivedLoopRuns.length === 0 ? (
                <div className="drawer-archived-empty">{t('drawer.noArchivedLoops')}</div>
              ) : (
                archivedLoopRuns.map((run) => (
                  <div key={run.run_id} className="drawer-loop-row drawer-loop-row-archived">
                    <button
                      type="button"
                      className="drawer-list-item drawer-loop-main"
                      onClick={() => requestOpenPanel('loops', 'Loops', { runId: run.run_id })}
                    >
                      <div className="drawer-item-title">{run.title}</div>
                      <span className={`loop-status-pill status-${run.status}`}>
                        {run.raw_status ?? run.status}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-icon-xs drawer-loop-archive-btn"
                      onClick={() => unarchiveLoopRun(run.run_id)}
                      title={t('drawer.unarchiveLoop')}
                      aria-label={`${t('drawer.unarchiveLoop')}: ${run.title}`}
                    >
                      <ArchiveRestoreIcon size={13} />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const DockManager: React.FC = () => {
  const { t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const loopRuns = useWorkspaceStore((s) => s.loopRuns);
  const lenses = useWorkspaceStore((s) => s.lenses);
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const bottomCollapsed = useWorkspaceStore((s) => s.bottomCollapsed);
  const bottomTab = useWorkspaceStore((s) => s.bottomTab);
  const activeLeftSection = useWorkspaceStore((s) => s.activeLeftSection);
  const explorerViewMode = useWorkspaceStore((s) => s.explorerViewMode);
  const showHiddenDirs = useWorkspaceStore((s) => s.showHiddenDirs);
  const workspaceFilters = useWorkspaceStore((s) => s.workspaceFilters);
  const selectedExplorerPath = useWorkspaceStore((s) => s.selectedExplorerPath);
  const assetTags = useWorkspaceStore((s) => s.assetTags);
  const consoleLogs = useWorkspaceStore((s) => s.consoleLogs);
  const pendingPanelRequest = useWorkspaceStore((s) => s.pendingPanelRequest);
  const previewStatus = useWorkspaceStore((s) => s.previewStatus);

  const setActiveLeftSection = useWorkspaceStore((s) => s.setActiveLeftSection);
  const setExplorerViewMode = useWorkspaceStore((s) => s.setExplorerViewMode);
  const setShowHiddenDirs = useWorkspaceStore((s) => s.setShowHiddenDirs);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);
  const setBottomTab = useWorkspaceStore((s) => s.setBottomTab);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const toggleBottom = useWorkspaceStore((s) => s.toggleBottom);
  const setFocusedPanel = useWorkspaceStore((s) => s.setFocusedPanel);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const clearPendingPanelRequest = useWorkspaceStore((s) => s.clearPendingPanelRequest);
  const refreshFileTree = useWorkspaceStore((s) => s.refreshFileTree);
  const createWorkspaceFile = useWorkspaceStore((s) => s.createWorkspaceFile);
  const deleteWorkspaceFile = useWorkspaceStore((s) => s.deleteWorkspaceFile);
  const updateAssetTags = useWorkspaceStore((s) => s.updateAssetTags);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [allFoldersExpanded, setAllFoldersExpanded] = useState(true);
  const [treeExpandSignal, setTreeExpandSignal] = useState<TreeExpandSignal | null>(null);

  // Explorer Allusion filters & inline file creation
  const [explorerQuery, setExplorerQuery] = useState('');
  const explorerFormat: ExplorerFormatFilter = workspaceFilters.explorerFormat;
  const setExplorerFormat = (next: ExplorerFormatFilter) =>
    updateWorkspaceFilters({ explorerFormat: next });
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [showNewFileForm, setShowNewFileForm] = useState(false);
  const [newFileTargetDir, setNewFileTargetDir] = useState<string | null>(null);
  const [newFileTemplate, setNewFileTemplate] = useState<NewFileTemplate>('ts');
  const [newFilePath, setNewFilePath] = useState(defaultPathForTemplate('ts'));
  const [newTagText, setNewTagText] = useState('');
  const [folderContextMenu, setFolderContextMenu] = useState<{
    dirRelPath: string;
    x: number;
    y: number;
  } | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setConfirmDeletePath(null);
  }, [selectedExplorerPath]);

  useEffect(() => {
    if (!folderContextMenu) return;
    const closeMenu = () => setFolderContextMenu(null);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') closeMenu();
    };
    window.addEventListener('mousedown', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', closeMenu);
    return () => {
      window.removeEventListener('mousedown', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', closeMenu);
    };
  }, [folderContextMenu]);

  const handleDirContextMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, dirRelPath: string) => {
      e.preventDefault();
      e.stopPropagation();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
      const menuW = 224;
      const menuH = 88;
      setFolderContextMenu({
        dirRelPath,
        x: Math.max(8, Math.min(e.clientX, vw - menuW - 8)),
        y: Math.max(8, Math.min(e.clientY, vh - menuH - 8)),
      });
    },
    []
  );

  const openNewFileInDir = useCallback(
    (dirRelPath: string) => {
      const normalizedDir = dirRelPath.replace(/^\/+|\/+$/g, '');
      const inferredTpl = inferDefaultTemplateForFolder(
        normalizedDir,
        workspace?.project_config?.engine
      );
      setFolderContextMenu(null);
      setNewFileTargetDir(normalizedDir);
      setNewFileTemplate(inferredTpl);
      setNewFilePath(defaultFileNameForTemplate(inferredTpl));
      setShowNewFileForm(true);
      window.requestAnimationFrame(() => {
        const input = newFileInputRef.current;
        if (!input) return;
        input.focus();
        const dotIdx = input.value.lastIndexOf('.');
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
        } else {
          input.select();
        }
      });
    },
    [workspace?.project_config?.engine]
  );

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

  const openDefaultPanels = useCallback(
    (api: DockviewApi) => {
      const files = flattenFiles(fileTree);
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

  const handleOpenFile = useCallback(
    (relPath: string, name: string) => {
      setSelectedExplorerPath(relPath);
      const { openMarkdownInNeovim, nvimAvailability } = useWorkspaceStore.getState();
      const targetPanel = resolvePanelForWorkspaceFile(relPath, {
        openMarkdownInNeovim,
        nvimAvailable: Boolean(nvimAvailability?.available),
      });
      if (targetPanel === 'media') {
        const mediaKind = getMediaKind(relPath) ?? 'image';
        requestOpenPanel('media', name, { relPath, mediaKind });
      } else {
        requestOpenPanel(targetPanel, name, { relPath });
      }
    },
    [requestOpenPanel, setSelectedExplorerPath]
  );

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

  const handleCreateFileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawInput = newFilePath.trim().replace(/^\/+/, '');
    if (!rawInput) return;

    let finalPath = rawInput;
    if (newFileTargetDir) {
      const cleanDir = newFileTargetDir.replace(/^\/+|\/+$/g, '');
      const relativeLeaf = rawInput.replace(/^\/+/, '');
      const leafSegment = relativeLeaf.split('/').pop() ?? relativeLeaf;
      const hasExtension = leafSegment.includes('.') && !leafSegment.startsWith('.');
      const leafWithExt = hasExtension
        ? relativeLeaf
        : `${relativeLeaf}.${extensionForTemplate(newFileTemplate)}`;
      finalPath = cleanDir ? `${cleanDir}/${leafWithExt}` : leafWithExt;
    }

    const content = buildTemplateContent(newFileTemplate, finalPath);
    await createWorkspaceFile(finalPath, content);
    setShowNewFileForm(false);
    setNewFileTargetDir(null);
    handleOpenFile(finalPath, finalPath.split('/').pop() ?? finalPath);
  };

  const normalizedQuery = explorerQuery.trim().toLowerCase();

  const filteredTree = useMemo(
    () => filterTreeNodes(fileTree, normalizedQuery, explorerFormat, assetTags, showHiddenDirs),
    [fileTree, normalizedQuery, explorerFormat, assetTags, showHiddenDirs]
  );

  const flatFilteredFiles = useMemo(() => flattenFiles(filteredTree), [filteredTree]);
  const allFlatFiles = useMemo(() => flattenFiles(fileTree), [fileTree]);

  const inspectedFile = useMemo(
    () => allFlatFiles.find((f) => f.rel_path === selectedExplorerPath) ?? null,
    [allFlatFiles, selectedExplorerPath]
  );

  const inspectedMeta = inspectedFile ? assetTags[inspectedFile.rel_path] : undefined;
  const runningLoopCount = loopRuns.filter((r) => r.status === 'running').length;
  const connectedMcpCount = mcpServers.filter((s) => s.enabled && s.status === 'connected').length;
  const errorLogCount = consoleLogs.filter((l) => l.level === 'error').length;

  const handleAddInspectorTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectedFile || !newTagText.trim()) return;
    const current = inspectedMeta?.tags ?? [];
    void updateAssetTags(inspectedFile.rel_path, [...current, newTagText.trim()]);
    setNewTagText('');
  };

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
            <div className="drawer-section">
              <div className="drawer-header">
                <span>{t('drawer.explorer')}</span>
                <div className="drawer-header-actions">
                  <button
                    type="button"
                    className="btn-icon-xs"
                    onClick={() => {
                      setNewFileTargetDir(null);
                      setShowNewFileForm((v) => {
                        const next = !v;
                        if (next) {
                          setNewFilePath(defaultPathForTemplate(newFileTemplate));
                        }
                        return next;
                      });
                    }}
                    title={t('explorer.createFile')}
                    aria-label={t('explorer.createFile')}
                  >
                    <FilePlusIcon size={13} />
                  </button>
                  {explorerViewMode === 'tree' && (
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
                  )}
                  <button
                    type="button"
                    className={`btn-icon-xs ${showHiddenDirs ? 'active' : ''}`}
                    data-testid="explorer-toggle-hidden"
                    onClick={() => setShowHiddenDirs(!showHiddenDirs)}
                    title={showHiddenDirs ? t('explorer.hideHidden') : t('explorer.showHidden')}
                    aria-label={showHiddenDirs ? t('explorer.hideHidden') : t('explorer.showHidden')}
                    aria-pressed={showHiddenDirs}
                  >
                    {showHiddenDirs ? <EyeIcon size={13} /> : <EyeOffIcon size={13} />}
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

              {/* Allusion Explorer Toolbar (Search + Tree/Grid Toggle + Format Filter) */}
              <div className="explorer-toolbar">
                <div className="explorer-search-row">
                  <input
                    type="text"
                    className="explorer-search-input"
                    value={explorerQuery}
                    onChange={(e) => setExplorerQuery(e.target.value)}
                    placeholder={t('explorer.filterPlaceholder')}
                  />
                  <div
                    className="explorer-mode-tabs"
                    role="group"
                    aria-label={t('explorer.viewModeAria')}
                  >
                    <button
                      type="button"
                      className={`explorer-mode-btn ${explorerViewMode === 'tree' ? 'active' : ''}`}
                      onClick={() => setExplorerViewMode('tree')}
                      title={t('explorer.treeMode')}
                      aria-label={t('explorer.treeMode')}
                    >
                      <ListTreeIcon size={13} />
                    </button>
                    <button
                      type="button"
                      className={`explorer-mode-btn ${explorerViewMode === 'grid' ? 'active' : ''}`}
                      onClick={() => setExplorerViewMode('grid')}
                      title={t('explorer.gridMode')}
                      aria-label={t('explorer.gridMode')}
                    >
                      <LayoutGridIcon size={13} />
                    </button>
                  </div>
                </div>

                <div
                  className="explorer-format-bar"
                  role="group"
                  aria-label={t('explorer.typeFilterAria')}
                >
                  {(
                    [
                      ['all', t('explorer.filterAll')],
                      ['media', t('explorer.filterArt')],
                      ['gamedata', t('explorer.filterData')],
                      ['code', t('explorer.filterCode')],
                      ['markdown', t('explorer.filterDocs')],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`filter-seg-btn ${explorerFormat === id ? 'active' : ''}`}
                      onClick={() => setExplorerFormat(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {showNewFileForm && (
                <form
                  className="explorer-create-inline"
                  data-testid="explorer-new-file-form"
                  onSubmit={(e) => void handleCreateFileSubmit(e)}
                >
                  {newFileTargetDir && (
                    <div
                      className="explorer-create-target-dir"
                      data-testid="explorer-new-file-target-dir"
                    >
                      <FolderIcon size={12} />
                      <span className="truncate-text" title={`${newFileTargetDir}/`}>
                        {newFileTargetDir}/
                      </span>
                      <button
                        type="button"
                        className="btn-icon-xs"
                        onClick={() => {
                          setShowNewFileForm(false);
                          setNewFileTargetDir(null);
                        }}
                        title={t('kanban.cancel')}
                        aria-label={t('kanban.cancel')}
                      >
                        <CloseIcon size={11} />
                      </button>
                    </div>
                  )}
                  <div className="explorer-create-row" style={{ flexWrap: 'wrap' }}>
                    {(
                      [
                        ['ts', 'TS'],
                        ['gd', 'GD'],
                        ['lua', 'Lua'],
                        ['rs', 'Rust'],
                        ['c', 'C'],
                        ['json', 'JSON'],
                        ['gdd', 'MD'],
                        ['txt', 'TXT'],
                      ] as const
                    ).map(([tpl, label]) => (
                      <button
                        key={tpl}
                        type="button"
                        className={`filter-seg-btn ${newFileTemplate === tpl ? 'active' : ''}`}
                        data-testid={`explorer-tpl-${tpl}`}
                        onClick={() => {
                          setNewFileTemplate(tpl);
                          if (newFileTargetDir) {
                            setNewFilePath((prev) => swapFilenameExtensionForTemplate(prev, tpl));
                          } else {
                            setNewFilePath(defaultPathForTemplate(tpl));
                          }
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="explorer-create-row">
                    <input
                      ref={newFileInputRef}
                      type="text"
                      className="explorer-search-input"
                      data-testid="explorer-new-file-input"
                      value={newFilePath}
                      onChange={(e) => setNewFilePath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          setShowNewFileForm(false);
                          setNewFileTargetDir(null);
                        }
                      }}
                      placeholder={
                        newFileTargetDir
                          ? t('explorer.fileNameInFolderPlaceholder')
                          : t('explorer.pathPlaceholder')
                      }
                      autoFocus
                    />
                    <button type="submit" className="btn-primary-sm">
                      {t('explorer.createBtn')}
                    </button>
                  </div>
                </form>
              )}

              <div className="drawer-scroll">
                {filteredTree.length === 0 ? (
                  <div className="drawer-empty">
                    {fileTree.length === 0 ? t('drawer.emptyWorkspace') : t('explorer.noMatches')}
                  </div>
                ) : explorerViewMode === 'tree' ? (
                  filteredTree.map((node) => (
                    <FileTreeItem
                      key={node.rel_path}
                      node={node}
                      depth={0}
                      unsavedLabel={t('drawer.unsaved')}
                      expandSignal={treeExpandSignal}
                      selectedPath={selectedExplorerPath}
                      onSelectFile={setSelectedExplorerPath}
                      onOpenFile={handleOpenFile}
                      onDirContextMenu={handleDirContextMenu}
                    />
                  ))
                ) : (
                  <div className="explorer-grid">
                    {flatFilteredFiles.map((file) => {
                      const thumbUrl = resolveAssetPreviewUrl(file.rel_path);
                      const kind = getFileKind(file.rel_path);
                      const isSelected = selectedExplorerPath === file.rel_path;
                      return (
                        <button
                          key={file.rel_path}
                          type="button"
                          className={`explorer-grid-card ${isSelected ? 'selected' : ''}`}
                          onClick={() => setSelectedExplorerPath(file.rel_path)}
                          onDoubleClick={() => handleOpenFile(file.rel_path, file.name)}
                          title={file.rel_path}
                        >
                          <div className="explorer-grid-thumb">
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={file.name}
                                referrerPolicy="no-referrer"
                                loading="lazy"
                              />
                            ) : kind === 'data' ? (
                              <SlidersIcon size={20} />
                            ) : kind === 'code' ? (
                              <CodeIcon size={20} />
                            ) : (
                              <FileTextIcon size={20} />
                            )}
                          </div>
                          <div className="explorer-grid-meta">
                            <span className="explorer-grid-name">{file.name}</span>
                            <span className="explorer-grid-sub">
                              {getLanguageLabel(file.rel_path)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Slim Allusion Inspector */}
              {inspectedFile && (
                <div className="slim-inspector">
                  <div className="slim-inspector-head">
                    <span className="slim-inspector-title" title={inspectedFile.rel_path}>
                      {inspectedFile.name}
                    </span>
                    <button
                      type="button"
                      className="btn-icon-xs"
                      onClick={() => setSelectedExplorerPath(null)}
                      title={t('explorer.closeInspector')}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </div>

                  {resolveAssetPreviewUrl(inspectedFile.rel_path) && (
                    <div className="slim-inspector-preview">
                      <img
                        src={resolveAssetPreviewUrl(inspectedFile.rel_path)!}
                        alt={inspectedFile.name}
                        referrerPolicy="no-referrer"
                      />
                    </div>
                  )}

                  <div className="slim-inspector-kv">
                    <span>{getLanguageLabel(inspectedFile.rel_path)}</span>
                    {inspectedMeta?.dimensions && <span>· {inspectedMeta.dimensions}</span>}
                  </div>

                  <div className="slim-tags-list">
                    {(inspectedMeta?.tags ?? []).map((tag) => (
                      <span key={tag} className="slim-tag-item">
                        #{tag}
                        <button
                          type="button"
                          className="slim-tag-remove"
                          onClick={() =>
                            void updateAssetTags(
                              inspectedFile.rel_path,
                              (inspectedMeta?.tags ?? []).filter((x) => x !== tag)
                            )
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>

                  <form className="slim-tag-form" onSubmit={handleAddInspectorTag}>
                    <input
                      type="text"
                      className="explorer-search-input"
                      value={newTagText}
                      onChange={(e) => setNewTagText(e.target.value)}
                      placeholder={t('explorer.addTagPlaceholder')}
                    />
                  </form>

                  <div className="slim-inspector-actions">
                    <button
                      type="button"
                      className="btn-primary-sm"
                      style={{ flex: 1 }}
                      onClick={() => handleOpenFile(inspectedFile.rel_path, inspectedFile.name)}
                    >
                      {t('explorer.open')}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost-sm inline-icon-btn"
                      onClick={() => {
                        const wl = `[[${inspectedFile.rel_path}]]`;
                        if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(wl);
                        appendConsoleLog('info', 'workspace', t('explorer.copiedRef', { ref: wl }));
                      }}
                      title={t('explorer.copyWikilink')}
                    >
                      <CopyIcon size={12} />
                    </button>
                    {confirmDeletePath === inspectedFile.rel_path ? (
                      <div className="inline-delete-confirm">
                        <button
                          type="button"
                          className="btn-danger-sm"
                          data-testid="explorer-confirm-delete-btn"
                          onClick={() => {
                            setConfirmDeletePath(null);
                            void deleteWorkspaceFile(inspectedFile.rel_path);
                          }}
                        >
                          {t('explorer.confirmDeleteBtn')}
                        </button>
                        <button
                          type="button"
                          className="btn-ghost-sm"
                          onClick={() => setConfirmDeletePath(null)}
                        >
                          {t('kanban.cancel')}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn-ghost-sm inline-icon-btn"
                        onClick={() => setConfirmDeletePath(inspectedFile.rel_path)}
                        title={t('explorer.deleteFile')}
                        aria-label={t('explorer.deleteFile')}
                      >
                        <TrashIcon size={12} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeLeftSection === 'loops' && <LoopsDrawerSection />}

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
          setNewFileTargetDir(null);
          setShowNewFileForm(true);
        }}
      />

      {folderContextMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="explorer-context-menu"
            role="menu"
            data-testid="explorer-folder-context-menu"
            style={{ left: folderContextMenu.x, top: folderContextMenu.y }}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="explorer-context-menu-header">
              <FolderIcon size={12} />
              <span className="truncate-text" title={`${folderContextMenu.dirRelPath}/`}>
                {folderContextMenu.dirRelPath}/
              </span>
            </div>
            <button
              type="button"
              role="menuitem"
              className="explorer-context-menu-item"
              data-testid="explorer-ctx-new-file"
              onClick={() => openNewFileInDir(folderContextMenu.dirRelPath)}
            >
              <FilePlusIcon size={13} />
              <span>{t('explorer.newFileInFolder')}</span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};
