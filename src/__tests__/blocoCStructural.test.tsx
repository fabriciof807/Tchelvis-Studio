/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useWorkspaceStore } from '../store/workspaceStore';
import { ipc, type FileTreeNode, type LoopWorkflowStageInfo } from '../types/ipc';
import { LoopCreateModal } from '../components/LoopCreateModal';
import { McpBridgesPanel } from '../panels/McpBridgesPanel';
import { AssetGalleryPanel } from '../panels/AssetGalleryPanel';
import { deriveCustomCssVariables } from '../themes';

const SAMPLE_TREE: FileTreeNode[] = [
  {
    name: 'assets',
    rel_path: 'assets',
    is_dir: true,
    children: [
      {
        name: 'hero.png',
        rel_path: 'assets/hero.png',
        is_dir: false,
      },
      {
        name: 'boss.png',
        rel_path: 'assets/boss.png',
        is_dir: false,
      },
    ],
  },
  {
    name: 'data',
    rel_path: 'data',
    is_dir: true,
    children: [
      {
        name: 'entities.json',
        rel_path: 'data/entities.json',
        is_dir: false,
      },
    ],
  },
  {
    name: 'src',
    rel_path: 'src',
    is_dir: true,
    children: [
      {
        name: 'player.ts',
        rel_path: 'src/player.ts',
        is_dir: false,
      },
    ],
  },
  {
    name: 'GDD.md',
    rel_path: 'GDD.md',
    is_dir: false,
  },
];

describe('Bloco C — Structural Polish (C1, C2, C3)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceStore.setState({
      locale: 'en',
      workspace: {
        name: 'EmberForge',
        root_path: '/tmp/emberforge',
        is_uninitialized: false,
        project_config: {
          schema_version: 1,
          engine: 'web',
          game_dir: '.',
          default_branch: 'main',
        },
        orphan_worktrees: [],
        offline_completed_runs: [],
      },
      fileTree: SAMPLE_TREE,
      selectedExplorerPath: null,
      assetTags: {},
      openMarkdownInNeovim: false,
      nvimAvailability: {
        available: false,
        editor_name: null,
        bin_path: null,
        version: null,
        fallback_used: true,
      },
      mcpServers: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('C1: openWorkspaceFile routes all file kinds canonically and rejects unsafe paths', () => {
    const origRequestOpenPanel = useWorkspaceStore.getState().requestOpenPanel;
    const openSpy = vi.fn();
    useWorkspaceStore.setState({ requestOpenPanel: openSpy });

    try {
      const { openWorkspaceFile } = useWorkspaceStore.getState();

      // Unsafe paths are rejected
      expect(openWorkspaceFile('../secret.md')).toBe(false);
      expect(openWorkspaceFile('/etc/passwd')).toBe(false);
      expect(openSpy).not.toHaveBeenCalled();

      // Default markdown -> markdown panel
      expect(openWorkspaceFile('GDD.md')).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('markdown', 'GDD.md', { relPath: 'GDD.md' });

      // Game data JSON -> gamedata panel
      expect(openWorkspaceFile('data/entities.json')).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('gamedata', 'entities.json', {
        relPath: 'data/entities.json',
      });

      // Media image -> media panel
      expect(openWorkspaceFile('assets/hero.png')).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('media', 'hero.png', {
        relPath: 'assets/hero.png',
        mediaKind: 'image',
      });

      // Source code -> code panel
      expect(openWorkspaceFile('src/player.ts')).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('code', 'player.ts', {
        relPath: 'src/player.ts',
      });

      // Markdown routed to code panel when Neovim preference + availability are enabled
      useWorkspaceStore.setState({
        openMarkdownInNeovim: true,
        nvimAvailability: {
          available: true,
          editor_name: 'neovim',
          bin_path: '/usr/bin/nvim',
          version: 'NVIM v0.10.2',
          fallback_used: false,
        },
      });
      expect(useWorkspaceStore.getState().openWorkspaceFile('GDD.md')).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('code', 'GDD.md', { relPath: 'GDD.md' });

      // Explicit preferCode bypasses gamedata default routing
      expect(
        useWorkspaceStore.getState().openWorkspaceFile('data/entities.json', { preferCode: true })
      ).toBe(true);
      expect(openSpy).toHaveBeenLastCalledWith('code', 'entities.json', {
        relPath: 'data/entities.json',
      });
    } finally {
      useWorkspaceStore.setState({ requestOpenPanel: origRequestOpenPanel });
    }
  });

  it('C2: LoopCreateModal renders collapsible stage cards with Expand/Collapse all control', async () => {
    const stages: LoopWorkflowStageInfo[] = [
      {
        id: 'implement',
        role: 'worker',
        edits: true,
        verdict_gate: false,
        default_model: 'pi:opencode-go/deepseek-v4.1-flash:high',
        model_source: 'config',
      },
      {
        id: 'qa',
        role: 'gate',
        edits: false,
        verdict_gate: true,
        default_model: null,
        model_source: null,
      },
    ];

    vi.spyOn(ipc, 'inspectLoopWorkflow').mockResolvedValue({
      workflow: {
        name: 'worker-reviewer',
        source: 'builtin',
        description: 'Worker + reviewer workflow',
        stages,
      },
      models_configured: true,
      pending_confirmation: false,
      warnings: [],
      raw_models_output: '',
    });
    vi.spyOn(ipc, 'checkLoop').mockResolvedValue({
      ok: true,
      tchelvis_available: true,
      auto_approve_enabled: false,
      workflow: 'worker-reviewer',
      output: 'ok',
    });
    vi.spyOn(ipc, 'discoverProviderModels').mockResolvedValue({
      provider: 'pi',
      models: ['opencode-go/deepseek-v4.1-flash'],
      source: 'cli',
      cli_available: true,
      note: null,
    });

    render(
      <LoopCreateModal
        open
        workflows={[
          {
            name: 'worker-reviewer',
            description: 'Worker + reviewer workflow',
            stages,
            source: 'builtin',
          },
        ]}
        onClose={() => {}}
        onCreated={() => {}}
      />
    );

    const implToggle = await screen.findByTestId('stage-model-toggle-implement');
    const qaToggle = await screen.findByTestId('stage-model-toggle-qa');

    // Stage with default_model starts collapsed; stage without default_model starts expanded
    expect(implToggle.getAttribute('aria-expanded')).toBe('false');
    expect(qaToggle.getAttribute('aria-expanded')).toBe('true');

    // Summary shows active model in monospace and quiet metadata line
    expect(implToggle.textContent).toContain('pi:opencode-go/deepseek-v4.1-flash:high');
    expect(screen.queryByLabelText('implement CLI')).toBeNull();
    expect(screen.getByLabelText('qa CLI')).toBeTruthy();

    // Clicking collapsed stage expands its model controls
    fireEvent.click(implToggle);
    expect(implToggle.getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByLabelText('implement CLI')).toBeTruthy();

    // Toggle-all button collapses all stages when all are expanded, then expands all again
    const toggleAllBtn = screen.getByTestId('toggle-all-stages-btn');
    fireEvent.click(toggleAllBtn);
    await waitFor(() => {
      expect(implToggle.getAttribute('aria-expanded')).toBe('false');
      expect(qaToggle.getAttribute('aria-expanded')).toBe('false');
    });

    fireEvent.click(toggleAllBtn);
    await waitFor(() => {
      expect(implToggle.getAttribute('aria-expanded')).toBe('true');
      expect(qaToggle.getAttribute('aria-expanded')).toBe('true');
    });
  });

  it('C2: McpBridgesPanel uses ThemedSelect and .studio-input with zero native selects or welcome-input', async () => {
    vi.spyOn(ipc, 'writeMarkdownFile').mockResolvedValue({
      rel_path: '.hub/mcp.json',
      sha256: 'abc123',
    });
    const { container } = render(<McpBridgesPanel {...({} as IDockviewPanelProps)} />);

    // Add a custom server so the configuration form renders
    fireEvent.click(screen.getByRole('button', { name: /Custom/i }));

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeTruthy();
    });
    expect(container.querySelectorAll('select').length).toBe(0);
    expect(container.querySelectorAll('.welcome-input').length).toBe(0);
    expect(container.querySelectorAll('.studio-input').length).toBeGreaterThan(0);
  });

  it('C3: AssetGalleryPanel syncs selection bidirectionally with selectedExplorerPath and renders AssetInspectorCard', () => {
    useWorkspaceStore.setState({ selectedExplorerPath: 'assets/boss.png' });

    render(<AssetGalleryPanel {...({} as IDockviewPanelProps)} />);

    // Shared inspector card renders the store-selected Explorer item
    const inspector = screen.getByTestId('asset-inspector-card');
    expect(inspector.textContent).toContain('assets/boss.png');

    // Selecting another tile in AssetGalleryPanel updates store selectedExplorerPath
    const heroCard =
      screen.getByText('hero.png').closest('[role="button"]') ?? screen.getByText('hero.png');
    fireEvent.click(heroCard);
    expect(useWorkspaceStore.getState().selectedExplorerPath).toBe('assets/hero.png');
    expect(screen.getByTestId('asset-inspector-card').textContent).toContain('assets/hero.png');
  });

  it('C3: deriveCustomCssVariables computes contrast-aware --hub-on-accent and --hub-code-bg', () => {
    const brightVars = deriveCustomCssVariables(
      { bg: '#101218', accent: '#f7d046' },
      'studio-graphite'
    );
    expect(brightVars['--hub-on-accent']).toBe('#111318');
    expect(brightVars['--hub-code-bg']).toMatch(/^#[0-9a-f]{6}$/);

    const darkVars = deriveCustomCssVariables(
      { bg: '#101218', accent: '#2233aa' },
      'studio-graphite'
    );
    expect(darkVars['--hub-on-accent']).toBe('#ffffff');
    expect(darkVars['--hub-code-bg']).toMatch(/^#[0-9a-f]{6}$/);
  });
});
