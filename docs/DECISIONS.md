# Registro de Decisões Arquiteturais (`DECISIONS.md`)

## 2026-11-23 — Sistema de Arquivos como Fonte Única da Verdade
- **Decisão:** Armazenar todos os documentos de projeto (`brainstorm/`, `world/`, `gdd/`), metadados (`.hub/project.json`) e estado de layout (`.hub/layout.json`) em arquivos Markdown + YAML/JSON comuns, sem SQLite ou Postgres.
- **Racional:** Preservar interoperabilidade direta com Git, Obsidian e VS Code sem sincronização bidirecional.

## 2026-11-23 — Corte do `BrowserPanel` na v0.x (`ACT-01`)
- **Decisão:** Remover `BrowserPanel` (child WebView nativa + canvas de anotação embutido) do escopo v0.x e movê-lo para `ROADMAP.md` como recurso futuro.
- **Racional:** Evitar a complexidade de *z-order/airspace* do GTK/WebKitGTK e limitações de WebGL2/WebGPU na v0.x. A captura visual na v0.3 usa navegador externo + colagem de imagem da área de transferência / arquivo diretamente em `one_shot_attachments`.

## 2026-11-23 — Fronteira de Adaptadores para `tchelvis loop` e `dpi-backend` (`ACT-03`)
- **Decisão:** Como `tchelvis loop` ainda está em desenvolvimento, isolar a comunicação em traits de adaptador (`TchelvisAdapter`, `PiSidecarAdapter`) com fallback local/mock quando os binários não estiverem presentes no `$PATH`.
- **Racional:** Permite desenvolver, testar e validar toda a arquitetura do Hub agora sem bloquear na estabilização final do `tchelvis loop`.

## 2026-11-23 — Desacoplamento de `git_ops.rs` e `compositor.rs` de `preview.rs` (`ACT-02`)
- **Decisão:** Extrair operações Git (`git_ops.rs`) e integração Hyprland/`grim` (`compositor.rs` via `CompositorAdapter`) de `preview.rs`.
- **Racional:** Manter `preview.rs` focado apenas em processos locais de preview, corrigir o uso de sockets Hyprland (`.socket.sock` para comandos, `.socket2.sock` somente leitura para eventos) e garantir modo degradado sem Hyprland.

## 2026-11-23 — Separação de Feature Cargo `desktop` vs. Core Testável (`default`)
- **Decisão:** Configurar `src-tauri/Cargo.toml` com `default = []` (toda a lógica de domínio, IPC handlers, PTY, watcher, Git, compositor e testes) e `desktop = ["dep:tauri", "dep:tauri-plugin-fs", "dep:tauri-build"]`.
- **Racional:** Permite compilar e executar toda a suíte `cargo test` em ambientes Linux headless sem exigir headers de desenvolvimento GTK/WebKit2GTK instalados, mantendo a integração completa Tauri v2 na feature `desktop`.

## 2026-11-25 — Integração Real com `tchelvis loop` CLI e `state.json` v1
- **Decisão:** Conectar o backend (`fs_watcher.rs`, `sidecar.rs`, `git_ops.rs`, `lib.rs`) e o frontend (`ipc.ts`, `LoopsPanel.tsx`, `workspaceStore.ts`) ao formato real do `tchelvis loop` (`state.json` `schema_version: 1`, `executions`, `report.md`, branches `loop/<workflow>-<run_id>` sem worktree persistente) e aos subcomandos CLI reais (`loop list`, `loop check`, `loop run <workflow> --input-file <abs>`, `loop stop <run_id>`), preservando fallback offline/legacy e mocks Vitest/navegador.
- **Racional:** Alinha os DTOs Rust/TypeScript em `snake_case`, suporta integração *branch-only* com fallback para a branch atual quando `default_branch` não existe (ex.: `master`), renderiza `report.md` em HTML seguro dentro do iframe sandboxed e mantém a detecção imediata de erros de inicialização via `.launch.log`.

## 2026-11-25 — Setup de Provedor no Primeiro Uso para Pi Durable (`pi`)
- **Decisão:** Conectar `ProcessPiAdapter` ao binário real `pi` (`@earendil-works/pi-coding-agent` via `pi --mode json --no-themes --no-approve --session-dir <ws>/.hub/pi-session [--continue]`), substituir o fallback padrão `dpi-backend` por `pi` (mantendo fallback de resolução para `dpi-backend` -> `pi`), e implementar o fluxo de configuração de provedor no primeiro uso (`PiSetupWizard`, pill de status no `ChatPanel`, seção em `SettingsModal` e login OAuth interativo via `TerminalPanel`).
- **Racional:** Chaves de API são gravadas de forma atômica em `~/.pi/agent/auth.json` (`0600`) sem nunca expor segredos nos DTOs nem vazar valores em logs/testes; chaves existentes de `~/.pi/agent/settings.json` são preservadas; fluxos OAuth rodam em TTY real no terminal integrado via `pi auth login <provider>`; e o usuário pode optar explicitamente pelo modo offline sem ser incomodado a cada inicialização.

## 2026-11-30 — Kanban Integrado, Workflows Locais (`tchelvis loop new`), Branches no Studio e Correção de Flicker do Browser
- **Decisão:**
  1. Persistir o quadro Kanban em `.hub/kanban.json` com escrita atômica e `EchoSuppressionCache`, expondo comandos IPC dedicados (`kanban_*`), painel Dockview (`KanbanPanel`), comando `/kanban` e bloco `hub-action` no chat para criação de cards pelo assistente.
  2. Suportar criação de workflows locais ao projeto aberto via `tchelvis loop new --stages <roles> <name>` (`.loops/workflows/<name>.toml`) no `LoopsPanel` e execução via `/loop --workflow <name>` ou `hub-action` (`dispatch_loop`) no chat.
  3. Adicionar seletor/criação de branches Git (`BranchSelector` na `PresetsBar`) usando a branch ativa do repositório como alvo de integração dos loops (`git_ops::current_branch` com fallback para `default_branch`).
  4. Eliminar flicker do `BrowserPanel` deduplicando `sync_bounds` e `set_visible` no backend (`browser_panel.rs`) e no frontend (`BrowserPanel.tsx`), aguardando medição válida via `requestAnimationFrame` antes da navegação inicial e removendo emissões redundantes de `browser://state` em `browser_sync_bounds`/`browser_set_visible`.
- **Racional:** Mantém o sistema de arquivos como fonte única da verdade, isola novos workflows no escopo do projeto aberto, garante que o trabalho subsequente e merges respeitem a branch escolhida pelo usuário e evita loops de re-renderização/airspace na child WebView do GTK/WebKitGTK.

## 2026-12-02 — UI Guiada de Criação de Loops, Responsividade em Meia Tela e Indicadores de Execução
- **Decisão:**
  1. Estender o backend Rust (`sidecar.rs`, `types.rs`, `lib.rs`) para expor metadados completos de etapas (`LoopWorkflowStageInfo`), leitura de workflows locais (`.loops/workflows/`) e globais (`~/.config/tchelvis/loops/workflows/`) com precedência `local > global > preset`, inspeção de modelos via `tchelvis loop models <workflow>` (`inspect_loop_workflow`), confirmação não-interativa (`confirm_loop_models`) e flag `--live` em `check_loop`.
  2. Reforçar a regra do `tchelvis loop new` (último estágio precisa ser portão de veredito `reviewer` ou `critic`) em `validate_workflow_stages` e no `WorkflowCreateModal`, e atualizar o fallback offline de criação para gravar `id`, `edits` e `verdict_gate` compatíveis.
  3. Adaptar o shell do Studio para janelas em metade da tela limitando larguras das gavetas proporcionalmente ao viewport (`clampDrawerSizesForViewport` + `max-width` em CSS), permitindo quebra limpa em `.presets-bar` / `.panel-toolbar` e movendo a criação de loops e workflows para modais centralizados (`LoopCreateModal`, `WorkflowCreateModal`) com seletor dinâmico de CLI/modelo por etapa.
  4. Exibir indicadores globais e locais de loop em execução (`PresetsBar`, badge na `activity-bar`, banner ao vivo com timer no `LoopsPanel` e polling de segurança de 3s enquanto houver runs em `running`).
- **Racional:** Remove o acoplamento rígido aos estágios `implement`/`review`, torna todos os presets e workflows customizados utilizáveis sem digitação manual de strings `cli:model`, impede esmagamento do painel central em tiling e mantém visibilidade contínua de loops ativos.

## 2026-12-03 — Ferramentas de Desenvolvimento In-App, Modo Neovim/Vim, Pontes MCP, Menções `@` no Chat e Localização Completa (PT/EN/CN)
- **Decisão:**
  1. **Shell e Tema `Studio Graphite`:** Introduzir o tema grafite inspirado em Zed/Linear (`studio-graphite`, preservando os 4 temas anteriores), tela inicial limpa com criação inline de projetos multi-engine (`web`, `godot4`, `love2d`, `raylib`, `bevy`, `custom`), `CommandPalette` (`Ctrl+K`) e alternância Árvore ↔ Grid com inspetor fino no Explorador.
  2. **Desenvolvimento no App sem Depender do Terminal:** Adicionar `CodeEditorPanel` com motor modal estilo Neovim (`vimEngine.ts`, números relativos, lualine e indicador flutuante no ponteiro fora do modo `INSERT` configurável via toggle switch em `SettingsModal`), `GameDataPanel` (edição visual/JSON de `data/entities.json` e `data/balance.json`), `AssetGalleryPanel` (tags e notas persistidas em `.hub/asset-tags.json`), `PlaytestPreviewPanel` (Arena Web acoplável + Native Runner multi-engine) e `ConsolePanel` na gaveta inferior junto ao Terminal PTY.
  3. **Integração MCP Local-First (`.hub/mcp.json`):** Criar `McpBridgesPanel` usando schema compatível com `mcpServers`, presets prontos para `blender-mcp` e `godot-bridge`, descoberta de ferramentas, teste com saída no Console Visual e comando `/mcp` no Chat.
  4. **Experiência de Chat com `@` e Indicador de Pensamento:** Exibir indicador de carregamento/etapa (`chatThinkingStage` + cronômetro) durante respostas e tool calls, e adicionar autocomplete `@` no compositor do Chat anexando arquivos do projeto como `project_file` e renderizando chips clicáveis que abrem o arquivo no painel adequado.
  5. **Localização 100% Paritária (PT-BR / EN / ZH-CN):** Centralizar todas as strings visíveis (incluindo etapas de pensamento na store) em `src/i18n/index.ts` com paridade garantida por teste unitário, detecção automática do idioma do sistema na primeira inicialização (`navigator.languages` + fallback `Intl`) e persistência em `localStorage`.
- **Racional:** Mantém 100% dos metadados em arquivos JSON versionáveis (`.hub/`), reduz o atrito de alternar entre terminal e ferramentas externas para projetos Web, Godot, LÖVE, Raylib, Bevy ou customizados, e elimina inconsistências de idioma na interface.

## 2026-12-05 — Integração Bidirecional de Editores, Ciclo Kanban ↔ Chat ↔ Loops, Cancelamento Lock-Free do Chat e Persistência Híbrida de UI (Bloco B)
- **Decisão:**
  1. **Sincronização Externa Unificada (`useExternalFileSync`):** Extrair `src/hooks/useExternalFileSync.ts` escutando `fs://changed` com comparação de `sha256` para suprimir ecos do próprio salvamento, recarregar automaticamente buffers limpos e exibir banner de conflito (*Recarregar do disco* / *Manter alterações*) em `MarkdownPanel`, `CodeEditorPanel` e `GameDataPanel`.
  2. **Vínculo Bidirecional Kanban ↔ Loops com Controle Manual de Colunas:** Persistir `loop_run_id` no card via `kanban_update_card` ao lançar um Loop a partir do Kanban, exibindo badge clicável de status ao vivo no card e link reverso no `LoopsPanel` (`focusCardId`), preservando movimentação manual de colunas pelo usuário.
  3. **Saídas Acionáveis Entre Painéis:** Centralizar envio de rascunhos/anexos ao Chat via `openChatWithDraft` (abrindo a gaveta direita e focando o composer), validar caminhos clicáveis em `ChatMarkdown` contra o conjunto real de arquivos do workspace (`src/lib/workspaceFileRouter.ts`), adicionar editor JSON com defaults de schema em `McpBridgesPanel`, ações rápidas no hover de respostas do assistente e abertura direta de arquivos no `BranchReviewModal`.
  4. **Cancelamento Lock-Free e Reset de Sessão no Chat (`pi_cancel_turn` & `pi_reset_session`):** Introduzir `PiCancellationHandle` (`AtomicBool` + encerramento do processo ativo via `Mutex<Option<u32>>`, sem segurar o mutex de `AppState` durante a espera) para interromper turnos `pi` e LLM local preservando o texto parcial já recebido; e implementar **Novo Chat** arquivando arquivos `.hub/pi-session/*.jsonl` em `.hub/pi-session/archive/` para iniciar sessão limpa sem perda destrutiva.
  5. **Feedback Não-Intrusivo e Persistência Híbrida (`ToastViewport` + `uiPersistence.ts`):** Adicionar fila de toasts com auto-dismiss e botão de ação opcional fora do Console, e persistir preferências globais de layout + filtros isolados por workspace em `localStorage`.
- **Racional:** Elimina silos entre os painéis do Studio, evita perda silenciosa de edições externas feitas por agentes ou trocas de branch, impede deadlocks ao cancelar turnos longos do agente e preserva o contexto de trabalho entre sessões sem poluir o repositório Git com estado efêmero de UI.

