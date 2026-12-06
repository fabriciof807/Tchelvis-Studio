import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { resolveAssetPreviewUrl, type FileTreeNode } from '../../types/ipc';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { useI18n } from '../../i18n/useI18n';
import { getFileKind, getLanguageLabel } from '../../panels/mediaUtils';
import { flattenProjectFiles } from '../../utils/workspaceMentions';
import { AssetInspectorCard } from '../../components/AssetInspectorCard';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  FileKindIcon,
  FilePlusIcon,
  FolderIcon,
  LayoutGridIcon,
  ListTreeIcon,
  RefreshIcon,
} from '../../components/Icons';

type ExplorerFormatFilter = 'all' | 'media' | 'gamedata' | 'code' | 'markdown';
type NewFileTemplate = 'gdd' | 'ts' | 'gd' | 'lua' | 'rs' | 'c' | 'json' | 'txt';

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
        <FileKindIcon relPath={node.rel_path} size={13} className="tree-file-icon" />
        <span className="tree-label">{node.name}</span>
        {isDirty && <span className="tree-dirty-dot" title={unsavedLabel} />}
      </button>
    );
  }
);

FileTreeItem.displayName = 'FileTreeItem';

export interface ExplorerDrawerProps {
  newFileTriggerNonce?: number;
}

export const ExplorerDrawer: React.FC<ExplorerDrawerProps> = ({ newFileTriggerNonce = 0 }) => {
  const { t } = useI18n();
  const workspace = useWorkspaceStore((s) => s.workspace);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const explorerViewMode = useWorkspaceStore((s) => s.explorerViewMode);
  const showHiddenDirs = useWorkspaceStore((s) => s.showHiddenDirs);
  const workspaceFilters = useWorkspaceStore((s) => s.workspaceFilters);
  const selectedExplorerPath = useWorkspaceStore((s) => s.selectedExplorerPath);
  const assetTags = useWorkspaceStore((s) => s.assetTags);

  const setExplorerViewMode = useWorkspaceStore((s) => s.setExplorerViewMode);
  const setShowHiddenDirs = useWorkspaceStore((s) => s.setShowHiddenDirs);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);
  const refreshFileTree = useWorkspaceStore((s) => s.refreshFileTree);
  const createWorkspaceFile = useWorkspaceStore((s) => s.createWorkspaceFile);
  const openWorkspaceFile = useWorkspaceStore((s) => s.openWorkspaceFile);

  const [allFoldersExpanded, setAllFoldersExpanded] = useState(true);
  const [treeExpandSignal, setTreeExpandSignal] = useState<TreeExpandSignal | null>(null);
  const [explorerQuery, setExplorerQuery] = useState('');
  const explorerFormat: ExplorerFormatFilter = workspaceFilters.explorerFormat;
  const setExplorerFormat = (next: ExplorerFormatFilter) =>
    updateWorkspaceFilters({ explorerFormat: next });

  const [showNewFileForm, setShowNewFileForm] = useState(false);
  const [newFileTargetDir, setNewFileTargetDir] = useState<string | null>(null);
  const [newFileTemplate, setNewFileTemplate] = useState<NewFileTemplate>('ts');
  const [newFilePath, setNewFilePath] = useState(defaultPathForTemplate('ts'));
  const [folderContextMenu, setFolderContextMenu] = useState<{
    dirRelPath: string;
    x: number;
    y: number;
  } | null>(null);
  const newFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (newFileTriggerNonce > 0) {
      setNewFileTargetDir(null);
      setNewFilePath(defaultPathForTemplate(newFileTemplate));
      setShowNewFileForm(true);
    }
  }, [newFileTriggerNonce]);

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

  const handleOpenFile = useCallback(
    (relPath: string, name: string) => {
      openWorkspaceFile(relPath, { title: name });
    },
    [openWorkspaceFile]
  );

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

  const flatFilteredFiles = useMemo(() => flattenProjectFiles(filteredTree), [filteredTree]);
  const allFlatFiles = useMemo(() => flattenProjectFiles(fileTree), [fileTree]);

  const inspectedFile = useMemo(
    () => allFlatFiles.find((f) => f.rel_path === selectedExplorerPath) ?? null,
    [allFlatFiles, selectedExplorerPath]
  );

  return (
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
                    ) : (
                      <FileKindIcon relPath={file.rel_path} size={20} />
                    )}
                  </div>
                  <div className="explorer-grid-meta">
                    <span className="explorer-grid-name">{file.name}</span>
                    <span className="explorer-grid-sub">{getLanguageLabel(file.rel_path)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {inspectedFile && (
        <AssetInspectorCard
          file={inspectedFile}
          variant="compact"
          onClose={() => setSelectedExplorerPath(null)}
          onOpenFile={(file) => handleOpenFile(file.rel_path, file.name)}
          onDeleted={() => setSelectedExplorerPath(null)}
        />
      )}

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
