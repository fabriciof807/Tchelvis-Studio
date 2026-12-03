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
