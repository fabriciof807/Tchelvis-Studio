import { beforeEach, describe, expect, it } from 'vitest';
import { getFileKind, getLanguageLabel } from '../panels/mediaUtils';
import {
  formatRelativeLineNumber,
  parseAndEvaluateExCommand,
} from '../panels/vimEngine';
import {
  ENGINE_PROFILES,
  MCP_PRESET_TEMPLATES,
  getEngineProfile,
  parseMcpConfigJson,
  serializeMcpConfigJson,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';

describe('Multi-framework, Neovim Editor & MCP Bridges', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      workspace: null,
      fileTree: [],
      chatMessages: [],
      isSendingChat: false,
      chatThinkingStage: null,
      chatThinkingStartedAt: null,
      consoleLogs: [],
      mcpServers: [],
      nativeRunning: false,
      lastNativeRun: null,
      editorVimMode: true,
      editorRelativeLineNumbers: true,
    });
  });

  it('recognizes multi-framework code files and extensionless build files', () => {
    expect(getFileKind('main.lua')).toBe('code');
    expect(getLanguageLabel('main.lua')).toBe('Lua');

    expect(getFileKind('src/main.rs')).toBe('code');
    expect(getLanguageLabel('src/main.rs')).toBe('Rust');

    expect(getFileKind('src/main.c')).toBe('code');
    expect(getLanguageLabel('src/main.c')).toBe('C');

    expect(getFileKind('Makefile')).toBe('code');
    expect(getLanguageLabel('Makefile')).toBe('Makefile');

    expect(getFileKind('scripts/tool.py')).toBe('code');
    expect(getLanguageLabel('scripts/tool.py')).toBe('Python');
  });

  it('evaluates Neovim Ex commands and formats relative line numbers', () => {
    expect(parseAndEvaluateExCommand('w').shouldSave).toBe(true);
    expect(parseAndEvaluateExCommand('wq').shouldSave).toBe(true);
    expect(parseAndEvaluateExCommand('set rnu').setRelativeNumbers).toBe(true);
    expect(parseAndEvaluateExCommand('set nornu').setRelativeNumbers).toBe(false);
    expect(parseAndEvaluateExCommand('42').jumpToLine).toBe(42);
    expect(parseAndEvaluateExCommand('unknowncmd').message).toContain('E492');

    expect(formatRelativeLineNumber(10, 10, true)).toBe('10');
    expect(formatRelativeLineNumber(7, 10, true)).toBe('3');
    expect(formatRelativeLineNumber(15, 10, true)).toBe('5');
    expect(formatRelativeLineNumber(7, 10, false)).toBe('7');
  });

  it('creates native framework projects (LÖVE, Raylib, Bevy, Custom) with starter templates and runs commands', async () => {
    expect(ENGINE_PROFILES.map((e) => e.id)).toEqual([
      'web',
      'godot',
      'love',
      'raylib',
      'bevy',
      'custom',
    ]);
    expect(getEngineProfile('love').defaultRunCommand).toBe('love .');
    expect(getEngineProfile('bevy').defaultRunCommand).toBe('cargo run');

    await useWorkspaceStore.getState().createProject('NeonLua', 'love');
    const stateAfterCreate = useWorkspaceStore.getState();
    expect(stateAfterCreate.workspace?.project_config?.engine).toBe('love');
    expect(stateAfterCreate.workspace?.project_config?.run_command).toBe('love .');

    const runResult = await useWorkspaceStore.getState().runProjectCommand();
    expect(runResult?.ok).toBe(true);
    expect(runResult?.command).toBe('love .');

    const buildLogs = useWorkspaceStore
      .getState()
      .consoleLogs.filter((entry) => entry.source === 'build');
    expect(buildLogs.length).toBeGreaterThan(0);
  });

  it('parses and serializes .hub/mcp.json for Blender MCP and Godot Bridge', () => {
    const blender = MCP_PRESET_TEMPLATES['blender-mcp'];
    const godot = MCP_PRESET_TEMPLATES['godot-bridge'];

    const json = serializeMcpConfigJson([blender, godot]);
    const parsed = parseMcpConfigJson(json);

    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBe('blender');
    expect(parsed[0].command).toBe('uvx');
    expect(parsed[0].args).toContain('mcp-for-blender');

    expect(parsed[1].id).toBe('godot-bridge');
    expect(parsed[1].preset).toBe('godot-bridge');
  });

  it('tests and invokes MCP tools and supports /mcp slash command in Chat without leaving thinking stuck', async () => {
    await useWorkspaceStore.getState().createProject('StudioBridgeTest', 'godot');

    const servers = useWorkspaceStore.getState().mcpServers;
    expect(servers.some((s) => s.id === 'blender')).toBe(true);
    expect(servers.some((s) => s.id === 'godot-bridge')).toBe(true);

    const tested = await useWorkspaceStore.getState().testMcpServer('blender');
    expect(tested?.status).toBe('connected');
    expect((tested?.tools.length ?? 0) > 0).toBe(true);

    const invocation = await useWorkspaceStore
      .getState()
      .invokeMcpTool('godot-bridge', 'get_scene_tree', '{}');
    expect(invocation?.ok).toBe(true);
    expect(invocation?.output).toContain('ArenaRoot');

    await useWorkspaceStore.getState().sendChatMessage('/mcp blender.get_scene_info');
    const finalState = useWorkspaceStore.getState();
    expect(finalState.isSendingChat).toBe(false);
    expect(finalState.chatThinkingStage).toBeNull();
    expect(finalState.chatThinkingStartedAt).toBeNull();

    const lastMsg = finalState.chatMessages[finalState.chatMessages.length - 1];
    expect(lastMsg?.role).toBe('assistant');
    expect(lastMsg?.tool_calls?.[0]?.name).toBe('mcp:blender.get_scene_info');
    expect(lastMsg?.tool_calls?.[0]?.status).toBe('completed');
  });
});
