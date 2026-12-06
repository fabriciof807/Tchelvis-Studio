import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { THEME_OPTIONS, type ThemeSelection } from '../themes';
import type { FileTreeNode } from '../types/ipc';
import {
  getFileKind,
  getMediaKind,
  resolvePanelForWorkspaceFile,
} from '../panels/mediaUtils';
import {
  ActivityIcon,
  CodeIcon,
  FileTextIcon,
  FolderIcon,
  GamepadIcon,
  GitBranchIcon,
  ImageIcon,
  KanbanIcon,
  LayoutGridIcon,
  ListTreeIcon,
  MessageSquareIcon,
  PaletteIcon,
  PlugIcon,
  RepeatIcon,
  SearchIcon,
  SettingsIcon,
  SlidersIcon,
  TerminalIcon,
} from './Icons';

interface CommandItem {
  id: string;
  group: string;
  title: string;
  meta?: string;
  shortcut?: string;
  keywords?: string;
  icon: React.ReactNode;
  run: () => void;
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

export interface CommandPaletteProps {
  onOpenSettings?: () => void;
  onStartNewFile?: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  onOpenSettings,
  onStartNewFile,
}) => {
  const { t } = useI18n();
  const open = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const incrementModalCount = useWorkspaceStore((s) => s.incrementModalCount);
  const decrementModalCount = useWorkspaceStore((s) => s.decrementModalCount);

  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const activeTheme = useWorkspaceStore((s) => s.theme);
  const customThemePresets = useWorkspaceStore((s) => s.customThemePresets);
  const explorerViewMode = useWorkspaceStore((s) => s.explorerViewMode);
  const editorVimMode = useWorkspaceStore((s) => s.editorVimMode);
  const editorRelativeLineNumbers = useWorkspaceStore((s) => s.editorRelativeLineNumbers);

  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const setExplorerViewMode = useWorkspaceStore((s) => s.setExplorerViewMode);
  const setActiveLeftSection = useWorkspaceStore((s) => s.setActiveLeftSection);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);
  const openBottomTab = useWorkspaceStore((s) => s.openBottomTab);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const toggleEditorVimMode = useWorkspaceStore((s) => s.toggleEditorVimMode);
  const setEditorRelativeLineNumbers = useWorkspaceStore((s) => s.setEditorRelativeLineNumbers);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const switchGitBranch = useWorkspaceStore((s) => s.switchGitBranch);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    incrementModalCount();
    setQuery('');
    setActiveIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(timer);
      decrementModalCount();
    };
  }, [open, incrementModalCount, decrementModalCount]);

  const items = useMemo<CommandItem[]>(() => {
    const groupQuick = t('cmd.groupQuickActions');
    const groupFiles = t('cmd.groupProjectFiles');
    const groupThemes = t('cmd.groupThemes');
    const groupBranches = t('cmd.groupGitBranches');

    const flatFiles = flattenFiles(fileTree);
    const firstJsonFile = flatFiles.find(
      (f) => f.rel_path.toLowerCase().endsWith('.json') && !f.rel_path.startsWith('.')
    );

    const actions: CommandItem[] = [
      {
        id: 'act-playtest',
        group: groupQuick,
        title: t('cmd.playtestTitle'),
        meta: t('cmd.playtestMeta'),
        shortcut: 'F5',
        keywords: 'playtest preview game arena executar testar run',
        icon: <GamepadIcon size={14} />,
        run: () => requestOpenPanel('preview', t('playtest.tabTitle'), {}),
      },
      {
        id: 'act-gamedata',
        group: groupQuick,
        title: t('cmd.gamedataTitle'),
        meta: firstJsonFile?.rel_path ?? t('gamedata.tabTitle'),
        keywords: 'balanceamento balance entidades entities json tabela sliders dados data',
        icon: <SlidersIcon size={14} />,
        run: () =>
          requestOpenPanel(
            'gamedata',
            t('gamedata.tabTitle'),
            firstJsonFile ? { relPath: firstJsonFile.rel_path } : {}
          ),
      },
      {
        id: 'act-assets',
        group: groupQuick,
        title: t('cmd.assetsTitle'),
        meta: t('cmd.assetsMeta'),
        keywords: 'galeria gallery assets imagens images sprites arte art allusion',
        icon: <ImageIcon size={14} />,
        run: () => requestOpenPanel('assets', t('assets.tabTitle'), {}),
      },
      {
        id: 'act-kanban',
        group: groupQuick,
        title: t('cmd.kanbanTitle'),
        meta: t('cmd.kanbanMeta'),
        keywords: 'kanban board tarefas tasks sprint cards',
        icon: <KanbanIcon size={14} />,
        run: () => requestOpenPanel('kanban', t('kanban.tabTitle'), {}),
      },
      {
        id: 'act-loops',
        group: groupQuick,
        title: t('cmd.loopsTitle'),
        meta: t('cmd.loopsMeta'),
        keywords: 'loops workflows automacao automation',
        icon: <RepeatIcon size={14} />,
        run: () => requestOpenPanel('loops', 'Loops', {}),
      },
      {
        id: 'act-mcp',
        group: groupQuick,
        title: t('cmd.mcpTitle'),
        meta: t('cmd.mcpMeta'),
        keywords: 'mcp bridges blender godot sse stdio tools servidor server',
        icon: <PlugIcon size={14} />,
        run: () => requestOpenPanel('mcp', t('mcp.tabTitle'), {}),
      },
      {
        id: 'act-vim-mode',
        group: groupQuick,
        title: editorVimMode ? t('cmd.vimDisableTitle') : t('cmd.vimEnableTitle'),
        meta: editorVimMode ? t('cmd.vimActiveMeta') : t('cmd.vimInactiveMeta'),
        keywords: 'vim neovim nvim modal editor codigo code',
        icon: <CodeIcon size={14} />,
        run: () => {
          toggleEditorVimMode();
          appendConsoleLog(
            'info',
            'workspace',
            !editorVimMode ? t('cmd.vimToggledLogOn') : t('cmd.vimToggledLogOff')
          );
        },
      },
      {
        id: 'act-rel-lines',
        group: groupQuick,
        title: editorRelativeLineNumbers ? t('cmd.relDisableTitle') : t('cmd.relEnableTitle'),
        meta: editorRelativeLineNumbers ? t('cmd.relActiveMeta') : t('cmd.relInactiveMeta'),
        keywords: 'rnu nornu relativo relative linhas lines neovim vim editor',
        icon: <CodeIcon size={14} />,
        run: () => {
          setEditorRelativeLineNumbers(!editorRelativeLineNumbers);
        },
      },
      {
        id: 'act-console',
        group: groupQuick,
        title: t('cmd.consoleTitle'),
        meta: t('cmd.consoleMeta'),
        shortcut: 'Ctrl+J',
        keywords: 'console logs erros errors avisos warnings output',
        icon: <ActivityIcon size={14} />,
        run: () => openBottomTab('console'),
      },
      {
        id: 'act-terminal',
        group: groupQuick,
        title: t('cmd.terminalTitle'),
        meta: t('cmd.terminalMeta'),
        shortcut: 'Ctrl+J',
        keywords: 'terminal shell bash pty cli',
        icon: <TerminalIcon size={14} />,
        run: () => openBottomTab('terminal'),
      },
      {
        id: 'act-chat',
        group: groupQuick,
        title: t('cmd.chatTitle'),
        meta: t('cmd.chatMeta'),
        shortcut: 'Ctrl+L',
        keywords: 'ia ai chat assistente assistant pi',
        icon: <MessageSquareIcon size={14} />,
        run: () => toggleRight(),
      },
      {
        id: 'act-explorer',
        group: groupQuick,
        title: t('cmd.explorerTitle'),
        shortcut: 'Ctrl+B',
        keywords: 'explorador explorer arvore tree sidebar arquivos files',
        icon: <FolderIcon size={14} />,
        run: () => toggleLeft(),
      },
      {
        id: 'act-view-mode',
        group: groupQuick,
        title: explorerViewMode === 'tree' ? t('cmd.viewToGridTitle') : t('cmd.viewToTreeTitle'),
        meta: t('cmd.viewModeMeta'),
        keywords: 'grid grade arvore tree visual explorer',
        icon: explorerViewMode === 'tree' ? <LayoutGridIcon size={14} /> : <ListTreeIcon size={14} />,
        run: () => {
          setActiveLeftSection('explorer');
          setExplorerViewMode(explorerViewMode === 'tree' ? 'grid' : 'tree');
        },
      },
      {
        id: 'act-zen',
        group: groupQuick,
        title: t('cmd.zenTitle'),
        meta: t('cmd.zenMeta'),
        keywords: 'zen foco focus fullscreen',
        icon: <LayoutGridIcon size={14} />,
        run: () => toggleZenMode(),
      },
    ];

    if (onStartNewFile) {
      actions.unshift({
        id: 'act-new-file',
        group: groupQuick,
        title: t('cmd.newFileTitle'),
        meta: t('cmd.newFileMeta'),
        keywords: 'novo new arquivo file criar create script gdscript markdown json',
        icon: <CodeIcon size={14} />,
        run: () => {
          setActiveLeftSection('explorer');
          onStartNewFile();
        },
      });
    }

    if (onOpenSettings) {
      actions.push({
        id: 'act-settings',
        group: groupQuick,
        title: t('cmd.settingsTitle'),
        meta: t('cmd.settingsMeta'),
        keywords: 'configuracoes settings tema theme idioma language',
        icon: <SettingsIcon size={14} />,
        run: () => onOpenSettings(),
      });
    }

    const files = flatFiles.map<CommandItem>((file) => {
      const kind = getFileKind(file.rel_path);
      const isMedia = kind === 'image' || kind === 'model3d';
      const icon = isMedia ? (
        <ImageIcon size={14} />
      ) : kind === 'code' ? (
        <CodeIcon size={14} />
      ) : kind === 'data' ? (
        <SlidersIcon size={14} />
      ) : (
        <FileTextIcon size={14} />
      );

      return {
        id: `file-${file.rel_path}`,
        group: groupFiles,
        title: file.name,
        meta: file.rel_path,
        keywords: `${file.name} ${file.rel_path} ${kind}`,
        icon,
        run: () => {
          setSelectedExplorerPath(file.rel_path);
          const { openMarkdownInNeovim, nvimAvailability } = useWorkspaceStore.getState();
          const targetPanel = resolvePanelForWorkspaceFile(file.rel_path, {
            openMarkdownInNeovim,
            nvimAvailable: Boolean(nvimAvailability?.available),
          });
          if (targetPanel === 'media') {
            const mediaKind = getMediaKind(file.rel_path) ?? 'image';
            requestOpenPanel('media', file.name, { relPath: file.rel_path, mediaKind });
          } else {
            requestOpenPanel(targetPanel, file.name, { relPath: file.rel_path });
          }
        },
      };
    });

    const allThemeItems: Array<{ id: ThemeSelection; name: string; metaTag: string }> = [
      ...THEME_OPTIONS.map((opt) => ({ id: opt.id as ThemeSelection, name: opt.name, metaTag: opt.id })),
      ...customThemePresets.map((preset) => ({
        id: `custom:${preset.id}` as ThemeSelection,
        name: preset.name,
        metaTag: 'preset',
      })),
    ];

    const themes = allThemeItems.map<CommandItem>((opt) => ({
      id: `theme-${opt.id}`,
      group: groupThemes,
      title: t('cmd.themePrefix', { name: opt.name }),
      meta: opt.id === activeTheme ? t('cmd.themeActive') : opt.metaTag,
      keywords: `tema theme paleta palette color preset ${opt.name} ${opt.id}`,
      icon: <PaletteIcon size={14} />,
      run: () => {
        setTheme(opt.id);
        appendConsoleLog('info', 'workspace', t('cmd.themeChangedLog', { name: opt.name }));
      },
    }));

    const branches = (gitBranches?.branches ?? []).map<CommandItem>((br) => ({
      id: `branch-${br.name}`,
      group: groupBranches,
      title: t('cmd.branchPrefix', { name: br.name }),
      meta: br.is_current ? t('cmd.branchCurrent') : 'branch',
      keywords: `git branch checkout switch ${br.name}`,
      icon: <GitBranchIcon size={14} />,
      run: () => {
        if (!br.is_current) {
          void switchGitBranch(br.name).then(() => {
            appendConsoleLog('success', 'git', t('cmd.branchChangedLog', { name: br.name }));
          });
        }
      },
    }));

    return [...actions, ...files, ...themes, ...branches];
  }, [
    t,
    fileTree,
    gitBranches,
    activeTheme,
    customThemePresets,
    explorerViewMode,
    editorVimMode,
    editorRelativeLineNumbers,
    requestOpenPanel,
    openBottomTab,
    toggleRight,
    toggleLeft,
    setActiveLeftSection,
    setExplorerViewMode,
    setSelectedExplorerPath,
    toggleZenMode,
    toggleEditorVimMode,
    setEditorRelativeLineNumbers,
    setTheme,
    switchGitBranch,
    appendConsoleLog,
    onOpenSettings,
    onStartNewFile,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const tokens = q.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const hay = `${item.title} ${item.meta ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [items, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const grouped = filtered.reduce<Array<{ group: string; entries: Array<{ item: CommandItem; flatIdx: number }> }>>(
    (acc, item, flatIdx) => {
      const last = acc[acc.length - 1];
      if (last && last.group === item.group) {
        last.entries.push({ item, flatIdx });
      } else {
        acc.push({ group: item.group, entries: [{ item, flatIdx }] });
      }
      return acc;
    },
    []
  );

  const executeItem = (item: CommandItem | undefined) => {
    if (!item) return;
    setOpen(false);
    item.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((idx) => (idx + 1) % filtered.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((idx) => (idx - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  };

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('cmd.ariaLabel')}
      onClick={() => setOpen(false)}
      onKeyDown={handleKeyDown}
    >
      <div className="cmd-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmd-input-row">
          <SearchIcon size={15} />
          <input
            ref={inputRef}
            type="text"
            className="cmd-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('cmd.placeholder')}
          />
          <span className="cmd-keycap">ESC</span>
        </div>

        <div className="cmd-list" role="listbox">
          {filtered.length === 0 ? (
            <div className="empty-tree-msg">{t('cmd.noResults', { query })}</div>
          ) : (
            grouped.map((section) => (
              <React.Fragment key={section.group}>
                <div className="cmd-group-label">{section.group}</div>
                {section.entries.map(({ item, flatIdx }) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={flatIdx === activeIndex}
                    className={`cmd-item ${flatIdx === activeIndex ? 'active' : ''}`}
                    onMouseEnter={() => setActiveIndex(flatIdx)}
                    onClick={() => executeItem(item)}
                  >
                    <div className="cmd-item-left">
                      {item.icon}
                      <span className="cmd-item-title">{item.title}</span>
                      {item.meta && <span className="cmd-item-meta">{item.meta}</span>}
                    </div>
                    {item.shortcut && (
                      <div className="cmd-item-right">
                        <span className="cmd-keycap">{item.shortcut}</span>
                      </div>
                    )}
                  </button>
                ))}
              </React.Fragment>
            ))
          )}
        </div>

        <div className="cmd-footer">
          <span>{t('cmd.footerHint')}</span>
          <span className="tabular-num">{t('cmd.resultsCount', { count: filtered.length })}</span>
        </div>
      </div>
    </div>
  );
};
