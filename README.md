**English** | [Português (Brasil)](README.pt-BR.md) | [简体中文](README.zh-CN.md)

# Tchelvis Studio (Game Dev Hub)

**A local-first desktop studio for Game Design, Worldbuilding, and AI Agent Orchestration.**

Built with **Tauri v2 (Rust + WebKitGTK)**, **React 19**, **TypeScript**, **Dockview**, **CodeMirror 6**, **xterm.js**, and **Three.js**, Tchelvis Studio brings Markdown GDD authoring, assisted chat, visual reference generation, 2D/3D asset inspection, an embedded terminal, and automated loop monitoring into a single workspace backed directly by plain local files.

---

## Use Cases

- **Creative Pre-Production, GDD & Worldbuilding:** Author design documents (`gdd/`, `world/`, `brainstorm/`) with an Obsidian-style editable *Live Preview*, clickable `[[wikilinks]]`, autocomplete, and collision resolution.
- **Integrated Kanban & Branch-Aware Loops (`tchelvis`):** Manage tasks in `.hub/kanban.json` (or via `/kanban`), switch/create Git branches directly from the top bar, and dispatch tasks straight to **Loops** on the active branch.
- **Custom Multi-Stage Loop Orchestration:** Run built-in presets, project-local workflows (`.loops/workflows/*.toml`), or global workflows (`~/.config/tchelvis/loops/workflows/*.toml`) with guided per-stage CLI/model selection (`pi`, `claude`, `agy`, `opencode`), static and `--live` verification, repository model confirmation, and persistent running indicators in the top bar, activity bar, and live progress banner.
- **Agent-Assisted Development with a Context Firewall:** Use the **Chat** panel to automatically attach your focused panel, open tabs, unsaved files (`dirty_files`), active branch, available workflows, and clipboard screenshots (`Ctrl+V` one-shot attachments), while long coding tasks run isolated via `tchelvis`.
- **In-Project Visual Reference Generation & Embedded Browser:** Run `/flow <save_path.png> <prompt>` or `generate_flow_reference` via **Google Flow** (persistent WebView profile) or **Gemini Image API** (`GEMINI_API_KEY`), or open the embedded **Browser** panel with freeze-and-annotate capture straight into Chat.
- **2D Image & 3D Model Inspection:** Click images (`.png`, `.jpg`, `.webp`, `.svg`, etc.) or 3D models (`.glb`, `.gltf`, `.obj`, `.stl`, `.fbx`) in the file explorer to open the built-in viewer with zoom/checkerboard controls or 3D orbit, grid, and wireframe modes.
- **Godot 4 & Web/Three.js Prototype Previews:** Launch Vite dev servers on dynamic ports (`F5`) with a 16:9 lightbox and external browser fallback, or run Godot 4 staging builds with CoW cache (`cp --reflink=auto`), optional Hyprland/`grim` integration, and safe worktree merging.

---

## Key Differentiators

- **100% Local-First (No Proprietary Database):** Everything lives in standard Markdown, JSON, and TOML files — fully compatible with Git, Obsidian, and VS Code.
- **Half-Screen Friendly & Responsive Shell:** Proportional drawer width clamping and wrapping toolbars keep Explorer, Dockview panels, and Chat usable even when tiled on half a screen, with centered modals for loop and workflow creation.
- **Unified Obsidian-Style Live Preview:** Edit directly on the rendered document (headings, bold, italic, inline code, quotes, lists, inline images, and wikilinks); raw Markdown syntax is revealed only on the active cursor line.
- **Built-in Image & 3D Model Viewer:** Inspect sprites, concept art, and 3D meshes directly from the file explorer without switching apps.
- **Native PTY Terminal + Instant Zen Mode:** Real `$SHELL` terminal (`portable-pty`) with Hub shortcut pass-through (`Ctrl+B`, `Ctrl+L`, `Ctrl+J`, `F5`) that stays alive across Zen Mode toggles, plus draggable splitters on every drawer border.
- **Sandboxed Read-Only Lenses:** Custom HTML views (`.hub/views/*.html`) run inside `<iframe sandbox="allow-scripts">` with network-disabled CSP and a validated `postMessage` bridge.
- **Themes & Multi-Language:** Includes 4 built-in themes (**Tokyo Night**, **Gruvbox**, **Kanagawa**, **GitHub Dark**) and **English**, **Português (Brasil)**, and **简体中文** with automatic OS language detection on first launch.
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
| `Ctrl+B` | Toggle left drawer (Explorer, Loops, Lenses) |
| `Ctrl+L` | Toggle Chat drawer |
| `Ctrl+J` | Toggle bottom Terminal drawer |
| `F5` | Open / focus Project Preview |
| `Ctrl+S` | Save active Markdown document |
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
- `src/` — React 19 + TypeScript frontend (`components/`, `panels/`, `docking/`, `store/`, `i18n/`, `types/ipc.ts` with browser/Vitest mocks, `__tests__/`)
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
