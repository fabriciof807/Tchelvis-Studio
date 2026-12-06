[English](README.md) | **Português (Brasil)** | [简体中文](README.zh-CN.md)

# Tchelvis Studio (Game Dev Hub)

**Estúdio desktop *local-first* para Game Design, Worldbuilding e Orquestração de Agentes de IA.**

Construído com **Tauri v2 (Rust + WebKitGTK)**, **React 19**, **TypeScript**, **Dockview**, **CodeMirror 6**, **xterm.js** e **Three.js**, o Tchelvis Studio reúne documentação em Markdown, editor de código poliglota com modo Neovim/Vim, editor visual de entidades e balanceamento (JSON), galeria de assets estilo Allusion, playtest acoplável e runner nativo com console visual, pontes MCP (Blender e Godot), chat assistido com linkagem `@` de arquivos e monitoramento de loops automatizados em um único workspace sobre arquivos locais.

---

## Casos de Uso

- **Pré-produção criativa, GDD e Worldbuilding:** Escreva documentos de design (`gdd/`, `world/`, `brainstorm/`) com *Live Preview* editável estilo Obsidian, `[[wikilinks]]` clicáveis com autocomplete, resolução de colisões e recarga automática de alterações externas com banner de conflito.
- **Editor de Código Poliglota com Modo Neovim/Vim:** Edite TypeScript, GDScript, Lua (LÖVE2D), Rust (Bevy), C/C++ (Raylib), Zig, GLSL, JSON e TOML direto no Studio usando CodeMirror 6 com modo modal Vim (`:w`, `:wq`, `:set rnu`, `/busca`), números relativos, barra lualine, sincronização bidirecional com o disco e indicador flutuante no ponteiro fora do modo `INSERT` (ativável via toggle nas Configurações).
- **Editor Visual de Entidades e Balanceamento (JSON):** Edite `data/entities.json`, `data/balance.json` e arquivos JSON customizados por tabela visual e controles de balanceamento com alternância instantânea entre modo visual e JSON bruto e sincronização em tempo real com edições externas.
- **Galeria de Assets Estilo Allusion & Explorador Árvore/Grid:** Alterne o Explorador entre visualização em **Árvore** e **Grid** com filtros por formato, toggle de pastas ocultas e inspetor lateral fino, ou abra a **Galeria de Assets** para gerenciar tags (`.hub/asset-tags.json`), anotações, inspecionar imagens 2D (`.png`, `.jpg`, `.webp`, `.svg`) e modelos 3D (`.glb`, `.gltf`, `.obj`, `.stl`, `.fbx`) e anexar direto ao Chat.
- **Preview Jogável Acoplável, Runner Nativo & Console Visual:** Teste alterações de dados em tempo real na **Arena Web** acoplável ou execute projetos nativos (**Godot 4**, **LÖVE2D**, **Raylib**, **Bevy** ou comandos **Custom**) com saída roteada para o **Console Visual** na gaveta inferior ao lado do Terminal PTY.
- **Pontes MCP (Blender MCP, Godot Bridge & Servidores Custom):** Configure e teste servidores Model Context Protocol em `.hub/mcp.json` (`stdio`, `SSE`, `Streamable HTTP`) com presets prontos para **Blender MCP** e **Godot Bridge**, descoberta de ferramentas, editor JSON de argumentos por tool com defaults do schema e validação ao vivo, e execução `/mcp` direto no Chat.
- **Kanban Integrado, Revisão de Branches & Loops Bidirecionais (`tchelvis`):** Gerencie tarefas em `.hub/kanban.json` (ou via `/kanban`), dispare **Discutir no Chat** ou **Enviar ao Loop** direto do card com badge clicável de status ao vivo e navegação reversa, troque/crie/revise branches Git abrindo arquivos do diff direto no editor, e integre loops na branch ativa.
- **Orquestração de Loops Multi-Etapa Customizáveis:** Execute presets ou workflows locais (`.loops/workflows/*.toml`) e globais (`~/.config/tchelvis/loops/workflows/*.toml`) via modal guiado, com seletor de CLI/modelo por etapa (`pi`, `claude`, `agy`, `opencode`), verificação estática e `--live`, confirmação de modelos do repositório e indicadores persistentes de loop rodando (barra superior, barra de atividades e banner ao vivo).
- **Chat Assistido com Linkagem `@`, Controle de Sessão e Firewall de Contexto:** Linke arquivos do projeto no **Chat** digitando `@`, clique em caminhos validados nas respostas para abri-los no editor adequado, copie blocos de código ou transforme respostas do assistente em cards do Kanban / rascunhos de Loop, acompanhe a barra de contexto ambiente acima do composer, interrompa turnos longos sem perder o texto parcial ou inicie um **Novo Chat** (arquivando sessões `.jsonl` anteriores), enquanto tarefas longas rodam isoladas via `tchelvis`.
- **Geração de referências visuais e Navegador Embutido:** Use `/flow <caminho.png> <prompt>` ou `generate_flow_reference` via **Google Flow** (sessão persistente em WebView) ou **Gemini Image API** (`GEMINI_API_KEY`), ou abra o painel **Browser** embutido para congelar e anotar capturas direto para o Chat.

---

## Diferenciais

- **100% Local-First (Zero Banco Proprietário):** Todo o conteúdo fica em arquivos comuns Markdown, JSON e TOML (`.hub/project.json`, `.hub/kanban.json`, `.hub/asset-tags.json`, `.hub/mcp.json`) compatíveis com Git, Obsidian e VS Code, com sincronização externa via SHA-256 em todos os editores.
- **Interface Inspirada em Zed, Linear, Obsidian e Allusion:** Tela inicial limpa com criação inline de projetos multi-engine, **Command Palette (`Ctrl+K`)** estilo Linear, bordas sutis, painéis acopláveis/divididos, **notificações toast** discretas, persistência híbrida de layout e filtros por workspace, alternância rápida Árvore/Grid e gavetas responsivas para uso em metade da tela.
- **Live Preview Único Estilo Obsidian:** Edite diretamente sobre o documento renderizado (títulos, negrito, itálico, código, citações, listas, imagens inline e wikilinks); a sintaxe aparece apenas na linha onde está o cursor.
- **Desenvolvimento Independente de Engine:** Templates de projeto e perfis de execução nativos para **Web / Three.js**, **Godot 4**, **LÖVE2D**, **Raylib**, **Bevy** e projetos **Custom / Sem Framework**.
- **Terminal PTY Nativo + Console Visual + Zen Mode Instantâneo:** Terminal real (`$SHELL` via `portable-pty`) e **Console Visual** filtrável na gaveta inferior com repasse de atalhos (`Ctrl+K`, `Ctrl+B`, `Ctrl+L`, `Ctrl+J`, `F5`) que permanecem vivos ao entrar/sair do Zen Mode, além de divisores arrastáveis em todas as bordas.
- **Lentes Read-Only em Sandbox:** Visualizações customizadas (`.hub/views/*.html`) isoladas em `<iframe sandbox="allow-scripts">` com CSP sem rede e ponte `postMessage` validada.
- **5 Temas & Tradução Completa Multi-Idioma:** Inclui o tema grafite **Studio Graphite** (inspirado em Zed/Linear) além de **Tokyo Night**, **Gruvbox**, **Kanagawa** e **GitHub Dark**, com tradução completa da interface para **Português (Brasil)**, **English** e **简体中文** e detecção automática do idioma do sistema na primeira inicialização.
- **Dois Canais de Atualização (CI/CD):**
  - **Stable (`0.x.0`):** Releases testadas e consolidadas (`v0.4.0`, `v0.5.0`, etc.).
  - **Nightly (`0.x.x`):** Builds contínuas *bleeding edge* com as últimas correções e recursos.

---

## Como Instalar (Linux — Instalador Universal & Pacotes)

Compatível com **Arch / EndeavourOS** (`pacman`), **Debian / Ubuntu / Mint / Pop!_OS** (`apt`), **Fedora / RHEL / Nobara** (`dnf`) e **openSUSE** (`zypper`). *(Suporte a Flatpak e Windows ficará para uma etapa futura.)*

### Instalador Universal via `curl` (Recomendado)
```bash
# Canal Stable (0.x.0 — Recomendado)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash

# Canal Nightly (0.x.x — Bleeding Edge)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/nightly/install.sh | bash -s -- --channel nightly
```

Você também pode escolher o formato de pacote diretamente com `--format`:
```bash
# Debian / Ubuntu (.deb)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format deb

# Fedora / openSUSE / RHEL (.rpm)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format rpm

# AppImage portátil (.AppImage)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format appimage
```

Ou baixe diretamente `.deb`, `.rpm`, `.AppImage` ou `.tar.gz` na página de [Releases no GitHub](https://github.com/fabriciof807/Tchelvis-Studio/releases).

O instalador `install.sh`:
1. Detecta automaticamente o gerenciador de pacotes da sua distro (`pacman`, `apt-get`, `dnf`, `zypper`) e instala as dependências de runtime do WebKitGTK 4.1 / GTK 3.
2. Baixa o pacote pré-compilado pelo CI/CD do GitHub (com verificação `SHA256SUMS.txt`) e realiza a instalação.
3. Se ainda não houver release pré-compilada para o canal ou se `--from-source` for passado, clona em `~/.local/share/game-hub` e compila localmente.
4. Copia configurações padrão para `~/.config/game-hub/` e cria o atalho `~/.local/share/applications/game-hub.desktop`.

> **Dica:** Certifique-se de que `~/.local/bin` está no seu `PATH`. Depois, basta executar `game-hub` ou abrir **Game Dev Hub** no launcher do sistema.

### Instalação Manual (Desenvolvimento)
```bash
git clone https://github.com/fabriciof807/Tchelvis-Studio.git
cd Tchelvis-Studio
npm ci
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release --features desktop,custom-protocol
```

---

## Como Atualizar

Dentro do próprio aplicativo:
1. Abra **Configurações** (ícone de engrenagem na barra lateral, na barra superior ou na tela inicial).
2. Escolha o canal desejado (**Stable** ou **Nightly**).
3. Clique em **Procurar Atualizações** para ver a versão remota e o changelog desde a sua versão atual.
4. Clique em **Atualizar Agora** e depois em **Reiniciar Agora** (com confirmação).

Ou pelo terminal executando novamente o comando `curl` de instalação acima.

---

## Como Remover (Desinstalar)

Para remover completamente o aplicativo, atalhos, cache de instalação e configurações globais:

```bash
rm -f ~/.local/bin/game-hub
rm -f ~/.local/share/applications/game-hub.desktop
rm -rf ~/.local/share/game-hub
rm -rf ~/.config/game-hub
rm -rf ~/.local/state/game-hub
```

*(Os arquivos dos seus projetos/workspaces permanecem intactos nas respectivas pastas.)*

---

## Atalhos Padrão

| Atalho | Ação |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | Abrir Command Palette (painéis, arquivos, temas, ações) |
| `Ctrl+B` | Recolher / expandir painel esquerdo (Explorador, Assets, Loops, MCP, Lentes) |
| `Ctrl+L` | Recolher / expandir Chat |
| `Ctrl+J` | Recolher / expandir gaveta inferior (Console Visual & Terminal) |
| `F5` | Abrir / focar Playtest Preview & Runner |
| `Ctrl+S` | Salvar documento Markdown, Código ou Dados ativo |
| `@` (no Chat) | Autocomplete para linkar arquivos do projeto no prompt |
| `Ctrl+V` (no Chat) | Colar captura de imagem da área de transferência como anexo *one-shot* |

---

## Desenvolvimento & Contribuição (Pull Requests)

Contribuições são muito bem-vindas! Seja para corrigir um bug, melhorar a interface ou adicionar integrações, siga os passos abaixo para desenvolver localmente e abrir um PR.

### Pré-requisitos
- **Node.js 20+** (o CI usa Node 22) e `npm`
- **Rust stable** (`cargo`, `rustc`)
- **Bibliotecas de sistema Linux do Tauri v2** (necessárias apenas para compilar com `--features desktop`; os testes Rust *headless* rodam sem elas):
  - Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libdbus-1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf build-essential libssl-dev pkg-config`
- **CLIs opcionais:** `tchelvis` e `pi` no `$PATH` para testar execuções reais de loop e Chat (há mocks e fallback offline automáticos quando ausentes).

### Estrutura do Projeto
- `src/` — Frontend React 19 + TypeScript (`components/` incluindo `CommandPalette`, `panels/` incluindo `CodeEditorPanel` + `vimEngine`, `GameDataPanel`, `AssetGalleryPanel`, `PlaytestPreviewPanel`, `ConsolePanel`, `McpBridgesPanel`, `docking/`, `store/`, `themes/`, `i18n/`, `types/ipc.ts` com mocks de navegador/Vitest, `__tests__/`)
- `src-tauri/` — Backend Rust (feature `default` compila *headless* sem GTK/WebKitGTK para `cargo test` rápido; feature `desktop` habilita Tauri v2 e WebViews nativas)
- `defaults/` — `config.toml` padrão, bridges, exemplo de regras Hyprland e skills padrão
- `docs/DECISIONS.md` — Registro de Decisões Arquiteturais

### Comandos de Desenvolvimento
```bash
# 1. Instalar dependências JS
npm ci

# 2. Rodar o frontend em modo navegador/mock (ideal para iterar rápido na UI)
npm run dev

# 3. Rodar testes unitários e de componentes do frontend (Vitest)
npm test

# 4. Rodar testes unitários Rust headless (sem exigir headers GTK/WebKitGTK)
cargo test --manifest-path src-tauri/Cargo.toml

# 5. Checar tipos TypeScript e gerar bundle de produção do frontend
npm run build

# 6. Rodar a janela desktop Tauri em desenvolvimento (com Vite rodando em localhost:5173)
cargo run --manifest-path src-tauri/Cargo.toml --features desktop
```

### Checklist para Abrir um PR
1. Crie uma branch a partir de `master` (`git checkout -b feat/minha-melhoria`).
2. Mantenha o escopo focado e adicione/atualize testes (`src/__tests__/` e/ou `#[cfg(test)]` em Rust).
3. Garanta que todas as checagens do CI passem localmente antes de abrir o PR:
   ```bash
   npm test
   npm run build
   cargo test --manifest-path src-tauri/Cargo.toml
   ```
4. Atualize `docs/DECISIONS.md` e os READMEs (`README.md`, `README.pt-BR.md`, `README.zh-CN.md`) caso altere comportamentos visíveis ao usuário.

---

## Licença

Licenciado sob a [Licença Apache 2.0](LICENSE).
