import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  buildBalanceUpsertPlanFromChat,
  ensureDescriptionEndsWithLinkedRefs,
  extractKanbanCardFromTicket,
  hasExplicitBalanceJsonIntent,
  hasExplicitKanbanCardIntent,
  inferCollectionColumns,
  setValueAtPath,
  type JsonObject,
} from '../utils/gameDataHelpers';
import {
  collectMentionCandidates,
  isTicketFilePath,
  partitionMentionMatches,
} from '../utils/workspaceMentions';
import { ipc, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { GameDataPanel } from '../panels/GameDataPanel';
import { KanbanPanel } from '../panels/KanbanPanel';

const SAMPLE_TREE: FileTreeNode[] = [
  {
    name: 'tickets',
    rel_path: 'tickets',
    is_dir: true,
    children: [
      {
        name: 'ticket-01-thermal-dash.md',
        rel_path: 'tickets/ticket-01-thermal-dash.md',
        is_dir: false,
      },
    ],
  },
  {
    name: '.loops',
    rel_path: '.loops',
    is_dir: true,
    children: [
      {
        name: 'combat-arena',
        rel_path: '.loops/combat-arena',
        is_dir: true,
        children: [
          {
            name: 'ticket-03-boss-phases.md',
            rel_path: '.loops/combat-arena/ticket-03-boss-phases.md',
            is_dir: false,
          },
          {
            name: 'arena-rules.md',
            rel_path: '.loops/combat-arena/arena-rules.md',
            is_dir: false,
          },
        ],
      },
      {
        name: 'runs',
        rel_path: '.loops/runs',
        is_dir: true,
        children: [
          {
            name: 'run-1',
            rel_path: '.loops/runs/run-1',
            is_dir: true,
            children: [
              {
                name: 'logs',
                rel_path: '.loops/runs/run-1/logs',
                is_dir: true,
                children: [
                  {
                    name: '01-worker.log',
                    rel_path: '.loops/runs/run-1/logs/01-worker.log',
                    is_dir: false,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'data',
    rel_path: 'data',
    is_dir: true,
    children: [
      { name: 'entities.json', rel_path: 'data/entities.json', is_dir: false },
      { name: 'tick-rate.json', rel_path: 'data/tick-rate.json', is_dir: false },
    ],
  },
  {
    name: 'gdd',
    rel_path: 'gdd',
    is_dir: true,
    children: [{ name: '01-visao-geral.md', rel_path: 'gdd/01-visao-geral.md', is_dir: false }],
  },
];

describe('Two-tier @ticket & project file mention partitioning', () => {
  it('detects tickets inside tickets/ and .loops/{feature}/ while excluding internal run logs', () => {
    expect(isTicketFilePath('tickets/ticket-01-thermal-dash.md')).toBe(true);
    expect(isTicketFilePath('.loops/combat-arena/ticket-03-boss-phases.md')).toBe(true);
    expect(isTicketFilePath('.loops/combat-arena/arena-rules.md')).toBe(true);
    expect(isTicketFilePath('.loops/runs/run-1/logs/01-worker.log')).toBe(false);
    expect(isTicketFilePath('.loops/workflows/worker.toml')).toBe(false);
    expect(isTicketFilePath('data/tick-rate.json')).toBe(false);
  });

  it('always places tickets/ and .loops/{feature}/ at the top and remaining files at the end', () => {
    const candidates = collectMentionCandidates(SAMPLE_TREE);
    const result = partitionMentionMatches(candidates, 'tick');

    expect(result.tickets.map((t) => t.rel_path)).toEqual([
      '.loops/combat-arena/ticket-03-boss-phases.md',
      'tickets/ticket-01-thermal-dash.md',
      '.loops/combat-arena/arena-rules.md',
    ]);
    expect(result.otherFiles.map((f) => f.rel_path)).toEqual(['data/tick-rate.json']);
    // Strict ordering: every ticket appears before any regular project file in flat list
    expect(result.flat[result.flat.length - 1].rel_path).toBe('data/tick-rate.json');
  });
});

describe('Schema-agnostic GameData helpers & explicit Chat balance parser', () => {
  it('infers dynamic columns for custom JSON arrays without requiring hp', () => {
    const rows: JsonObject[] = [
      { id: 'mage', name: 'Mago', mana: 120, vel: 7, critico: 0.2, voador: false, stats: { int: 18 } },
      { id: 'rogue', name: 'Ladino', mana: 40, vel: 11, stealth: true },
    ];
    const cols = inferCollectionColumns(rows);
    const keys = cols.map((c) => c.key);
    expect(keys).toContain('mana');
    expect(keys).toContain('vel');
    expect(keys).toContain('critico');
    expect(keys).toContain('voador');
    expect(keys).toContain('stats');
    expect(keys).toContain('stealth');
    expect(cols.find((c) => c.key === 'stats')?.kind).toBe('complex');
    expect(cols.find((c) => c.key === 'voador')?.kind).toBe('boolean');

    const updated = setValueAtPath(rows, [0, 'stats', 'int'], 25) as JsonObject[];
    expect((updated[0].stats as JsonObject).int).toBe(25);
  });

  it('enforces explicit intent gate (never auto-triggers on casual brainstorm messages)', () => {
    expect(hasExplicitBalanceJsonIntent('hp 5, mana 10, vel 7')).toBe(false);
    expect(hasExplicitBalanceJsonIntent('e se o mago tiver hp 5, mana 10, vel 7?')).toBe(false);
    expect(hasExplicitBalanceJsonIntent('melhor subir mana para 18 e vel para 9')).toBe(false);

    expect(hasExplicitBalanceJsonIntent('cria um json com hp 5, mana 10, vel 7')).toBe(true);
    expect(hasExplicitBalanceJsonIntent('gera o arquivo de balanceamento com os valores dessa conversa')).toBe(true);
    expect(hasExplicitBalanceJsonIntent('transforma hp 5, mana 10, vel 7 em um arquivo pro Entity & Balance Editor')).toBe(true);
    expect(hasExplicitBalanceJsonIntent('/balance hp 5, mana 10, vel 7')).toBe(true);
  });

  it('consolidates brainstorm history chronologically with latest values winning', () => {
    const history = [
      { role: 'user', text: 'Mago: hp 5, mana 10, vel 7' },
      { role: 'assistant', text: 'Parece frágil, quer aumentar mana?' },
      { role: 'user', text: 'Mago: mana 18, critico 0.15' },
    ];
    const plan = buildBalanceUpsertPlanFromChat(
      'agora gera o json com os valores que fechamos nessa conversa',
      history,
      [],
      ['data/entities.json']
    );
    expect(plan).not.toBeNull();
    expect(plan?.usedSessionHistory).toBe(true);
    expect(plan?.path).toBe('data/mago.json');
    expect(Array.isArray(plan?.data)).toBe(true);
    const first = (plan?.data as Array<Record<string, unknown>>)[0];
    expect(first.hp).toBe(5);
    expect(first.mana).toBe(18);
    expect(first.vel).toBe(7);
    expect(first.critico).toBe(0.15);
  });

  it('extracts Kanban card title, description, priority, tags, and appends @ticket link at end', () => {
    expect(hasExplicitKanbanCardIntent('monta um card no kanban para @tickets/ticket-01-thermal-dash.md')).toBe(true);
    const md = `---\ntitle: Dash Térmico\npriority: high\ntags: [gameplay, physics]\n---\n\n# Dash Térmico\n\nUsar swept AABB para evitar clipping em quinas.\n`;
    const draft = extractKanbanCardFromTicket(
      'tickets/ticket-01-thermal-dash.md',
      md,
      'monta um card no kanban para @tickets/ticket-01-thermal-dash.md',
      [
        { id: 'backlog', title: 'Backlog' },
        { id: 'todo', title: 'To Do' },
      ]
    );
    expect(draft.title).toBe('Dash Térmico');
    expect(draft.priority).toBe('high');
    expect(draft.labels).toEqual(expect.arrayContaining(['gameplay', 'physics']));
    expect(draft.linked_files).toEqual(['tickets/ticket-01-thermal-dash.md']);
    expect(draft.description.endsWith('@tickets/ticket-01-thermal-dash.md')).toBe(true);

    expect(
      ensureDescriptionEndsWithLinkedRefs('Resumo curto', ['tickets/t1.md'])
    ).toBe('Resumo curto\n\n@tickets/t1.md');
  });
});

describe('UI & Store Integration: Dynamic GameDataPanel, Chat flows, and Kanban @ticket mentions', () => {
  beforeEach(async () => {
    await useWorkspaceStore.getState().openWorkspace('/tmp/test-studio');
    useWorkspaceStore.setState({
      chatMessages: [],
      oneShotAttachments: [],
      isSendingChat: false,
      chatBackendMode: 'cloud',
      piSetupStatus: {
        pi_available: true,
        pi_bin: 'pi',
        first_run_completed: true,
        needs_setup: false,
        active_provider: null,
        active_model: null,
        provider_ready: false,
        configured_providers: [],
        providers: [],
        available_models: [],
      },
      pendingPanelRequest: null,
    });
  });

  it('renders custom JSON fields (mana, vel, nested stats) in GameDataPanel and lets users add custom columns', async () => {
    await ipc.writeMarkdownFile(
      'data/custom-rpg.json',
      JSON.stringify(
        [
          {
            id: 'mage_1',
            name: 'Arquimago',
            hp: 5,
            mana: 10,
            vel: 7,
            resistencias: { fogo: 0.4, gelo: 0.2 },
          },
        ],
        null,
        2
      )
    );
    await useWorkspaceStore.getState().refreshFileTree();

    render(
      <GameDataPanel
        params={{ relPath: 'data/custom-rpg.json' }}
        api={{} as never}
        containerApi={{} as never}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('gamedata-dynamic-table')).toBeTruthy();
    });

    // Custom keys appear directly in the table header
    expect(screen.getByText('mana')).toBeTruthy();
    expect(screen.getByText('vel')).toBeTruthy();
    expect(screen.getByText('resistencias')).toBeTruthy();

    // Add a new custom field live from the UI
    fireEvent.click(screen.getByTestId('gamedata-add-column-btn'));
    const form = screen.getByTestId('gamedata-add-field-form');
    const nameInput = form.querySelector('input[type="text"]') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'sorte' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(screen.getByText('sorte')).toBeTruthy();
    });
  });

  it('chat brainstorm does not auto-create JSON, then explicit request generates JSON from session history & opens editor', async () => {
    const store = useWorkspaceStore.getState();

    // 1. Casual brainstorm -> must NOT open gamedata or run gamedata_upsert
    await store.sendChatMessage('Pensei em um Arqueiro: hp 5, mana 10, vel 7');
    expect(useWorkspaceStore.getState().pendingPanelRequest).toBeNull();

    // 2. Refine values in same session
    await useWorkspaceStore.getState().sendChatMessage('Arqueiro: vel 12, critico 0.25');
    expect(useWorkspaceStore.getState().pendingPanelRequest).toBeNull();

    // 3. Explicit request to generate JSON from session conversation
    await useWorkspaceStore
      .getState()
      .sendChatMessage('Agora gera o arquivo JSON de balanceamento com os valores dessa conversa');

    const afterState = useWorkspaceStore.getState();
    expect(afterState.pendingPanelRequest?.panelType).toBe('gamedata');
    const createdPath = afterState.pendingPanelRequest?.params?.relPath as string;
    expect(createdPath).toBe('data/arqueiro.json');

    const saved = await ipc.readMarkdownFile(createdPath);
    const parsed = JSON.parse(saved.content) as Array<Record<string, unknown>>;
    expect(parsed[0].hp).toBe(5);
    expect(parsed[0].mana).toBe(10);
    expect(parsed[0].vel).toBe(12);
    expect(parsed[0].critico).toBe(0.25);
  });

  it('chat @ticket + explicit Kanban card request creates card with ticket title, tags, linked_files, and trailing @ticket in description', async () => {
    const beforeCount = useWorkspaceStore.getState().kanbanBoard?.cards.length ?? 0;

    await useWorkspaceStore
      .getState()
      .sendChatMessage('Monta um card no kanban para @tickets/ticket-01-thermal-dash.md');

    const afterState = useWorkspaceStore.getState();
    const cards = afterState.kanbanBoard?.cards ?? [];
    expect(cards.length).toBe(beforeCount + 1);
    const created = cards[cards.length - 1];
    expect(created.title).toContain('Dash Térmico');
    expect(created.priority).toBe('high');
    expect(created.labels).toEqual(expect.arrayContaining(['gameplay', 'physics', 'dash']));
    expect(created.linked_files).toContain('tickets/ticket-01-thermal-dash.md');
    expect(created.description.trim().endsWith('@tickets/ticket-01-thermal-dash.md')).toBe(true);
    expect(afterState.pendingPanelRequest?.panelType).toBe('kanban');
  });

  it('Kanban card description detects @tick... prioritizing tickets/ and .loops/{feature}/ on top and attaches selected ticket', async () => {
    render(<KanbanPanel params={{}} api={{} as never} containerApi={{} as never} />);

    // Click first card to open edit form
    const firstCardTitle = useWorkspaceStore.getState().kanbanBoard?.cards[0]?.title;
    expect(firstCardTitle).toBeTruthy();
    fireEvent.click(screen.getByText(firstCardTitle!));

    const textarea = screen.getByTestId('kanban-edit-description') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: 'Revisar @tick', selectionStart: 'Revisar @tick'.length },
    });

    const popover = await waitFor(() => screen.getByTestId('kanban-mention-popover'));

    expect(within(popover).getByTestId('kanban-mention-tickets-group')).toBeTruthy();
    const options = within(popover).getAllByRole('option');
    expect(options.length).toBeGreaterThanOrEqual(3);
    // First options must come from tickets/ and .loops/combat-arena/
    expect(options[0].textContent).toContain('ticket-');

    // Select the first ticket via mouseDown
    fireEvent.mouseDown(options[0]);
    expect(textarea.value).toMatch(/@(?:\.loops\/combat-arena\/|tickets\/)ticket-/);
  });
});
