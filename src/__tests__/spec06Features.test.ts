import { describe, expect, it, vi } from 'vitest';
import { ipc } from '../types/ipc';
import {
  parseHubActionBlocks,
  parseKanbanSlashCommand,
  parseLoopSlashCommand,
  useWorkspaceStore,
} from '../store/workspaceStore';

describe('Spec 06: Kanban Board IPC Mock & Store', () => {
  it('supports create, update, move, and delete on Kanban board', async () => {
    const initial = await ipc.kanbanGetBoard();
    expect(initial.columns.map((c) => c.id)).toEqual([
      'backlog',
      'todo',
      'in_progress',
      'review',
      'done',
    ]);

    const created = await ipc.kanbanCreateCard({
      title: 'Implementar dash térmico',
      description: 'Consome 20% da barra de calor',
      column_id: 'backlog',
      priority: 'high',
      labels: ['gameplay'],
    });
    expect(created.column_id).toBe('backlog');
    expect(created.priority).toBe('high');

    const updated = await ipc.kanbanUpdateCard({
      id: created.id,
      title: 'Implementar dash térmico v2',
      priority: 'urgent',
    });
    expect(updated.title).toBe('Implementar dash térmico v2');
    expect(updated.priority).toBe('urgent');

    const moved = await ipc.kanbanMoveCard(created.id, 'in_progress');
    expect(moved.cards.find((c) => c.id === created.id)?.column_id).toBe('in_progress');

    const afterDelete = await ipc.kanbanDeleteCard(created.id);
    expect(afterDelete.cards.some((c) => c.id === created.id)).toBe(false);
  });

  it('parses /kanban slash commands and executes card creation in chat', async () => {
    expect(parseKanbanSlashCommand('/kanban in_progress Criar shader | Usar gradiente')).toEqual({
      column_id: 'in_progress',
      title: 'Criar shader',
      description: 'Usar gradiente',
    });
    expect(parseKanbanSlashCommand('/kanban Ajustar colisão')).toEqual({
      column_id: 'todo',
      title: 'Ajustar colisão',
      description: '',
    });

    useWorkspaceStore.setState({
      chatMessages: [],
      oneShotAttachments: [],
      piSetupStatus: {
        pi_available: true,
        pi_bin: 'pi',
        first_run_completed: true,
        needs_setup: false,
        active_provider: 'opencode-go',
        active_model: 'deepseek-v4.1-flash',
        provider_ready: true,
        configured_providers: ['opencode-go'],
        providers: [],
        available_models: ['deepseek-v4.1-flash'],
      },
    });

    await useWorkspaceStore
      .getState()
      .sendChatMessage('/kanban review Revisar HUD | Checar contraste');

    const state = useWorkspaceStore.getState();
    const lastMsg = state.chatMessages[state.chatMessages.length - 1];
    expect(lastMsg.role).toBe('assistant');
    expect(lastMsg.tool_calls?.[0]?.name).toBe('create_kanban_card');
    expect(lastMsg.tool_calls?.[0]?.status).toBe('completed');
    expect(state.pendingPanelRequest?.panelType).toBe('kanban');
    expect(
      state.kanbanBoard?.cards.some(
        (c) => c.title === 'Revisar HUD' && c.column_id === 'review'
      )
    ).toBe(true);
  });
});

describe('Spec 06: Create Project-Local Loop Workflows & Chat Integration', () => {
  it('creates a project-local workflow via IPC mock and validates slug', async () => {
    await expect(ipc.createLoopWorkflow('Invalid Name!', ['worker'])).rejects.toThrow();
    await expect(ipc.createLoopWorkflow('valid-slug', [])).rejects.toThrow();

    const wf = await ipc.createLoopWorkflow(
      'custom-gameplay-loop',
      ['planner', 'worker', 'reviewer'],
      'Workflow local de gameplay'
    );
    expect(wf.name).toBe('custom-gameplay-loop');
    expect(wf.source).toBe('local');

    const list = await ipc.listLoopWorkflows();
    expect(list.some((w) => w.name === 'custom-gameplay-loop' && w.source === 'local')).toBe(
      true
    );
  });

  it('parses /loop --workflow, --commit-on-pass, and /loop <workflow>: <prompt> variants', () => {
    expect(
      parseLoopSlashCommand('/loop --workflow custom-gameplay-loop Implementar pulo duplo')
    ).toEqual({
      workflow: 'custom-gameplay-loop',
      title: 'Implementar pulo duplo',
      prompt: 'Implementar pulo duplo',
    });

    expect(parseLoopSlashCommand('/loop worker-reviewer-critic: Corrigir câmera')).toEqual({
      workflow: 'worker-reviewer-critic',
      title: 'Corrigir câmera',
      prompt: 'Corrigir câmera',
    });

    expect(parseLoopSlashCommand('/loop Adicionar som de passos')).toEqual({
      workflow: 'worker-reviewer',
      title: 'Adicionar som de passos',
      prompt: 'Adicionar som de passos',
    });

    expect(parseLoopSlashCommand('/loop --commit-on-pass Ajustar hitbox')).toEqual({
      workflow: 'worker-reviewer',
      title: 'Ajustar hitbox',
      prompt: 'Ajustar hitbox',
      commitOnPass: true,
    });

    expect(
      parseLoopSlashCommand('/loop --workflow worker --commit-on-pass Corrigir shader')
    ).toEqual({
      workflow: 'worker',
      title: 'Corrigir shader',
      prompt: 'Corrigir shader',
      commitOnPass: true,
    });
  });

  it('executes hub-action blocks from Pi replies and includes branch + workflows in ActiveContext', async () => {
    const piSpy = vi.spyOn(ipc, 'piSendMessage').mockResolvedValueOnce({
      turn_id: 'turn-hub-action-1',
      mode: 'live',
      reply_text: [
        'Criei os cards e iniciei o loop:',
        '```hub-action',
        JSON.stringify({
          action: 'kanban_create_cards',
          cards: [
            { title: 'Card via Pi', description: 'Criado por hub-action', column_id: 'todo' },
          ],
        }),
        '```',
        '```hub-action',
        JSON.stringify({
          action: 'dispatch_loop',
          workflow: 'custom-gameplay-loop',
          title: 'Loop via Pi',
          spec_markdown: 'Implementar mecânica pedida',
        }),
        '```',
      ].join('\n'),
      tool_calls: [],
    });

    useWorkspaceStore.setState({
      chatMessages: [],
      oneShotAttachments: [],
      gitBranches: {
        is_git_repo: true,
        current_branch: 'feat/heat-bar',
        is_detached: false,
        dirty_files_count: 1,
        branches: [],
      },
      loopWorkflows: [
        { name: 'fast-worker-reviewer', source: 'preset', description: '' },
        { name: 'custom-gameplay-loop', source: 'local', description: '' },
      ],
      piSetupStatus: {
        pi_available: true,
        pi_bin: 'pi',
        first_run_completed: true,
        needs_setup: false,
        active_provider: 'opencode-go',
        active_model: 'deepseek-v4.1-flash',
        provider_ready: true,
        configured_providers: ['opencode-go'],
        providers: [],
        available_models: ['deepseek-v4.1-flash'],
      },
    });

    await useWorkspaceStore.getState().sendChatMessage('Crie um card e rode o loop');

    expect(piSpy).toHaveBeenCalledTimes(1);
    const envelope = piSpy.mock.calls[0][0];
    expect(envelope.active_context.current_branch).toBe('feat/heat-bar');
    expect(envelope.active_context.available_workflows).toEqual([
      'fast-worker-reviewer',
      'custom-gameplay-loop',
    ]);

    const state = useWorkspaceStore.getState();
    const lastMsg = state.chatMessages[state.chatMessages.length - 1];
    expect(lastMsg.tool_calls?.map((tc) => tc.name)).toEqual([
      'create_kanban_card',
      'dispatch_tchelvis_loop',
    ]);
    expect(state.kanbanBoard?.cards.some((c) => c.title === 'Card via Pi')).toBe(true);
    expect(state.loopRuns.some((r) => r.title === 'Loop via Pi')).toBe(true);

    piSpy.mockRestore();
  });

  it('ignores malformed hub-action JSON blocks safely', () => {
    const blocks = parseHubActionBlocks('```hub-action\n{bad json\n```\n```hub-action\n{"action":"kanban_create_card"}\n```');
    expect(blocks).toEqual([{ action: 'kanban_create_card' }]);
  });
});

describe('Spec 06: Git Branch Listing, Creation & Switching', () => {
  it('lists, creates, and switches branches in store and IPC mock', async () => {
    const initial = await ipc.gitListBranches();
    expect(initial.is_git_repo).toBe(true);
    expect(initial.current_branch).toBe('main');

    await expect(useWorkspaceStore.getState().createGitBranch('invalid branch!')).rejects.toThrow();

    const created = await useWorkspaceStore.getState().createGitBranch('feat/kanban-sync');
    expect(created.created).toBe(true);
    expect(created.current_branch).toBe('feat/kanban-sync');
    expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe('feat/kanban-sync');

    const switched = await useWorkspaceStore.getState().switchGitBranch('main');
    expect(switched.created).toBe(false);
    expect(switched.current_branch).toBe('main');
    expect(useWorkspaceStore.getState().gitBranches?.current_branch).toBe('main');
  });
});
