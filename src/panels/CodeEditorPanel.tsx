import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { getLanguageLabel } from './mediaUtils';
import {
  createInitialVimState,
  formatRelativeLineNumber,
  getMultiLanguageExtension,
  handleVimKeyDown,
  parseAndEvaluateExCommand,
  searchInEditor,
  type VimEngineState,
} from './vimEngine';
import { CodeIcon, SlidersIcon, TerminalIcon } from '../components/Icons';
import { EmbeddedNeovimEditor } from '../components/EmbeddedNeovimEditor';
import { useExternalFileSync } from '../hooks/useExternalFileSync';

export interface CodeEditorPanelParams {
  relPath: string;
  initialEngine?: 'neovim' | 'builtin';
}

export interface CodeEditorSurfaceProps {
  relPath: string;
  embedded?: boolean;
  initialEngine?: 'neovim' | 'builtin';
  onSaved?: (content: string) => void;
  onExternalDiskChange?: () => void;
}

const studioHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword], color: '#8ab4ff' },
  { tag: [tags.string, tags.special(tags.string)], color: '#7ee787' },
  { tag: [tags.number, tags.bool, tags.null], color: '#f0b86e' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#6b7280', fontStyle: 'italic' },
  { tag: [tags.propertyName, tags.attributeName], color: '#93c5fd' },
  { tag: [tags.typeName, tags.className], color: '#c4b5fd' },
  { tag: [tags.function(tags.variableName), tags.labelName], color: '#7dd3fc' },
  { tag: [tags.meta, tags.annotation], color: '#fbbf24' },
  { tag: [tags.punctuation, tags.bracket], color: '#94a3b8' },
]);

const studioEditorTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: 'var(--hub-bg)',
      color: 'var(--hub-text)',
      height: '100%',
    },
    '.cm-scroller': {
      overflow: 'auto',
      fontFamily: 'var(--hub-font-mono)',
      lineHeight: '1.6',
    },
    '.cm-content': {
      caretColor: 'var(--hub-accent)',
      padding: '10px 0',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--hub-bg)',
      color: 'var(--hub-muted)',
      borderRight: '1px solid var(--hub-border-subtle)',
      paddingRight: '6px',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.025)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.035)',
      color: 'var(--hub-text)',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--hub-accent-glow) !important',
    },
  },
  { dark: true }
);

function indentTabInEditor(view: EditorView, shiftOut: boolean): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const endLine = state.doc.lineAt(sel.to);

  if (!shiftOut && sel.empty) {
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: '  ' },
      selection: EditorSelection.cursor(sel.from + 2),
    });
    return true;
  }

  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (let ln = startLine.number; ln <= endLine.number; ln += 1) {
    const line = state.doc.line(ln);
    if (!shiftOut) {
      changes.push({ from: line.from, to: line.from, insert: '  ' });
    } else if (line.text.startsWith('  ')) {
      changes.push({ from: line.from, to: line.from + 2, insert: '' });
    } else if (line.text.startsWith('\t') || line.text.startsWith(' ')) {
      changes.push({ from: line.from, to: line.from + 1, insert: '' });
    }
  }
  if (changes.length > 0) {
    view.dispatch({ changes });
  }
  return true;
}

export const CodeEditorSurface: React.FC<CodeEditorSurfaceProps> = ({
  relPath,
  embedded = false,
  initialEngine,
  onSaved,
  onExternalDiskChange,
}) => {
  const { t } = useI18n();
  const registerOpenTab = useWorkspaceStore((s) => s.registerOpenTab);
  const unregisterOpenTab = useWorkspaceStore((s) => s.unregisterOpenTab);
  const markDirty = useWorkspaceStore((s) => s.markDirty);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  const dataVersion = useWorkspaceStore((s) => s.dataVersion);

  const defaultTextEditor = useWorkspaceStore((s) => s.defaultTextEditor);
  const nvimAvailability = useWorkspaceStore((s) => s.nvimAvailability);
  const refreshNvimAvailability = useWorkspaceStore((s) => s.refreshNvimAvailability);

  const editorVimMode = useWorkspaceStore((s) => s.editorVimMode);
  const toggleEditorVimMode = useWorkspaceStore((s) => s.toggleEditorVimMode);
  const editorRelativeLineNumbers = useWorkspaceStore((s) => s.editorRelativeLineNumbers);
  const setEditorRelativeLineNumbers = useWorkspaceStore((s) => s.setEditorRelativeLineNumbers);
  const editorVimPointerIndicator = useWorkspaceStore((s) => s.editorVimPointerIndicator);

  const [engineOverride, setEngineOverride] = useState<'neovim' | 'builtin' | null>(
    initialEngine ?? null
  );

  // Probe nvim availability on mount if not yet queried
  useEffect(() => {
    if (nvimAvailability === null) {
      void refreshNvimAvailability();
    }
  }, [nvimAvailability, refreshNvimAvailability]);

  const canRunNeovim = Boolean(nvimAvailability?.available);
  const desiredEngine = engineOverride ?? defaultTextEditor;
  const activeEngine: 'neovim' | 'builtin' =
    desiredEngine === 'neovim' && canRunNeovim ? 'neovim' : 'builtin';

  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pointerBadgeRef = useRef<HTMLDivElement | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const viewRef = useRef<EditorView | null>(null);
  const cmdInputRef = useRef<HTMLInputElement | null>(null);
  const gutterCompartmentRef = useRef(new Compartment());
  const savedContentRef = useRef<string>('');
  const savedSha256Ref = useRef<string>('');
  const dirtyRef = useRef<boolean>(false);
  const activeLineRef = useRef<number>(1);
  const vimEnabledRef = useRef<boolean>(editorVimMode);
  const relNumRef = useRef<boolean>(editorRelativeLineNumbers);
  const vimStateRef = useRef<VimEngineState>(createInitialVimState());
  const onSavedRef = useRef(onSaved);
  const onExternalDiskChangeRef = useRef(onExternalDiskChange);
  onSavedRef.current = onSaved;
  onExternalDiskChangeRef.current = onExternalDiskChange;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  const [lineCount, setLineCount] = useState(1);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [vimState, setVimState] = useState<VimEngineState>(createInitialVimState);
  const [pointerInside, setPointerInside] = useState(false);

  const updateVimState = useCallback((next: VimEngineState) => {
    vimStateRef.current = next;
    setVimState(next);
  }, []);

  useEffect(() => {
    vimEnabledRef.current = editorVimMode;
    if (editorVimMode) {
      updateVimState({
        ...vimStateRef.current,
        mode: 'NORMAL',
        pendingKey: '',
        statusMessage: t('editor.vimActiveMsg'),
      });
    } else {
      updateVimState(createInitialVimState());
    }
  }, [editorVimMode, updateVimState, t]);

  useEffect(() => {
    relNumRef.current = editorRelativeLineNumbers;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: gutterCompartmentRef.current.reconfigure(
        lineNumbers({
          formatNumber: (lineNo) =>
            formatRelativeLineNumber(lineNo, activeLineRef.current, relNumRef.current),
        })
      ),
    });
  }, [editorRelativeLineNumbers]);

  useEffect(() => {
    if (vimState.mode === 'COMMAND') {
      const id = window.setTimeout(() => cmdInputRef.current?.focus(), 10);
      return () => window.clearTimeout(id);
    }
  }, [vimState.mode]);

  const isJson = useMemo(() => relPath.toLowerCase().endsWith('.json'), [relPath]);
  const languageLabel = useMemo(() => getLanguageLabel(relPath), [relPath]);

  const validateContent = useCallback(
    (doc: string) => {
      if (!isJson) {
        setJsonError(null);
        return true;
      }
      try {
        JSON.parse(doc);
        setJsonError(null);
        return true;
      } catch (err) {
        setJsonError(err instanceof Error ? err.message : t('editor.invalidJson'));
        return false;
      }
    },
    [isJson, t]
  );

  const reloadFromDisk = useCallback(async () => {
    if (activeEngine !== 'builtin') return;
    setError(null);
    try {
      const res = await ipc.readMarkdownFile(relPath);
      const nextContent = res.content;
      savedSha256Ref.current = res.sha256;
      savedContentRef.current = nextContent;
      dirtyRef.current = false;
      setIsDirty(false);
      markDirty(relPath, false);
      setLineCount(nextContent.split('\n').length);
      validateContent(nextContent);
      const view = viewRef.current;
      if (view && view.state.doc.toString() !== nextContent) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: nextContent },
        });
      }
      onExternalDiskChangeRef.current?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [activeEngine, relPath, markDirty, validateContent]);

  const { externalConflict, clearConflict } = useExternalFileSync({
    relPath,
    enabled: activeEngine === 'builtin',
    isDirty,
    savedSha256Ref,
    onReloadFromDisk: reloadFromDisk,
  });

  const handleSave = useCallback(async () => {
    const view = viewRef.current;
    if (!view) return;
    const content = view.state.doc.toString();
    const valid = validateContent(content);
    setSaving(true);
    setError(null);
    try {
      const ack = await ipc.writeMarkdownFile(relPath, content);
      savedSha256Ref.current = ack.sha256;
      savedContentRef.current = content;
      dirtyRef.current = false;
      setIsDirty(false);
      markDirty(relPath, false);
      clearConflict();
      onSavedRef.current?.(content);
      if (isJson && valid) {
        bumpDataVersion();
        appendConsoleLog('success', 'data', t('editor.logDataSaved', { path: relPath }));
      } else if (isJson && !valid) {
        appendConsoleLog('warn', 'data', t('editor.logJsonWarn', { path: relPath }));
      } else {
        appendConsoleLog('success', 'editor', t('editor.logCodeSaved', { path: relPath }));
      }
      pushToast({
        kind: isJson && !valid ? 'warn' : 'success',
        title: t('toast.savedFile', { path: relPath }),
        durationMs: 2200,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      appendConsoleLog('error', 'editor', t('editor.logSaveError', { path: relPath }), msg);
    } finally {
      setSaving(false);
    }
  }, [relPath, isJson, markDirty, clearConflict, validateContent, bumpDataVersion, appendConsoleLog, pushToast, t]);

  useEffect(() => {
    if (embedded) return;
    registerOpenTab(relPath);
    return () => {
      markDirty(relPath, false);
      unregisterOpenTab(relPath);
    };
  }, [embedded, relPath, registerOpenTab, unregisterOpenTab, markDirty]);

  // Mount CodeMirror ONLY when using the Built-in engine
  useEffect(() => {
    if (activeEngine !== 'builtin') {
      viewRef.current?.destroy();
      viewRef.current = null;
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void ipc
      .readMarkdownFile(relPath)
      .then((res) => {
        if (cancelled) return;
        const content = res.content;
        savedSha256Ref.current = res.sha256;
        savedContentRef.current = content;
        dirtyRef.current = false;
        activeLineRef.current = 1;
        setIsDirty(false);
        setLineCount(content.split('\n').length);
        validateContent(content);

        if (!hostRef.current) return;
        viewRef.current?.destroy();

        const editorKeymap = keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              void handleSave();
              return true;
            },
          },
          {
            key: 'Tab',
            run: (view) => indentTabInEditor(view, false),
          },
          {
            key: 'Shift-Tab',
            run: (view) => indentTabInEditor(view, true),
          },
        ]);

        const vimDomHandler = EditorView.domEventHandlers({
          keydown(event, view) {
            if (!vimEnabledRef.current) return false;
            return handleVimKeyDown(event, view, vimStateRef.current, {
              onSave: () => {
                void handleSave();
              },
              onSetRelativeNumbers: (enabled) => {
                setEditorRelativeLineNumbers(enabled);
              },
              onStateChange: updateVimState,
            });
          },
        });

        const updateListener = EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const docStr = update.state.doc.toString();
            const dirty = docStr !== savedContentRef.current;
            if (dirty !== dirtyRef.current) {
              dirtyRef.current = dirty;
              setIsDirty(dirty);
              markDirty(relPath, dirty);
            }
            setLineCount(update.state.doc.lines);
            validateContent(docStr);
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            const prevLine = activeLineRef.current;
            activeLineRef.current = line.number;
            setCursorPos({ line: line.number, col: head - line.from + 1 });
            if (relNumRef.current && prevLine !== line.number) {
              update.view.dispatch({
                effects: gutterCompartmentRef.current.reconfigure(
                  lineNumbers({
                    formatNumber: (lineNo) =>
                      formatRelativeLineNumber(lineNo, activeLineRef.current, true),
                  })
                ),
              });
            }
          }
        });

        const state = EditorState.create({
          doc: content,
          extensions: [
            drawSelection(),
            gutterCompartmentRef.current.of(
              lineNumbers({
                formatNumber: (lineNo) =>
                  formatRelativeLineNumber(lineNo, activeLineRef.current, relNumRef.current),
              })
            ),
            highlightActiveLineGutter(),
            highlightActiveLine(),
            getMultiLanguageExtension(relPath),
            syntaxHighlighting(studioHighlight),
            studioEditorTheme,
            editorKeymap,
            vimDomHandler,
            updateListener,
            EditorView.lineWrapping,
          ],
        });

        viewRef.current = new EditorView({
          state,
          parent: hostRef.current,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, [
    activeEngine,
    relPath,
    handleSave,
    markDirty,
    validateContent,
    setEditorRelativeLineNumbers,
    updateVimState,
  ]);

  // Reload silently when visual balance table updates the same JSON file
  useEffect(() => {
    if (activeEngine !== 'builtin' || !isJson || dirtyRef.current || !viewRef.current) return;
    void ipc.readMarkdownFile(relPath).then((res) => {
      const view = viewRef.current;
      if (!view || dirtyRef.current) return;
      const content = res.content;
      savedSha256Ref.current = res.sha256;
      if (content === view.state.doc.toString()) return;
      savedContentRef.current = content;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
      });
      validateContent(content);
    });
  }, [activeEngine, dataVersion, isJson, relPath, validateContent]);

  const handleFormatJson = () => {
    const view = viewRef.current;
    if (!view || !isJson) return;
    try {
      const parsed = JSON.parse(view.state.doc.toString());
      const formatted = JSON.stringify(parsed, null, 2);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: formatted },
      });
    } catch {
      // ignore invalid JSON formatting
    }
  };

  const handleSwitchEngine = useCallback(
    async (target: 'neovim' | 'builtin') => {
      if (target === 'neovim' && !canRunNeovim) {
        const refreshed = await refreshNvimAvailability();
        if (!refreshed.available) return;
      }
      if (target === 'neovim' && activeEngine === 'builtin' && dirtyRef.current) {
        await handleSave();
      }
      setEngineOverride(target);
    },
    [activeEngine, canRunNeovim, handleSave, refreshNvimAvailability]
  );

  const handleVimCommandSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const view = viewRef.current;
    const prefix = vimState.commandPrefix;
    const input = vimState.commandInput;

    if (prefix === '/') {
      const found = view ? searchInEditor(view, input, 1) : false;
      updateVimState({
        ...vimState,
        mode: 'NORMAL',
        lastSearch: input,
        commandInput: '',
        statusMessage: found ? `/${input}` : t('editor.patternNotFound', { query: input }),
      });
      view?.focus();
      return;
    }

    const res = parseAndEvaluateExCommand(input);
    if (res.shouldSave) {
      void handleSave();
    }
    if (typeof res.setRelativeNumbers === 'boolean') {
      setEditorRelativeLineNumbers(res.setRelativeNumbers);
    }
    if (res.jumpToLine && view) {
      const clampedLine = Math.min(view.state.doc.lines, Math.max(1, res.jumpToLine));
      const target = view.state.doc.line(clampedLine);
      view.dispatch({
        selection: EditorSelection.cursor(target.from),
        scrollIntoView: true,
      });
    }
    updateVimState({
      ...vimState,
      mode: 'NORMAL',
      commandInput: '',
      statusMessage: res.message || null,
    });
    view?.focus();
  };

  const scrollPct = useMemo(() => {
    if (lineCount <= 1) return t('editor.scrollAll');
    if (cursorPos.line <= 1) return t('editor.scrollTop');
    if (cursorPos.line >= lineCount) return t('editor.scrollBot');
    return `${Math.round((cursorPos.line / lineCount) * 100)}%`;
  }, [cursorPos.line, lineCount, t]);

  const activeModeLabel = editorVimMode ? vimState.mode : 'EDIT';
  const activeModeClass = editorVimMode ? vimState.mode.toLowerCase() : 'edit';
  const isVimNonInsert = editorVimMode && vimState.mode !== 'INSERT';

  const handleStageMouseMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width - 120, e.clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height - 32, e.clientY - rect.top));
      pointerPosRef.current = { x, y };
      if (pointerBadgeRef.current) {
        pointerBadgeRef.current.style.transform = `translate3d(${x + 14}px, ${y + 14}px, 0)`;
      }
      if (!pointerInside) {
        setPointerInside(true);
      }
    },
    [pointerInside]
  );

  const handleStageMouseLeave = useCallback(() => {
    setPointerInside(false);
  }, []);

  const nvimLabel = nvimAvailability?.editor_name === 'vim' ? 'Vim' : 'Neovim';

  return (
    <div
      className={embedded ? 'panel-shell embedded-code-surface' : 'panel-shell'}
      data-testid={embedded ? 'embedded-code-editor-surface' : 'code-editor-panel'}
      data-editor-engine={activeEngine}
    >
      <div className={embedded ? 'panel-toolbar embedded-code-toolbar' : 'panel-toolbar'}>
        <div className="panel-toolbar-left">
          {activeEngine === 'neovim' ? <TerminalIcon size={14} /> : <CodeIcon size={14} />}
          <span className="file-path-label">{relPath}</span>
          {activeEngine === 'builtin' && isDirty && (
            <span className="dirty-dot" title={t('editor.unsaved')} />
          )}
          {activeEngine === 'neovim' && (
            <span className="editor-engine-meta" title={nvimAvailability?.version ?? nvimLabel}>
              {nvimLabel} PTY
            </span>
          )}
        </div>
        <div className="panel-toolbar-right">
          <div
            className="explorer-mode-tabs editor-engine-switch"
            role="group"
            aria-label={t('editor.engineSwitchAria')}
          >
            <button
              type="button"
              className={`filter-seg-btn ${activeEngine === 'neovim' ? 'active' : ''}`}
              disabled={!canRunNeovim}
              data-testid="editor-engine-neovim"
              onClick={() => void handleSwitchEngine('neovim')}
              title={
                canRunNeovim
                  ? t('editor.useNeovimTooltip', {
                      version: nvimAvailability?.version ?? nvimLabel,
                    })
                  : t('editor.nvimUnavailableTooltip')
              }
            >
              {nvimLabel}
            </button>
            <button
              type="button"
              className={`filter-seg-btn ${activeEngine === 'builtin' ? 'active' : ''}`}
              data-testid="editor-engine-builtin"
              onClick={() => void handleSwitchEngine('builtin')}
              title={t('editor.useBuiltinTooltip')}
            >
              {t('editor.builtinLabel')}
            </button>
          </div>

          {activeEngine === 'builtin' && (
            <>
              <button
                type="button"
                className={`btn-ghost-sm vim-toggle-btn ${editorVimMode ? 'active' : ''}`}
                onClick={toggleEditorVimMode}
                title={t('editor.vimTooltip')}
                aria-pressed={editorVimMode}
              >
                VIM {editorVimMode ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className={`btn-ghost-sm vim-toggle-btn ${editorRelativeLineNumbers ? 'active' : ''}`}
                onClick={() => setEditorRelativeLineNumbers(!editorRelativeLineNumbers)}
                title={t('editor.relTooltip')}
                aria-pressed={editorRelativeLineNumbers}
              >
                {editorRelativeLineNumbers ? 'REL' : 'ABS'}
              </button>
              {isJson && (
                <button type="button" className="btn-ghost-sm" onClick={handleFormatJson}>
                  {t('editor.format')}
                </button>
              )}
            </>
          )}

          {!embedded && isJson && (
            <button
              type="button"
              className="btn-ghost-sm inline-icon-btn"
              onClick={() =>
                requestOpenPanel('gamedata', relPath.split('/').pop() ?? relPath, { relPath })
              }
            >
              <SlidersIcon size={13} />
              <span>{t('editor.openVisual')}</span>
            </button>
          )}

          {activeEngine === 'builtin' && (
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => void handleSave()}
              disabled={saving || !isDirty}
            >
              {saving ? t('editor.saving') : t('editor.save')}
            </button>
          )}
        </div>
      </div>

      {activeEngine === 'neovim' ? (
        <EmbeddedNeovimEditor
          relPath={relPath}
          onFileChanged={() => {
            onExternalDiskChangeRef.current?.();
          }}
          onFallbackToBuiltin={() => setEngineOverride('builtin')}
        />
      ) : (
        <>
          {externalConflict && (
            <div className="banner-warning" data-testid="external-conflict-banner">
              <span>{t('md.externalConflict')}</span>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn-warn-sm"
                  onClick={() => {
                    clearConflict();
                    void reloadFromDisk();
                  }}
                >
                  {t('md.reloadFromDisk')}
                </button>
                <button
                  type="button"
                  className="btn-ghost-sm"
                  onClick={clearConflict}
                >
                  {t('md.keepBuffer')}
                </button>
              </div>
            </div>
          )}
          {error && <div className="banner-error">{error}</div>}
          {loading && <div className="panel-loading">{t('editor.loading')}</div>}

          <div
            ref={stageRef}
            className="code-editor-stage"
            onMouseMove={handleStageMouseMove}
            onMouseLeave={handleStageMouseLeave}
          >
            <div
              ref={hostRef}
              className={`code-editor-container ${
                editorVimMode ? `vim-mode-${activeModeClass}` : ''
              } ${isVimNonInsert ? 'vim-non-insert vim-normal-caret' : ''}`}
              data-vim-non-insert={isVimNonInsert ? 'true' : 'false'}
            />
            {isVimNonInsert && editorVimPointerIndicator && pointerInside && (
              <div
                ref={pointerBadgeRef}
                className={`vim-pointer-badge mode-${activeModeClass}`}
                style={{
                  transform: `translate3d(${pointerPosRef.current.x + 14}px, ${pointerPosRef.current.y + 14}px, 0)`,
                }}
                aria-hidden="true"
                data-testid="vim-pointer-indicator"
              >
                <span className="vim-pointer-mode">{vimState.mode}</span>
                <span className="vim-pointer-hint">
                  {vimState.pendingKey
                    ? vimState.pendingKey
                    : vimState.mode === 'NORMAL'
                      ? t('editor.vimHintNormal')
                      : vimState.mode === 'VISUAL'
                        ? t('editor.vimHintVisual')
                        : t('editor.vimHintCommand')}
                </span>
              </div>
            )}
          </div>

          {editorVimMode && vimState.mode === 'COMMAND' && (
            <form className="vim-command-bar" onSubmit={handleVimCommandSubmit}>
              <span className="vim-command-prefix">{vimState.commandPrefix}</span>
              <input
                ref={cmdInputRef}
                type="text"
                className="vim-command-input"
                value={vimState.commandInput}
                onChange={(e) =>
                  updateVimState({ ...vimState, commandInput: e.target.value })
                }
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    updateVimState({ ...vimState, mode: 'NORMAL', commandInput: '' });
                    viewRef.current?.focus();
                  }
                }}
                placeholder={
                  vimState.commandPrefix === ':'
                    ? t('editor.vimCmdPlaceholder')
                    : t('editor.vimSearchPlaceholder')
                }
              />
            </form>
          )}

          {/* Neovim-inspired lualine statusline */}
          <div className="lualine-bar" data-testid="neovim-statusline">
            <div className="lualine-left">
              <span className={`lualine-mode mode-${activeModeClass}`}>{activeModeLabel}</span>
              <span className="lualine-file">
                {relPath}
                {isDirty ? ' [+]' : ''}
              </span>
              {vimState.pendingKey && (
                <span className="lualine-pending">{vimState.pendingKey}</span>
              )}
              {vimState.statusMessage && !jsonError && (
                <span className="lualine-msg">{vimState.statusMessage}</span>
              )}
              {jsonError && (
                <span className="lualine-msg error">JSON: {jsonError}</span>
              )}
            </div>
            <div className="lualine-right tabular-num">
              <span>{languageLabel}</span>
              <span>·</span>
              <span>UTF-8</span>
              <span>·</span>
              <span>{editorRelativeLineNumbers ? 'RNU' : 'NU'}</span>
              <span>·</span>
              <span>
                {t('editor.statusLineCol', { line: cursorPos.line, col: cursorPos.col })}
              </span>
              <span>·</span>
              <span>{scrollPct}</span>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export const CodeEditorPanel: React.FC<IDockviewPanelProps<CodeEditorPanelParams>> = ({
  params,
}) => {
  return (
    <CodeEditorSurface
      relPath={params.relPath}
      initialEngine={params.initialEngine}
    />
  );
};
