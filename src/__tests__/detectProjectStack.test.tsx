import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { IDockviewPanelProps } from 'dockview-react';
import {
  detectProjectStackFromTree,
  hasForjaDemoFiles,
  resolveDetectedEntryFile,
} from '../utils/detectProjectStack';
import { PlaytestPreviewPanel } from '../panels/PlaytestPreviewPanel';
import { useWorkspaceStore } from '../store/workspaceStore';
import { ipc, type FileTreeNode } from '../types/ipc';

const mockPanelProps = {} as IDockviewPanelProps;

describe('detectProjectStackFromTree', () => {
  it('detects existing Godot 4 project at root and nested game directory', () => {
    const rootGodotTree: FileTreeNode[] = [
      { name: 'project.godot', rel_path: 'project.godot', is_dir: false, children: [] },
      {
        name: 'scripts',
        rel_path: 'scripts',
        is_dir: true,
        children: [
          { name: 'player.gd', rel_path: 'scripts/player.gd', is_dir: false, children: [] },
        ],
      },
    ];

    const rootDetected = detectProjectStackFromTree(rootGodotTree, {
      'project.godot': 'config_version=5\n[application]\nconfig/name="MeuJogo"\n',
    });
    expect(rootDetected).toEqual({
      schema_version: 1,
      engine: 'godot',
      game_dir: '.',
      default_branch: 'main',
      run_command: 'godot4 --path .',
      build_command: 'godot4 --headless --path . --export-debug "Linux"',
      detected_from: 'project.godot (Godot 4)',
    });
    expect(hasForjaDemoFiles(rootGodotTree)).toBe(false);
    expect(resolveDetectedEntryFile(rootGodotTree, rootDetected, 'fallback.gd')).toBe(
      'project.godot'
    );

    const nestedGodotTree: FileTreeNode[] = [
      {
        name: 'game',
        rel_path: 'game',
        is_dir: true,
        children: [
          { name: 'project.godot', rel_path: 'game/project.godot', is_dir: false, children: [] },
        ],
      },
    ];
    const nestedDetected = detectProjectStackFromTree(nestedGodotTree, {
      'game/project.godot': 'config_version=5\n',
    });
    expect(nestedDetected?.engine).toBe('godot');
    expect(nestedDetected?.game_dir).toBe('game');
    expect(nestedDetected?.run_command).toBe('godot4 --path game');
  });

  it('detects Bevy, LOVE 2D, Raylib, and Web stacks from existing project files', () => {
    const bevyTree: FileTreeNode[] = [
      { name: 'Cargo.toml', rel_path: 'Cargo.toml', is_dir: false, children: [] },
    ];
    const bevy = detectProjectStackFromTree(bevyTree, {
      'Cargo.toml': '[package]\nname = "space"\n[dependencies]\nbevy = "0.15"\n',
    });
    expect(bevy?.engine).toBe('bevy');
    expect(bevy?.run_command).toBe('cargo run');

    const loveTree: FileTreeNode[] = [
      { name: 'main.lua', rel_path: 'main.lua', is_dir: false, children: [] },
      { name: 'conf.lua', rel_path: 'conf.lua', is_dir: false, children: [] },
    ];
    const love = detectProjectStackFromTree(loveTree);
    expect(love?.engine).toBe('love');
    expect(love?.run_command).toBe('love .');

    const raylibTree: FileTreeNode[] = [
      { name: 'Makefile', rel_path: 'Makefile', is_dir: false, children: [] },
    ];
    const raylib = detectProjectStackFromTree(raylibTree, {
      Makefile: 'all:\n\tgcc main.c -lraylib -lm\n',
    });
    expect(raylib?.engine).toBe('raylib');
    expect(raylib?.run_command).toBe('make run');

    const webTree: FileTreeNode[] = [
      { name: 'package.json', rel_path: 'package.json', is_dir: false, children: [] },
      { name: 'pnpm-lock.yaml', rel_path: 'pnpm-lock.yaml', is_dir: false, children: [] },
    ];
    const web = detectProjectStackFromTree(webTree);
    expect(web?.engine).toBe('web');
    expect(web?.run_command).toBe('pnpm dev');
  });
});

describe('PlaytestPreviewPanel with existing Godot project', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      workspace: null,
      fileTree: [],
      previewStatus: null,
      lastNativeRun: null,
      nativeRunning: false,
      consoleLogs: [],
    });
  });

  it('auto-detects existing Godot project on redetect and renders Godot Runner instead of Forja Cinza canvas', async () => {
    const godotTree: FileTreeNode[] = [
      { name: 'project.godot', rel_path: 'project.godot', is_dir: false, children: [] },
      { name: 'main.tscn', rel_path: 'main.tscn', is_dir: false, children: [] },
    ];

    useWorkspaceStore.setState({
      workspace: {
        root_path: '/home/dev/meu-jogo-godot',
        name: 'meu-jogo-godot',
        is_uninitialized: false,
        project_config: null,
        orphan_worktrees: [],
        offline_completed_runs: [],
      },
      fileTree: godotTree,
    });

    const detectSpy = vi.spyOn(ipc, 'detectProjectStack').mockResolvedValue(null);
    const readSpy = vi.spyOn(ipc, 'readMarkdownFile').mockResolvedValue({
      rel_path: 'project.godot',
      content: 'config_version=5\n[application]\nconfig/name="MeuJogo"\n',
      sha256: 'abc',
    });

    const detected = await useWorkspaceStore.getState().redetectProjectStack(false);
    expect(detected?.engine).toBe('godot');
    expect(useWorkspaceStore.getState().workspace?.project_config?.engine).toBe('godot');

    const { container } = render(<PlaytestPreviewPanel {...mockPanelProps} />);

    // Should be in Godot Native Runner mode, NOT the Forja Cinza canvas
    expect(container.querySelector('canvas.playtest-canvas')).toBeNull();
    expect(screen.getByTestId('detected-stack-badge').textContent).toContain(
      'project.godot (Godot 4)'
    );
    expect(screen.getByTestId('launch-engine-preview-btn')).toBeTruthy();
    expect(screen.getByDisplayValue('godot4 --path .')).toBeTruthy();

    const startPreviewSpy = vi.spyOn(ipc, 'previewStart').mockResolvedValue({
      running: true,
      mode: 'main',
      engine: 'godot',
      pid: 4242,
      compositor_available: true,
      can_capture: true,
      logs: [],
    });

    fireEvent.click(screen.getByTestId('launch-engine-preview-btn'));
    await waitFor(() => {
      expect(startPreviewSpy).toHaveBeenCalledWith('main', undefined);
    });

    detectSpy.mockRestore();
    readSpy.mockRestore();
    startPreviewSpy.mockRestore();
  });
});
