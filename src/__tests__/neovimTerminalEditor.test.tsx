import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ipc } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { CodeEditorPanel } from '../panels/CodeEditorPanel';
import { GameDataPanel } from '../panels/GameDataPanel';
import { MarkdownPanel } from '../panels/MarkdownPanel';
import { SettingsModal } from '../components/SettingsModal';
import { resolvePanelForWorkspaceFile } from '../panels/mediaUtils';

describe('Embedded Neovim Terminal Editor & Unified Raw JSON Editor', () => {
  beforeEach(async () => {
    await useWorkspaceStore.getState().openWorkspace('/tmp/nvim-studio-test');
    useWorkspaceStore.setState({
      defaultTextEditor: 'neovim',
      openMarkdownInNeovim: false,
      nvimAvailability: {
        available: true,
        editor_name: 'nvim',
        bin_path: '/usr/bin/nvim',
        version: 'NVIM v0.10.2',
        fallback_used: false,
      },
    });
  });

  it('routes scripts and plain-text files to unified code/Neovim panel and respects openMarkdownInNeovim', () => {
    expect(resolvePanelForWorkspaceFile('game/src/player.ts')).toBe('code');
    expect(resolvePanelForWorkspaceFile('scripts/ai.gd')).toBe('code');
    expect(resolvePanelForWorkspaceFile('notes/changelog.txt')).toBe('code');
    expect(resolvePanelForWorkspaceFile('config/settings.ini')).toBe('code');
    expect(resolvePanelForWorkspaceFile('data/entities.json')).toBe('gamedata');
    expect(resolvePanelForWorkspaceFile('assets/hero.png')).toBe('media');

    expect(
      resolvePanelForWorkspaceFile('gdd/01.md', {
        openMarkdownInNeovim: false,
        nvimAvailable: true,
      })
    ).toBe('markdown');
    expect(
      resolvePanelForWorkspaceFile('gdd/01.md', {
        openMarkdownInNeovim: true,
        nvimAvailable: true,
      })
    ).toBe('code');
    expect(
      resolvePanelForWorkspaceFile('gdd/01.md', {
        openMarkdownInNeovim: true,
        nvimAvailable: false,
      })
    ).toBe('markdown');
  });

  it('defaults CodeEditorPanel to real embedded Neovim PTY when nvim is available and lets user switch to Built-in', async () => {
    const spawnSpy = vi.spyOn(ipc, 'ptySpawnEditor').mockResolvedValue('pty-nvim-1');
    const killSpy = vi.spyOn(ipc, 'ptyKill').mockResolvedValue();

    const { unmount } = render(
      <CodeEditorPanel
        params={{ relPath: 'game/src/main.ts' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    const panel = screen.getByTestId('code-editor-panel');
    expect(panel.getAttribute('data-editor-engine')).toBe('neovim');
    expect(screen.getByTestId('embedded-neovim-editor')).toBeTruthy();

    await waitFor(() => {
      expect(spawnSpy).toHaveBeenCalledWith(
        'game/src/main.ts',
        expect.any(Number),
        expect.any(Number)
      );
    });

    // Switch to Built-in CodeMirror editor live
    fireEvent.click(screen.getByTestId('editor-engine-builtin'));
    await waitFor(() => {
      expect(screen.getByTestId('code-editor-panel').getAttribute('data-editor-engine')).toBe(
        'builtin'
      );
    });
    expect(screen.getByTestId('neovim-statusline')).toBeTruthy();

    unmount();
    spawnSpy.mockRestore();
    killSpy.mockRestore();
  });

  it('falls back cleanly to Built-in CodeMirror when nvim is unavailable', async () => {
    useWorkspaceStore.setState({
      defaultTextEditor: 'neovim',
      nvimAvailability: {
        available: false,
        editor_name: null,
        bin_path: null,
        version: null,
        fallback_used: false,
      },
    });

    render(
      <CodeEditorPanel
        params={{ relPath: 'game/src/main.ts' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    const panel = screen.getByTestId('code-editor-panel');
    expect(panel.getAttribute('data-editor-engine')).toBe('builtin');
    expect((screen.getByTestId('editor-engine-neovim') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('neovim-statusline')).toBeTruthy();
  });

  it('uses the unified editor (Neovim PTY default, never plain textarea) in GameDataPanel Raw JSON mode', async () => {
    const spawnSpy = vi.spyOn(ipc, 'ptySpawnEditor').mockResolvedValue('pty-nvim-json');
    const killSpy = vi.spyOn(ipc, 'ptyKill').mockResolvedValue();

    render(
      <GameDataPanel
        params={{ relPath: 'data/entities.json' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('gamedata-dynamic-table')).toBeTruthy();
    });

    // Switch to Raw JSON tab
    fireEvent.click(screen.getByTestId('gamedata-raw-tab-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('embedded-code-editor-surface')).toBeTruthy();
    });

    const surface = screen.getByTestId('embedded-code-editor-surface');
    expect(surface.getAttribute('data-editor-engine')).toBe('neovim');
    expect(screen.getByTestId('embedded-neovim-editor')).toBeTruthy();
    // Must never render the legacy plain <textarea>
    expect(surface.querySelector('textarea.loop-textarea')).toBeNull();

    await waitFor(() => {
      expect(spawnSpy).toHaveBeenCalledWith(
        'data/entities.json',
        expect.any(Number),
        expect.any(Number)
      );
    });

    spawnSpy.mockRestore();
    killSpy.mockRestore();
  });

  it('supports 1-click Neovim editing inside MarkdownPanel and exposes editor settings in SettingsModal', async () => {
    const spawnSpy = vi.spyOn(ipc, 'ptySpawnEditor').mockResolvedValue('pty-nvim-md');
    const killSpy = vi.spyOn(ipc, 'ptyKill').mockResolvedValue();

    const { unmount } = render(
      <MarkdownPanel
        params={{ relPath: 'tickets/ticket-01-thermal-dash.md' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    fireEvent.click(screen.getByTestId('md-mode-neovim'));

    await waitFor(() => {
      expect(screen.getByTestId('embedded-neovim-editor')).toBeTruthy();
    });
    expect(spawnSpy).toHaveBeenCalledWith(
      'tickets/ticket-01-thermal-dash.md',
      expect.any(Number),
      expect.any(Number)
    );
    unmount();

    render(<SettingsModal open onClose={() => {}} />);
    expect(screen.getByTestId('settings-nvim-status').textContent).toContain('NVIM v0.10.2');

    const select = screen.getByTestId('select-default-text-editor');
    expect(select.getAttribute('data-value')).toBe('neovim');
    fireEvent.click(select);
    const builtinOpt = screen
      .getByRole('listbox')
      .querySelector<HTMLElement>('[role="option"][data-value="builtin"]');
    expect(builtinOpt).toBeTruthy();
    fireEvent.mouseDown(builtinOpt!);
    expect(useWorkspaceStore.getState().defaultTextEditor).toBe('builtin');

    const mdToggle = screen.getByTestId('toggle-markdown-in-neovim');
    fireEvent.click(mdToggle);
    expect(useWorkspaceStore.getState().openMarkdownInNeovim).toBe(true);

    spawnSpy.mockRestore();
    killSpy.mockRestore();
  });

  it('right-clicking a folder in Explorer opens context menu and creates a file directly inside that folder', async () => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (typeof window.matchMedia !== 'function') {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }

    const { DockManager } = await import('../docking/DockManager');
    const createSpy = vi.spyOn(useWorkspaceStore.getState(), 'createWorkspaceFile');

    const { container } = render(<DockManager />);

    const dataFolderBtn = container.querySelector(
      'button.tree-dir[data-dir-path="data"]'
    ) as HTMLButtonElement | null;
    expect(dataFolderBtn).toBeTruthy();

    // Right-click the 'data' folder
    fireEvent.contextMenu(dataFolderBtn!, { clientX: 120, clientY: 180 });
    const ctxMenu = screen.getByTestId('explorer-folder-context-menu');
    expect(ctxMenu).toBeTruthy();
    expect(ctxMenu.textContent).toContain('data/');

    // Click "New file in this folder"
    fireEvent.click(screen.getByTestId('explorer-ctx-new-file'));

    expect(screen.getByTestId('explorer-new-file-target-dir').textContent).toContain('data/');
    const input = screen.getByTestId('explorer-new-file-input') as HTMLInputElement;
    // 'data' folder automatically defaults to JSON template
    expect(input.value).toMatch(/\.json$/);

    // Type custom name without extension and switch type to TXT then back to JSON
    fireEvent.change(input, { target: { value: 'armas' } });
    fireEvent.click(screen.getByTestId('explorer-tpl-txt'));
    expect(input.value).toBe('armas.txt');
    fireEvent.click(screen.getByTestId('explorer-tpl-json'));
    expect(input.value).toBe('armas.json');

    fireEvent.submit(screen.getByTestId('explorer-new-file-form'));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith('data/armas.json', expect.any(String));
    });

    createSpy.mockRestore();
  });
});
