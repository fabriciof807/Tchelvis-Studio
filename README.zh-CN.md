[English](README.md) | [Português (Brasil)](README.pt-BR.md) | **简体中文**

# Tchelvis Studio (Game Dev Hub)

**本地优先（Local-First）的游戏设计、世界观构建与 AI 智能体编排桌面工作室。**

基于 **Tauri v2 (Rust + WebKitGTK)**、**React 19**、**TypeScript**、**Dockview**、**CodeMirror 6**、**xterm.js** 与 **Three.js** 构建，Tchelvis Studio 将 Markdown 文档编辑、支持 Neovim/Vim 模式的多语言代码编辑器、可视化游戏实体与平衡性编辑器（JSON）、类 Allusion 资源画廊、可停靠试玩预览与原生引擎运行器、可视化控制台、MCP 桥接（Blender 与 Godot）、支持 `@` 文件关联的智能对话以及自动化循环任务监控整合在一个直接面向本地文件的工作区中。

---

## 核心使用场景

- **创意前期制作、GDD 与世界观构建：** 在 `gdd/`、`world/`、`brainstorm/` 中撰写设计文档，支持类 Obsidian 的可编辑实时预览（*Live Preview*）、可点击 `[[wikilinks]]` 自动补全、同名冲突选择以及外部修改自动重载与冲突横幅。
- **支持 Neovim/Vim 模式的多语言代码编辑器：** 使用 CodeMirror 6 直接编辑 TypeScript、GDScript、Lua (LÖVE2D)、Rust (Bevy)、C/C++ (Raylib)、Zig、GLSL、JSON 与 TOML，支持 Vim 模式操作与命令（`:w`、`:wq`、`:set rnu`、`/搜索`）、相对行号、lualine 状态栏、外部磁盘修改同步/冲突检测，以及非 `INSERT` 模式下跟随鼠标指针的浮动模式提示（可在设置中通过开关切换）。
- **可视化游戏数据与数值平衡编辑器：** 通过结构化表格与参数滑块编辑 `data/entities.json`、`data/balance.json` 及自定义 JSON 文件，一键在可视化界面与原始 JSON 之间切换并实时同步外部修改。
- **类 Allusion 资源画廊与双视图浏览器：** 在文件浏览器中一键切换 **树形（Tree）** 与 **网格（Grid）** 视图并附带格式过滤、隐藏目录切换与精简侧边检查器；在 **资源画廊** 中管理资源标签（`.hub/asset-tags.json`）与备注、查看 2D 图片与 3D 模型（`.glb`、`.gltf`、`.obj`、`.stl`、`.fbx`）并直接附加到 Chat。
- **可停靠试玩预览、原生引擎运行器与可视化控制台：** 在可停靠的 **Web 竞技场** 中实时试玩并同步 JSON 数值改动，或运行原生引擎项目（**Godot 4**、**LÖVE2D**、**Raylib**、**Bevy** 或自定义构建/运行命令），日志实时输出至底部抽屉的 **可视化控制台**（与 PTY 终端并列）。
- **MCP 桥接（Blender MCP、Godot Bridge 与自定义服务器）：** 在 `.hub/mcp.json` 中管理与测试 Model Context Protocol 服务器（`stdio`、`SSE`、`Streamable HTTP`），内置 **Blender MCP** 与 **Godot Bridge** 预设、工具自动发现、带 Schema 默认值与实时校验的按工具 JSON 参数编辑器，并支持在 Chat 中通过 `/mcp` 直接调用。
- **内置看板（Kanban）、分支差异审查与双向循环（`tchelvis`）：** 在 `.hub/kanban.json` 中管理任务卡片（或使用 `/kanban`），可从卡片一键发起 **在 Chat 中讨论** 或 **发送到 Loop**，并带有可点击的实时循环状态徽章与反向跳转；支持顶部栏切换/新建分支及在分支差异审查中一键 **在编辑器中打开**。
- **可自定义的多阶段循环编排：** 支持内置预设、项目本地工作流（`.loops/workflows/*.toml`）以及全局工作流（`~/.config/tchelvis/loops/workflows/*.toml`），通过引导式弹窗按阶段选择 CLI 与模型（`pi`、`claude`、`agy`、`opencode`），支持静态与 `--live` 校验、仓库模型确认，并在顶部栏、活动栏及实时横幅中醒目提示循环运行状态。
- **支持 `@` 文件关联、会话控制与上下文防火墙的智能对话：** 在 **Chat** 中输入 `@` 自动补全并关联项目文件，点击回复中经校验的工作区文件路径即可在对应编辑器中打开；支持代码块一键复制、助手消息悬浮快捷操作（复制、创建看板卡片、发送到 Loop）、输入框上方的环境上下文栏、不丢失已输出内容的 **停止/取消** 控制，以及归档旧 `.jsonl` 会话的 **新对话** 按钮；长时间代码任务通过 `tchelvis` 隔离运行。
- **在项目中直接生成视觉参考图与内置浏览器：** 使用 `/flow <路径.png> <提示词>` 或 `generate_flow_reference` 工具，通过 **Google Flow**（持久化 WebView 会话）或 **Gemini Image API**（`GEMINI_API_KEY`）生成图片；也可打开内置 **Browser** 面板冻结并标注网页截图发送到 Chat。

---

## 核心优势

- **100% 本地优先（无专有数据库）：** 所有内容均以普通 Markdown、JSON 和 TOML 文件存储（`.hub/project.json`、`.hub/kanban.json`、`.hub/asset-tags.json`、`.hub/mcp.json`），天然兼容 Git、Obsidian 与 VS Code，并在所有编辑器中通过 SHA-256 同步外部修改。
- **融合 Zed / Linear / Obsidian / Allusion 的体验：** 清爽的欢迎页支持内联创建多引擎项目、类 Linear **命令面板（`Ctrl+K`）**、克制的细线边框、可停靠/拆分面板、轻量化 **Toast 通知**、布局与工作区过滤条件的混合持久化、树形/网格快速切换以及半屏平铺自适应抽屉。
- **类 Obsidian 单一实时预览视图：** 直接在渲染后的文档上编辑（标题、粗体、斜体、行内代码、引用、列表、内嵌图片与双链），仅在光标所在行显示原始 Markdown 语法。
- **引擎无关的游戏开发流程：** 为 **Web / Three.js**、**Godot 4**、**LÖVE2D**、**Raylib**、**Bevy** 以及 **自定义 / 无框架** 项目提供开箱即用的脚手架与运行配置。
- **原生 PTY 终端 + 可视化控制台 + 瞬时专注模式（Zen Mode）：** 基于 `portable-pty` 的真实 `$SHELL` 终端与可过滤的 **可视化控制台** 位于底部抽屉，支持快捷键透传（`Ctrl+K`、`Ctrl+B`、`Ctrl+L`、`Ctrl+J`、`F5`），切换 Zen Mode 时不销毁会话，并支持拖动边缘自由调整尺寸。
- **沙箱化只读视图（Lenses）：** 自定义 HTML 视图（`.hub/views/*.html`）运行在禁用网络访问的 `<iframe sandbox="allow-scripts">` 中，并通过经过校验的 `postMessage` 桥接读取工作区数据。
- **5 套内置主题与完整多语言本地化：** 新增 **Studio Graphite**（Zed/Linear 风格石墨暗色）并保留 **Tokyo Night**、**Gruvbox**、**Kanagawa** 与 **GitHub Dark**，提供无混杂的完整 **English**、**Português (Brasil)** 和 **简体中文** 界面，首次启动自动匹配系统语言。
- **双更新通道（CI/CD）：**
  - **Stable (`0.x.0`)：** 经过完整测试验证的稳定版本（`v0.4.0`、`v0.5.0` 等）。
  - **Nightly (`0.x.x`)：** 包含最新修复与功能的前沿持续构建版本（Bleeding Edge）。

---

## 安装指南（Linux 通用安装器与安装包）

支持 **Arch / EndeavourOS** (`pacman`)、**Debian / Ubuntu / Mint / Pop!_OS** (`apt`)、**Fedora / RHEL / Nobara** (`dnf`) 和 **openSUSE** (`zypper`)。*（Flatpak 与 Windows 支持将在后续版本中提供。）*

### 通用 `curl` 一键安装（推荐）
```bash
# Stable 通道（0.x.0 — 推荐）
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash

# Nightly 通道（0.x.x — 前沿版）
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/nightly/install.sh | bash -s -- --channel nightly
```

也可以通过 `--format` 指定安装格式：
```bash
# Debian / Ubuntu (.deb)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format deb

# Fedora / openSUSE / RHEL (.rpm)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format rpm

# 便携版 AppImage (.AppImage)
curl -fsSL https://raw.githubusercontent.com/fabriciof807/Tchelvis-Studio/stable/install.sh | bash -s -- --format appimage
```

或直接前往 [GitHub Releases](https://github.com/fabriciof807/Tchelvis-Studio/releases) 下载 `.deb`、`.rpm`、`.AppImage` 或 `.tar.gz`。

`install.sh` 安装脚本会自动完成：
1. 自动识别您的发行版包管理器（`pacman`、`apt-get`、`dnf`、`zypper`）并安装 WebKitGTK 4.1 / GTK 3 运行时依赖。
2. 从 GitHub CI/CD Release 下载预编译安装包（校验 `SHA256SUMS.txt`）并完成安装。
3. 若对应通道暂无预编译版本或指定了 `--from-source`，则克隆源码至 `~/.local/share/game-hub` 并在本地编译。
4. 复制默认配置至 `~/.config/game-hub/` 并创建桌面启动快捷方式 `~/.local/share/applications/game-hub.desktop`。

> **提示：** 请确保 `~/.local/bin` 已加入 `PATH` 环境变量。之后在终端运行 `game-hub` 或从系统启动器打开 **Game Dev Hub** 即可。

### 手动编译安装（开发模式）
```bash
git clone https://github.com/fabriciof807/Tchelvis-Studio.git
cd Tchelvis-Studio
npm ci
npm run build
cargo build --manifest-path src-tauri/Cargo.toml --release --features desktop,custom-protocol
```

---

## 更新方式

在应用内部更新：
1. 打开 **设置（Settings）**（点击侧边栏、顶部栏或欢迎页的齿轮图标）。
2. 选择更新通道（**Stable** 或 **Nightly**）。
3. 点击 **检查更新（Check for Updates）** 查看远程版本及自当前版本以来的变更日志。
4. 点击 **立即更新（Update Now）**，完成后点击 **立即重启（Restart Now）** 并确认即可。

也可以直接在终端重新运行上方的 `curl` 安装命令。

---

## 卸载（完全移除）

如需完全移除应用、桌面快捷方式、本地安装缓存及全局配置：

```bash
rm -f ~/.local/bin/game-hub
rm -f ~/.local/share/applications/game-hub.desktop
rm -rf ~/.local/share/game-hub
rm -rf ~/.config/game-hub
rm -rf ~/.local/state/game-hub
```

*（您的游戏项目与工作区文件会保留在原目录中，不会被删除。）*

---

## 默认快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+K` / `Cmd+K` | 打开命令面板（快速跳转面板、文件、主题与操作） |
| `Ctrl+B` | 折叠 / 展开左侧面板（文件浏览器、资源画廊、循环任务、MCP、视图） |
| `Ctrl+L` | 折叠 / 展开 Chat 面板 |
| `Ctrl+J` | 折叠 / 展开底部抽屉（可视化控制台与终端） |
| `F5` | 打开 / 聚焦试玩预览与原生运行器 |
| `Ctrl+S` | 保存当前 Markdown、代码或游戏数据文档 |
| `@`（在 Chat 中） | 自动补全并关联项目文件到对话 |
| `Ctrl+V`（在 Chat 中） | 粘贴剪贴板截图作为一次性附件 |

---

## 开发与贡献（Pull Requests）

欢迎贡献代码！无论是修复问题、优化界面还是新增集成，都可以按以下流程在本地开发并提交 PR。

### 环境要求
- **Node.js 20+**（CI 使用 Node 22）与 `npm`
- **Rust stable** 工具链（`cargo`、`rustc`）
- **Linux Tauri v2 系统依赖**（仅构建 `--features desktop` 桌面端时需要；无界面 Rust 核心单元测试无需安装）：
  - Debian/Ubuntu：`libwebkit2gtk-4.1-dev libgtk-3-dev libdbus-1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev patchelf build-essential libssl-dev pkg-config`
- **可选 CLI：** 将 `tchelvis` 与 `pi` 放入 `$PATH` 以测试真实循环与对话（缺省时内置 Mock 与离线回退模式可直接使用）。

### 项目结构
- `src/` — React 19 + TypeScript 前端（`components/` 含 `CommandPalette`、`panels/` 含 `CodeEditorPanel` + `vimEngine`、`GameDataPanel`、`AssetGalleryPanel`、`PlaytestPreviewPanel`、`ConsolePanel`、`McpBridgesPanel`、`docking/`、`store/`、`themes/`、`i18n/`、含浏览器/Vitest Mock 的 `types/ipc.ts`、`__tests__/`）
- `src-tauri/` — Rust 后端（`default` feature 可在无 GTK/WebKitGTK 环境下快速运行 `cargo test`；`desktop` feature 启用 Tauri v2 与原生 WebView）
- `defaults/` — 默认 `config.toml`、桥接脚本、Hyprland 规则示例与内置 skills
- `docs/DECISIONS.md` — 架构决策记录

### 本地开发命令
```bash
# 1. 安装前端依赖
npm ci

# 2. 以浏览器 / Mock 模式运行前端（适合快速迭代 UI）
npm run dev

# 3. 运行前端单元测试与组件测试 (Vitest)
npm test

# 4. 运行无界面 Rust 核心单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 5. TypeScript 类型检查与前端生产构建
npm run build

# 6. 运行 Tauri 桌面窗口（需先启动 localhost:5173 的 Vite 服务）
cargo run --manifest-path src-tauri/Cargo.toml --features desktop
```

### Pull Request 检查清单
1. 从 `master` 创建功能分支（`git checkout -b feat/my-change`）。
2. 保持改动聚焦，并补充或更新对应测试（`src/__tests__/` 与/或 Rust `#[cfg(test)]`）。
3. 提交 PR 前在本地通过全部 CI 检查：
   ```bash
   npm test
   npm run build
   cargo test --manifest-path src-tauri/Cargo.toml
   ```
4. 若修改了用户可见行为，请同步更新 `docs/DECISIONS.md` 及三份 README（`README.md`、`README.pt-BR.md`、`README.zh-CN.md`）。

---

## 许可证

本项目基于 [Apache License 2.0](LICENSE) 开源。
