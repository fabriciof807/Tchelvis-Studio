import React, { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  ipc,
  listenEvent,
  type FsChangedPayload,
  type PtyExitPayload,
  type PtyOutputPayload,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { CodeIcon, RefreshIcon, TerminalIcon } from './Icons';

export interface EmbeddedNeovimEditorProps {
  relPath: string;
  onFileChanged?: () => void;
  onFallbackToBuiltin?: () => void;
  onSessionExit?: () => void;
}

function readStudioTerminalTheme() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      background: '#0f1219',
      foreground: '#e2e8f0',
      cursor: '#60a5fa',
      selectionBackground: 'rgba(96, 165, 250, 0.28)',
    };
  }
  const styles = window.getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue('--hub-bg').trim() || '#0f1219';
  const fg = styles.getPropertyValue('--hub-text').trim() || '#e2e8f0';
  const accent = styles.getPropertyValue('--hub-accent').trim() || '#60a5fa';
  const selection =
    styles.getPropertyValue('--hub-accent-glow').trim() || 'rgba(96, 165, 250, 0.28)';
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    selectionBackground: selection,
  };
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

export const EmbeddedNeovimEditor: React.FC<EmbeddedNeovimEditorProps> = ({
  relPath,
  onFileChanged,
  onFallbackToBuiltin,
  onSessionExit,
}) => {
  const { t } = useI18n();
  const theme = useWorkspaceStore((s) => s.theme);
  const customThemeColors = useWorkspaceStore((s) => s.customThemeColors);
  const bumpDataVersion = useWorkspaceStore((s) => s.bumpDataVersion);
  const nvimAvailability = useWorkspaceStore((s) => s.nvimAvailability);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const onFileChangedRef = useRef(onFileChanged);
  const onSessionExitRef = useRef(onSessionExit);
  onFileChangedRef.current = onFileChanged;
  onSessionExitRef.current = onSessionExit;

  const [spawnError, setSpawnError] = useState<string | null>(null);
  const [exited, setExited] = useState(false);
  const [restartNonce, setRestartNonce] = useState(0);

  // Sync xterm colors whenever the Studio theme or custom colors change
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    try {
      term.options.theme = readStudioTerminalTheme();
    } catch {
      // Ignore xterm theme update failures in non-DOM test environments
    }
  }, [theme, customThemeColors]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setSpawnError(null);
    setExited(false);

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      lineHeight: 1.25,
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, monospace',
      theme: readStudioTerminalTheme(),
      allowProposedApi: false,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    try {
      term.open(container);
    } catch {
      // JSDOM / headless canvas fallback
    }
    termRef.current = term;
    fitAddonRef.current = fitAddon;

    const safeFit = () => {
      try {
        if (container.clientWidth > 0 && container.clientHeight > 0) {
          fitAddon.fit();
        }
      } catch {
        // Ignore fit errors when panel is hidden or running in JSDOM
      }
    };

    safeFit();
    try {
      term.focus();
    } catch {
      // Ignore focus errors in headless env
    }

    // Let Neovim receive ALL editor shortcuts natively (Tab, Esc, Ctrl+W/B/L/J/P/N/R/S, etc.)
    // Only allow F5 (Playtest) to bubble up to the Hub.
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.key === 'F5') {
        return false;
      }
      return true;
    });

    let active = true;
    let unlistenOutput: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;
    let unlistenFs: (() => void) | undefined;
    const earlyChunks: PtyOutputPayload[] = [];
    const targetNorm = normalizeRelPath(relPath);
    const isJsonTarget = targetNorm.toLowerCase().endsWith('.json');

    const startEditorPty = async () => {
      try {
        unlistenOutput = await listenEvent<PtyOutputPayload>('pty://output', (payload) => {
          if (!active) return;
          if (!sessionIdRef.current) {
            earlyChunks.push(payload);
            return;
          }
          if (payload.session_id === sessionIdRef.current) {
            term.write(payload.data);
          }
        });

        unlistenExit = await listenEvent<PtyExitPayload>('pty://exit', (payload) => {
          if (!active) return;
          if (sessionIdRef.current && payload.session_id === sessionIdRef.current) {
            sessionIdRef.current = null;
            setExited(true);
            if (isJsonTarget) {
              bumpDataVersion();
            }
            onFileChangedRef.current?.();
            onSessionExitRef.current?.();
          }
        });

        unlistenFs = await listenEvent<FsChangedPayload>('fs://changed', (payload) => {
          if (!active) return;
          const changedNorm = normalizeRelPath(payload.rel_path || '');
          if (changedNorm === targetNorm) {
            if (isJsonTarget) {
              bumpDataVersion();
            }
            onFileChangedRef.current?.();
          }
        });

        if (!active) {
          unlistenOutput?.();
          unlistenExit?.();
          unlistenFs?.();
          return;
        }

        const cols = term.cols && term.cols > 10 ? term.cols : 100;
        const rows = term.rows && term.rows > 2 ? term.rows : 30;
        const sid = await ipc.ptySpawnEditor(relPath, cols, rows);

        if (!active) {
          void ipc.ptyKill(sid);
          return;
        }

        sessionIdRef.current = sid;

        for (const chunk of earlyChunks) {
          if (chunk.session_id === sid) {
            term.write(chunk.data);
          }
        }
        earlyChunks.length = 0;

        // Re-sync dimensions right after spawn in case layout settled during async invoke
        safeFit();
        if (term.cols > 0 && term.rows > 0) {
          void ipc.ptyResize(sid, term.cols, term.rows);
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        setSpawnError(msg);
      }
    };

    void startEditorPty();

    const dataDisposable = term.onData((data) => {
      if (sessionIdRef.current) {
        void ipc.ptyWrite(sessionIdRef.current, data);
      }
    });

    let resizeRaf: number | null = null;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (resizeRaf !== null) {
              window.cancelAnimationFrame(resizeRaf);
            }
            resizeRaf = window.requestAnimationFrame(() => {
              resizeRaf = null;
              if (!active || !container || container.clientWidth === 0 || container.clientHeight === 0) {
                return;
              }
              safeFit();
              if (sessionIdRef.current && term.cols > 0 && term.rows > 0) {
                void ipc.ptyResize(sessionIdRef.current, term.cols, term.rows);
              }
            });
          })
        : null;

    resizeObserver?.observe(container);

    return () => {
      active = false;
      if (resizeRaf !== null) {
        window.cancelAnimationFrame(resizeRaf);
      }
      resizeObserver?.disconnect();
      dataDisposable.dispose();
      unlistenOutput?.();
      unlistenExit?.();
      unlistenFs?.();
      if (sessionIdRef.current) {
        const sid = sessionIdRef.current;
        sessionIdRef.current = null;
        void ipc.ptyKill(sid);
      }
      termRef.current = null;
      fitAddonRef.current = null;
      try {
        term.dispose();
      } catch {
        // Ignore dispose errors in headless env
      }
    };
  }, [relPath, restartNonce, bumpDataVersion]);

  const editorLabel = nvimAvailability?.editor_name ?? 'nvim';

  return (
    <div className="nvim-editor-shell" data-testid="embedded-neovim-editor">
      <div
        ref={containerRef}
        className="nvim-terminal-host"
        onMouseDown={() => {
          try {
            termRef.current?.focus();
          } catch {
            // ignore
          }
        }}
      />

      {spawnError && (
        <div className="nvim-overlay" data-testid="nvim-spawn-error">
          <div className="nvim-overlay-card">
            <div className="nvim-overlay-title">
              <TerminalIcon size={15} />
              <span>{t('editor.nvimSpawnErrorTitle')}</span>
            </div>
            <p className="muted-text" style={{ margin: 0, fontSize: 12.5 }}>
              {spawnError}
            </p>
            <div className="nvim-overlay-actions">
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => setRestartNonce((n) => n + 1)}
              >
                <RefreshIcon size={12} />
                <span>{t('editor.nvimReopen')}</span>
              </button>
              {onFallbackToBuiltin && (
                <button
                  type="button"
                  className="btn-primary-sm inline-icon-btn"
                  onClick={onFallbackToBuiltin}
                >
                  <CodeIcon size={12} />
                  <span>{t('editor.switchBuiltin')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {exited && !spawnError && (
        <div className="nvim-overlay" data-testid="nvim-exited-overlay">
          <div className="nvim-overlay-card">
            <div className="nvim-overlay-title">
              <TerminalIcon size={15} />
              <span>{t('editor.nvimExitedTitle', { editor: editorLabel })}</span>
            </div>
            <p className="muted-text" style={{ margin: 0, fontSize: 12.5 }}>
              {t('editor.nvimExitedHint', { path: relPath })}
            </p>
            <div className="nvim-overlay-actions">
              <button
                type="button"
                className="btn-primary-sm inline-icon-btn"
                onClick={() => setRestartNonce((n) => n + 1)}
              >
                <RefreshIcon size={12} />
                <span>{t('editor.nvimReopen')}</span>
              </button>
              {onFallbackToBuiltin && (
                <button
                  type="button"
                  className="btn-ghost-sm inline-icon-btn"
                  onClick={onFallbackToBuiltin}
                >
                  <CodeIcon size={12} />
                  <span>{t('editor.switchBuiltin')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
