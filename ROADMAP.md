# Roadmap — Tchelvis Studio (Game Dev Hub)

## Milestones Ativos (v0.1 – v0.5)

### v0.1 — Núcleo, Docking, Markdown & Terminal
- Setup do projeto Tauri v2 + React/TypeScript/Vite (`dockview-react`, `@codemirror/*`, `@xterm/xterm`, `zustand`).
- `workspace.rs`: abertura/troca de projetos, lock de instância única por workspace (`.hub/hub.lock`), `recent.json`, validação canônica contra *path traversal* e escopos separados (`FsScope` + `asset://`).
- `fs_watcher.rs`: observação de arquivos com filtros de ruído, debounce e supressão de eco por SHA-256.
- `MarkdownPanel.tsx` + `markdownIndex.ts`: editor `@codemirror/*` com `[[wikilinks]]`, preview com imagens locais via `asset://`, rastreamento de buffers *dirty* e banner de conflito externo.
- `TerminalPanel.tsx` + `pty.rs`: terminal embutido via `portable-pty` com repasse de atalhos do Hub.

### v0.2 — Sidecar Persistente (`Pi Durable`), Skill Inicial & Lentes
- `sidecar.rs` (`PiSidecarAdapter`): ciclo de vida de process group, socket autenticado em `$XDG_RUNTIME_DIR/game-hub/<pid>.sock`, envio de `AmbientEnvelope` (`dirty_files`, `one_shot_attachments`) e fallback offline quando `dpi-backend` não estiver no `$PATH`.
- `ChatPanel.tsx`: stream de chat, badges de subagentes, blocos recolhíveis de tool calls e chips *one-shot*.
- `CustomLensPanel.tsx`: renderização de `.hub/views/<lens_id>.html` em `<iframe sandbox="allow-scripts">` com CSP restritiva e ponte `postMessage` read-only validada por `event.source`.
- `defaults/`: `config.toml`, `hyprland-rules.example.conf` e skill `init-game-project`.

### v0.3 — Captura Visual via Clipboard e Arquivos
- Fluxo de captura via navegador externo + screenshot do SO / colagem da área de transferência (`Ctrl+V`) ou seleção de arquivo direto nos `one_shot_attachments` do `ChatPanel.tsx`.
- Armazenamento em `.hub/captures/` com monitoramento de cota de 200 MiB.

### v0.4 — Loops (`Tchelvis-Supervisor`), Preview Flutuante & Git Ops
- `LoopsPanel.tsx` + `TchelvisAdapter`: leitura atômica/cache de `.loops/runs/*/state.json`, reconciliação offline via `.hub-notified` e visualização sandboxed de `report.html`.
- `preview.rs`: servidor Vite dinâmico (porta TCP livre + healthcheck HTTP) com `PreviewLightbox.tsx` (16:9, fallback navegador externo) e launcher Godot 4 CLI com cache CoW (`cp --reflink=auto`).
- `compositor.rs`: `CompositorAdapter` com backend opcional Hyprland (`.socket.sock` + `.socket2.sock` + `grim -g` com escala HiDPI) e modo degradado sem Hyprland.
- `git_ops.rs`: verificação de colisões com working tree suja, `git stash` opcional, merge na `default_branch`, limpeza e listagem de worktrees órfãos.

### v0.5 — Desenvolvimento de Jogos In-App, Modo Neovim, Pontes MCP & Localização Completa
- **Redesign Zed / Linear / Obsidian / Allusion & Tema `Studio Graphite`:** Novo tema escuro grafite (somando 5 temas embutidos), tela inicial redesenhada com criação inline multi-engine (Web/Three.js, Godot 4, LÖVE2D, Raylib, Bevy, Custom), `CommandPalette.tsx` (`Ctrl+K`) e Explorador com alternância rápida Árvore ↔ Grid + inspetor fino.
- **Editor de Código Poliglota com Modo Neovim/Vim (`CodeEditorPanel.tsx` + `vimEngine.ts`):** Edição direta de TS/JS, GDScript, Lua, Rust, C/C++, Zig, GLSL, JSON e TOML com modo modal Vim (`NORMAL`, `INSERT`, `VISUAL`, `COMMAND`), números relativos, lualine e indicador flutuante no ponteiro fora do modo `INSERT` configurável via toggle switch nas Configurações.
- **Editor Visual de Dados (`GameDataPanel.tsx`) & Galeria de Assets (`AssetGalleryPanel.tsx`):** Tabelas visuais e controles de balanceamento para `data/entities.json` / `data/balance.json` (com alternância visual ↔ JSON bruto), e galeria de assets com tags persistidas em `.hub/asset-tags.json`, notas e filtros por formato/tag.
- **Playtest Acoplável, Runner Nativo & Console Visual (`PlaytestPreviewPanel.tsx` + `ConsolePanel.tsx`):** Arena Web jogável sincronizada com dados JSON e runner nativo para Godot 4, LÖVE2D, Raylib, Bevy e comandos customizados, integrados ao Console Visual filtrável na gaveta inferior.
- **Pontes MCP (`McpBridgesPanel.tsx`):** Gerenciamento de servidores MCP em `.hub/mcp.json` (`stdio`, `SSE`, `Streamable HTTP`) com presets prontos para **Blender MCP** e **Godot Bridge**, descoberta de ferramentas e comando `/mcp` no Chat.
- **Chat Assistido Evoluído & Tradução 100% PT/EN/CN:** Indicador animado de pensamento/streaming por etapa, linkagem `@` de arquivos do projeto com autocomplete e chips clicáveis, e tradução completa da interface para `pt-BR`, `en` e `zh-CN` com detecção automática do idioma do sistema na primeira inicialização.

---

## Marcos Futuros (Pós-v0.5)

### 1. Empacotamento Flatpak & Suporte a Windows
- Disponibilizar build oficial em Flatpak e instalador nativo para Windows mantendo paridade com os canais Stable e Nightly.

### 2. Transporte MCP Nativo no Backend Rust
- Expandir a ponte MCP no backend Tauri (`src-tauri`) para spawn real de processos `stdio` e cliente HTTP/SSE persistente compartilhado diretamente com turnos do agente `pi`.

### 3. Expansão do Browser Integrado & Captura Multi-Compositor
- Evoluir `BrowserPanel` e captura visual para Wayland genérico (além de Hyprland/`grim`) e anotações avançadas enviadas ao Chat.

---

## Próximos Passos — Coesão, Integração & Polimento de UX

Plano consolidado a partir da auditoria de produto e UX do Studio. Os **Blocos A (Quick Wins)** e **B (Ganhos de Integração)** já foram implementados; o **Bloco C** fica registrado abaixo para execução futura.

### Bloco A — Quick Wins (Concluído)
- [x] **A1:** Corrigida abertura de arquivos alterados no `LoopsPanel` (`relPath` + roteamento unificado) e abertura direta do modal `+ New Loop` em 1 clique a partir do drawer esquerdo.
- [x] **A2:** `Ctrl+S` do `GameDataPanel` restrito ao painel ativo/focado e atalhos globais (`Ctrl/Cmd+B/L/J`, `F5`) protegidos contra modais abertos e foco dentro do Neovim PTY.
- [x] **A3:** Removidos paths hardcoded do projeto demo (`forja-knight.jpg`, `data/entities.json`), limpeza completa em `closeWorkspace` e starter prompts do Chat adaptados ao projeto/engine real.
- [x] **A4:** Pastas ocultas/cache (`.godot`, `.hub`, `.git`, `node_modules`, `target`) ocultadas por padrão no Explorer com toggle rápido de visibilidade e confirmação inline antes de excluir arquivos.
- [x] **A5:** Removido botão duplicado de Settings na topbar, CTA principal alinhado à engine (`Run Godot` / `Playtest`), versão dinâmica em `SettingsModal` e eliminação de strings PT-BR hardcoded em `McpBridgesPanel`, `MarkdownPanel`, `LoopsPanel`, `GameDataPanel` e slash commands.
- [x] **A6:** Colunas do Kanban mais compactas com empty state e barra de atalhos (`j`/`k`, `[`/`]`, `Enter`), status real de conexão MCP no Chat (`connected/total`), banners dispensáveis no `LoopsPanel` e tema dinâmico no `TerminalPanel`.

### Bloco B — Ganhos de Integração (Concluído)
- [x] **B1 — Sincronização bidirecional de arquivos externos (`CodeEditorPanel`, `GameDataPanel` & `MarkdownPanel`):**
  - *Implementado:* Hook compartilhado `useExternalFileSync` (`src/hooks/useExternalFileSync.ts`) escutando `fs://changed` com supressão de eco via SHA-256, recarga automática de buffers limpos e banner de conflito ("Recarregar do disco / Manter buffer") em `MarkdownPanel`, `CodeEditorPanel` e `GameDataPanel`.
- [x] **B2 — Ciclo integrado Kanban ↔ Chat ↔ Loops:**
  - *Implementado:* Ações rápidas no card (**Discutir no Chat** e **Enviar ao Loop**), persistência do vínculo `loop_run_id` no card ao disparar um Loop, badge clicável com status ao vivo do Loop no card e navegação reversa do `LoopsPanel` de volta ao card com foco (`focusCardId`), mantendo a movimentação de colunas manual.
- [x] **B3 — Saídas acionáveis no Chat, MCP Bridges, Assets/Playtest e Branch Review:**
  - *Implementado:* Helper `openChatWithDraft(...)` abrindo o drawer direito e focando o composer; editor de argumentos JSON por tool com defaults do schema e validação no `McpBridgesPanel`; botão **Copiar** em blocos de código e links clicáveis para arquivos validados do workspace em `ChatMarkdown` (`src/lib/workspaceFileRouter.ts`); ações rápidas no hover da resposta do assistente (Copiar, Criar Card, Enviar ao Loop) e botão **Abrir no Editor** no `BranchReviewModal`.
- [x] **B4 — Transparência de contexto e controle de execução do agente no Chat:**
  - *Implementado:* Barra compacta de contexto ambiente acima do composer (branch, painel focado, abas abertas e anexos), expansão automática de *tool calls* enquanto houver ferramenta em `running`, cancelamento lock-free no backend (`PiCancellationHandle` + `pi_cancel_turn`) preservando texto parcial, botão **Novo Chat** arquivando `.hub/pi-session/*.jsonl` (`pi_reset_session`) e priorização de `finalReplyText` no fechamento de stream.
- [x] **B5 — Notificações toast leves e persistência híbrida da interface:**
  - *Implementado:* Fila discreta de toasts (`ToastViewport`) com ação opcional e `src/lib/uiPersistence.ts` persistindo em `localStorage` preferências globais de layout (drawers, seção ativa, Árvore/Grid, pastas ocultas) e filtros por workspace (Explorer, Kanban, Assets, Playtest).

### Bloco C — Polimento Estrutural (Médio Prazo)
- [ ] **C1 — Roteamento único de arquivos, ícones e utilitários de árvore:**
  - *Onde:* `src/panels/mediaUtils.ts`, `src/docking/DockManager.tsx`, `src/App.tsx`, `src/panels/ChatPanel.tsx`, `src/panels/AssetGalleryPanel.tsx`, `src/panels/LoopsPanel.tsx`, `src/panels/KanbanPanel.tsx`, `src/components/CommandPalette.tsx`.
  - *Objetivo:* Consolidar abertura de arquivos em `openWorkspaceFile(relPath)` na store, unificar `FileKindIcon` em `src/components/Icons.tsx` e reutilizar `flattenProjectFiles` em todos os painéis.
- [ ] **C2 — Extrair `@mention` compartilhado e padronizar controles de formulário (`ThemedSelect`):**
  - *Onde:* `src/panels/ChatPanel.tsx`, `src/panels/KanbanPanel.tsx`, `src/components/ThemedSelect.tsx`, `src/components/BranchReviewModal.tsx`, `src/panels/McpBridgesPanel.tsx`, `src/panels/LoopsPanel.tsx`, `src/panels/GameDataPanel.tsx`, `src/panels/PlaytestPreviewPanel.tsx`, `src/components/LoopCreateModal.tsx`.
  - *Objetivo:* Extrair `useFileMention` + `FileMentionPopover`, migrar `<select>` nativos remanescentes para `ThemedSelect` (removendo classes reaproveitadas como `.welcome-input` no `McpBridgesPanel`) e simplificar hierarquia visual dos estágios no `LoopCreateModal`.
- [ ] **C3 — Alinhar Explorer Grid / Asset Gallery e modularizar arquivos monolíticos + tokens de tema:**
  - *Onde:* `src/docking/DockManager.tsx`, `src/panels/AssetGalleryPanel.tsx`, `src/store/workspaceStore.ts`, `src/index.css`.
  - *Objetivo:* Sincronizar seleção entre Explorer e `AssetGalleryPanel` via `selectedExplorerPath`, extrair `AssetInspectorCard` e subcomponentes de drawer (`ExplorerDrawer`, `LoopsDrawer`, `LensesDrawer`), e substituir cores hex fixas remanescentes em `index.css` por tokens derivados do tema ativo.

