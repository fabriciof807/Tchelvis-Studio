import type { Extension } from '@codemirror/state';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { StreamLanguage } from '@codemirror/language';
import { getFileExtension } from './mediaUtils';

export type VimMode = 'NORMAL' | 'INSERT' | 'VISUAL' | 'COMMAND';

export interface VimEngineState {
  mode: VimMode;
  pendingKey: string;
  yankBuffer: string;
  yankLinewise: boolean;
  lastSearch: string;
  commandPrefix: ':' | '/';
  commandInput: string;
  statusMessage: string | null;
}

export function createInitialVimState(): VimEngineState {
  return {
    mode: 'NORMAL',
    pendingKey: '',
    yankBuffer: '',
    yankLinewise: false,
    lastSearch: '',
    commandPrefix: ':',
    commandInput: '',
    statusMessage: null,
  };
}

// ============================================================================
// Multi-Language Game-Dev Syntax Highlighters
// ============================================================================

function makeWordLanguage(options: {
  keywords: Set<string>;
  lineComments: string[];
  metaPrefix?: RegExp;
  sectionHeader?: RegExp;
}): Extension {
  return StreamLanguage.define({
    token(stream) {
      if (stream.eatSpace()) return null;

      for (const prefix of options.lineComments) {
        if (stream.match(prefix)) {
          stream.skipToEnd();
          return 'comment';
        }
      }

      if (options.sectionHeader && stream.sol() && stream.match(options.sectionHeader)) {
        return 'meta';
      }

      if (options.metaPrefix && stream.match(options.metaPrefix)) {
        return 'meta';
      }

      if (stream.match(/^"([^"\\]|\\.)*"/) || stream.match(/^'([^'\\]|\\.)*'/)) {
        return 'string';
      }

      if (stream.match(/^0x[0-9a-fA-F_]+/) || stream.match(/^-?\d+(\.\d+)?([eE][+-]?\d+)?[fFuUlL]?/)) {
        return 'number';
      }

      if (stream.match(/^[a-zA-Z_]\w*/)) {
        const word = stream.current();
        if (options.keywords.has(word)) return 'keyword';
        if (/^[A-Z]/.test(word)) return 'typeName';
        return 'variableName';
      }

      stream.next();
      return null;
    },
  });
}

const LUA_LANG = makeWordLanguage({
  lineComments: ['--'],
  keywords: new Set([
    'and',
    'break',
    'do',
    'else',
    'elseif',
    'end',
    'false',
    'for',
    'function',
    'goto',
    'if',
    'in',
    'local',
    'nil',
    'not',
    'or',
    'repeat',
    'return',
    'then',
    'true',
    'until',
    'while',
    'require',
    'self',
  ]),
});

const RUST_LANG = makeWordLanguage({
  lineComments: ['//'],
  metaPrefix: /^#!?\[[^\]]*\]/,
  keywords: new Set([
    'as',
    'async',
    'await',
    'break',
    'const',
    'continue',
    'crate',
    'else',
    'enum',
    'extern',
    'false',
    'fn',
    'for',
    'if',
    'impl',
    'in',
    'let',
    'loop',
    'match',
    'mod',
    'move',
    'mut',
    'pub',
    'ref',
    'return',
    'self',
    'Self',
    'static',
    'struct',
    'super',
    'trait',
    'true',
    'type',
    'unsafe',
    'use',
    'where',
    'while',
    'f32',
    'f64',
    'i32',
    'u32',
    'usize',
    'bool',
    'str',
  ]),
});

const C_FAMILY_LANG = makeWordLanguage({
  lineComments: ['//'],
  metaPrefix: /^#\s*[a-zA-Z_]\w*/,
  keywords: new Set([
    'auto',
    'bool',
    'break',
    'case',
    'char',
    'class',
    'const',
    'continue',
    'default',
    'delete',
    'do',
    'double',
    'else',
    'enum',
    'extern',
    'false',
    'float',
    'for',
    'if',
    'inline',
    'int',
    'long',
    'namespace',
    'new',
    'nullptr',
    'NULL',
    'override',
    'private',
    'protected',
    'public',
    'return',
    'short',
    'signed',
    'sizeof',
    'static',
    'struct',
    'switch',
    'template',
    'this',
    'true',
    'typedef',
    'typename',
    'unsigned',
    'using',
    'var',
    'virtual',
    'void',
    'while',
  ]),
});

const PYTHON_LANG = makeWordLanguage({
  lineComments: ['#'],
  metaPrefix: /^@\w+/,
  keywords: new Set([
    'and',
    'as',
    'assert',
    'async',
    'await',
    'break',
    'class',
    'continue',
    'def',
    'del',
    'elif',
    'else',
    'except',
    'False',
    'finally',
    'for',
    'from',
    'global',
    'if',
    'import',
    'in',
    'is',
    'lambda',
    'None',
    'nonlocal',
    'not',
    'or',
    'pass',
    'raise',
    'return',
    'True',
    'try',
    'while',
    'with',
    'yield',
    'self',
  ]),
});

const CONFIG_SHELL_LANG = makeWordLanguage({
  lineComments: ['#'],
  sectionHeader: /^\[[^\]]+\]/,
  keywords: new Set([
    'true',
    'false',
    'if',
    'then',
    'else',
    'fi',
    'for',
    'do',
    'done',
    'export',
    'set',
    'echo',
    'local',
    'function',
    'return',
  ]),
});

const GDSCRIPT_SHADER_LANG = makeWordLanguage({
  lineComments: ['#', '//'],
  metaPrefix: /^@\w+/,
  keywords: new Set([
    'func',
    'var',
    'const',
    'extends',
    'class_name',
    'export',
    'signal',
    'enum',
    'if',
    'elif',
    'else',
    'for',
    'while',
    'return',
    'pass',
    'break',
    'continue',
    'match',
    'and',
    'or',
    'not',
    'true',
    'false',
    'null',
    'uniform',
    'varying',
    'void',
    'float',
    'vec2',
    'vec3',
    'vec4',
    'mat4',
    'sampler2D',
    'in',
    'out',
    'struct',
    'precision',
    'highp',
    'mediump',
    'shader_type',
  ]),
});

export function getMultiLanguageExtension(relPath: string): Extension {
  const ext = getFileExtension(relPath);
  const base = (relPath.split('/').pop() ?? '').toLowerCase();
  if (ext === 'json') return json();
  if (ext === 'ts') return javascript({ typescript: true });
  if (ext === 'tsx') return javascript({ typescript: true, jsx: true });
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') return javascript();
  if (ext === 'jsx') return javascript({ jsx: true });
  if (ext === 'lua') return LUA_LANG;
  if (ext === 'rs') return RUST_LANG;
  if (['c', 'h', 'cpp', 'hpp', 'cc', 'cxx', 'cs'].includes(ext)) return C_FAMILY_LANG;
  if (ext === 'py') return PYTHON_LANG;
  if (
    ['toml', 'yaml', 'yml', 'sh', 'bash', 'zsh', 'mk', 'cmake', 'godot'].includes(ext) ||
    base === 'makefile' ||
    base === 'gnumakefile'
  ) {
    return CONFIG_SHELL_LANG;
  }
  return GDSCRIPT_SHADER_LANG;
}

export function formatRelativeLineNumber(
  lineNo: number,
  activeLine: number,
  relative: boolean
): string {
  if (!relative || lineNo === activeLine) {
    return String(lineNo);
  }
  return String(Math.abs(lineNo - activeLine));
}

// ============================================================================
// Neovim Modal Editing Engine (Normal / Insert / Visual / Command)
// ============================================================================

export interface VimActionCallbacks {
  onSave: () => void;
  onSetRelativeNumbers: (enabled: boolean) => void;
  onStateChange: (next: VimEngineState) => void;
}

function clampPos(view: EditorView, pos: number): number {
  return Math.max(0, Math.min(view.state.doc.length, pos));
}

function moveCursor(view: EditorView, targetPos: number, extendSelection: boolean): void {
  const clamped = clampPos(view, targetPos);
  const sel = view.state.selection.main;
  view.dispatch({
    selection: extendSelection
      ? EditorSelection.range(sel.anchor, clamped)
      : EditorSelection.cursor(clamped),
    scrollIntoView: true,
  });
}

function findNextWordStart(text: string, pos: number): number {
  const len = text.length;
  let i = pos;
  const isWord = (ch: string) => /[a-zA-Z0-9_]/.test(ch);
  if (i < len && isWord(text[i])) {
    while (i < len && isWord(text[i])) i += 1;
  } else if (i < len && !/\s/.test(text[i])) {
    while (i < len && !isWord(text[i]) && !/\s/.test(text[i])) i += 1;
  }
  while (i < len && /\s/.test(text[i])) i += 1;
  return i;
}

function findPrevWordStart(text: string, pos: number): number {
  let i = Math.max(0, pos - 1);
  const isWord = (ch: string) => /[a-zA-Z0-9_]/.test(ch);
  while (i > 0 && /\s/.test(text[i])) i -= 1;
  if (i > 0 && isWord(text[i])) {
    while (i > 0 && isWord(text[i - 1])) i -= 1;
  } else if (i > 0) {
    while (i > 0 && !isWord(text[i - 1]) && !/\s/.test(text[i - 1])) i -= 1;
  }
  return i;
}

function findWordEnd(text: string, pos: number): number {
  const len = text.length;
  let i = Math.min(len - 1, pos + 1);
  const isWord = (ch: string) => /[a-zA-Z0-9_]/.test(ch);
  while (i < len && /\s/.test(text[i])) i += 1;
  if (i < len && isWord(text[i])) {
    while (i + 1 < len && isWord(text[i + 1])) i += 1;
  }
  return Math.max(0, Math.min(len, i));
}

export function searchInEditor(
  view: EditorView,
  pattern: string,
  direction: 1 | -1 = 1
): boolean {
  if (!pattern) return false;
  const docText = view.state.doc.toString().toLowerCase();
  const needle = pattern.toLowerCase();
  const head = view.state.selection.main.head;
  let found = -1;
  if (direction === 1) {
    found = docText.indexOf(needle, head + 1);
    if (found < 0) found = docText.indexOf(needle, 0);
  } else {
    found = docText.lastIndexOf(needle, Math.max(0, head - 1));
    if (found < 0) found = docText.lastIndexOf(needle);
  }
  if (found < 0) return false;
  view.dispatch({
    selection: EditorSelection.range(found, found + needle.length),
    scrollIntoView: true,
  });
  return true;
}

export interface ExCommandResult {
  message: string;
  shouldSave?: boolean;
  setRelativeNumbers?: boolean;
  jumpToLine?: number;
}

export function parseAndEvaluateExCommand(rawCmd: string): ExCommandResult {
  const cmd = rawCmd.trim();
  if (!cmd) return { message: '' };
  if (cmd === 'w' || cmd === 'write') {
    return { message: 'Arquivo salvo (:w)', shouldSave: true };
  }
  if (cmd === 'wq' || cmd === 'x') {
    return { message: 'Alterações gravadas (:wq)', shouldSave: true };
  }
  if (cmd === 'q' || cmd === 'q!') {
    return { message: 'Use a aba do dock para fechar o painel (:q)' };
  }
  if (cmd === 'set rnu' || cmd === 'set relativenumber') {
    return { message: 'Números relativos ativados (:set rnu)', setRelativeNumbers: true };
  }
  if (cmd === 'set nornu' || cmd === 'set norelativenumber' || cmd === 'set nu' || cmd === 'set number') {
    return { message: 'Números absolutos ativados (:set nornu)', setRelativeNumbers: false };
  }
  if (/^\d+$/.test(cmd)) {
    return {
      message: `Linha ${cmd}`,
      jumpToLine: Math.max(1, Number.parseInt(cmd, 10)),
    };
  }
  return { message: `E492: Comando não encontrado: ${cmd}` };
}

export function handleVimKeyDown(
  event: KeyboardEvent,
  view: EditorView,
  state: VimEngineState,
  callbacks: VimActionCallbacks
): boolean {
  // Always let browser/app shortcuts with Ctrl/Meta pass through (e.g. Ctrl+S, Ctrl+K, Ctrl+B)
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }

  // COMMAND mode is handled by the dedicated command bar input
  if (state.mode === 'COMMAND') {
    return false;
  }

  // INSERT mode: only intercept Escape
  if (state.mode === 'INSERT') {
    if (event.key === 'Escape') {
      event.preventDefault();
      callbacks.onStateChange({
        ...state,
        mode: 'NORMAL',
        pendingKey: '',
        statusMessage: null,
      });
      return true;
    }
    return false;
  }

  const key = event.key;
  const doc = view.state.doc;
  const sel = view.state.selection.main;
  const head = sel.head;
  const line = doc.lineAt(head);
  const col = head - line.from;
  const isVisual = state.mode === 'VISUAL';

  if (key === 'Escape') {
    event.preventDefault();
    moveCursor(view, head, false);
    callbacks.onStateChange({
      ...state,
      mode: 'NORMAL',
      pendingKey: '',
      statusMessage: null,
    });
    return true;
  }

  // Pending 2-key sequences: gg, dd, yy
  if (state.pendingKey) {
    event.preventDefault();
    const combo = state.pendingKey + key;
    if (combo === 'gg') {
      moveCursor(view, 0, isVisual);
      callbacks.onStateChange({ ...state, pendingKey: '', statusMessage: null });
      return true;
    }
    if (combo === 'dd') {
      const from = line.from;
      const to = line.number < doc.lines ? line.to + 1 : line.to;
      const removed = doc.sliceString(line.from, line.to);
      view.dispatch({
        changes: { from, to, insert: '' },
        selection: EditorSelection.cursor(Math.min(from, Math.max(0, doc.length - (to - from)))),
      });
      callbacks.onStateChange({
        ...state,
        pendingKey: '',
        yankBuffer: removed,
        yankLinewise: true,
        statusMessage: '1 linha removida (dd)',
      });
      return true;
    }
    if (combo === 'yy') {
      const yanked = doc.sliceString(line.from, line.to);
      callbacks.onStateChange({
        ...state,
        pendingKey: '',
        yankBuffer: yanked,
        yankLinewise: true,
        statusMessage: '1 linha copiada (yy)',
      });
      return true;
    }
    callbacks.onStateChange({ ...state, pendingKey: '' });
    return true;
  }

  // Enter COMMAND or SEARCH mode
  if (key === ':' || key === '/') {
    event.preventDefault();
    callbacks.onStateChange({
      ...state,
      mode: 'COMMAND',
      commandPrefix: key,
      commandInput: '',
      pendingKey: '',
      statusMessage: null,
    });
    return true;
  }

  // Mode transitions from NORMAL
  if (!isVisual) {
    if (key === 'i') {
      event.preventDefault();
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'I') {
      event.preventDefault();
      const firstNonSpace = line.text.search(/\S/);
      moveCursor(view, line.from + (firstNonSpace >= 0 ? firstNonSpace : 0), false);
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'a') {
      event.preventDefault();
      moveCursor(view, Math.min(line.to, head + 1), false);
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'A') {
      event.preventDefault();
      moveCursor(view, line.to, false);
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'o') {
      event.preventDefault();
      view.dispatch({
        changes: { from: line.to, to: line.to, insert: '\n' },
        selection: EditorSelection.cursor(line.to + 1),
        scrollIntoView: true,
      });
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'O') {
      event.preventDefault();
      view.dispatch({
        changes: { from: line.from, to: line.from, insert: '\n' },
        selection: EditorSelection.cursor(line.from),
        scrollIntoView: true,
      });
      callbacks.onStateChange({ ...state, mode: 'INSERT', statusMessage: '-- INSERT --' });
      return true;
    }
    if (key === 'v') {
      event.preventDefault();
      callbacks.onStateChange({ ...state, mode: 'VISUAL', statusMessage: '-- VISUAL --' });
      return true;
    }
    if (key === 'g' || key === 'd' || key === 'y') {
      event.preventDefault();
      callbacks.onStateChange({ ...state, pendingKey: key });
      return true;
    }
    if (key === 'x') {
      event.preventDefault();
      if (head < line.to) {
        const deleted = doc.sliceString(head, head + 1);
        view.dispatch({ changes: { from: head, to: head + 1, insert: '' } });
        callbacks.onStateChange({
          ...state,
          yankBuffer: deleted,
          yankLinewise: false,
        });
      }
      return true;
    }
    if (key === 'p') {
      event.preventDefault();
      if (state.yankBuffer) {
        if (state.yankLinewise) {
          view.dispatch({
            changes: { from: line.to, to: line.to, insert: `\n${state.yankBuffer}` },
            selection: EditorSelection.cursor(line.to + 1),
            scrollIntoView: true,
          });
        } else {
          const insertPos = Math.min(line.to, head + 1);
          view.dispatch({
            changes: { from: insertPos, to: insertPos, insert: state.yankBuffer },
            selection: EditorSelection.cursor(insertPos + state.yankBuffer.length),
          });
        }
      }
      return true;
    }
  } else {
    // VISUAL operators
    if (key === 'y') {
      event.preventDefault();
      const from = Math.min(sel.anchor, sel.head);
      const to = Math.max(sel.anchor, sel.head);
      const yanked = doc.sliceString(from, to);
      moveCursor(view, from, false);
      callbacks.onStateChange({
        ...state,
        mode: 'NORMAL',
        yankBuffer: yanked,
        yankLinewise: false,
        statusMessage: `${yanked.length} caractere(s) copiado(s)`,
      });
      return true;
    }
    if (key === 'd' || key === 'x') {
      event.preventDefault();
      const from = Math.min(sel.anchor, sel.head);
      const to = Math.max(sel.anchor, sel.head);
      const removed = doc.sliceString(from, to);
      view.dispatch({
        changes: { from, to, insert: '' },
        selection: EditorSelection.cursor(from),
      });
      callbacks.onStateChange({
        ...state,
        mode: 'NORMAL',
        yankBuffer: removed,
        yankLinewise: false,
        statusMessage: `${removed.length} caractere(s) removido(s)`,
      });
      return true;
    }
  }

  // Navigation motions (NORMAL & VISUAL)
  if (key === 'h' || key === 'ArrowLeft') {
    event.preventDefault();
    moveCursor(view, Math.max(line.from, head - 1), isVisual);
    return true;
  }
  if (key === 'l' || key === 'ArrowRight') {
    event.preventDefault();
    moveCursor(view, Math.min(line.to, head + 1), isVisual);
    return true;
  }
  if (key === 'j' || key === 'ArrowDown') {
    event.preventDefault();
    if (line.number < doc.lines) {
      const nextLine = doc.line(line.number + 1);
      moveCursor(view, Math.min(nextLine.to, nextLine.from + col), isVisual);
    }
    return true;
  }
  if (key === 'k' || key === 'ArrowUp') {
    event.preventDefault();
    if (line.number > 1) {
      const prevLine = doc.line(line.number - 1);
      moveCursor(view, Math.min(prevLine.to, prevLine.from + col), isVisual);
    }
    return true;
  }
  if (key === '0') {
    event.preventDefault();
    moveCursor(view, line.from, isVisual);
    return true;
  }
  if (key === '^') {
    event.preventDefault();
    const firstNonSpace = line.text.search(/\S/);
    moveCursor(view, line.from + (firstNonSpace >= 0 ? firstNonSpace : 0), isVisual);
    return true;
  }
  if (key === '$') {
    event.preventDefault();
    moveCursor(view, line.to, isVisual);
    return true;
  }
  if (key === 'G') {
    event.preventDefault();
    const lastLine = doc.line(doc.lines);
    moveCursor(view, lastLine.from, isVisual);
    return true;
  }
  if (key === 'w') {
    event.preventDefault();
    moveCursor(view, findNextWordStart(doc.toString(), head), isVisual);
    return true;
  }
  if (key === 'b') {
    event.preventDefault();
    moveCursor(view, findPrevWordStart(doc.toString(), head), isVisual);
    return true;
  }
  if (key === 'e') {
    event.preventDefault();
    moveCursor(view, findWordEnd(doc.toString(), head), isVisual);
    return true;
  }
  if (key === 'n' && state.lastSearch) {
    event.preventDefault();
    const ok = searchInEditor(view, state.lastSearch, 1);
    if (!ok) {
      callbacks.onStateChange({ ...state, statusMessage: `Padrão não encontrado: ${state.lastSearch}` });
    }
    return true;
  }
  if (key === 'N' && state.lastSearch) {
    event.preventDefault();
    const ok = searchInEditor(view, state.lastSearch, -1);
    if (!ok) {
      callbacks.onStateChange({ ...state, statusMessage: `Padrão não encontrado: ${state.lastSearch}` });
    }
    return true;
  }

  // Prevent unintended character insertion in NORMAL/VISUAL mode for printable keys
  if (key.length === 1) {
    event.preventDefault();
    return true;
  }
  return false;
}
