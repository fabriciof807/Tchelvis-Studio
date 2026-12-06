import {
  ipc,
  MCP_PRESET_TEMPLATES,
  parseMcpConfigJson,
  type AssetTagMetadata,
  type ConsoleLogEntry,
  type McpServerConfig,
  type McpServerState,
  type McpToolInvocationResult,
} from '../../types/ipc';
import type { AssetsMcpConsoleSlice, WorkspaceSliceCreator } from './types';

export const createAssetsMcpConsoleSlice: WorkspaceSliceCreator<AssetsMcpConsoleSlice> = (
  set,
  get
) => ({
  assetTags: {},
  lenses: [],
  mcpServers: [],
  consoleLogs: [],
  dataVersion: 0,

  loadAssetTags: async () => {
    const assetTags = await ipc.listAssetTags().catch(() => ({}));
    set({ assetTags });
  },

  updateAssetTags: async (relPath: string, tags: string[], notes?: string) => {
    const cleaned = Array.from(
      new Set(
        tags
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    const current = get().assetTags;
    const prev = current[relPath] ?? { tags: [] };
    const nextMap: Record<string, AssetTagMetadata> = {
      ...current,
      [relPath]: {
        ...prev,
        tags: cleaned,
        notes: notes !== undefined ? notes : prev.notes,
      },
    };
    set({ assetTags: nextMap });
    await ipc.saveAssetTags(nextMap).catch(() => {});
  },

  refreshLenses: async () => {
    const lenses = await ipc.listLenses();
    set({ lenses });
  },

  refreshMcpServers: async () => {
    const mcpServers = await ipc.listMcpServers().catch(() => []);
    set({ mcpServers });
  },

  upsertMcpServer: async (config: McpServerConfig) => {
    const current = get().mcpServers;
    const idx = current.findIndex((s) => s.id === config.id);
    const presetDefaults = config.preset ? MCP_PRESET_TEMPLATES[config.preset] : null;
    const nextItem: McpServerState = {
      ...(idx >= 0 ? current[idx] : {}),
      ...config,
      status: idx >= 0 ? current[idx].status : 'disconnected',
      tools:
        idx >= 0 && current[idx].tools.length > 0
          ? current[idx].tools
          : structuredClone(presetDefaults?.tools ?? []),
      addon_hint: config.preset
        ? presetDefaults?.addon_hint ?? null
        : current[idx]?.addon_hint ?? null,
    };
    const nextList =
      idx >= 0 ? current.map((s, i) => (i === idx ? nextItem : s)) : [...current, nextItem];
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
    get().appendConsoleLog('info', 'mcp', `Servidor MCP salvo: ${nextItem.name} (${nextItem.id})`);
  },

  removeMcpServer: async (id: string) => {
    const nextList = get().mcpServers.filter((s) => s.id !== id);
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
    get().appendConsoleLog('warn', 'mcp', `Servidor MCP removido: ${id}`);
  },

  toggleMcpServer: async (id: string) => {
    const nextList = get().mcpServers.map((s) =>
      s.id === id
        ? {
            ...s,
            enabled: !s.enabled,
            status: !s.enabled ? s.status : ('disconnected' as const),
          }
        : s
    );
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList);
  },

  importMcpJson: async (rawJson: string) => {
    const imported = parseMcpConfigJson(rawJson);
    const map = new Map<string, McpServerState>();
    for (const existing of get().mcpServers) {
      map.set(existing.id, existing);
    }
    for (const srv of imported) {
      map.set(srv.id, srv);
    }
    const merged = Array.from(map.values());
    set({ mcpServers: merged });
    await ipc.saveMcpServers(merged);
    get().appendConsoleLog(
      'success',
      'mcp',
      `${imported.length} servidor(es) MCP importado(s) para .hub/mcp.json`
    );
    return imported.length;
  },

  testMcpServer: async (id: string) => {
    const target = get().mcpServers.find((s) => s.id === id);
    if (!target) return null;
    set((state) => ({
      mcpServers: state.mcpServers.map((s) =>
        s.id === id ? { ...s, status: 'connecting', last_error: null } : s
      ),
    }));
    const updated = await ipc.testMcpServer(target);
    const nextList = get().mcpServers.map((s) => (s.id === id ? updated : s));
    set({ mcpServers: nextList });
    await ipc.saveMcpServers(nextList).catch(() => {});
    get().appendConsoleLog(
      updated.status === 'connected' ? 'success' : 'error',
      'mcp',
      updated.status === 'connected'
        ? `MCP "${updated.name}" conectado · ${updated.tools.length} ferramenta(s) descoberta(s)`
        : `Falha ao conectar MCP "${updated.name}"`,
      updated.last_error ?? undefined
    );
    return updated;
  },

  invokeMcpTool: async (serverId: string, toolName: string, argsJson = '{}') => {
    const server = get().mcpServers.find((s) => s.id === serverId);
    if (!server) {
      const errRes: McpToolInvocationResult = {
        ok: false,
        server_id: serverId,
        tool_name: toolName,
        duration_ms: 0,
        output: '',
        error: `Servidor MCP '${serverId}' não encontrado.`,
      };
      get().appendConsoleLog('error', 'mcp', errRes.error!);
      return errRes;
    }
    if (!server.enabled) {
      const errRes: McpToolInvocationResult = {
        ok: false,
        server_id: serverId,
        tool_name: toolName,
        duration_ms: 0,
        output: '',
        error: `Servidor MCP '${server.name}' está desabilitado.`,
      };
      get().appendConsoleLog('warn', 'mcp', errRes.error!);
      return errRes;
    }
    const res = await ipc.invokeMcpTool(server, toolName, argsJson);
    get().appendConsoleLog(
      res.ok ? 'success' : 'error',
      'mcp',
      `mcp:${server.id}.${toolName} (${res.duration_ms}ms)`,
      res.error ?? undefined
    );
    return res;
  },

  appendConsoleLog: (level, source, message, detail) =>
    set((state) => {
      const entry: ConsoleLogEntry = {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        level,
        source,
        message,
        detail,
      };
      const nextLogs = [...state.consoleLogs, entry];
      return { consoleLogs: nextLogs.length > 200 ? nextLogs.slice(-200) : nextLogs };
    }),

  clearConsoleLogs: () => set({ consoleLogs: [] }),

  bumpDataVersion: () => set((state) => ({ dataVersion: state.dataVersion + 1 })),
});
