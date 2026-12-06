**English** | [Português (Brasil)](README.pt-BR.md) | [简体中文](README.zh-CN.md)

# Tchelvis Studio (Game Dev Hub)

**A local-first desktop studio for Game Design, Worldbuilding, and AI Agent Orchestration.**

Built with **Tauri v2 (Rust + WebKitGTK)**, **React 19**, **TypeScript**, **Dockview**, **CodeMirror 6**, **xterm.js**, and **Three.js**, Tchelvis Studio brings Markdown GDD authoring, a polyglot code editor with Neovim/Vim mode, visual game data & balancing editors, an Allusion-style asset gallery, dockable playtest/native runners with a visual console, MCP bridges (Blender & Godot), assisted chat with `@` file linking, and automated loop monitoring into a single workspace backed directly by plain local files.

---

## Use Cases

- **Creative Pre-Production, GDD & Worldbuilding:** Author design documents (`gdd/`, `world/`, `brainstorm/`) with an Obsidian-style editable *Live Preview*, clickable `[[wikilinks]]`, autocomplete, collision resolution, and automatic external file reload with conflict banners.
- **Polyglot Code Editor with Optional Neovim/Vim Mode:** Edit TypeScript, GDScript, Lua (LÖVE2D), Rust (Bevy), C/C++ (Raylib), Zig, GLSL, JSON, and TOML directly in the Studio using CodeMirror 6 with modal Vim motions/commands (`:w`, `:wq`, `:set rnu`, `/search`), relative line numbers, a lualine bar, external change sync/conflict detection, and a configurable floating cursor mode badge when outside `INSERT` mode.
- **Visual Game Data & Balancing Editor:** Edit `data/entities.json`, `data/balance.json`, and custom JSON files via structured tables and live balance controls with one-click switching between visual and raw JSON views and live external file synchronization.
- **Allusion-Style Asset Gallery & Dual Explorer View:** Switch the Explorer between **Tree** and **Grid** views with format filters, hidden-folder toggle, and a slim side inspector, or open the **Asset Gallery** to tag assets (`.hub/asset-tags.json`), add notes, inspect 2D images (`.png`, `.jpg`, `.webp`, `.svg`) and 3D models (`.glb`, `.gltf`, `.obj`, `.stl`, `.fbx`), and attach them straight to Chat.
- **Dockable Playtest Preview, Native Engine Runner & Visual Console:** Launch a dockable live **Web Arena** playtest synced with your JSON data, or run native engine builds (**Godot 4**, **LÖVE2D**, **Raylib**, **Bevy**, or **Custom** commands) with live output routed to the bottom **Visual Console** alongside the PTY Terminal.
- **MCP Bridges (Blender MCP, Godot Bridge & Custom Servers):** Configure and test Model Context Protocol servers in `.hub/mcp.json` (`stdio`, `SSE`, `Streamable HTTP`) with built-in presets for **Blender MCP** and **Godot Bridge**, live tool discovery, per-tool JSON argument editor with schema defaults & live validation, and `/mcp` slash invocation inside Chat.
- **Integrated Kanban, Branch Review & Bidirectional Loops (`tchelvis`):** Manage tasks in `.hub/kanban.json` (or via `/kanban`), launch **Discuss in Chat** or **Send to Loop** directly from cards with live clickable Loop status badges and reverse navigation, switch/create/review Git branches with 1-click **Open in Editor** on diffs, and integrate loops onto the active branch.
- **Custom Multi-Stage Loop Orchestration:** Run built-in presets, project-local workflows (`.loops/workflows/*.toml`), or global workflows (`~/.config/tchelvis/loops/workflows/*.toml`) with guided per-stage CLI/model selection (`pi`, `claude`, `agy`, `opencode`), static and `--live` verification, repository model confirmation, and persistent running indicators in the top bar, activity bar, and live progress banner.
- **Agent-Assisted Chat with `@` File Linking, Session Control & Context Firewall:** Link any project file in **Chat** using `@` autocomplete, click validated file paths in responses to open them in the matching editor, copy fenced code blocks or turn assistant replies directly into Kanban cards / Loop drafts, inspect the ambient context bar above the composer, stop long turns without losing partial output, or start a **New Chat** (archiving previous `.jsonl` sessions), while long coding tasks run isolated via `tchelvis`.
- **In-Project Visual Reference Generation & Embedded Browser:** Run `/flow <save_path.png> <prompt>` or `generate_flow_reference` via **Google Flow** (persistent WebView profile) or **Gemini Image API** (`GEMINI_API_KEY`), or open the embedded **Browser** panel with freeze-and-annotate capture straight into Chat.

---

## Key Differentiators

- **100% Local-First (No Proprietary Database):** Everything lives in standard Markdown, JSON, and TOML files (`.hub/project.json`, `.hub/kanban.json`, `.hub/asset-tags.json`, `.hub/mcp.json`) — fully compatible with Git, Obsidian, and VS Code, with live SHA-256 external change sync across all editors.
- **Zed / Linear / Obsidian / Allusion-Inspired UX:** Clean Welcome screen with inline multi-engine project scaffolding, Linear-style **Command Palette (`Ctrl+K`)**, subtle hairline borders, dockable/splittable panels, non-blocking **Toast notifications**, hybrid UI layout & workspace filter persistence, Explorer Tree/Grid toggle, and half-screen responsive drawers.
- **Unified Obsidian-Style Live Preview:** Edit directly on the rendered document (headings, bold, italic, inline code, quotes, lists, inline images, and wikilinks); raw Markdown syntax is revealed only on the active cursor line.
- **Engine-Agnostic Game Development:** First-class project templates and runner profiles for **Web / Three.js**, **Godot 4**, **LÖVE2D**, **Raylib**, **Bevy**, and **Custom / No Framework** projects.
- **Native PTY Terminal + Visual Console + Instant Zen Mode:** Real `$SHELL` terminal (`portable-pty`) and filterable **Visual Console** in the bottom drawer with Hub shortcut pass-through (`Ctrl+K`, `Ctrl+B`, `Ctrl+L`, `Ctrl+J`, `F5`) that stay alive across Zen Mode toggles, plus draggable splitters on every drawer border.
- **Sandboxed Read-Only Lenses:** Custom HTML views (`.hub/views/*.html`) run inside `<iframe sandbox="allow-scripts">` with network-disabled CSP and a validated `postMessage` bridge.
- **5 Built-In Themes & Full Multi-Language Localization:** Includes **Studio Graphite** (Zed/Linear-inspired), **Tokyo Night**, **Gruvbox**, **Kanagawa**, and **GitHub Dark**, plus complete **English**, **Português (Brasil)**, and **简体中文** UI localization with automatic OS language detection on first launch.
- **Dual CI/CD Update Channels:**
  - **Stable (`0.x.0`):** Tested milestone releases (`v0.4.0`, `v0.5.0`, etc.).
  - **Nightly (`0.x.x`):** Continuous bleeding-edge builds with the latest fixes and features.

---

## Installation (Linux — Universal Installer & Packages)

Supports **Arch / EndeavourOS** (`pacman`), **Debian / Ubuntu / Mint / Pop!_OS** (`apt`), **Fedora / RHEL / Nobara** (`dnf`), and **openSUSE** (`zypper`). *(Flatpak and Windows support are planned for future releases.)*

### Universal `curl` Installer (Recommended)
```bash
# Stable Channel (0.x.0 — Recommended)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash

# Nightly Channel (0.x.x — Bleeding Edge)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/nightly/install.sh | bash -s -- --channel nightly
```

You can also choose a specific Linux package format directly via `--format`:
```bash
# Debian / Ubuntu (.deb)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format deb

# Fedora / openSUSE / RHEL (.rpm)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format rpm

# Portable AppImage (.AppImage)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format appimage
```

Or download `.deb`, `.rpm`, `.AppImage`, or `.tar.gz` directly from the [GitHub Releases](https://github.com/fabriciof807/Tchelvis-Studio/releases) page.

What `install.sh` does:
1. Detects your distro's package manager (`pacman`, `apt-get`, `dnf`, `zypper`) and installs required WebKitGTK 4.1 / GTK 3 runtime dependencies.
2. Downloads the prebuilt CI/CD GitHub Release artifact (verifying `SHA256SUMS.txt`) and installs it.
3. If no prebuilt release exists yet for the chosen channel or `--from-source` is passed, clones into `~/.local/share/game-hub` and builds locally.
4. Seeds default configuration into `~/.config/game-hub/` and creates `~/.local/share/applications/game-hub.desktop`.

> **Tip:** Make sure `~/.local/bin` is in your `PATH`. Run `game-hub` from your terminal or launch **Game Dev Hub** from your app launcher.

### Manual Build (Development)
```bash
git clone https://github.com/fabriciof807/Tchelvis-Studio.git
cd Tchelvis-Studio
npm ci
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release --features desktop,custom-protocol
```

---

## Updating

From inside the app:
1. Open **Settings** (gear icon in the Activity Bar, top bar, or Welcome screen).
2. Select your update channel (**Stable** or **Nightly**).
3. Click **Check for Updates** to view the remote version and changelog since your current build.
4. Click **Update Now**, then click **Restart Now** (with confirmation).

Or re-run the `curl` install command above in your terminal.

---

## Uninstalling

To completely remove the binary, desktop entry, installation cache, and global configuration:

```bash
rm -f ~/.local/bin/game-hub
rm -f ~/.local/share/applications/game-hub.desktop
rm -rf ~/.local/share/game-hub
rm -rf ~/.config/game-hub
rm -rf ~/.local/state/game-hub
```

*(Your project/workspace directories remain untouched.)*

---

## Default Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | Open Command Palette (panels, files, themes, actions) |
| `Ctrl+B` | Toggle left drawer (Explorer, Assets, Loops, MCP, Lenses) |
| `Ctrl+L` | Toggle Chat drawer |
| `Ctrl+J` | Toggle bottom drawer (Visual Console & Terminal) |
| `F5` | Open / focus Playtest Preview & Runner |
| `Ctrl+S` | Save active Markdown, Code, or Game Data document |
| `@` (in Chat) | Autocomplete and link project files into the prompt |
| `Ctrl+V` (in Chat) | Paste clipboard screenshot as a one-shot attachment |

---

## Development & Contributing (Pull Requests)

Contributions are welcome! Whether you want to fix a bug, improve the UI, or add a new integration, follow this setup to develop locally and open a clean PR.

### Prerequisites
- **Node.js 20+** (CI uses Node 22) and `npm`
- **Rust stable** (`cargo`, `rustc`)
- **Linux Tauri v2 system libraries** (required only for `--features desktop` builds; headless core tests work without them):
  - Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libdbus-1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf build-essential libssl-dev pkg-config`
- **Optional CLIs:** `tchelvis` and `pi` on `$PATH` to test live loop execution and Pi Durable turns (mock/offline fallbacks work out of the box without them).

### Repository Layout
- `src/` — React 19 + TypeScript frontend (`components/` including `CommandPalette`, `panels/` including `CodeEditorPanel` + `vimEngine`, `GameDataPanel`, `AssetGalleryPanel`, `PlaytestPreviewPanel`, `ConsolePanel`, `McpBridgesPanel`, `docking/`, `store/`, `themes/`, `i18n/`, `types/ipc.ts` with browser/Vitest mocks, `__tests__/`)
- `src-tauri/` — Rust backend (`default` feature compiles headless without GTK/WebKitGTK for fast `cargo test`; `desktop` feature enables Tauri v2 IPC and native WebViews)
- `defaults/` — Default `config.toml`, bridges, Hyprland rules example, and bundled skills
- `docs/DECISIONS.md` — Architectural Decision Records

### Local Development Commands
```bash
# 1. Install JS dependencies
npm ci

# 2. Run frontend in browser/mock mode (great for fast UI iteration)
npm run dev

# 3. Run frontend unit & component tests (Vitest)
npm test

# 4. Run headless Rust unit tests (no GTK/WebKitGTK headers required)
cargo test --manifest-path src-tauri/Cargo.toml

# 5. Typecheck & build frontend production bundle
npm run build

# 6. Run full Tauri desktop window in dev (with Vite running on localhost:5173)
cargo run --manifest-path src-tauri/Cargo.toml --features desktop
```

### Pull Request Checklist
1. Branch off `master` (`git checkout -b feat/my-change`).
2. Keep changes focused and add/update unit tests (`src/__tests__/` and/or Rust `#[cfg(test)]`).
3. Ensure all CI checks pass locally before opening a PR:
   ```bash
   npm test
   npm run build
   cargo test --manifest-path src-tauri/Cargo.toml
   ```
4. Update `docs/DECISIONS.md` and the READMEs (`README.md`, `README.pt-BR.md`, `README.zh-CN.md`) when adding or changing user-facing behavior.

---

## License

Licensed under the [Apache License 2.0](LICENSE).
