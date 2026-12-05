import type { Locale } from '../i18n';
import type { KanbanColumn } from '../types/ipc';

export type ManualCategoryId =
  | 'loops'
  | 'kanban'
  | 'gamedata'
  | 'playtest'
  | 'mcp'
  | 'workspace';

export interface ManualCapabilityItem {
  id: string;
  category: ManualCategoryId;
  title: Record<Locale, string>;
  summary: Record<Locale, string>;
  slashCommand?: string;
  hubAction?: string;
  examplePrompt: Record<Locale, string>;
}

export interface StudioManualContext {
  workspaceName?: string | null;
  engine?: string | null;
  currentBranch?: string | null;
  availableWorkflows?: string[];
  kanbanColumns?: KanbanColumn[];
  latestLoop?: { run_id: string; status: string; title: string } | null;
  openTabs?: string[];
}

export const MANUAL_CATEGORIES: Array<{
  id: ManualCategoryId;
  label: Record<Locale, string>;
}> = [
  {
    id: 'loops',
    label: { 'pt-BR': 'Loops (Tchelvis)', en: 'Loops (Tchelvis)', 'zh-CN': 'Loops (Tchelvis)' },
  },
  {
    id: 'kanban',
    label: { 'pt-BR': 'Kanban & Boards', en: 'Kanban & Boards', 'zh-CN': '看板与列' },
  },
  {
    id: 'gamedata',
    label: { 'pt-BR': 'Balanceamento & Dados', en: 'Balance & GameData', 'zh-CN': '数值与数据' },
  },
  {
    id: 'playtest',
    label: { 'pt-BR': 'Playtest & Assets', en: 'Playtest & Assets', 'zh-CN': '试玩与资源' },
  },
  {
    id: 'mcp',
    label: { 'pt-BR': 'MCP & Bridges', en: 'MCP & Bridges', 'zh-CN': 'MCP 与桥接' },
  },
  {
    id: 'workspace',
    label: { 'pt-BR': 'Arquivos & Painéis', en: 'Files & Panels', 'zh-CN': '文件与面板' },
  },
];

export const STUDIO_MANUAL_ITEMS: ManualCapabilityItem[] = [
  {
    id: 'loop-dispatch',
    category: 'loops',
    title: {
      'pt-BR': 'Iniciar novo Loop autônomo',
      en: 'Start a new autonomous Loop',
      'zh-CN': '启动新的自主 Loop',
    },
    summary: {
      'pt-BR': 'Dispara um workflow do Tchelvis (ex.: worker-reviewer, planner-worker-reviewer, worker) a partir de HEAD, branch específica (--from-ref) ou com --commit-on-pass.',
      en: 'Dispatches a Tchelvis workflow (e.g. worker-reviewer, planner-worker-reviewer, worker) from HEAD, a specific branch (--from-ref), or with --commit-on-pass.',
      'zh-CN': '从 HEAD、指定分支 (--from-ref) 或启用 --commit-on-pass 启动 Tchelvis 工作流。',
    },
    slashCommand: '/loop [workflow:] [--commit-on-pass] <spec>',
    hubAction: 'dispatch_loop',
    examplePrompt: {
      'pt-BR': 'Inicie um loop worker-reviewer para ajustar o dash térmico sem atravessar quinas.',
      en: 'Start a worker-reviewer loop to fix thermal dash corner clipping.',
      'zh-CN': '启动 worker-reviewer 循环修复冲刺穿墙问题。',
    },
  },
  {
    id: 'loop-inspect-resume',
    category: 'loops',
    title: {
      'pt-BR': 'Inspecionar e retomar Loops (ESCALATE / ERROR)',
      en: 'Inspect & resume Loops (ESCALATE / ERROR)',
      'zh-CN': '检查并恢复 Loop (ESCALATE / ERROR)',
    },
    summary: {
      'pt-BR': 'Lê diagnóstico estruturado (`tchelvis loop inspect --json`), artefatos (`review.md`) e retoma nativamente com ciclos extras (`--extra-cycles`), estágio inicial (`--from-stage`) e nota (`--note`).',
      en: 'Reads structured diagnostics (`tchelvis loop inspect --json`), artifacts (`review.md`), and resumes natively with `--extra-cycles`, `--from-stage`, and `--note`.',
      'zh-CN': '读取结构化诊断 (`inspect --json`) 与产物，并原生支持增量周期、阶段和备注恢复。',
    },
    hubAction: 'inspect_loop / resume_loop',
    examplePrompt: {
      'pt-BR': 'Inspecione o último loop escalado e retome com +2 ciclos focando na colisão swept AABB.',
      en: 'Inspect the latest escalated loop and resume with +2 cycles focusing on swept AABB collision.',
      'zh-CN': '检查最新的 ESCALATE 循环并增加 2 个周期继续执行。',
    },
  },
  {
    id: 'kanban-cards',
    category: 'kanban',
    title: {
      'pt-BR': 'Criar e organizar cards no Kanban',
      en: 'Create and organize Kanban cards',
      'zh-CN': '创建与管理看板卡片',
    },
    summary: {
      'pt-BR': 'Adiciona cards com prioridade, tags e arquivos vinculados em qualquer coluna existente do board.',
      en: 'Creates cards with priority, labels, and linked files in any existing board column.',
      'zh-CN': '在任意现有列中创建带优先级、标签和关联文件的卡片。',
    },
    slashCommand: '/kanban [coluna] <título> | <descrição>',
    hubAction: 'kanban_create_cards',
    examplePrompt: {
      'pt-BR': 'Crie 3 cards no Kanban para balancear inimigos, ajustar HUD de calor e testar o boss.',
      en: 'Create 3 Kanban cards for enemy balance, heat HUD polish, and boss playtest.',
      'zh-CN': '创建 3 张看板卡片用于敌人数值平衡、热量 HUD 和 Boss 试玩。',
    },
  },
  {
    id: 'kanban-columns',
    category: 'kanban',
    title: {
      'pt-BR': 'Adicionar ou excluir colunas (boards) do Kanban',
      en: 'Add or delete Kanban columns (boards)',
      'zh-CN': '新增或删除看板列',
    },
    summary: {
      'pt-BR': 'Personalize o fluxo criando novas colunas (ex.: QA, Playtest, Polimento) ou removendo colunas obsoletas junto com seus cards.',
      en: 'Customize your pipeline by creating new columns (e.g. QA, Playtest, Polish) or removing obsolete ones along with their cards.',
      'zh-CN': '通过新增自定义列或删除旧列及其卡片来定制流程。',
    },
    hubAction: 'kanban_create_column / kanban_delete_column',
    examplePrompt: {
      'pt-BR': 'Crie uma nova coluna "Playtest QA" no Kanban e adicione um card de validação lá.',
      en: 'Create a new "Playtest QA" Kanban column and add a verification card to it.',
      'zh-CN': '在看板中新建 "Playtest QA" 列并添加验证卡片。',
    },
  },
  {
    id: 'balance-editor',
    category: 'gamedata',
    title: {
      'pt-BR': 'Balance Editor (JSON / tabelas de atributos)',
      en: 'Balance Editor (JSON / attribute tables)',
      'zh-CN': '数值平衡编辑器 (JSON / 属性表)',
    },
    summary: {
      'pt-BR': 'Edita qualquer JSON customizado (colunas dinâmicas, campos extras e objetos aninhados) e transforma atributos soltos (ou valores consolidados de uma conversa de brainstorm) em arquivo JSON em `data/` quando solicitado explicitamente.',
      en: 'Edits any custom JSON (dynamic columns, custom fields, and nested objects) and converts loose attributes (or values consolidated from a brainstorm session) into a JSON file in `data/` when explicitly requested.',
      'zh-CN': '编辑任意自定义 JSON（动态列、自定义字段与嵌套对象），并在明确要求时将散落数值或讨论记录转为 `data/` 中的 JSON 文件。',
    },
    slashCommand: '/balance [arquivo.json] <atributos>',
    hubAction: 'gamedata_upsert / open_panel (gamedata)',
    examplePrompt: {
      'pt-BR': 'Transforme hp 5, mana 10, vel 7, critico 0.15 em um arquivo JSON compatível com o Entity & Balance Editor.',
      en: 'Turn hp 5, mana 10, vel 7, crit 0.15 into a JSON file compatible with the Entity & Balance Editor.',
      'zh-CN': '将 hp 5, mana 10, vel 7 转换为适配数值平衡编辑器的 JSON 文件。',
    },
  },
  {
    id: 'playtest-flow',
    category: 'playtest',
    title: {
      'pt-BR': 'Playtest interativo e geração de referências (/flow)',
      en: 'Interactive Playtest & reference generation (/flow)',
      'zh-CN': '交互式试玩与参考图生成 (/flow)',
    },
    summary: {
      'pt-BR': 'Abre o Playtest para testar builds, capturar screenshots anotados e gerar arte conceitual direto para `assets/` ou `brainstorm/img/`.',
      en: 'Opens Playtest to test builds, capture annotated screenshots, and generate concept references into `assets/` or `brainstorm/img/`.',
      'zh-CN': '打开试玩面板测试构建、截取标注画面或生成概念参考图。',
    },
    slashCommand: '/flow [caminho.png] <prompt>',
    hubAction: 'open_panel (preview / assets)',
    examplePrompt: {
      'pt-BR': 'Abra o painel de Playtest e liste o que devo testar no combate térmico.',
      en: 'Open the Playtest panel and list what to verify in thermal combat.',
      'zh-CN': '打开试玩面板并列出热能战斗测试清单。',
    },
  },
  {
    id: 'mcp-bridges',
    category: 'mcp',
    title: {
      'pt-BR': 'Ferramentas MCP (Blender, Godot Bridge, Custom)',
      en: 'MCP Tools (Blender, Godot Bridge, Custom)',
      'zh-CN': 'MCP 工具 (Blender, Godot Bridge, 自定义)',
    },
    summary: {
      'pt-BR': 'Invoca ferramentas de servidores MCP configurados em `.hub/mcp.json` para inspecionar cenas 3D, árvores de nós Godot ou exportar assets.',
      en: 'Invokes tools from MCP servers configured in `.hub/mcp.json` to inspect 3D scenes, Godot node trees, or export assets.',
      'zh-CN': '调用 `.hub/mcp.json` 中配置的 MCP 服务器工具检查场景或导出资源。',
    },
    slashCommand: '/mcp <servidor>.<tool> [json]',
    hubAction: 'open_panel (mcp)',
    examplePrompt: {
      'pt-BR': '/mcp godot-bridge.get_scene_tree {}',
      en: '/mcp godot-bridge.get_scene_tree {}',
      'zh-CN': '/mcp godot-bridge.get_scene_tree {}',
    },
  },
  {
    id: 'workspace-files',
    category: 'workspace',
    title: {
      'pt-BR': 'Referenciar arquivos (@arquivo) e abrir painéis',
      en: 'Reference files (@file) & open Studio panels',
      'zh-CN': '引用文件 (@文件) 与打开面板',
    },
    summary: {
      'pt-BR': 'Use `@caminho/do/arquivo` para anexar qualquer arquivo do workspace ao contexto e peça para abrir `kanban`, `loops`, `gamedata`, `preview`, `assets`, `mcp` ou `terminal`.',
      en: 'Use `@path/to/file` to attach workspace files to context and ask to open `kanban`, `loops`, `gamedata`, `preview`, `assets`, `mcp`, or `terminal`.',
      'zh-CN': '使用 `@路径/文件` 附加工作区文件并随时请求打开任意 Studio 面板。',
    },
    slashCommand: '/help · @arquivo',
    hubAction: 'open_panel',
    examplePrompt: {
      'pt-BR': 'Analise @gdd/01-visao-geral.md e crie um plano de tarefas no Kanban.',
      en: 'Review @gdd/01-visao-geral.md and create a task plan on the Kanban board.',
      'zh-CN': '分析 @gdd/01-visao-geral.md 并在看板中创建任务计划。',
    },
  },
  {
    id: 'git-workflow',
    category: 'workspace',
    title: {
      'pt-BR': 'Git: commit, criar/trocar branch e merge na main',
      en: 'Git: commit, create/switch branch & merge into main',
      'zh-CN': 'Git：提交、创建/切换分支并合并到主分支',
    },
    summary: {
      'pt-BR': 'Permite commitar alterações pendentes, criar ou trocar de branch, revisar o diff e mergear uma branch na `main` (com auto-stash opcional) direto pelo chat.',
      en: 'Commit pending edits, create or switch branches, review branch diffs, and merge a branch into `main` (with optional auto-stash) directly from chat.',
      'zh-CN': '直接在聊天中提交更改、创建或切换分支、查看差异并将分支合并到 `main`。',
    },
    slashCommand: '/commit <msg> · /branch <nome> · /merge [branch] [--stash] · /git delete <branch> · /git status',
    hubAction: 'git_commit / git_create_branch / git_switch_branch / git_merge_branch / git_delete_branch',
    examplePrompt: {
      'pt-BR': 'Faça commit das alterações atuais com mensagem "feat: ajusta dash" e faça merge na main.',
      en: 'Commit current changes with message "feat: tune dash" and merge into main.',
      'zh-CN': '提交当前更改并合并到 main 分支。',
    },
  },
];

export function buildStudioManualSystemPrompt(ctx: StudioManualContext): string {
  const columnsDesc =
    ctx.kanbanColumns && ctx.kanbanColumns.length > 0
      ? ctx.kanbanColumns.map((c) => `${c.id} (${c.title})`).join(', ')
      : 'backlog, todo, in_progress, review, done';
  const workflowsDesc =
    ctx.availableWorkflows && ctx.availableWorkflows.length > 0
      ? ctx.availableWorkflows.join(', ')
      : 'worker-reviewer, planner-worker-reviewer, worker';
  const latestLoopDesc = ctx.latestLoop
    ? `${ctx.latestLoop.run_id} (${ctx.latestLoop.status}) — ${ctx.latestLoop.title}`
    : 'none';

  return [
    'You are the Tchelvis Game Studio AI Assistant operating inside an integrated game-development workspace.',
    `Workspace: ${ctx.workspaceName || 'current'} | Engine: ${ctx.engine || 'web'} | Git branch: ${ctx.currentBranch || 'main'}`,
    `Active Kanban columns: ${columnsDesc}`,
    `Available Tchelvis workflows: ${workflowsDesc}`,
    `Latest loop run: ${latestLoopDesc}`,
    ctx.openTabs && ctx.openTabs.length > 0 ? `Open tabs: ${ctx.openTabs.join(', ')}` : '',
    '',
    'STUDIO CAPABILITIES (execute actions by emitting one or more ```hub-action JSON blocks):',
    '1. Kanban cards (when creating a card from a ticket linked via `@tickets/...` or `@.loops/{feature}/...`, derive title, concise description, priority, and labels/tags from the ticket content, include the path(s) in `linked_files`, AND always end `description` with `@<ticket_path>`):',
    '```hub-action',
    '{"action":"kanban_create_cards","cards":[{"title":"Task title","description":"Details\\n\\n@tickets/ticket-01.md","column_id":"todo","priority":"high","labels":["gameplay"],"linked_files":["tickets/ticket-01.md"]}]}',
    '```',
    '2. Kanban columns (add/delete boards):',
    '```hub-action',
    '{"action":"kanban_create_column","title":"Playtest QA"}',
    '```',
    '```hub-action',
    '{"action":"kanban_delete_column","column_id":"backlog"}',
    '```',
    '3. Create or update an Entity & Balance Editor JSON file in `data/` (STRICT RULE: NEVER emit `gamedata_upsert` automatically during casual brainstorming just because numbers/attributes were mentioned. Emit it ONLY when the user EXPLICITLY asks to create, generate, convert, or save a JSON/balance file. If the user asks to generate it from the session conversation/brainstorm, review the full session history and consolidate the latest agreed-upon keys and values into custom-field-friendly JSON):',
    '```hub-action',
    '{"action":"gamedata_upsert","path":"data/custom-entities.json","mode":"create","open_editor":true,"data":[{"id":"mage","name":"Mage","hp":5,"mana":10,"vel":7}]}',
    '```',
    '4. Start a Tchelvis loop (supports from_head, from_ref, and commit_on_pass):',
    '```hub-action',
    '{"action":"dispatch_loop","workflow":"worker-reviewer","title":"Short title","spec_markdown":"Markdown spec","max_cycles":3,"from_head":true,"commit_on_pass":false}',
    '```',
    '5. Inspect a loop run (structured diagnostics, artifacts, logs):',
    '```hub-action',
    '{"action":"inspect_loop","run_id":"run-id-here"}',
    '```',
    '6. Resume a stopped/escalated/failed loop natively:',
    '```hub-action',
    '{"action":"resume_loop","run_id":"run-id-here","extra_cycles":2,"from_stage":"implement","note":"Focus on swept AABB"}',
    '```',
    '7. Open any Studio panel (`kanban`, `loops`, `gamedata`, `preview`, `assets`, `mcp`, `browser`, `terminal`, optionally passing `relPath`):',
    '```hub-action',
    '{"action":"open_panel","panel":"gamedata","relPath":"data/entities.json"}',
    '```',
    '8. Commit pending Git changes on the current branch:',
    '```hub-action',
    '{"action":"git_commit","message":"feat: implement dash mission","stage_all":true}',
    '```',
    '9. Create and switch to a new Git branch (optional `from_ref`):',
    '```hub-action',
    '{"action":"git_create_branch","branch":"feat/new-mechanic","from_ref":"main"}',
    '```',
    '10. Switch to an existing Git branch:',
    '```hub-action',
    '{"action":"git_switch_branch","branch":"main"}',
    '```',
    '11. Merge a feature/loop branch into `main` (set `stash_dirty: true` if uncommitted changes need auto-stash; you can emit `git_commit` before `git_merge_branch` in the same reply to commit pending work first):',
    '```hub-action',
    '{"action":"git_merge_branch","branch":"dash-mission","stash_dirty":false}',
    '```',
    '12. Open and inspect the diff of a branch compared to `main`:',
    '```hub-action',
    '{"action":"git_diff_branch","branch":"dash-mission"}',
    '```',
    '13. Safely delete a clean/merged local branch (`git branch -d`, refuses unmerged or protected branches):',
    '```hub-action',
    '{"action":"git_delete_branch","branch":"dash-mission"}',
    '```',
    'Only emit ```hub-action blocks when the user asks you to perform a concrete Studio action; otherwise answer directly and concisely.',
  ]
    .filter(Boolean)
    .join('\n');
}

export function renderChatHelpMarkdown(locale: Locale, ctx: StudioManualContext): string {
  const header =
    locale === 'pt-BR'
      ? '### Manual de Capacidades — Tchelvis Game Studio'
      : locale === 'zh-CN'
        ? '### Tchelvis Game Studio 能力手册'
        : '### Tchelvis Game Studio — Capabilities Manual';

  const intro =
    locale === 'pt-BR'
      ? 'Posso operar diretamente os painéis e ferramentas do Studio via comandos `/` ou instruções em linguagem natural:'
      : locale === 'zh-CN'
        ? '我可以通过 `/` 快捷命令或自然语言直接操作 Studio 的面板与工具：'
        : 'I can operate Studio panels and tools directly via `/` slash commands or natural language:';

  const columnsLine =
    ctx.kanbanColumns && ctx.kanbanColumns.length > 0
      ? ctx.kanbanColumns.map((c) => `\`${c.id}\` (${c.title})`).join(', ')
      : '`backlog`, `todo`, `in_progress`, `review`, `done`';

  const workflowsLine =
    ctx.availableWorkflows && ctx.availableWorkflows.length > 0
      ? ctx.availableWorkflows.map((w) => `\`${w}\``).join(', ')
      : '`worker-reviewer`, `planner-worker-reviewer`, `worker`';

  const bullets = STUDIO_MANUAL_ITEMS.map((item) => {
    const cmd = item.slashCommand ? ` · \`${item.slashCommand}\`` : '';
    const act = item.hubAction ? ` · ação: \`${item.hubAction}\`` : '';
    return `- **${item.title[locale]}**${cmd}${act}\n  ${item.summary[locale]}`;
  }).join('\n');

  const statusHeading =
    locale === 'pt-BR'
      ? '#### Contexto atual do Workspace'
      : locale === 'zh-CN'
        ? '#### 当前工作区上下文'
        : '#### Current Workspace Context';

  const tip =
    locale === 'pt-BR'
      ? '> Dica: clique no botão **Manual** no topo do Chat para navegar por categoria e testar exemplos com 1 clique.'
      : locale === 'zh-CN'
        ? '> 提示：点击聊天顶部的 **手册** 按钮可按分类浏览并一键插入示例。'
        : '> Tip: click the **Manual** button in the Chat header to browse by category and insert examples in 1 click.';

  return [
    header,
    '',
    intro,
    '',
    bullets,
    '',
    statusHeading,
    `- **Kanban**: ${columnsLine}`,
    `- **Workflows**: ${workflowsLine}`,
    ctx.latestLoop ? `- **Loop recente**: \`${ctx.latestLoop.run_id}\` (${ctx.latestLoop.status})` : '',
    '',
    tip,
  ]
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}
