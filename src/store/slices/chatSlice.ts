import { translate } from "../../i18n";
import {
  buildStudioManualSystemPrompt,
  renderChatHelpMarkdown,
  type StudioManualContext,
} from "../../chat/studioManual";
import {
  buildBalanceUpsertPlanFromChat,
  ensureDescriptionEndsWithLinkedRefs,
  extractKanbanCardFromTicket,
  hasExplicitBalanceJsonIntent,
  hasExplicitKanbanCardIntent,
  mergeGameDataPayload,
  referencesConversationHistory,
  slugifyJsonFilePath,
  type JsonValue,
} from "../../utils/gameDataHelpers";
import { saveLayoutPrefs } from "../../lib/uiPersistence";
import { isTicketFilePath } from "../../utils/workspaceMentions";
import {
  DEFAULT_LOCAL_LLM_URLS,
  ipc,
  type AmbientEnvelope,
  type FileTreeNode,
  type LocalLlmChatConfig,
  type LocalLlmProviderId,
  type PiEventPayload,
  type PiToolCall,
} from "../../types/ipc";
import {
  parseFlowSlashCommand,
  parseGitSlashCommand,
  parseHubActionBlocks,
  parseKanbanSlashCommand,
  parseLoopSlashCommand,
  parseMcpSlashCommand,
} from "./slashParsers";
import {
  clearPendingPiEvents,
  flushPendingPiEvents as flushPendingPiEventsBatch,
  isPiBatchScheduled,
  queuePiDelta,
  queuePiSubagentStatus,
  queuePiToolCall,
  queuePiToolResult,
  schedulePiEventFlush as schedulePiEventFlushBatch,
} from "./piEventBatcher";
import {
  computeZenMode,
  type ChatMessage,
  type ChatSlice,
  type PanelOpenRequest,
  type WorkspaceSliceCreator,
} from "./types";

const CHAT_BACKEND_MODE_KEY = "hub-chat-backend-mode";
const LOCAL_LLM_CONFIG_KEY = "hub-local-llm-config";
let activeChatSendSeq = 0;

function getInitialChatBackendMode(): "cloud" | "local" {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(CHAT_BACKEND_MODE_KEY);
      if (saved === "local" || saved === "cloud") return saved;
    } catch {
      // ignore storage errors
    }
  }
  return "cloud";
}

function getInitialLocalLlmConfig(): LocalLlmChatConfig {
  const fallback: LocalLlmChatConfig = {
    provider: "ollama",
    baseUrls: { ...DEFAULT_LOCAL_LLM_URLS },
    model: "",
  };
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(LOCAL_LLM_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalLlmChatConfig>;
        const provider: LocalLlmProviderId =
          parsed.provider === "lmstudio" || parsed.provider === "llamacpp"
            ? parsed.provider
            : "ollama";
        return {
          provider,
          baseUrls: {
            ollama: parsed.baseUrls?.ollama || DEFAULT_LOCAL_LLM_URLS.ollama,
            lmstudio: parsed.baseUrls?.lmstudio || DEFAULT_LOCAL_LLM_URLS.lmstudio,
            llamacpp: parsed.baseUrls?.llamacpp || DEFAULT_LOCAL_LLM_URLS.llamacpp,
          },
          model: typeof parsed.model === "string" ? parsed.model : "",
        };
      }
    } catch {
      // ignore storage errors
    }
  }
  return fallback;
}

function persistLocalLlmConfig(cfg: LocalLlmChatConfig): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(LOCAL_LLM_CONFIG_KEY, JSON.stringify(cfg));
    } catch {
      // ignore storage errors
    }
  }
}

export const createChatSlice: WorkspaceSliceCreator<ChatSlice> = (set, get) => {
  const flushPendingPiEvents = () => flushPendingPiEventsBatch(set);
  const schedulePiEventFlush = () => schedulePiEventFlushBatch(set);

  return {
    oneShotAttachments: [],
    totalCapturesBytes: 0,
    capturesQuotaExceeded: false,
    piSetupStatus: null,
    piSetupOpen: false,
    studioManualOpen: false,
    chatBackendMode: getInitialChatBackendMode(),
    localLlmConfig: getInitialLocalLlmConfig(),
    localLlmProviders: [],
    localLlmProbing: false,
    chatMessages: [],
    subagentStatuses: {},
    compactionNotice: null,
    isSendingChat: false,
    isCancellingChat: false,
    chatThinkingStage: null,
    chatThinkingStartedAt: null,
    activeTurnId: null,
    pendingChatDraft: null,

    addOneShotAttachment: (attachment) =>
      set((state) => ({
        oneShotAttachments: [...state.oneShotAttachments, attachment],
      })),

    removeOneShotAttachment: (index) =>
      set((state) => ({
        oneShotAttachments: state.oneShotAttachments.filter((_, idx) => idx !== index),
      })),

    clearOneShotAttachments: () => set({ oneShotAttachments: [] }),

    setCaptureQuotaStatus: (totalBytes, exceeded) =>
      set({ totalCapturesBytes: totalBytes, capturesQuotaExceeded: exceeded }),

    openChatWithDraft: (options) =>
      set((state) => {
        const nextAttachments =
          options?.attachments && options.attachments.length > 0
            ? [...state.oneShotAttachments, ...options.attachments]
            : state.oneShotAttachments;
        if (state.rightCollapsed) {
          saveLayoutPrefs({ rightCollapsed: false });
        }
        return {
          rightCollapsed: false,
          zenMode: computeZenMode(state.leftCollapsed, false, state.bottomCollapsed),
          oneShotAttachments: nextAttachments,
          pendingChatDraft: {
            text: options?.draft,
            mode: options?.mode ?? "append",
            attachments: options?.attachments,
            focus: options?.focus ?? true,
            nonce: Date.now() + Math.random(),
          },
        };
      }),

    clearPendingChatDraft: () => set({ pendingChatDraft: null }),

  sendChatMessage: async (userMessage: string) => {
    const trimmed = userMessage.trim();
    if (!trimmed && get().oneShotAttachments.length === 0) return;

    const sendSeq = ++activeChatSendSeq;

    // Atomically consume one_shot_attachments before async IPC call
    const state = get();
    const attachmentsToSend = [...state.oneShotAttachments];

    // Collect workspace file paths to resolve @file mentions typed or selected
    const allProjectPaths = new Set<string>();
    const collectPaths = (nodes: FileTreeNode[]) => {
      for (const n of nodes) {
        if (n.is_dir) {
          if (n.children) collectPaths(n.children);
        } else {
          allProjectPaths.add(n.rel_path);
        }
      }
    };
    collectPaths(state.fileTree);

    const referencedSet = new Set<string>();
    for (const att of attachmentsToSend) {
      if (att.type === 'project_file' && att.image_path) {
        referencedSet.add(att.image_path);
      }
    }

    const mentionRegex = /(?:^|\s)@([^\s@,;!?()[\]{}"']+)/g;
    let match: RegExpExecArray | null;
    while ((match = mentionRegex.exec(trimmed)) !== null) {
      const candidate = match[1].replace(/[.:]+$/, '');
      if (!candidate) continue;
      if (allProjectPaths.has(candidate)) {
        if (!referencedSet.has(candidate)) {
          referencedSet.add(candidate);
          attachmentsToSend.push({
            type: 'project_file',
            image_path: candidate,
            user_note: candidate.split('/').pop() ?? candidate,
          });
        }
      }
    }

    const referencedFiles = Array.from(referencedSet);

    const latestRun = state.loopRuns[0]
      ? {
          run_id: state.loopRuns[0].run_id,
          status: state.loopRuns[0].status,
          title: state.loopRuns[0].title,
        }
      : null;

    const manualCtx: StudioManualContext = {
      workspaceName: state.workspace?.name ?? null,
      engine: state.workspace?.project_config?.engine ?? 'web',
      currentBranch: state.gitBranches?.current_branch ?? null,
      availableWorkflows: state.loopWorkflows.map((w) => w.name),
      kanbanColumns: state.kanbanBoard?.columns ?? [],
      latestLoop: latestRun,
      openTabs: [...state.openTabs],
    };
    const priorSessionMessages = state.chatMessages.map((m) => ({
      role: m.role,
      text: m.text,
    }));
    const existingJsonPaths = Array.from(allProjectPaths).filter((p) =>
      p.toLowerCase().endsWith('.json')
    );

    const sessionHistoryDigest =
      (referencesConversationHistory(trimmed) || hasExplicitBalanceJsonIntent(trimmed)) &&
      priorSessionMessages.length > 0
        ? [
            '',
            '[Current Chat Session History — for consolidating agreed values if explicitly requested]:',
            ...priorSessionMessages
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .slice(-16)
              .map((m) => `${m.role}: ${m.text.slice(0, 600)}`),
          ].join('\n')
        : '';

    const studioManualPrompt = `${buildStudioManualSystemPrompt(manualCtx)}${sessionHistoryDigest}`;

    const envelope: AmbientEnvelope = {
      user_message: trimmed,
      active_context: {
        focused_panel: state.focusedPanel,
        open_tabs: [...state.openTabs],
        dirty_files: [...state.dirtyFiles],
        referenced_files: referencedFiles,
        latest_loop: latestRun,
        current_branch: state.gitBranches?.current_branch ?? null,
        available_workflows: state.loopWorkflows.map((w) => w.name),
        kanban_columns: state.kanbanBoard?.columns ?? [],
        studio_manual_hint: studioManualPrompt,
      },
      one_shot_attachments: attachmentsToSend,
    };

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
      attachments: attachmentsToSend,
    };

    set((s) => ({
      oneShotAttachments: [],
      isSendingChat: true,
      chatThinkingStage: translate(s.locale, 'chat.thinking'),
      chatThinkingStartedAt: Date.now(),
      chatMessages: [...s.chatMessages, userMsg],
    }));

    if (trimmed === '/help' || trimmed.startsWith('/help ')) {
      const helpMarkdown = renderChatHelpMarkdown(get().locale, manualCtx);
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        chatMessages: [
          ...s.chatMessages,
          {
            id: `help-${Date.now()}`,
            role: 'assistant',
            text: helpMarkdown,
            timestamp: new Date().toISOString(),
            mode: 'manual',
          },
        ],
      }));
      return;
    }

    const mcpCmd = parseMcpSlashCommand(trimmed);
    if (mcpCmd) {
      const turnId = `mcp-turn-${Date.now()}`;
      const toolId = `mcp-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: `mcp:${mcpCmd.serverId}.${mcpCmd.toolName}`,
        arguments_json: mcpCmd.argsJson,
        status: 'running',
      };
      set((s) => ({
        chatThinkingStage: translate(s.locale, 'chat.queryingMcp', {
          server: mcpCmd.serverId,
          tool: mcpCmd.toolName,
        }),
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.runningMcpTool', {
              server: mcpCmd.serverId,
              tool: mcpCmd.toolName,
            }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));
      const res = await get().invokeMcpTool(mcpCmd.serverId, mcpCmd.toolName, mcpCmd.argsJson);
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        chatMessages: s.chatMessages.map((m) =>
          m.id === turnId
            ? {
                ...m,
                text: res.ok
                  ? `${translate(s.locale, 'chat.mcpResult', {
                      server: res.server_id,
                      tool: res.tool_name,
                      ms: res.duration_ms,
                    })}\n\n\`\`\`json\n${res.output}\n\`\`\``
                  : translate(s.locale, 'chat.mcpError', {
                      server: res.server_id,
                      tool: res.tool_name,
                      error: res.error ?? 'unknown error',
                    }),
                tool_calls: [
                  {
                    ...runningTool,
                    status: res.ok ? 'completed' : 'error',
                    result_json: res.ok ? res.output : (res.error ?? 'error'),
                  },
                ],
              }
            : m
        ),
      }));
      return;
    }

    const flowCmd = parseFlowSlashCommand(trimmed);
    if (flowCmd) {
      const turnId = `flow-turn-${Date.now()}`;
      const toolId = `flow-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'generate_flow_reference',
        arguments_json: JSON.stringify(flowCmd, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.flowGenerating', { path: flowCmd.save_path }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const res = await ipc.dispatchFlowGeneration(flowCmd);
        await get().refreshFileTree().catch(() => {});
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: `${translate(s.locale, 'chat.flowSaved', {
                    path: res.saved_path,
                    bytes: res.byte_size,
                    backend: res.backend_used,
                  })}\n\nEmbeds:\n- \`${res.markdown_embed}\`\n- \`${res.obsidian_embed}\``,
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(res, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.flowFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    const activeKanbanColIds = new Set((get().kanbanBoard?.columns ?? []).map((c) => c.id));
    const kanbanCmd = parseKanbanSlashCommand(trimmed, activeKanbanColIds);
    if (kanbanCmd) {
      const turnId = `kanban-turn-${Date.now()}`;
      const toolId = `kanban-tool-${Date.now()}`;
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'create_kanban_card',
        arguments_json: JSON.stringify(kanbanCmd, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.kanbanCreating', { column: kanbanCmd.column_id }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const card = await ipc.kanbanCreateCard({
          title: kanbanCmd.title,
          description: kanbanCmd.description,
          column_id: kanbanCmd.column_id,
          priority: 'medium',
          labels: [],
          linked_files: [],
        });
        await get().refreshKanbanBoard().catch(() => {});
        get().requestOpenPanel('kanban', 'Kanban', {});
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.kanbanCreated', {
                    title: card.title,
                    column: card.column_id,
                  }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(card, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.kanbanFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    const loopCmd = parseLoopSlashCommand(trimmed);
    if (loopCmd) {
      const turnId = `loop-turn-${Date.now()}`;
      const toolId = `loop-tool-${Date.now()}`;
      const piSetup = get().piSetupStatus;
      const activePiSpec =
        piSetup?.provider_ready && piSetup.active_provider && piSetup.active_model
          ? `pi:${piSetup.active_provider}/${piSetup.active_model}`
          : null;

      const inspected = await ipc.inspectLoopWorkflow(loopCmd.workflow).catch(() => null);
      const stages = inspected?.workflow.stages ?? [];
      let useOverrides: string[] = [];
      if (stages.length > 0) {
        useOverrides = stages
          .filter((stage) => stage.role !== 'command' && !stage.default_model)
          .map((stage) => {
            const isGate =
              Boolean(stage.verdict_gate) ||
              stage.role === 'reviewer' ||
              stage.role === 'critic';
            const fallbackModel =
              activePiSpec ??
              (isGate
                ? 'pi:opencode-go/hy4-flash-free'
                : 'pi:opencode-go/deepseek-v4.1-flash');
            return `${stage.id}=${fallbackModel}`;
          });
      } else if (
        loopCmd.workflow === 'worker-reviewer' ||
        loopCmd.workflow === 'fast-worker-reviewer'
      ) {
        useOverrides = [
          `implement=${activePiSpec ?? 'pi:opencode-go/deepseek-v4.1-flash'}`,
          `review=${activePiSpec ?? 'pi:opencode-go/hy4-flash-free'}`,
        ];
      }

      const dispatchArgs = {
        workflow: loopCmd.workflow,
        title: loopCmd.title,
        spec_markdown: loopCmd.prompt,
        options: {
          from_head: true,
          max_cycles: 3,
          use_overrides: useOverrides,
          ...(loopCmd.commitOnPass ? { commit_on_pass: true } : {}),
        },
      };
      const runningTool: PiToolCall = {
        id: toolId,
        name: 'dispatch_tchelvis_loop',
        arguments_json: JSON.stringify(dispatchArgs, null, 2),
        status: 'running',
      };
      set((s) => ({
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.loopStarting', { workflow: dispatchArgs.workflow }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      try {
        const run = await ipc.dispatchLoop(
          dispatchArgs.workflow,
          dispatchArgs.title,
          dispatchArgs.spec_markdown,
          dispatchArgs.options
        );
        await get().refreshLoopRuns().catch(() => {});
        get().requestOpenPanel('loops', 'Loops', { runId: run.run_id });
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.loopStarted', {
                    runId: run.run_id,
                    workflow: run.workflow,
                    status: run.status,
                    branch: run.branch ? ` · branch: \`${run.branch}\`` : '',
                  }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'completed',
                      result_json: JSON.stringify(run, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text: translate(s.locale, 'chat.loopFailed', { error: msg }),
                  tool_calls: [
                    {
                      ...runningTool,
                      status: 'error',
                      result_json: msg,
                    },
                  ],
                }
              : m
          ),
        }));
      }
      return;
    }

    // Direct /git, /commit, /branch, /merge slash commands (zero-token, instant execution)
    const gitCmd = parseGitSlashCommand(trimmed);
    if (gitCmd) {
      const turnId = `git-${Date.now()}`;
      const callId = `git-call-${Date.now()}`;
      const toolName = `git_${gitCmd.kind}`;
      const runningTool: PiToolCall = {
        id: callId,
        name: toolName,
        arguments_json: JSON.stringify(gitCmd, null, 2),
        status: 'running',
      };

      set((s) => ({
        isSendingChat: true,
        chatThinkingStage: translate(s.locale, 'chat.writingResponse'),
        chatMessages: [
          ...s.chatMessages,
          {
            id: turnId,
            role: 'assistant',
            text: translate(s.locale, 'chat.gitRunning', { tool: toolName }),
            timestamp: new Date().toISOString(),
            tool_calls: [runningTool],
          },
        ],
      }));

      const finishGitTurn = (text: string, status: 'completed' | 'error', resultPayload: unknown) => {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: s.chatMessages.map((m) =>
            m.id === turnId
              ? {
                  ...m,
                  text,
                  tool_calls: [
                    {
                      ...runningTool,
                      status,
                      result_json:
                        typeof resultPayload === 'string'
                          ? resultPayload
                          : JSON.stringify(resultPayload, null, 2),
                    },
                  ],
                }
              : m
          ),
        }));
      };

      try {
        if (gitCmd.kind === 'status') {
          await get().refreshGitBranches();
          const info = get().gitBranches;
          const cur = info?.current_branch ?? '(desconhecida)';
          const dirty = info?.dirty_files_count ?? 0;
          const localList = (info?.branches ?? [])
            .filter((b) => !b.is_remote)
            .map((b) => `${b.is_current ? '* ' : ''}\`${b.name}\``)
            .join(', ');
          finishGitTurn(
            [
              `**Git Status** — branch atual: \`${cur}\` · pendentes: **${dirty}**`,
              localList ? `Branches locais: ${localList}` : '',
              '',
              'Comandos: `/commit <mensagem>`, `/branch <nome> [base]`, `/git switch <nome>`, `/merge [branch] [--stash]`, `/git diff [branch]`, `/git delete <branch>`.',
            ]
              .filter(Boolean)
              .join('\n'),
            'completed',
            info
          );
        } else if (gitCmd.kind === 'commit') {
          if (!gitCmd.message) {
            finishGitTurn(
              'Informe uma mensagem de commit. Exemplo: `/commit feat: ajusta dash`',
              'error',
              'Commit message is required'
            );
            return;
          }
          const res = await get().commitGitChanges(gitCmd.message, true);
          finishGitTurn(
            res.committed
              ? `Commit criado na branch \`${res.branch}\`${res.commit_short ? ` (\`${res.commit_short}\`)` : ''}: ${res.message}`
              : res.message,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'create_branch') {
          const res = await get().createGitBranch(gitCmd.branch, gitCmd.fromRef ?? null);
          finishGitTurn(
            `Branch \`${res.current_branch}\` criada e ativada (${res.message}).`,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'switch_branch') {
          const res = await get().switchGitBranch(gitCmd.branch);
          finishGitTurn(
            `Alternado para a branch \`${res.current_branch}\` (${res.message}).`,
            'completed',
            res
          );
        } else if (gitCmd.kind === 'diff') {
          const target = gitCmd.branch || get().gitBranches?.current_branch || '';
          if (!target) {
            finishGitTurn('Nenhuma branch identificada para inspecionar.', 'error', 'No target branch');
            return;
          }
          const diff = await get().getBranchDiff(target);
          get().openBranchReview(target);
          finishGitTurn(
            `Diff da branch \`${diff.branch}\` → \`${diff.base_branch}\`: **${diff.ahead_count}** commit(s) à frente, **${diff.files.length}** arquivo(s) alterado(s), **${diff.uncommitted_count}** pendente(s). Painel de revisão aberto.`,
            'completed',
            {
              branch: diff.branch,
              base_branch: diff.base_branch,
              ahead_count: diff.ahead_count,
              behind_count: diff.behind_count,
              uncommitted_count: diff.uncommitted_count,
              files: diff.files,
            }
          );
        } else if (gitCmd.kind === 'merge') {
          await get().refreshGitBranches().catch(() => {});
          const target = gitCmd.branch || get().gitBranches?.current_branch || '';
          if (!target || target === 'main' || target === 'master') {
            finishGitTurn(
              'Informe a branch que deseja mergear na `main` (ou troque para ela antes). Exemplo: `/merge dash-mission`',
              'error',
              'Cannot merge main/master into itself'
            );
            return;
          }
          const check = await get().checkBranchMerge(target);
          if (!check.can_merge_cleanly && !gitCmd.stashDirty) {
            const files = (
              check.colliding_files.length > 0 ? check.colliding_files : check.dirty_files
            ).map((f) => `\`${f}\``);
            finishGitTurn(
              [
                `Existem alterações locais não commitadas que bloqueiam o merge de \`${target}\` na \`main\`: ${files.join(', ')}.`,
                `Você pode:`,
                `1. Commitar antes: \`/commit wip: salva alterações\``,
                `2. Ou fazer auto-stash e mergear: \`/merge ${target} --stash\``,
              ].join('\n'),
              'error',
              check
            );
            return;
          }
          const res = await get().mergeBranchIntoMain(target, gitCmd.stashDirty);
          finishGitTurn(
            res.merged
              ? `Merge concluído: ${res.message}`
              : `Não foi possível concluir o merge: ${res.message}`,
            res.merged ? 'completed' : 'error',
            res
          );
        } else if (gitCmd.kind === 'delete_branch') {
          const res = await get().deleteCleanGitBranch(gitCmd.branch);
          finishGitTurn(
            `Branch limpa \`${res.branch}\` removida (${res.message}).`,
            'completed',
            res
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        finishGitTurn(`Erro no comando Git: ${msg}`, 'error', msg);
      }
      return;
    }

    const applyGameDataUpsert = async (args: {
      path?: string;
      mode?: 'create' | 'replace' | 'merge' | 'append';
      data: JsonValue;
      open_editor?: boolean;
    }): Promise<{ path: string; mode: string; data: JsonValue }> => {
      const targetPath = slugifyJsonFilePath(args.path || 'data/custom-balance.json');
      const mode = args.mode || 'create';
      let existingData: JsonValue | null = null;
      if (mode === 'merge' || mode === 'append') {
        try {
          const existingFile = await ipc.readMarkdownFile(targetPath);
          existingData = JSON.parse(existingFile.content) as JsonValue;
        } catch {
          existingData = null;
        }
      }
      const finalData = mergeGameDataPayload(existingData, args.data, mode);
      const serialized = JSON.stringify(finalData, null, 2);
      await ipc.writeMarkdownFile(targetPath, serialized);
      await get().refreshFileTree().catch(() => {});
      get().bumpDataVersion();
      if (args.open_editor !== false) {
        const fileName = targetPath.split('/').pop() ?? targetPath;
        get().requestOpenPanel('gamedata', fileName, { relPath: targetPath });
      }
      return { path: targetPath, mode, data: finalData };
    };

    // Explicit `/balance` or `/gamedata` slash command shortcut
    if (/^\/(?:balance|gamedata|entityjson)\b/i.test(trimmed)) {
      const plan = buildBalanceUpsertPlanFromChat(
        trimmed,
        priorSessionMessages,
        referencedFiles,
        existingJsonPaths
      );
      const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      if (!plan) {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-empty-${Date.now()}`,
              role: 'assistant',
              text:
                s.locale === 'pt-BR'
                  ? 'Não encontrei atributos numéricos/chave-valor para converter. Exemplo: `/balance hp 5, mana 10, vel 7` ou peça após discutir os valores na conversa.'
                  : 'No key/value attributes found to convert. Example: `/balance hp 5, mana 10, vel 7` or ask after discussing values in this session.',
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return;
      }
      try {
        const saved = await applyGameDataUpsert({
          path: plan.path,
          mode: plan.mode,
          data: plan.data,
          open_editor: true,
        });
        const toolCall: PiToolCall = {
          id: callId,
          name: 'gamedata_upsert',
          arguments_json: JSON.stringify(
            { path: plan.path, mode: plan.mode, used_session_history: plan.usedSessionHistory },
            null,
            2
          ),
          result_json: JSON.stringify(saved, null, 2),
          status: 'completed',
        };
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-ok-${Date.now()}`,
              role: 'assistant',
              text:
                s.locale === 'pt-BR'
                  ? `Arquivo \`${saved.path}\` salvo${plan.usedSessionHistory ? ' (consolidado do histórico da conversa)' : ''} e aberto no **Entity & Balance Editor**.`
                  : `Saved \`${saved.path}\`${plan.usedSessionHistory ? ' (consolidated from session history)' : ''} and opened it in **Entity & Balance Editor**.`,
              timestamp: new Date().toISOString(),
              tool_calls: [toolCall],
            },
          ],
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `gamedata-err-${Date.now()}`,
              role: 'system',
              text: `Erro ao salvar JSON de balanceamento: ${msg}`,
              timestamp: new Date().toISOString(),
            },
          ],
        }));
      }
      return;
    }

    const executeHubActionsFromReply = async (replyText: string): Promise<PiToolCall[]> => {
      const hubActions = parseHubActionBlocks(replyText || '');
      const extraToolCalls: PiToolCall[] = [];
      let changedKanban = false;

      for (const act of hubActions) {
        const actionType = typeof act.action === 'string' ? act.action : '';
        if (actionType === 'kanban_create_card' || actionType === 'kanban_create_cards') {
          const rawCards =
            actionType === 'kanban_create_cards' && Array.isArray(act.cards)
              ? (act.cards as Array<Record<string, unknown>>)
              : [
                  (act.card && typeof act.card === 'object'
                    ? act.card
                    : act) as Record<string, unknown>,
                ];
          const ticketRefsFromPrompt = referencedFiles.filter((f) => isTicketFilePath(f));
          for (const rawCard of rawCards) {
            const cardTitle = typeof rawCard.title === 'string' ? rawCard.title.trim() : '';
            if (!cardTitle) continue;
            const explicitLinked = Array.isArray(rawCard.linked_files)
              ? rawCard.linked_files.filter((f): f is string => typeof f === 'string' && Boolean(f.trim()))
              : [];
            const mergedLinked = Array.from(
              new Set(
                explicitLinked.length > 0
                  ? [...explicitLinked, ...ticketRefsFromPrompt]
                  : ticketRefsFromPrompt.length > 0
                    ? ticketRefsFromPrompt
                    : referencedFiles
              )
            );
            const rawDesc = typeof rawCard.description === 'string' ? rawCard.description : '';
            const finalDesc =
              mergedLinked.length > 0
                ? ensureDescriptionEndsWithLinkedRefs(rawDesc, mergedLinked)
                : rawDesc;
            const reqPayload = {
              title: cardTitle,
              description: finalDesc,
              column_id: typeof rawCard.column_id === 'string' ? rawCard.column_id : 'todo',
              priority: typeof rawCard.priority === 'string' ? rawCard.priority : 'medium',
              labels: Array.isArray(rawCard.labels)
                ? rawCard.labels.filter((l): l is string => typeof l === 'string')
                : [],
              linked_files: mergedLinked,
            };
            const callId = `hub-kanban-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const created = await ipc.kanbanCreateCard(reqPayload);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(reqPayload, null, 2),
                result_json: JSON.stringify(created, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(reqPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'gamedata_upsert') {
          const targetPath = typeof act.path === 'string' && act.path.trim()
            ? act.path.trim()
            : 'data/custom-balance.json';
          const rawMode = typeof act.mode === 'string' ? act.mode.trim().toLowerCase() : 'create';
          const mode: 'create' | 'replace' | 'merge' | 'append' =
            rawMode === 'replace' || rawMode === 'merge' || rawMode === 'append'
              ? rawMode
              : 'create';
          const openEditor = typeof act.open_editor === 'boolean' ? act.open_editor : true;
          const payloadData = act.data as JsonValue | undefined;
          if (payloadData !== undefined && payloadData !== null && typeof payloadData === 'object') {
            const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const saved = await applyGameDataUpsert({
                path: targetPath,
                mode,
                data: payloadData,
                open_editor: openEditor,
              });
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: saved.path, mode: saved.mode }, null, 2),
                result_json: JSON.stringify(saved.data, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: targetPath, mode }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'kanban_create_column') {
          const colTitle = typeof act.title === 'string' ? act.title.trim() : '';
          if (colTitle) {
            const callId = `hub-kcol-add-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const board = await ipc.kanbanCreateColumn(colTitle);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'kanban_create_column',
                arguments_json: JSON.stringify({ title: colTitle }, null, 2),
                result_json: JSON.stringify({ columns: board.columns }, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'kanban_create_column',
                arguments_json: JSON.stringify({ title: colTitle }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'kanban_delete_column') {
          const colId = typeof act.column_id === 'string' ? act.column_id.trim() : '';
          if (colId) {
            const callId = `hub-kcol-del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const board = await ipc.kanbanDeleteColumn(colId);
              changedKanban = true;
              extraToolCalls.push({
                id: callId,
                name: 'kanban_delete_column',
                arguments_json: JSON.stringify({ column_id: colId }, null, 2),
                result_json: JSON.stringify({ columns: board.columns }, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'kanban_delete_column',
                arguments_json: JSON.stringify({ column_id: colId }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'dispatch_loop') {
          const wf =
            typeof act.workflow === 'string' && act.workflow.trim()
              ? act.workflow.trim()
              : 'worker-reviewer';
          const spec =
            typeof act.spec_markdown === 'string' && act.spec_markdown.trim()
              ? act.spec_markdown.trim()
              : typeof act.prompt === 'string'
                ? act.prompt.trim()
                : '';
          const loopTitle =
            typeof act.title === 'string' && act.title.trim()
              ? act.title.trim()
              : spec.split('\n')[0]?.slice(0, 60) || wf;
          const maxCycles = typeof act.max_cycles === 'number' ? act.max_cycles : 3;
          const fromRef =
            typeof act.from_ref === 'string' && act.from_ref.trim()
              ? act.from_ref.trim()
              : null;
          const fromHead = fromRef
            ? false
            : typeof act.from_head === 'boolean'
              ? act.from_head
              : true;
          const commitOnPass =
            typeof act.commit_on_pass === 'boolean' ? act.commit_on_pass : false;
          const callId = `hub-loop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const argsPayload = {
            workflow: wf,
            title: loopTitle,
            spec_markdown: spec,
            max_cycles: maxCycles,
            from_head: fromHead,
            from_ref: fromRef,
            ...(commitOnPass ? { commit_on_pass: true } : {}),
          };
          if (spec) {
            try {
              const run = await ipc.dispatchLoop(wf, loopTitle, spec, {
                max_cycles: maxCycles,
                from_head: fromHead,
                from_ref: fromRef,
                ...(commitOnPass ? { commit_on_pass: true } : {}),
              });
              await get().refreshLoopRuns().catch(() => {});
              get().requestOpenPanel('loops', 'Loops', { runId: run.run_id });
              extraToolCalls.push({
                id: callId,
                name: 'dispatch_tchelvis_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: JSON.stringify(run, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'dispatch_tchelvis_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'inspect_loop') {
          const runId =
            typeof act.run_id === 'string' && act.run_id.trim()
              ? act.run_id.trim()
              : get().loopRuns[0]?.run_id ?? '';
          if (runId) {
            const callId = `hub-loop-inspect-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const inspected = await ipc.inspectLoop(runId);
              get().requestOpenPanel('loops', 'Loops', { runId });
              extraToolCalls.push({
                id: callId,
                name: 'inspect_loop',
                arguments_json: JSON.stringify({ run_id: runId }, null, 2),
                result_json: JSON.stringify(inspected, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'inspect_loop',
                arguments_json: JSON.stringify({ run_id: runId }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'resume_loop') {
          const runId =
            typeof act.run_id === 'string' && act.run_id.trim()
              ? act.run_id.trim()
              : get().loopRuns[0]?.run_id ?? '';
          if (runId) {
            const note =
              typeof act.note === 'string'
                ? act.note.trim()
                : typeof act.extra_instruction === 'string'
                  ? act.extra_instruction.trim()
                  : '';
            const extraCycles =
              typeof act.extra_cycles === 'number' ? act.extra_cycles : 2;
            const maxCycles =
              typeof act.max_cycles === 'number' ? act.max_cycles : null;
            const fromStage =
              typeof act.from_stage === 'string' && act.from_stage.trim()
                ? act.from_stage.trim()
                : null;
            const useOverrides = Array.isArray(act.use_overrides)
              ? act.use_overrides.filter((u): u is string => typeof u === 'string')
              : [];
            const callId = `hub-loop-resume-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const argsPayload = {
              run_id: runId,
              extra_cycles: extraCycles,
              max_cycles: maxCycles,
              from_stage: fromStage,
              use_overrides: useOverrides,
              note,
            };
            try {
              const resumed = await ipc.resumeLoop(
                runId,
                note || undefined,
                undefined,
                {
                  extra_cycles: maxCycles ? null : extraCycles,
                  max_cycles: maxCycles,
                  from_stage: fromStage,
                  use_overrides: useOverrides,
                  note: note || null,
                }
              );
              await get().refreshLoopRuns().catch(() => {});
              get().requestOpenPanel('loops', 'Loops', { runId: resumed.run_id });
              extraToolCalls.push({
                id: callId,
                name: 'resume_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: JSON.stringify(resumed, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'resume_loop',
                arguments_json: JSON.stringify(argsPayload, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'open_panel') {
          const allowedPanels = new Set<PanelOpenRequest['panelType']>([
            'kanban',
            'loops',
            'gamedata',
            'preview',
            'assets',
            'mcp',
            'browser',
            'terminal',
            'markdown',
            'code',
          ]);
          const panelRaw = typeof act.panel === 'string' ? act.panel.trim() : '';
          if (allowedPanels.has(panelRaw as PanelOpenRequest['panelType'])) {
            const panelType = panelRaw as PanelOpenRequest['panelType'];
            const title =
              typeof act.title === 'string' && act.title.trim()
                ? act.title.trim()
                : panelType.charAt(0).toUpperCase() + panelType.slice(1);
            const panelRelPath =
              typeof act.relPath === 'string' && act.relPath.trim()
                ? act.relPath.trim()
                : typeof act.path === 'string' && act.path.trim()
                  ? act.path.trim()
                  : undefined;
            const panelParams = panelRelPath ? { relPath: panelRelPath } : {};
            get().requestOpenPanel(panelType, title, panelParams);
            extraToolCalls.push({
              id: `hub-panel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: 'open_panel',
              arguments_json: JSON.stringify({ panel: panelType, title, ...panelParams }, null, 2),
              result_json: JSON.stringify({ opened: panelType, ...panelParams }),
              status: 'completed',
            });
          }
        } else if (actionType === 'git_commit') {
          const message =
            typeof act.message === 'string' && act.message.trim()
              ? act.message.trim()
              : 'chore: save workspace changes';
          const stageAll = typeof act.stage_all === 'boolean' ? act.stage_all : true;
          const callId = `hub-git-commit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          try {
            const res = await get().commitGitChanges(message, stageAll);
            extraToolCalls.push({
              id: callId,
              name: 'git_commit',
              arguments_json: JSON.stringify({ message, stage_all: stageAll }, null, 2),
              result_json: JSON.stringify(res, null, 2),
              status: 'completed',
            });
          } catch (err) {
            extraToolCalls.push({
              id: callId,
              name: 'git_commit',
              arguments_json: JSON.stringify({ message, stage_all: stageAll }, null, 2),
              result_json: err instanceof Error ? err.message : String(err),
              status: 'error',
            });
          }
        } else if (actionType === 'git_create_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          const fromRef =
            typeof act.from_ref === 'string' && act.from_ref.trim() ? act.from_ref.trim() : null;
          if (branch) {
            const callId = `hub-git-branch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().createGitBranch(branch, fromRef);
              extraToolCalls.push({
                id: callId,
                name: 'git_create_branch',
                arguments_json: JSON.stringify({ branch, from_ref: fromRef }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_create_branch',
                arguments_json: JSON.stringify({ branch, from_ref: fromRef }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_switch_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          if (branch) {
            const callId = `hub-git-switch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().switchGitBranch(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_switch_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_switch_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_merge_branch') {
          const branch =
            typeof act.branch === 'string' && act.branch.trim()
              ? act.branch.trim()
              : get().gitBranches?.current_branch ?? '';
          const stashDirty = typeof act.stash_dirty === 'boolean' ? act.stash_dirty : false;
          if (branch) {
            const callId = `hub-git-merge-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const check = await get().checkBranchMerge(branch);
              if (!check.can_merge_cleanly && !stashDirty) {
                extraToolCalls.push({
                  id: callId,
                  name: 'git_merge_branch',
                  arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                  result_json: JSON.stringify(
                    {
                      merged: false,
                      reason: 'Uncommitted files collide with merge. Commit first or retry with stash_dirty: true.',
                      colliding_files: check.colliding_files,
                      dirty_files: check.dirty_files,
                    },
                    null,
                    2
                  ),
                  status: 'error',
                });
              } else {
                const res = await get().mergeBranchIntoMain(branch, stashDirty);
                extraToolCalls.push({
                  id: callId,
                  name: 'git_merge_branch',
                  arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                  result_json: JSON.stringify(res, null, 2),
                  status: res.merged ? 'completed' : 'error',
                });
              }
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_merge_branch',
                arguments_json: JSON.stringify({ branch, stash_dirty: stashDirty }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_delete_branch') {
          const branch = typeof act.branch === 'string' ? act.branch.trim() : '';
          if (branch) {
            const callId = `hub-git-delete-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const res = await get().deleteCleanGitBranch(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_delete_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(res, null, 2),
                status: res.deleted ? 'completed' : 'error',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_delete_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        } else if (actionType === 'git_diff_branch') {
          const branch =
            typeof act.branch === 'string' && act.branch.trim()
              ? act.branch.trim()
              : get().gitBranches?.current_branch ?? '';
          if (branch) {
            const callId = `hub-git-diff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const diff = await get().getBranchDiff(branch);
              get().openBranchReview(branch);
              extraToolCalls.push({
                id: callId,
                name: 'git_diff_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: JSON.stringify(
                  {
                    branch: diff.branch,
                    base_branch: diff.base_branch,
                    ahead_count: diff.ahead_count,
                    uncommitted_count: diff.uncommitted_count,
                    files_count: diff.files.length,
                  },
                  null,
                  2
                ),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'git_diff_branch',
                arguments_json: JSON.stringify({ branch }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        }
      }

      if (changedKanban) {
        await get().refreshKanbanBoard().catch(() => {});
        get().requestOpenPanel('kanban', 'Kanban', {});
      }

      return extraToolCalls;
    };

    // Route directly to configured Local LLM when Local mode is active
    const backendMode = get().chatBackendMode;
    const localCfg = get().localLlmConfig;
    if (backendMode === 'local') {
      if (!localCfg.model.trim()) {
        set((s) => ({
          isSendingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          piSetupOpen: true,
          chatMessages: [
            ...s.chatMessages,
            {
              id: `sys-local-setup-${Date.now()}`,
              role: 'system',
              text: translate(s.locale, 'localLlm.selectModelHint'),
              timestamp: new Date().toISOString(),
            },
          ],
        }));
        return;
      }

      try {
        const recentHistory = get()
          .chatMessages.filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-24)
          .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.text }));
        // Inject text contents of @referenced files (tickets, JSONs, docs) into the latest user turn for Local LLM
        if (referencedFiles.length > 0 && recentHistory.length > 0) {
          const excerpts: string[] = [];
          for (const rel of referencedFiles.slice(0, 3)) {
            if (/\.(png|jpg|jpeg|webp|gif|glb|gltf|mp4|wav|mp3)$/i.test(rel)) continue;
            try {
              const filePayload = await ipc.readMarkdownFile(rel);
              const snippet = filePayload.content.slice(0, 6000);
              excerpts.push(`--- @${rel} ---\n${snippet}`);
            } catch {
              // Ignore unreadable file
            }
          }
          if (excerpts.length > 0) {
            const lastIdx = recentHistory.length - 1;
            recentHistory[lastIdx] = {
              ...recentHistory[lastIdx],
              content: `${recentHistory[lastIdx].content}\n\n[Referenced Workspace Files]\n${excerpts.join('\n\n')}`,
            };
          }
        }
        const baseUrl =
          localCfg.baseUrls[localCfg.provider] || DEFAULT_LOCAL_LLM_URLS[localCfg.provider];
        const res = await ipc.localLlmChat({
          provider: localCfg.provider,
          base_url: baseUrl,
          model: localCfg.model,
          system_prompt: studioManualPrompt,
          messages: recentHistory,
        });
        if (sendSeq !== activeChatSendSeq) return;
        const extraToolCalls = await executeHubActionsFromReply(res.reply_text);
        if (sendSeq !== activeChatSendSeq) return;
        const assistantMsg: ChatMessage = {
          id: `local-${Date.now()}`,
          role: 'assistant',
          text: res.reply_text,
          timestamp: new Date().toISOString(),
          mode: `local:${res.provider}`,
          tool_calls: extraToolCalls,
        };
        set((s) => ({
          chatMessages: [...s.chatMessages, assistantMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        }));
      } catch (err) {
        const rawErr = err instanceof Error ? err.message : String(err);
        if (sendSeq !== activeChatSendSeq || rawErr.includes('PI_TURN_CANCELLED')) {
          set({
            isSendingChat: false,
            isCancellingChat: false,
            chatThinkingStage: null,
            chatThinkingStartedAt: null,
            activeTurnId: null,
          });
          return;
        }
        const errorMsg: ChatMessage = {
          id: `err-${Date.now()}`,
          role: 'system',
          text: translate(get().locale, 'chat.sendError', {
            error: rawErr,
          }),
          timestamp: new Date().toISOString(),
        };
        set((s) => ({
          chatMessages: [...s.chatMessages, errorMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        }));
      }
      return;
    }

    if (get().piSetupStatus?.needs_setup) {
      const hint = translate(get().locale, 'piSetup.chatBlockedHint');
      set((s) => ({
        isSendingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        piSetupOpen: true,
        chatMessages: [
          ...s.chatMessages,
          {
            id: `sys-pi-setup-${Date.now()}`,
            role: 'system',
            text: hint,
            timestamp: new Date().toISOString(),
          },
        ],
      }));
      return;
    }

    try {
      const ack = await ipc.piSendMessage(envelope);
      if (sendSeq !== activeChatSendSeq) return;
      const extraToolCalls = await executeHubActionsFromReply(ack.reply_text || '');
      if (sendSeq !== activeChatSendSeq) return;
      let finalReplyText = ack.reply_text;

      // Offline / web-preview fallback: execute explicit Chat -> Kanban (@ticket) or explicit Chat -> Balance JSON intents
      const isOfflineAck = ack.mode === 'offline_fallback' || ack.mode === 'offline';
      if (isOfflineAck && extraToolCalls.length === 0) {
        const ticketOrDocRefs = referencedFiles.filter(
          (f) => isTicketFilePath(f) || /\.(md|markdown|txt)$/i.test(f)
        );
        if (ticketOrDocRefs.length > 0 && hasExplicitKanbanCardIntent(trimmed)) {
          const boardColumns = get().kanbanBoard?.columns ?? [];
          const createdTitles: string[] = [];
          for (const refPath of ticketOrDocRefs) {
            const callId = `hub-kanban-ticket-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const payload = await ipc.readMarkdownFile(refPath);
              const extraLinked = referencedFiles.filter((f) => f !== refPath);
              const draftCard = extractKanbanCardFromTicket(
                refPath,
                payload.content,
                trimmed,
                boardColumns,
                extraLinked
              );
              const created = await ipc.kanbanCreateCard(draftCard);
              createdTitles.push(`**${created.title}** (\`${refPath}\`)`);
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify(draftCard, null, 2),
                result_json: JSON.stringify(created, null, 2),
                status: 'completed',
              });
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'create_kanban_card',
                arguments_json: JSON.stringify({ ticket: refPath }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
          if (createdTitles.length > 0) {
            await get().refreshKanbanBoard().catch(() => {});
            get().requestOpenPanel('kanban', 'Kanban', {});
            finalReplyText =
              get().locale === 'pt-BR'
                ? `Card criado no Kanban a partir do ticket: ${createdTitles.join(', ')}. O link \`@ticket\` foi adicionado ao final da descrição e vinculado ao card.`
                : `Created Kanban card from ticket: ${createdTitles.join(', ')}. The \`@ticket\` link was appended to the end of the description and attached to the card.`;
          }
        } else if (hasExplicitBalanceJsonIntent(trimmed)) {
          const plan = buildBalanceUpsertPlanFromChat(
            trimmed,
            priorSessionMessages,
            referencedFiles,
            existingJsonPaths
          );
          if (plan) {
            const callId = `hub-gamedata-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            try {
              const saved = await applyGameDataUpsert({
                path: plan.path,
                mode: plan.mode,
                data: plan.data,
                open_editor: true,
              });
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify(
                  { path: saved.path, mode: saved.mode, used_session_history: plan.usedSessionHistory },
                  null,
                  2
                ),
                result_json: JSON.stringify(saved.data, null, 2),
                status: 'completed',
              });
              finalReplyText =
                get().locale === 'pt-BR'
                  ? `Arquivo \`${saved.path}\` gerado${plan.usedSessionHistory ? ' com os valores consolidados da conversa' : ''} e aberto no **Entity & Balance Editor**.`
                  : `Generated \`${saved.path}\`${plan.usedSessionHistory ? ' from consolidated session values' : ''} and opened it in **Entity & Balance Editor**.`;
            } catch (err) {
              extraToolCalls.push({
                id: callId,
                name: 'gamedata_upsert',
                arguments_json: JSON.stringify({ path: plan.path, mode: plan.mode }, null, 2),
                result_json: err instanceof Error ? err.message : String(err),
                status: 'error',
              });
            }
          }
        }
      }

      if (sendSeq !== activeChatSendSeq) return;
      const combinedToolCalls = [...(ack.tool_calls ?? []), ...extraToolCalls];
      const assistantMsg: ChatMessage = {
        id: ack.turn_id,
        role: 'assistant',
        text: finalReplyText,
        timestamp: new Date().toISOString(),
        mode: ack.mode,
        tool_calls: combinedToolCalls,
      };
      flushPendingPiEvents();
      set((s) => {
        // Avoid duplicating if streaming already created this turn_id
        const existingIdx = s.chatMessages.findIndex((m) => m.id === ack.turn_id);
        if (existingIdx >= 0) {
          const updated = [...s.chatMessages];
          const existingTools = updated[existingIdx].tool_calls ?? [];
          updated[existingIdx] = {
            ...updated[existingIdx],
            text: finalReplyText || updated[existingIdx].text,
            mode: ack.mode,
            tool_calls:
              combinedToolCalls.length > 0 ? combinedToolCalls : existingTools,
          };
          return {
            chatMessages: updated,
            isSendingChat: false,
            isCancellingChat: false,
            chatThinkingStage: null,
            chatThinkingStartedAt: null,
            activeTurnId: null,
          };
        }
        return {
          chatMessages: [...s.chatMessages, assistantMsg],
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        };
      });
    } catch (err) {
      flushPendingPiEvents();
      const rawErr = err instanceof Error ? err.message : String(err);
      if (sendSeq !== activeChatSendSeq || rawErr.includes('PI_TURN_CANCELLED')) {
        set({
          isSendingChat: false,
          isCancellingChat: false,
          chatThinkingStage: null,
          chatThinkingStartedAt: null,
          activeTurnId: null,
        });
        return;
      }
      const errorMsg: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'system',
        text: translate(get().locale, 'chat.sendError', {
          error: rawErr,
        }),
        timestamp: new Date().toISOString(),
      };
      set((s) => ({
        chatMessages: [...s.chatMessages, errorMsg],
        isSendingChat: false,
        isCancellingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        activeTurnId: null,
      }));
    }
  },

  cancelActiveChatTurn: async () => {
    if (!get().isSendingChat) return;
    activeChatSendSeq += 1;
    set({ isCancellingChat: true });
    flushPendingPiEvents();
    const { activeTurnId, locale } = get();
    try {
      await ipc.piCancelTurn();
    } catch {
      // Never leave the composer stuck even if cancel IPC fails
    }
    set((state) => {
      const updated = [...state.chatMessages];
      let targetIdx = activeTurnId
        ? updated.findIndex((m) => m.id === activeTurnId)
        : -1;
      if (targetIdx < 0 && updated.length > 0 && updated[updated.length - 1].role === 'assistant') {
        targetIdx = updated.length - 1;
      }
      if (targetIdx >= 0) {
        updated[targetIdx] = {
          ...updated[targetIdx],
          cancelled: true,
        };
      } else {
        updated.push({
          id: `cancelled-${Date.now()}`,
          role: 'assistant',
          text: '',
          timestamp: new Date().toISOString(),
          cancelled: true,
        });
      }
      return {
        chatMessages: updated,
        isSendingChat: false,
        isCancellingChat: false,
        chatThinkingStage: null,
        chatThinkingStartedAt: null,
        activeTurnId: null,
      };
    });
    get().pushToast({
      kind: 'info',
      title: translate(locale, 'chat.turnCancelledToast'),
    });
  },

  startNewChatSession: async () => {
    activeChatSendSeq += 1;
    clearPendingPiEvents();
    const locale = get().locale;
    set({
      chatMessages: [],
      subagentStatuses: {},
      compactionNotice: null,
      oneShotAttachments: [],
      isSendingChat: false,
      isCancellingChat: false,
      chatThinkingStage: null,
      chatThinkingStartedAt: null,
      activeTurnId: null,
    });
    try {
      await ipc.piResetSession();
    } catch {
      // Ignore reset error when no workspace is open or in web fallback
    }
    get().pushToast({
      kind: 'success',
      title: translate(locale, 'chat.newChatToast'),
    });
  },


    handlePiEvent: (event: PiEventPayload) => {
      if (event.kind === "message_delta") {
        if (!isPiBatchScheduled()) {
          set((state) => {
            const msgs = state.chatMessages;
            const idx =
              msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
                ? msgs.length - 1
                : msgs.findIndex((m) => m.id === event.turn_id);
            if (idx >= 0) {
              const updated = [...msgs];
              updated[idx] = { ...updated[idx], text: updated[idx].text + event.delta };
              return {
                chatMessages: updated,
                activeTurnId: event.turn_id,
                chatThinkingStage: translate(state.locale, "chat.writingResponse"),
              };
            }
            return {
              activeTurnId: event.turn_id,
              chatThinkingStage: translate(state.locale, "chat.writingResponse"),
              chatMessages: [
                ...msgs,
                {
                  id: event.turn_id,
                  role: "assistant",
                  text: event.delta,
                  timestamp: new Date().toISOString(),
                },
              ],
            };
          });
          schedulePiEventFlush();
        } else {
          queuePiDelta(event.turn_id, event.delta);
        }
      } else if (event.kind === "tool_call") {
        if (!isPiBatchScheduled()) {
          set((state) => {
            const msgs = state.chatMessages;
            const idx =
              msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
                ? msgs.length - 1
                : msgs.findIndex((m) => m.id === event.turn_id);
            if (idx < 0) {
              return {
                chatThinkingStage: translate(state.locale, "chat.runningTool", {
                  tool: event.tool_call.name,
                }),
                chatMessages: [
                  ...msgs,
                  {
                    id: event.turn_id,
                    role: "assistant",
                    text: "",
                    timestamp: new Date().toISOString(),
                    tool_calls: [event.tool_call],
                  },
                ],
              };
            }
            const updated = [...msgs];
            const existingCalls = updated[idx].tool_calls ?? [];
            updated[idx] = { ...updated[idx], tool_calls: [...existingCalls, event.tool_call] };
            return {
              chatMessages: updated,
              chatThinkingStage: translate(state.locale, "chat.runningTool", {
                tool: event.tool_call.name,
              }),
            };
          });
          schedulePiEventFlush();
        } else {
          queuePiToolCall(event.turn_id, event.tool_call);
        }
      } else if (event.kind === "tool_result") {
        if (!isPiBatchScheduled()) {
          set((state) => {
            const msgs = state.chatMessages;
            const idx =
              msgs.length > 0 && msgs[msgs.length - 1].id === event.turn_id
                ? msgs.length - 1
                : msgs.findIndex((m) => m.id === event.turn_id);
            if (idx < 0) return state;
            const updated = [...msgs];
            const calls = (updated[idx].tool_calls ?? []).map((tc) =>
              tc.id === event.tool_id
                ? { ...tc, result_json: event.result_json, status: event.status }
                : tc
            );
            updated[idx] = { ...updated[idx], tool_calls: calls };
            return { chatMessages: updated };
          });
          schedulePiEventFlush();
        } else {
          queuePiToolResult(event.turn_id, event.tool_id, event.result_json, event.status);
        }
      } else if (event.kind === "subagent_status") {
        if (!isPiBatchScheduled()) {
          set((state) => ({
            subagentStatuses: {
              ...state.subagentStatuses,
              [event.subagent]: { status: event.status, detail: event.detail },
            },
          }));
          schedulePiEventFlush();
        } else {
          queuePiSubagentStatus(event.subagent, {
            status: event.status,
            detail: event.detail,
          });
        }
      } else if (event.kind === "compaction_notice") {
        flushPendingPiEvents();
        set({ compactionNotice: event.message });
      }
    },

    refreshPiSetupStatus: async () => {
      try {
        const status = await ipc.piGetSetupStatus();
        set((s) => ({
          piSetupStatus: status,
          piSetupOpen: status.needs_setup ? s.piSetupOpen : false,
        }));
        return status;
      } catch {
        return null;
      }
    },

    setPiSetupOpen: (open) => set({ piSetupOpen: open }),

    setStudioManualOpen: (open) => set({ studioManualOpen: open }),

    setChatBackendMode: (mode) => {
      try {
        window.localStorage.setItem(CHAT_BACKEND_MODE_KEY, mode);
      } catch {
        // ignore storage errors
      }
      set({ chatBackendMode: mode });
    },

    setLocalLlmConfig: (patch) => {
      set((s) => {
        const nextBaseUrls = { ...s.localLlmConfig.baseUrls, ...(patch.baseUrls ?? {}) };
        if (patch.providerUrl) {
          nextBaseUrls[patch.providerUrl.provider] = patch.providerUrl.url;
        }
        const next: LocalLlmChatConfig = {
          provider: patch.provider ?? s.localLlmConfig.provider,
          baseUrls: nextBaseUrls,
          model: patch.model !== undefined ? patch.model : s.localLlmConfig.model,
        };
        persistLocalLlmConfig(next);
        return { localLlmConfig: next };
      });
    },

    probeLocalLlmProviders: async (urlOverrides) => {
      set({ localLlmProbing: true });
      try {
        const overrides = {
          ...get().localLlmConfig.baseUrls,
          ...(urlOverrides ?? {}),
        };
        const statuses = await ipc.localLlmDiscover(overrides);
        set((s) => {
          const activeStatus = statuses.find((st) => st.provider === s.localLlmConfig.provider);
          let nextConfig = s.localLlmConfig;
          if (
            !s.localLlmConfig.model.trim() &&
            activeStatus &&
            activeStatus.online &&
            activeStatus.models.length > 0
          ) {
            nextConfig = { ...s.localLlmConfig, model: activeStatus.models[0] };
            persistLocalLlmConfig(nextConfig);
          }
          return {
            localLlmProviders: statuses,
            localLlmProbing: false,
            localLlmConfig: nextConfig,
          };
        });
        return statuses;
      } catch {
        set({ localLlmProbing: false });
        return [];
      }
    },

    configurePiProvider: async (req) => {
      const status = await ipc.piConfigureProvider(req);
      set({
        piSetupStatus: status,
        piSetupOpen: status.needs_setup,
      });
      return status;
    },

    logoutPiProvider: async (provider) => {
      const status = await ipc.piLogoutProvider(provider);
      set({
        piSetupStatus: status,
      });
      return status;
    },

    skipPiSetup: async () => {
      const status = await ipc.piConfigureProvider({
        provider: "offline",
        mark_completed: true,
      });
      set({
        piSetupStatus: status,
        piSetupOpen: false,
      });
      return status;
    },

    launchPiInteractiveLogin: (provider) => {
      const clean = provider.trim();
      if (!clean) return;
      set((state) => ({
        bottomCollapsed: false,
        bottomTab: "terminal",
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, false),
        pendingTerminalCommand: `pi auth login ${clean}\r`,
      }));
    },
  };
};
