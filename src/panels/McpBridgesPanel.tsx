import React, { useEffect, useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import {
  MCP_PRESET_TEMPLATES,
  serializeMcpConfigJson,
  type McpPresetId,
  type McpServerState,
  type McpToolInvocationResult,
  type McpTransport,
} from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import type { TranslationKey } from '../i18n';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  CopyIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  RefreshIcon,
  SendIcon,
  TrashIcon,
  WrenchIcon,
} from '../components/Icons';
import { ThemedSelect } from '../components/ThemedSelect';

function envToLines(env?: Record<string, string>): string {
  if (!env) return '';
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function linesToEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

const PRESET_NOTE_KEYS: Record<string, TranslationKey> = {
  'blender-mcp': 'mcp.presetNote.blender-mcp',
  'godot-bridge': 'mcp.presetNote.godot-bridge',
  custom: 'mcp.presetNote.custom',
};

const PRESET_TOOL_DESC_KEYS: Record<string, TranslationKey> = {
  'blender.get_scene_info': 'mcp.toolDesc.blender.get_scene_info',
  'blender.create_object': 'mcp.toolDesc.blender.create_object',
  'blender.set_material': 'mcp.toolDesc.blender.set_material',
  'blender.export_glb': 'mcp.toolDesc.blender.export_glb',
  'blender.execute_blender_code': 'mcp.toolDesc.blender.execute_blender_code',
  'godot-bridge.get_scene_tree': 'mcp.toolDesc.godot-bridge.get_scene_tree',
  'godot-bridge.inspect_node': 'mcp.toolDesc.godot-bridge.inspect_node',
  'godot-bridge.list_gdscript_errors': 'mcp.toolDesc.godot-bridge.list_gdscript_errors',
  'godot-bridge.run_current_scene': 'mcp.toolDesc.godot-bridge.run_current_scene',
  'godot-bridge.capture_viewport': 'mcp.toolDesc.godot-bridge.capture_viewport',
  'custom-mcp.ping': 'mcp.toolDesc.custom.ping',
};

function statusLabel(
  status: McpServerState['status'],
  t: ReturnType<typeof useI18n>['t']
): string {
  switch (status) {
    case 'connected':
      return t('mcp.statusConnected');
    case 'connecting':
      return t('mcp.statusConnecting');
    case 'error':
      return t('mcp.statusError');
    default:
      return t('mcp.statusDisconnected');
  }
}

export const McpBridgesPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const refreshMcpServers = useWorkspaceStore((s) => s.refreshMcpServers);
  const upsertMcpServer = useWorkspaceStore((s) => s.upsertMcpServer);
  const removeMcpServer = useWorkspaceStore((s) => s.removeMcpServer);
  const toggleMcpServer = useWorkspaceStore((s) => s.toggleMcpServer);
  const importMcpJson = useWorkspaceStore((s) => s.importMcpJson);
  const testMcpServer = useWorkspaceStore((s) => s.testMcpServer);
  const invokeMcpTool = useWorkspaceStore((s) => s.invokeMcpTool);
  const openChatWithDraft = useWorkspaceStore((s) => s.openChatWithDraft);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);

  const [selectedId, setSelectedId] = useState<string | null>(mcpServers[0]?.id ?? null);
  const [showJsonDrawer, setShowJsonDrawer] = useState(false);
  const [jsonDraft, setJsonDraft] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [jsonSuccess, setJsonSuccess] = useState<string | null>(null);
  const [lastToolOutput, setLastToolOutput] = useState<McpToolInvocationResult | null>(null);
  const [invokingTool, setInvokingTool] = useState<string | null>(null);
  const [toolArgsByKey, setToolArgsByKey] = useState<Record<string, string>>({});
  const [expandedToolKey, setExpandedToolKey] = useState<string | null>(null);

  // Selected server editable draft fields
  const selectedServer = useMemo(
    () => mcpServers.find((s) => s.id === selectedId) ?? mcpServers[0] ?? null,
    [mcpServers, selectedId]
  );

  const [nameDraft, setNameDraft] = useState('');
  const [transportDraft, setTransportDraft] = useState<McpTransport>('stdio');
  const [commandDraft, setCommandDraft] = useState('');
  const [argsDraft, setArgsDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [envDraft, setEnvDraft] = useState('');

  useEffect(() => {
    if (mcpServers.length === 0) {
      void refreshMcpServers();
    }
  }, [mcpServers.length, refreshMcpServers]);

  useEffect(() => {
    if (!selectedServer) return;
    setSelectedId(selectedServer.id);
    setNameDraft(selectedServer.name);
    setTransportDraft(selectedServer.transport);
    setCommandDraft(selectedServer.command ?? '');
    setArgsDraft((selectedServer.args ?? []).join(' '));
    setUrlDraft(selectedServer.url ?? '');
    setEnvDraft(envToLines(selectedServer.env));
  }, [selectedServer?.id, selectedServer?.name, selectedServer?.command, selectedServer?.url]);

  const handleAddPreset = async (presetId: McpPresetId) => {
    const template = structuredClone(MCP_PRESET_TEMPLATES[presetId]);
    let targetId = template.id;
    if (presetId === 'custom' && mcpServers.some((s) => s.id === targetId)) {
      targetId = `custom-mcp-${Date.now().toString(36).slice(-4)}`;
    }
    await upsertMcpServer({
      id: targetId,
      name: template.name,
      preset: presetId,
      transport: template.transport,
      command: template.command,
      args: template.args,
      url: template.url,
      env: template.env,
      enabled: true,
      notes: template.notes,
    });
    setSelectedId(targetId);
  };

  const handleSaveSelected = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServer) return;
    const parsedArgs = argsDraft
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    await upsertMcpServer({
      id: selectedServer.id,
      name: nameDraft.trim() || selectedServer.id,
      preset: selectedServer.preset,
      transport: transportDraft,
      command: transportDraft === 'stdio' ? commandDraft.trim() : undefined,
      args: transportDraft === 'stdio' ? parsedArgs : undefined,
      url: transportDraft !== 'stdio' ? urlDraft.trim() : undefined,
      env: linesToEnv(envDraft),
      enabled: selectedServer.enabled,
      notes: selectedServer.notes,
    });
  };

  const handleImportJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setJsonError(null);
    setJsonSuccess(null);
    try {
      const count = await importMcpJson(jsonDraft);
      setJsonSuccess(t('mcp.importedMsg', { count }));
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : String(err));
    }
  };

  const getToolArgsDraft = (
    serverId: string,
    toolName: string,
    inputSchema?: string | Record<string, unknown>
  ): string => {
    const key = `${serverId}.${toolName}`;
    if (toolArgsByKey[key] !== undefined) return toolArgsByKey[key];
    if (inputSchema) {
      try {
        const parsed = (
          typeof inputSchema === 'string' ? JSON.parse(inputSchema) : inputSchema
        ) as {
          properties?: Record<string, { type?: string; default?: unknown }>;
        };
        if (parsed.properties && typeof parsed.properties === 'object') {
          const sample: Record<string, unknown> = {};
          for (const [prop, spec] of Object.entries(parsed.properties)) {
            if (spec?.default !== undefined) {
              sample[prop] = spec.default;
            } else if (spec?.type === 'number' || spec?.type === 'integer') {
              sample[prop] = 0;
            } else if (spec?.type === 'boolean') {
              sample[prop] = false;
            } else if (spec?.type === 'array') {
              sample[prop] = [];
            } else if (spec?.type === 'object') {
              sample[prop] = {};
            } else {
              sample[prop] = '';
            }
          }
          if (Object.keys(sample).length > 0) {
            return JSON.stringify(sample, null, 2);
          }
        }
      } catch {
        // Fallback to empty object
      }
    }
    return '{}';
  };

  const parseValidArgsJson = (raw: string): { ok: true; compact: string } | { ok: false } => {
    try {
      const parsed = JSON.parse(raw.trim() || '{}');
      return { ok: true, compact: JSON.stringify(parsed) };
    } catch {
      return { ok: false };
    }
  };

  const handleRunTool = async (serverId: string, toolName: string, rawArgs: string) => {
    const validated = parseValidArgsJson(rawArgs);
    if (!validated.ok) return;
    setInvokingTool(`${serverId}.${toolName}`);
    try {
      const res = await invokeMcpTool(serverId, toolName, validated.compact);
      setLastToolOutput(res);
      pushToast({
        kind: res.ok ? 'success' : 'error',
        title: `${serverId}.${toolName}: ${res.ok ? t('mcp.ok') : t('mcp.err')}`,
      });
    } finally {
      setInvokingTool(null);
    }
  };

  const handleSendToolToChat = (serverId: string, toolName: string, rawArgs: string) => {
    const validated = parseValidArgsJson(rawArgs);
    const argsSuffix = validated.ok && validated.compact !== '{}' ? ` ${validated.compact}` : '';
    openChatWithDraft({
      draft: `/mcp ${serverId}.${toolName}${argsSuffix}`,
      mode: 'replace',
      focus: true,
    });
    pushToast({ kind: 'info', title: t('mcp.sentToChatToast') });
  };

  const activeCount = mcpServers.filter((s) => s.enabled).length;
  const connectedCount = mcpServers.filter((s) => s.status === 'connected').length;
  const totalTools = mcpServers.reduce((acc, s) => acc + s.tools.length, 0);

  return (
    <div className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <PlugIcon size={14} />
          <span className="file-path-label">{t('mcp.tabTitle')}</span>
          <span className="muted-text tabular-num" style={{ fontSize: 11.5 }}>
            {t('mcp.summary', {
              active: activeCount,
              connected: connectedCount,
              tools: totalTools,
            })}
          </span>
        </div>
        <div className="panel-toolbar-right">
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => void handleAddPreset('blender-mcp')}
          >
            <PlusIcon size={12} />
            <span>Blender MCP</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => void handleAddPreset('godot-bridge')}
          >
            <PlusIcon size={12} />
            <span>Godot Bridge</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => void handleAddPreset('custom')}
          >
            <PlusIcon size={12} />
            <span>{t('mcp.customBtn')}</span>
          </button>
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => {
              setShowJsonDrawer((prev) => {
                const next = !prev;
                if (next) {
                  setJsonDraft(serializeMcpConfigJson(mcpServers));
                  setJsonError(null);
                  setJsonSuccess(null);
                }
                return next;
              });
            }}
          >
            {showJsonDrawer ? t('mcp.closeJson') : '.hub/mcp.json'}
          </button>
        </div>
      </div>

      {showJsonDrawer && (
        <form className="mcp-json-drawer" onSubmit={(e) => void handleImportJson(e)}>
          <div className="mcp-json-head">
            <span style={{ fontSize: 12, fontWeight: 600 }}>
              {t('mcp.jsonSchemaTitle')}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn-ghost-sm inline-icon-btn"
                onClick={() => {
                  const text = serializeMcpConfigJson(mcpServers);
                  if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text);
                  appendConsoleLog('info', 'mcp', t('mcp.jsonCopiedLog'));
                }}
              >
                <CopyIcon size={12} />
                <span>{t('mcp.copy')}</span>
              </button>
              <button type="submit" className="btn-primary-sm">
                {t('mcp.importApply')}
              </button>
            </div>
          </div>
          <textarea
            className="mcp-json-textarea"
            rows={7}
            value={jsonDraft}
            onChange={(e) => setJsonDraft(e.target.value)}
            placeholder='{"mcpServers": {"blender": {"command": "uvx", "args": ["mcp-for-blender"]}}}'
          />
          {jsonError && <div className="banner-error">{jsonError}</div>}
          {jsonSuccess && <div className="banner-info">{jsonSuccess}</div>}
        </form>
      )}

      <div className="mcp-layout">
        {/* Left Server List */}
        <div className="mcp-sidebar">
          <div className="mcp-section-label">{t('mcp.configuredServers')}</div>
          {mcpServers.length === 0 ? (
            <div className="empty-tree-msg">{t('mcp.emptyServers')}</div>
          ) : (
            <div className="mcp-server-list">
              {mcpServers.map((srv) => {
                const isSelected = selectedServer?.id === srv.id;
                return (
                  <div
                    key={srv.id}
                    className={`mcp-server-item ${isSelected ? 'selected' : ''} ${!srv.enabled ? 'disabled' : ''}`}
                    onClick={() => setSelectedId(srv.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(srv.id);
                      }
                    }}
                  >
                    <div className="mcp-server-item-top">
                      <span className="mcp-server-name">{srv.name}</span>
                      <button
                        type="button"
                        className={`mcp-enable-btn ${srv.enabled ? 'on' : 'off'}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleMcpServer(srv.id);
                        }}
                        aria-pressed={srv.enabled}
                      >
                        {srv.enabled ? t('mcp.enabled') : t('mcp.disabled')}
                      </button>
                    </div>
                    <div className="mcp-server-item-meta">
                      <span>{srv.transport.toUpperCase()}</span>
                      <span>·</span>
                      <span className={`mcp-status-label status-${srv.status}`}>
                        {statusLabel(srv.status, t)}
                      </span>
                      <span>·</span>
                      <span className="tabular-num">
                        {t('mcp.toolsCount', { count: srv.tools.length })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Inspector & Tools Catalog */}
        <div className="mcp-detail">
          {!selectedServer ? (
            <div className="empty-tree-msg">{t('mcp.selectToConfigure')}</div>
          ) : (
            <>
              <div className="mcp-detail-head">
                <div>
                  <div className="mcp-detail-title">{selectedServer.name}</div>
                  <div className="muted-text" style={{ fontSize: 12 }}>
                    ID: <code>{selectedServer.id}</code> ·{' '}
                    {selectedServer.preset && PRESET_NOTE_KEYS[selectedServer.preset]
                      ? t(PRESET_NOTE_KEYS[selectedServer.preset])
                      : (selectedServer.notes ?? t('mcp.serverFallbackNote'))}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn-primary-sm inline-icon-btn"
                    onClick={() => void testMcpServer(selectedServer.id)}
                    disabled={selectedServer.status === 'connecting'}
                  >
                    <RefreshIcon size={12} />
                    <span>
                      {selectedServer.status === 'connecting'
                        ? t('mcp.testing')
                        : t('mcp.connectDiscover')}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn-ghost-sm inline-icon-btn"
                    onClick={() => void removeMcpServer(selectedServer.id)}
                    title={t('mcp.removeTooltip')}
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              </div>

              {selectedServer.last_error && (
                <div className="banner-error inline-icon-text">
                  <AlertCircleIcon size={14} />
                  <span>{selectedServer.last_error}</span>
                </div>
              )}

              {selectedServer.addon_hint && (
                <div className="mcp-checklist-card">
                  <div className="mcp-checklist-title">
                    <CheckCircleIcon size={13} />
                    <span>
                      {t('mcp.checklistTitle', {
                        name:
                          selectedServer.preset === 'blender-mcp'
                            ? 'Blender MCP'
                            : selectedServer.preset === 'godot-bridge'
                              ? 'Godot Bridge'
                              : 'MCP',
                      })}
                    </span>
                  </div>
                  {selectedServer.preset === 'blender-mcp' ? (
                    <ol className="mcp-checklist-steps">
                      <li>{t('mcp.blenderStep1')}</li>
                      <li>{t('mcp.blenderStep2')}</li>
                      <li>{t('mcp.blenderStep3')}</li>
                    </ol>
                  ) : selectedServer.preset === 'godot-bridge' ? (
                    <ol className="mcp-checklist-steps">
                      <li>{t('mcp.godotStep1')}</li>
                      <li>{t('mcp.godotStep2')}</li>
                      <li>{t('mcp.godotStep3')}</li>
                    </ol>
                  ) : (
                    <div className="muted-text" style={{ fontSize: 12 }}>
                      {selectedServer.addon_hint}
                    </div>
                  )}
                </div>
              )}

              <form className="mcp-config-form" onSubmit={(e) => void handleSaveSelected(e)}>
                <div className="mcp-form-grid">
                  <label className="native-runner-field">
                    <span className="native-runner-label">{t('mcp.nameLabel')}</span>
                    <input
                      type="text"
                      className="studio-input"
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                    />
                  </label>
                  <div className="native-runner-field">
                    <span className="native-runner-label">{t('mcp.transportLabel')}</span>
                    <ThemedSelect
                      ariaLabel={t('mcp.transportLabel')}
                      testId="mcp-transport-select"
                      value={transportDraft}
                      options={[
                        { value: 'stdio', label: t('mcp.transportStdio') },
                        { value: 'sse', label: t('mcp.transportSse') },
                        { value: 'http', label: t('mcp.transportHttp') },
                      ]}
                      onChange={(val) => setTransportDraft(val as McpTransport)}
                    />
                  </div>
                </div>

                {transportDraft === 'stdio' ? (
                  <div className="mcp-form-grid">
                    <label className="native-runner-field">
                      <span className="native-runner-label">{t('mcp.commandLabel')}</span>
                      <input
                        type="text"
                        className="studio-input studio-input-mono"
                        value={commandDraft}
                        onChange={(e) => setCommandDraft(e.target.value)}
                        placeholder={t('mcp.commandPlaceholder')}
                      />
                    </label>
                    <label className="native-runner-field">
                      <span className="native-runner-label">{t('mcp.argsLabel')}</span>
                      <input
                        type="text"
                        className="studio-input studio-input-mono"
                        value={argsDraft}
                        onChange={(e) => setArgsDraft(e.target.value)}
                        placeholder="mcp-for-blender"
                      />
                    </label>
                  </div>
                ) : (
                  <label className="native-runner-field">
                    <span className="native-runner-label">{t('mcp.endpointLabel')}</span>
                    <input
                      type="text"
                      className="studio-input studio-input-mono"
                      value={urlDraft}
                      onChange={(e) => setUrlDraft(e.target.value)}
                      placeholder="http://127.0.0.1:9080/mcp"
                    />
                  </label>
                )}

                <label className="native-runner-field">
                  <span className="native-runner-label">{t('mcp.envLabel')}</span>
                  <textarea
                    className="mcp-env-textarea"
                    rows={2}
                    value={envDraft}
                    onChange={(e) => setEnvDraft(e.target.value)}
                    placeholder="BLENDER_HOST=localhost&#10;BLENDER_PORT=9876"
                  />
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="submit" className="btn-ghost-sm">
                    {t('mcp.saveConfig')}
                  </button>
                </div>
              </form>

              <div className="mcp-tools-section">
                <div className="mcp-section-label">
                  <WrenchIcon size={12} />
                  <span>{t('mcp.discoveredTools', { count: selectedServer.tools.length })}</span>
                </div>
                <div className="mcp-tools-list">
                  {selectedServer.tools.map((tool) => {
                    const toolKey = `${selectedServer.id}.${tool.name}`;
                    const busy = invokingTool === toolKey;
                    const argsValue = getToolArgsDraft(
                      selectedServer.id,
                      tool.name,
                      tool.input_schema
                    );
                    const argsCheck = parseValidArgsJson(argsValue);
                    const isArgsExpanded = expandedToolKey === toolKey;
                    return (
                      <div key={tool.name} className="mcp-tool-card">
                        <div className="mcp-tool-row">
                          <div className="mcp-tool-info">
                            <div className="mcp-tool-name">{toolKey}</div>
                            <div className="mcp-tool-desc">
                              {(() => {
                                const descKey = PRESET_TOOL_DESC_KEYS[toolKey];
                                return descKey ? t(descKey) : tool.description;
                              })()}
                            </div>
                          </div>
                          <div className="mcp-tool-actions">
                            <button
                              type="button"
                              className={`btn-ghost-sm ${isArgsExpanded ? 'active' : ''}`}
                              data-testid={`mcp-tool-args-toggle-${tool.name}`}
                              onClick={() =>
                                setExpandedToolKey((prev) => (prev === toolKey ? null : toolKey))
                              }
                            >
                              {'{ }'}
                            </button>
                            <button
                              type="button"
                              className="btn-ghost-sm inline-icon-btn"
                              disabled={busy || !selectedServer.enabled || !argsCheck.ok}
                              onClick={() =>
                                void handleRunTool(selectedServer.id, tool.name, argsValue)
                              }
                              title={t('mcp.testToolTooltip')}
                            >
                              <PlayIcon size={11} />
                              <span>{busy ? '...' : t('mcp.testTool')}</span>
                            </button>
                            <button
                              type="button"
                              className="btn-ghost-sm inline-icon-btn"
                              disabled={!selectedServer.enabled || !argsCheck.ok}
                              onClick={() =>
                                handleSendToolToChat(selectedServer.id, tool.name, argsValue)
                              }
                              title={t('mcp.sendChatTooltip')}
                            >
                              <SendIcon size={11} />
                              <span>{t('chat.title')}</span>
                            </button>
                          </div>
                        </div>
                        {isArgsExpanded && (
                          <div className="mcp-tool-args-editor">
                            <label className="mcp-tool-args-label">
                              <span>{t('mcp.argsLabel')}</span>
                              <textarea
                                className="mcp-tool-args-input"
                                data-testid={`mcp-tool-args-input-${tool.name}`}
                                rows={3}
                                value={argsValue}
                                onChange={(e) =>
                                  setToolArgsByKey((prev) => ({
                                    ...prev,
                                    [toolKey]: e.target.value,
                                  }))
                                }
                              />
                            </label>
                            {!argsCheck.ok && (
                              <div className="mcp-tool-args-error">
                                {t('mcp.argsInvalidJson')}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {lastToolOutput && (
                <div className="mcp-output-card">
                  <div className="mcp-output-head">
                    <span>
                      {t('mcp.lastResponse')}{' '}
                      <code>
                        {lastToolOutput.server_id}.{lastToolOutput.tool_name}
                      </code>
                    </span>
                    <span className="tabular-num muted-text">
                      {lastToolOutput.ok ? t('mcp.ok') : t('mcp.err')} · {lastToolOutput.duration_ms}ms
                    </span>
                  </div>
                  <pre className="mcp-output-pre">
                    {lastToolOutput.ok ? lastToolOutput.output : lastToolOutput.error}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
