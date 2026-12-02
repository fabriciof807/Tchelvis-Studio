# Design Spec: Studio Loop Creation UX, Responsive Half-Screen Layout & Documentation

**Date:** 2026-12-02
**Branch:** `studio_loop_creation_ui`
**Status:** Draft for user approval

---

## 1. Intent & Why

Users frequently run Tchelvis Studio tiled on **half a screen** (e.g., ~700–960px wide on Hyprland/Linux). In that layout, fixed-width drawers (`240px` left + `340px` right) squeeze the center `Loops (Tchelvis)` panel to ~`180–220px`, clipping toolbar buttons (`+ Criar Workflow`, `+ Novo Loop`, `Atualizar`) and crushing form fields.

At the same time, creating and running loops via the Studio currently has four functional gaps:
1. **Only default `implement`/`review` stages work well:** `LoopsPanel.tsx` and `/loop` hardcode `implement=...` and `review=...` overrides, ignoring the actual stages of presets like `designer-worker-reviewer`, `worker-reviewer-critic`, `planner-worker-tester-critic`, and custom workflows in `.loops/workflows/*.toml` or `~/.config/tchelvis/loops/workflows/*.toml`. Furthermore, the workflow creator allows invalid stage ordering (ending with an editing role like `worker`/`tester`, which `tchelvis loop new` rejects).
2. **Model selection is manual text entry:** Users must hand-type strings like `pi:opencode-go/deepseek-v4.1-flash` instead of picking from configured providers/models (`piSetupStatus`) and `tchelvis loop models`.
3. **Verification output is opaque:** Clicking `Verificar` only runs a static check and prints raw CLI text with minimal guidance when models, confirmation, or `pi` setup are missing.
4. **No global running-loop indicator:** Once a loop starts, only a static `running` pill inside the Loops panel/drawer is shown; switching to Explorer, Editor, or Chat hides any active loop status.

Finally, `README.md`, `README.pt-BR.md`, and `README.zh-CN.md` need updates reflecting recent capabilities (Kanban, Git branch selector, customizable loops/workflows) plus a **Development & Contributing (PRs)** section.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Keep the 3-pane Studio layout usable at half-screen widths (~700–960px) without hiding drawers by default or clipping toolbar/header controls.
- Support **all** `tchelvis` workflows (presets, project-local `.loops/workflows/*.toml`, and global `~/.config/tchelvis/loops/workflows/*.toml`) dynamically per stage.
- Make loop & workflow creation effortless via centered modals with a guided **CLI + Provider/Model** selector per stage, smart defaults, and last-stage verdict-gate validation.
- Make verification clear with structured readiness status, optional `--live` check, and actionable error/confirmation hints.
- Provide clear, persistent visibility whenever one or more loops are `running` (top bar pill, activity bar badge, live active-run card with elapsed time and stage progress).
- Update `README.md`, `README.pt-BR.md`, and `README.zh-CN.md` with new features and a Development / Contributing (PR) guide.

### Non-Goals
- Re-implementing `tchelvis`'s internal loop execution engine or `.loops/models.toml` persistence rules beyond exposing/invoking the existing `tchelvis loop` CLI and reading workflow TOMLs.
- Auto-collapsing drawers without user action (explicitly rejected in favor of proportional width clamping + modals).
- Changing non-loop panels (`MarkdownPanel`, `KanbanPanel`, `BrowserPanel`, `MediaViewerPanel`) beyond ensuring shared `.panel-toolbar` / `.presets-bar` responsiveness.

### Anti-Goals
- Hardcoding stage names (`implement`, `review`) in UI override generation when the selected workflow has different stage IDs.
- Dropping support for manual/custom CLI:model strings (users with `claude`, `agy`, `opencode`, or unlisted `pi` models must still be able to enter custom values).
- Exposing API keys or secrets from `~/.pi/agent/auth.json` in any DTO or UI state.

---

## 3. Constraints

- **Backend tests must run headless** without GTK/WebKitGTK (`default = []` in `src-tauri/Cargo.toml`).
- **Offline / Browser / Vitest mocks** in `src/types/ipc.ts` must mirror all new/updated IPC fields and commands so `npm test` and browser preview mode remain functional when Tauri or `tchelvis` is absent.
- **DTO parity:** All Rust structs and TypeScript IPC interfaces remain `snake_case`.
- **i18n parity:** All new UI strings must be localized across `pt-BR`, `en`, and `zh-CN` in `src/i18n/index.ts`.
- **Security:** `tchelvis` arguments continue to pass through strict validators (`validate_workflow_name`, `validate_use_override`, `validate_new_workflow_name`, `validate_workflow_stages`).

---

## 4. Approaches Considered & Chosen Approach

- **Approach A — Backend stage & model inspection + Guided Modals (Chosen):**
  Extend `LoopWorkflowInfo` and add `inspect_loop_workflow` / `check_loop` live flag in Rust (`sidecar.rs` / `types.rs` / `lib.rs`) to parse actual `[[stages]]` from local/global workflow TOMLs, preset definitions, and `tchelvis loop models <workflow>`, feeding a centered `LoopCreateModal` and `WorkflowCreateModal`.
  - *Trade-off:* Requires updating Rust/TS DTOs and mocks, which pays off by eliminating hardcoded stage assumptions and surfacing real `tchelvis` model defaults/errors.
- **Approach B — Frontend-only preset mapping (Rejected):**
  Hardcoding preset stages in React and reading `.loops/workflows/*.toml` via markdown IPC would miss `~/.config/tchelvis/loops/workflows/*.toml` and `tchelvis loop models` resolution.

---

## 5. Detailed Design

### 5.1 Half-Screen Responsive Layout (`DockManager.tsx`, `PresetsBar.tsx`, `index.css`)
- **Proportional drawer clamping:**
  - In CSS (`src/index.css`), constrain `.left-drawer` and `.right-drawer` so they never starve `.center-column` on narrow viewports (e.g., `max-width: clamp(160px, 24vw, 520px)` for `.left-drawer`, `max-width: clamp(220px, 32vw, 680px)` for `.right-drawer`, and `min-width: 260px` / flexible shrink behavior so center column keeps usable width at ~720–960px).
  - In `DockManager.tsx` (`startResize` and initial load), clamp drawer sizes against `window.innerWidth` so a minimum center width (e.g., `280px`) is preserved when resizing.
- **Non-clipping toolbars & header:**
  - Allow `.presets-bar` (`min-height: 40px; height: auto; flex-wrap: wrap; gap: 6px; padding: 6px 10px;`) and `.panel-toolbar` (`min-height: 36px; height: auto; flex-wrap: wrap; gap: 6px; padding: 6px 10px;`) to wrap cleanly instead of clipping action buttons at narrow widths.
  - Ensure `.panel-toolbar-left` and `.panel-toolbar-right` have `min-width: 0; flex-wrap: wrap;` and `.select-sm` inside narrow toolbars has `max-width: 100%; min-width: 0; text-overflow: ellipsis;`.
  - On narrow widths (`@media (max-width: 960px)`), tighten button/pill padding and allow icon+short-label wrapping cleanly.

### 5.2 Full Workflow & Stage Discovery (`sidecar.rs`, `types.rs`, `lib.rs`, `ipc.ts`)
- **Workflow stage metadata (`LoopWorkflowStageInfo`):**
  ```rust
  pub struct LoopWorkflowStageInfo {
      pub id: String,
      pub role: String,
      pub edits: bool,
      pub verdict_gate: bool,
      pub default_model: Option<String>,
      pub model_source: Option<String>,
  }
  ```
  Add `stages: Vec<LoopWorkflowStageInfo>` (with `#[serde(default)]`) to `LoopWorkflowInfo` and add an on-demand IPC command `inspect_loop_workflow(workflow: String)` returning `LoopWorkflowDetails`:
  - `workflow: LoopWorkflowInfo` (with `stages`)
  - `models_configured: bool`
  - `pending_confirmation: bool` (when `tchelvis loop models <wf>` reports `Confirmação pendente`)
  - `warnings: Vec<String>`
  - `raw_models_output: String`
- **Discovery sources & precedence in `DefaultTchelvisAdapter`:**
  1. Scan project-local `.loops/workflows/*.toml` (`source = "local"`) AND global `~/.config/tchelvis/loops/workflows/*.toml` (`source = "global"`), parsing `name`, `description`, and `[[stages]]` (`id`, `role`, `edits`, `verdict_gate`).
     - When `id` is omitted in a TOML `[[stages]]` entry, derive `id` using `tchelvis` convention: `<role>` for the first occurrence of that role, `<role>-<n>` (`n >= 2`) for repeated roles.
     - When `edits` / `verdict_gate` are omitted, default `edits = (role == "worker" || role == "tester")` and `verdict_gate = (role == "reviewer" || role == "critic")`.
     - Update the offline fallback in `create_workflow` so generated TOMLs include explicit `id`, `edits`, and `verdict_gate` matching `tchelvis loop new`.
  2. Run `tchelvis loop list` (when `tchelvis` is on `$PATH`) and merge with precedence **local (`.loops/workflows/`) > global (`~/.config/tchelvis/loops/workflows/`) > built-in presets** (matching `tchelvis loop list`, where a local workflow overrides a preset of the same name), attaching parsed `stages` for local/global workflows and accurate stage metadata for the 4 presets:
     - `fast-worker-reviewer`: `implement` (`worker`, `edits: true`), `review` (`reviewer`, `verdict_gate: true`)
     - `designer-worker-reviewer`: `design` (`designer`), `implement` (`worker`, `edits: true`), `review` (`reviewer`, `verdict_gate: true`)
     - `worker-reviewer-critic`: `implement` (`worker`, `edits: true`), `review` (`reviewer`), `audit` (`critic`, `verdict_gate: true`)
     - `planner-worker-tester-critic`: `plan` (`planner`), `implement` (`worker`, `edits: true`), `test` (`tester`, `edits: true`), `audit` (`critic`, `verdict_gate: true`)
  3. In `inspect_loop_workflow(workflow)`, run `tchelvis loop models <workflow>` (when available). Note CLI contract: `tchelvis loop models <workflow>` prints resolved models + `Confirmação pendente...` to **stdout** with exit code `0`, and prints missing-default errors (`Erro: etapa '<id>': provider ausente...`) to **stderr** with exit code `2` (no `--json` flag). Therefore `inspect_loop_workflow` MUST parse combined `stdout` + `stderr` on both exit `0` and exit `2` rather than treating exit `2` as an IPC failure:
     - Resolved lines: `<stage_id> (<role>): <cli:model> — origem: ...`
     - Missing-default lines: `etapa '<stage_id>': provider ausente e sem padrão em [defaults.<role>] para o role '<role>'`
     - Pending confirmation notice (`tchelvis loop models confirm <workflow>`).
- **Repository model confirmation (`confirm_loop_models`):**
  - Expose `confirm_loop_models(workflow: String)` invoking non-interactive `tchelvis loop models confirm <workflow>` (using `validate_workflow_name`) so projects with `.loops/models.toml` can confirm repo models directly from the UI.

### 5.3 Guided Loop & Workflow Creation Modals + Model Picker
- **Centered Modals (`LoopCreateModal`, `WorkflowCreateModal`):**
  - Move `+ Novo Loop` and `+ Criar Workflow` forms out of the narrow inline `.loops-content` column into dedicated centered modals (following `SettingsModal` backdrop/ESC/modal-count patterns, `width: min(680px, 94vw)`, `max-height: 88vh`, scrollable body) so creating loops/workflows is comfortable even when the main Studio window is half-screen.
  - Keep `LoopsPanel` focused on run selection, live status, staging controls, stages timeline, and report viewer. (If `params?.draftTitle` or `params?.draftSpec` arrives from Kanban "Enviar para Loop", automatically open `LoopCreateModal` pre-filled.)
- **Dynamic Per-Stage Model Picker in `LoopCreateModal`:**
  - Selecting a `workflow` automatically calls `ipc.inspectLoopWorkflow(workflow)` (or uses cached workflow stages while loading) and renders **one row per stage** in that workflow (`stage.id`, `stage.role`, badge `edits` / `gate`).
  - Each stage row provides an intuitive **two-part or unified picker**:
    - **CLI / Backend selector:** `Default (workflow/tchelvis)` (if configured), `pi` (Pi Durable), `claude`, `agy`, `opencode`, `Custom`.
    - **Model selector:**
      - When `pi` is selected: dropdown grouped/ordered by configured Pi providers (`piSetupStatus.configured_providers`), `piSetupStatus.available_models`, and curated `suggested_models` formatted as `pi:<provider>/<model>`, plus a `Custom model...` text input fallback.
      - When `claude` / `agy` / `opencode` is selected: optional model name input (or empty to use CLI default, e.g. `claude` or `claude:<model>`).
      - Pre-fill smart defaults: if `tchelvis loop models` reports a default for that stage, select `Default` (or prefill it); otherwise default `pi` stages to `pi:<active_provider>/<active_model>` for worker/planner/designer/tester roles and a review/fast model if available, never forcing `implement`/`review` names on workflows that lack them.
  - Build `use_overrides` strictly from the active workflow's actual stage IDs (`${stage.id}=${overrideValue}`), skipping stages left on `Default (tchelvis)`.
  - Update `/loop` slash command (`workspaceStore.ts`) to call `ipc.inspectLoopWorkflow(workflow)`: omit `--use` overrides for stages that already have `default_model` configured in `tchelvis`, and for unconfigured stages emit `<stage.id>=<fallback>` using `piSetupStatus` (`pi:<active_provider>/<active_model>` when ready, otherwise `pi:opencode-go/hy4-flash-free` for verdict-gate stages and `pi:opencode-go/deepseek-v4.1-flash` for other stages).
- **Workflow Creator (`WorkflowCreateModal` & `validate_workflow_stages`):**
  - Visual stage sequence builder (`planner`, `designer`, `worker`, `reviewer`, `tester`, `critic`) with reorder/remove.
  - Enforce `tchelvis loop new` constraint in both `WorkflowCreateModal` and `validate_workflow_stages` (in `sidecar.rs`, updating existing offline test to end with `reviewer`): the **last stage** must be a verdict gate (`reviewer` or `critic`). Show a clear inline indicator and disable submit (plus offer a quick "+ Add Reviewer/Critic gate" button) if the last stage is not `reviewer` or `critic`.

### 5.4 Clearer Verification (`checkLoop`)
- Extend `check_loop` IPC (`checkLoop(workflow, useOverrides, live?: boolean)`) so Rust passes `--live` when `live === true`.
- In `LoopCreateModal`:
  - Primary **Verificar** button (free static check) + secondary **Teste Live (--live)** checkbox/toggle or button.
  - Render a structured check summary card above the collapsible raw CLI output:
    - `tchelvis` CLI availability badge
    - `auto_approve_in_sandbox` status badge (enabled / disabled / unknown)
    - Overall Pass / Fail status + extracted error/action hints (e.g., if `pending_confirmation` is detected, show a one-click **Confirmar Modelos do Repo** button; if `pi` auth is missing, show a button to open Pi Setup).
    - Collapsible `<pre>` with the full raw `tchelvis loop check` output for debugging.

### 5.5 Running Loop Visibility
- **Global Top Bar (`PresetsBar.tsx`):**
  - When `runningRuns = loopRuns.filter(r => r.status === 'running')` is non-empty, display a clickable animated pill (`Loop rodando` / `{count} loop(s) rodando` + current stage/cycle when 1 run is active) with a pulsing dot. Clicking it focuses/opens the `Loops` panel on the active running loop.
- **Activity Bar (`DockManager.tsx`):**
  - Show a pulsing status badge/dot on the Loops icon (`RepeatIcon`) whenever at least one loop is `running`.
- **Active Run Card (`LoopsPanel.tsx`):**
  - When `activeRun.status === 'running'`, render a live status banner at the top of the card showing: pulsing indicator, current stage (`activeRun.current_stage`), cycle progress (`Ciclo X/Y`), and live elapsed timer (`mm:ss` computed from `activeRun.created_at` updating every 1s).
- **Reliability Polling (`App.tsx` / `workspaceStore.ts`):**
  - Keep `loops://updated` and `fs://changed` watchers, and add a lightweight 3s safety refresh interval **only while** `loopRuns.some(r => r.status === 'running')` so elapsed/heartbeat updates never stall if a filesystem event is missed.

### 5.6 Documentation (`README.md`, `README.pt-BR.md`, `README.zh-CN.md`)
- Update all three READMEs symmetrically:
  - **Use Cases / Key Differentiators:** Mention the integrated **Kanban Board** (`.hub/kanban.json` + `/kanban`), **Git Branch Selector/Creator** in the top bar, **Browser Panel**, and the improved **Tchelvis Loops** experience (preset + local/global custom workflows, per-stage model picker, verification with `--live`, and live running indicators).
  - **Development & Contributing (PRs) Section:**
    - Prerequisites (Node.js 20+, Rust stable, Tauri v2 Linux system deps: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, etc., optional `tchelvis` & `pi` CLIs).
    - Project layout overview (`src/` React + TypeScript + Dockview, `src-tauri/` Rust core + `desktop` feature separation, `defaults/`).
    - Local commands: `npm ci`, `npm run dev`, `npm test` (Vitest), `cargo test --manifest-path src-tauri/Cargo.toml` (headless Rust unit tests), `npm run build`, and `cargo tauri dev` / desktop build (`--features desktop,custom-protocol`).
    - PR workflow guidelines (create a feature branch, run `npm test` + `cargo test` + `npm run build`, keep changes focused, update `docs/DECISIONS.md` / READMEs if behavior changes).

---

## 6. Verification & Testing Plan

- **Rust unit tests (`cargo test --manifest-path src-tauri/Cargo.toml`):**
  - Parsing `[[stages]]` from `.loops/workflows/*.toml` and `~/.config/tchelvis/loops/workflows/*.toml`.
  - Parsing `tchelvis loop models <workflow>` output (both configured defaults with pending confirmation and missing-default errors).
  - `check_loop` with `live = true` passing `--live` to `tchelvis`.
  - `confirm_loop_models` calling `tchelvis loop models confirm <workflow>`.
- **Frontend unit/component tests (`npm test`):**
  - `tchelvisLoops.test.ts`: Test `LoopCreateModal` dynamically rendering stages for non-default workflows (`designer-worker-reviewer`, `planner-worker-tester-critic`, local custom workflows), building exact stage-ID overrides (no hardcoded `implement`/`review`), workflow creator enforcing verdict-gate last stage, `checkLoop` structured status + `--live`, running-loop indicator in `PresetsBar` / `DockManager` / `LoopsPanel`, and `/loop` slash command compatibility.
- **Typecheck & production build (`npm run build`):**
  - Ensure `tsc && vite build` passes cleanly with zero errors.

---

## 7. Builder Calls

- Exact visual styling tokens (using existing `--hub-accent`, `--hub-surface`, `.modal-backdrop`, `.status-running` CSS variables across all 4 themes).
- Exact list of curated non-Pi CLI presets (`claude`, `agy`, `opencode`) in the stage CLI dropdown (all supporting optional `:model` suffix or bare CLI name).
- `/loop` slash command omits `--use` for stages that already have `default_model` configured in `tchelvis` and falls back to `piSetupStatus` (or `opencode-go` defaults when unconfigured) for missing stages.
- `validate_workflow_stages` in `src-tauri/src/sidecar.rs` enforces the verdict-gate last stage rule (`reviewer` or `critic`) in sync with `tchelvis loop new` and `WorkflowCreateModal` (updating the offline test in `sidecar.rs` accordingly).
