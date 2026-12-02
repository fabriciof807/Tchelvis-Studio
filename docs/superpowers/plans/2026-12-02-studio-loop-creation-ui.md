# Studio Loop Creation UX, Half-Screen Responsiveness & Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Tchelvis Studio usable on half-screen windows, support all preset and custom workflows with guided per-stage model selection and structured verification (`--live`), surface clear global/local running-loop indicators, and update all three READMEs with a Development/PR guide.

**Architecture:** Extend `src-tauri` (`types.rs`, `sidecar.rs`, `lib.rs`) to expose parsed workflow stages (`[[stages]]` + preset metadata) and `tchelvis loop models` / `confirm` / `check --live` results over IPC, then mirror those DTOs in `src/types/ipc.ts`. Clamp drawer widths and enable toolbar wrapping in `DockManager.tsx` / `PresetsBar.tsx` / `index.css`, move loop & workflow creation into centered modals (`LoopCreateModal`, `WorkflowCreateModal`), add live running indicators across `PresetsBar`, `DockManager`, and `LoopsPanel`, and update the three READMEs + `docs/DECISIONS.md`.

**Tech Stack:** Rust (`serde`, `toml`, Tauri v2), React 19, TypeScript, Zustand, Dockview, Vitest + Testing Library, Cargo test.

**Spec:** [docs/superpowers/specs/2026-12-02-studio-loop-creation-ui-design.md](file:///home/ubuntu/.gemini/antigravity/worktrees/game-hub/studio_loop_creation_ui/docs/superpowers/specs/2026-12-02-studio-loop-creation-ui-design.md)

## Global Constraints

- Headless Rust tests must compile and pass with `cargo test --manifest-path src-tauri/Cargo.toml` (`default = []`, no GTK/WebKitGTK dependency).
- All Rust/TS IPC structs and fields must use `snake_case`.
- Offline/browser/Vitest mocks in `src/types/ipc.ts` must mirror every new IPC command and field.
- All new UI strings must be localized across `pt-BR`, `en`, and `zh-CN` in `src/i18n/index.ts`.
- Never expose secrets from `~/.pi/agent/auth.json`; validate all `tchelvis` inputs (`validate_workflow_name`, `validate_use_override`, `validate_new_workflow_name`, `validate_workflow_stages`).

## Review Focus

- Duplicate stage roles or omitted `id` in custom workflow TOMLs (`worker,worker,reviewer`): `id` derivation must yield `worker`, `worker-2`, `reviewer` and pass exact `<stage.id>=...` overrides.
- Non-zero exit code (`rc=2`) from `tchelvis loop models <workflow>` when defaults are missing: `inspect_loop_workflow` must parse combined `stdout` + `stderr` into structured missing-model stage entries rather than failing the IPC call.
- Precedence collision when a local/global workflow shares a preset name (e.g. `fast-worker-reviewer`): local > global > preset must win and preserve parsed `stages`.
- Narrow half-screen viewport (~700px) with oversized `localStorage` drawer sizes: initial mount and window resize must clamp drawers so `.center-column` retains at least `280px` and toolbars wrap without clipping buttons.
- Switching workflows in `LoopCreateModal`: stage overrides must reset to match the newly selected workflow's exact stage IDs (never leaking `implement`/`review` into `planner-worker-tester-critic` or custom workflows).

---

### Task 1: Rust Backend — Stage Discovery, `inspect_loop_workflow`, `confirm_loop_models`, and `check_loop --live`

**Files:**
- Modify: `src-tauri/src/types.rs:304-330`
- Modify: `src-tauri/src/sidecar.rs:1482-1960, 2240-2787`
- Modify: `src-tauri/src/lib.rs:374-445, 1050-1070, 1468-1580, 1635-1660`
- Test: `src-tauri/src/sidecar.rs` (`mod tests`), `src-tauri/src/lib.rs` (`mod tests`)

**Interfaces:**
- Produces (Rust types in `src-tauri/src/types.rs`):
  - `LoopWorkflowStageInfo { id: String, role: String, edits: bool, verdict_gate: bool, default_model: Option<String>, model_source: Option<String> }`
  - `LoopWorkflowInfo { name: String, source: String, description: String, #[serde(default)] stages: Vec<LoopWorkflowStageInfo> }`
  - `LoopWorkflowDetails { workflow: LoopWorkflowInfo, models_configured: bool, pending_confirmation: bool, warnings: Vec<String>, raw_models_output: String }`
- Produces (`TchelvisAdapter` & `cmd_*` in `sidecar.rs` / `lib.rs`):
  - `TchelvisAdapter::inspect_workflow(&self, workspace_root: &Path, workflow: &str) -> Result<LoopWorkflowDetails, String>`
  - `TchelvisAdapter::confirm_workflow_models(&self, workspace_root: &Path, workflow: &str) -> Result<String, String>`
  - `TchelvisAdapter::check_loop(&self, workspace_root: &Path, workflow: &str, use_overrides: &[String], live: bool) -> Result<LoopCheckResult, String>`
  - Tauri commands: `inspect_loop_workflow(workflow: String)`, `confirm_loop_models(workflow: String)`, updated `check_loop(workflow: String, use_overrides: Option<Vec<String>>, live: Option<bool>)`

- [ ] **Step 1: Write failing Rust tests in `src-tauri/src/sidecar.rs` (`mod tests`)**

Add tests covering:
1. `parse_workflow_toml_derives_missing_stage_ids_and_defaults`: TOML with `[[stages]] role = "worker"`, `role = "worker"`, `role = "reviewer"` (no explicit `id`/`edits`/`verdict_gate`) derives `worker` (`edits=true`), `worker-2` (`edits=true`), `reviewer` (`verdict_gate=true`).
2. `list_workflows_respects_local_over_global_over_preset_precedence`: local `.loops/workflows/fast-worker-reviewer.toml` overrides preset and preserves parsed stages.
3. `inspect_workflow_parses_configured_models_and_missing_defaults_non_fatal`: fake `tchelvis` returning exit `0` with `Modelos efetivos de ...` + `Confirmação pendente` sets `models_configured: true`, `pending_confirmation: true`, and populates `default_model`/`model_source`; fake `tchelvis` returning exit `2` on stderr with `Erro: etapa 'plan': provider ausente...` returns `Ok(LoopWorkflowDetails { models_configured: false, ... })` without erroring.
4. `check_loop_passes_live_flag_and_confirm_models_runs_confirm`: verifies `--live` is forwarded when `live = true`, and `confirm_workflow_models` runs `loop models confirm <workflow>`.
5. Update `create_workflow_offline_fallback_and_list_workflows_scans_local_toml` (`sidecar.rs:2683`) to pass `["designer", "worker", "reviewer"]` (matching the verdict-gate rule) and add assertion that `["designer", "worker", "tester"]` is rejected by `validate_workflow_stages`.

- [ ] **Step 2: Run Rust tests to verify they fail**

Run: `cargo test --manifest-path src-tauri/Cargo.toml sidecar::tests`
Expected: FAIL (compile error / missing fields & methods).

- [ ] **Step 3: Implement DTOs in `src-tauri/src/types.rs`**

Add `LoopWorkflowStageInfo` and `LoopWorkflowDetails`, and add `#[serde(default)] pub stages: Vec<LoopWorkflowStageInfo>` to `LoopWorkflowInfo`.

- [ ] **Step 4: Implement stage parsing, precedence, `inspect_workflow`, `confirm_workflow_models`, `check_loop(..., live)`, and verdict-gate validation in `src-tauri/src/sidecar.rs`**

- Update `validate_workflow_stages` so the last stage must be `"reviewer"` or `"critic"`.
- Update `create_workflow` offline TOML writer to emit `id` (deduplicated `<role>`, `<role>-2`, ...), `edits = true` for `worker`/`tester`, and `verdict_gate = true` for `reviewer`/`critic`.
- Extract `parse_workflow_toml(path: &Path, stem: &str, source: &str) -> LoopWorkflowInfo` and scan both `<ws>/.loops/workflows/*.toml` (`"local"`) and `$HOME/.config/tchelvis/loops/workflows/*.toml` (`"global"`).
- Add accurate `preset_stages(name: &str) -> Vec<LoopWorkflowStageInfo>` for the 4 presets (`fast-worker-reviewer`, `designer-worker-reviewer`, `worker-reviewer-critic`, `planner-worker-tester-critic`).
- Update `merge_workflows_with_priority` so local > global > `tchelvis loop list` > presets (preserving parsed `stages`).
- Implement `parse_loop_models_output` and `DefaultTchelvisAdapter::inspect_workflow`, `confirm_workflow_models`, and `check_loop(..., live: bool)` (passing `--live` when `live` is `true`).

- [ ] **Step 5: Wire IPC handlers in `src-tauri/src/lib.rs`**

Add `cmd_inspect_loop_workflow`, `cmd_confirm_loop_models`, update `cmd_check_loop` signature (`live: Option<bool>`), expose `inspect_loop_workflow` and `confirm_loop_models` in `desktop_ipc`, register both in `tauri::generate_handler!`, and update `lib.rs` unit test `cmd_check_loop(..., None, None)`.

- [ ] **Step 6: Run all Rust tests**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: PASS (all tests green).

- [ ] **Step 7: Commit Task 1**

```bash
git add src-tauri/src/types.rs src-tauri/src/sidecar.rs src-tauri/src/lib.rs
git commit -m "feat(loops): expose workflow stages, model inspection, confirm, and live check in backend"
```

---

### Task 2: Frontend IPC Types, Browser/Vitest Mocks & Stage-Aware `/loop` Command

**Files:**
- Modify: `src/types/ipc.ts:63-82, 524-550, 980-1045`
- Modify: `src/store/workspaceStore.ts:764-807`
- Test: `src/__tests__/tchelvisLoops.test.ts`

**Interfaces:**
- Consumes: `LoopWorkflowStageInfo`, `LoopWorkflowInfo.stages`, `LoopWorkflowDetails`, `inspect_loop_workflow`, `confirm_loop_models`, `check_loop(..., live)` from Task 1.
- Produces (TypeScript in `src/types/ipc.ts`):
  - `LoopWorkflowStageInfo`, updated `LoopWorkflowInfo` (with `stages?: LoopWorkflowStageInfo[]`), `LoopWorkflowDetails`
  - `ipc.inspectLoopWorkflow(workflow: string): Promise<LoopWorkflowDetails>`
  - `ipc.confirmLoopModels(workflow: string): Promise<string>`
  - `ipc.checkLoop(workflow: string, useOverrides?: string[], live?: boolean): Promise<LoopCheckResult>`

- [ ] **Step 1: Write failing tests in `src/__tests__/tchelvisLoops.test.ts`**

Add tests for:
1. `ipc.inspectLoopWorkflow('planner-worker-tester-critic')` returns 4 stages (`plan`, `implement`, `test`, `audit`) and `ipc.createLoopWorkflow` enforces verdict-gate last stage and attaches `stages` to the mock workflow.
2. `ipc.checkLoop('fast-worker-reviewer', [...], true)` accepts `live = true` and reflects `--live` in mock output; `ipc.confirmLoopModels('fast-worker-reviewer')` resolves cleanly.
3. `/loop --workflow planner-worker-tester-critic Adicionar testes de colisão` in `workspaceStore.ts` dispatches using `plan`, `implement`, `test`, `audit` overrides (omitting overrides for stages that already have `default_model`, and falling back to `piSetupStatus` when configured).

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npm test -- src/__tests__/tchelvisLoops.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `src/types/ipc.ts`**

Add `LoopWorkflowStageInfo`, `LoopWorkflowDetails`, extend `LoopWorkflowInfo` with `stages?: LoopWorkflowStageInfo[]`, update `mockWorkflows` with preset `stages`, update `createLoopWorkflow` mock (enforcing last stage `reviewer`/`critic` + populating `stages`), update `checkLoop` to forward `live?: boolean`, and add `inspectLoopWorkflow` + `confirmLoopModels` (with Tauri `invoke` + browser/Vitest mocks).

- [ ] **Step 4: Update `/loop` slash command in `src/store/workspaceStore.ts`**

Inside `sendChatMessage` when `loopCmd` matches:
- Inspect the workflow via `ipc.inspectLoopWorkflow(loopCmd.workflow).catch(() => null)`.
- Build `use_overrides` only for stages with `!stage.default_model`, using `piSetupStatus` (`pi:${active_provider}/${active_model}` when `provider_ready && active_provider && active_model`) or fallback `pi:opencode-go/hy4-flash-free` (for `verdict_gate` / `reviewer` / `critic`) / `pi:opencode-go/deepseek-v4.1-flash` (for other roles). If stage inspection returns no stages, fall back to `implement` / `review` only when workflow is `fast-worker-reviewer` (or empty).

- [ ] **Step 5: Run Vitest**

Run: `npm test -- src/__tests__/tchelvisLoops.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit Task 2**

```bash
git add src/types/ipc.ts src/store/workspaceStore.ts src/__tests__/tchelvisLoops.test.ts
git commit -m "feat(loops): add workflow stage IPC types, mocks, and stage-aware /loop dispatch"
```

---

### Task 3: Half-Screen Responsive Layout & Global Running-Loop Indicators

**Files:**
- Modify: `src/index.css:296-440, 800-835, 1600-1935`
- Modify: `src/docking/DockManager.tsx:188-260, 450-465`
- Modify: `src/docking/PresetsBar.tsx:14-123`
- Modify: `src/App.tsx:73-156`
- Modify: `src/i18n/index.ts` (all 3 locales: `pt-BR`, `en`, `zh-CN`)
- Test: `src/__tests__/tchelvisLoops.test.ts`

**Interfaces:**
- Consumes: `loopRuns` and `requestOpenPanel` from `useWorkspaceStore`.
- Produces:
  - Responsive drawer clamping in `DockManager.tsx` (`clampDrawerSizesForViewport`) and CSS `max-width` bounds in `src/index.css`.
  - Global running-loop pill in `PresetsBar.tsx` + pulsing badge on Loops icon in `DockManager.tsx`.
  - Safety 3s polling effect in `App.tsx` active only while `loopRuns.some((r) => r.status === 'running')`.

- [ ] **Step 1: Write failing tests in `src/__tests__/tchelvisLoops.test.ts`**

Add tests for:
1. `PresetsBar` renders a clickable running-loop pill (`1 loop rodando` / `Loop rodando`) when `loopRuns` contains a `running` run, and clicking it triggers `requestOpenPanel('loops', 'Loops', { runId })`; renders nothing when no loop is `running`.
2. `clampDrawerSizesForViewport({ left: 320, right: 420 }, 760)` clamps widths so `760 - 44 (activity bar) - left - right >= 280`.

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npm test -- src/__tests__/tchelvisLoops.test.ts`
Expected: FAIL.

- [ ] **Step 3: Add i18n keys to `src/i18n/index.ts` (`pt-BR`, `en`, `zh-CN`)**

Add keys for running indicator (`loops.runningBadgeSingle`, `loops.runningBadgeMulti`, `loops.runningBannerTitle`, `loops.elapsed`, etc.) plus modal/model-picker/check keys needed in Task 4 so i18n stays complete.

- [ ] **Step 4: Update `src/docking/DockManager.tsx`, `src/docking/PresetsBar.tsx`, `src/App.tsx`, and `src/index.css`**

- Export pure helper `clampDrawerSizesForViewport(sizes, viewportWidth)` in `DockManager.tsx`, apply on initial CSS var setup, `window` `resize` listener, and during `startResize`.
- Add running-count pulsing dot badge on the `RepeatIcon` activity button in `DockManager.tsx`.
- Add clickable running-loop pill in `PresetsBar.tsx` (using `loopRuns.filter(r => r.status === 'running')`).
- Add 3s interval in `App.tsx` gated on `loopRuns.some((r) => r.status === 'running')` calling `refreshLoopRuns()`.
- Update `src/index.css` so `.left-drawer` / `.right-drawer` respect viewport-proportional `max-width`, `.presets-bar` and `.panel-toolbar` wrap cleanly (`height: auto; min-height: ...; flex-wrap: wrap;`), `.select-sm` prevents overflow, and add pulsing dot keyframes (`@keyframes hub-pulse`).

- [ ] **Step 5: Run Vitest**

Run: `npm test`
Expected: PASS.

- [ ] **Step 6: Commit Task 3**

```bash
git add src/index.css src/docking/DockManager.tsx src/docking/PresetsBar.tsx src/App.tsx src/i18n/index.ts src/__tests__/tchelvisLoops.test.ts
git commit -m "feat(ui): make drawers/toolbars responsive for half-screen and add global running-loop indicators"
```

---

### Task 4: Guided `LoopCreateModal`, `WorkflowCreateModal` & Live `LoopsPanel`

**Files:**
- Create: `src/components/LoopCreateModal.tsx`
- Create: `src/components/WorkflowCreateModal.tsx`
- Modify: `src/panels/LoopsPanel.tsx`
- Modify: `src/index.css`
- Test: `src/__tests__/tchelvisLoops.test.ts`

**Interfaces:**
- Consumes: `ipc.listLoopWorkflows`, `ipc.inspectLoopWorkflow`, `ipc.confirmLoopModels`, `ipc.checkLoop`, `ipc.dispatchLoop`, `ipc.createLoopWorkflow`, `useWorkspaceStore` (`piSetupStatus`, `loopRuns`, `refreshLoopRuns`, `refreshLoopWorkflows`, `incrementModalCount`, `decrementModalCount`, `setPiSetupOpen`, `toggleRight`).
- Produces:
  - `LoopCreateModal`: centered modal (`open`, `onClose`, `initialWorkflow?`, `initialTitle?`, `initialSpec?`, `onCreated(run)`).
  - `WorkflowCreateModal`: centered modal (`open`, `onClose`, `onCreated(workflow)`).
  - Updated `LoopsPanel`: opens modals instead of inline forms, shows live running progress banner (pulsing indicator + current stage + cycle + live `mm:ss` elapsed timer).

- [ ] **Step 1: Write failing component tests in `src/__tests__/tchelvisLoops.test.ts`**

Update/extend tests to cover:
1. Opening `+ Novo Loop` opens the modal, selects `planner-worker-tester-critic`, inspects stages (`plan`, `implement`, `test`, `audit`), displays 4 dynamic stage model selectors (fed by `piSetupStatus` + defaults), and sends exact stage ID overrides (`plan=...`, `implement=...`, `test=...`, `audit=...`) — NOT hardcoded `implement`/`review` when a custom workflow (`planner`, `worker`, `reviewer`) is chosen.
2. Clicking **Verificar** with and without `--live` calls `ipc.checkLoop(workflow, overrides, live)` and renders structured status (`tchelvis`, `auto_approve_in_sandbox`, pending confirmation button calling `ipc.confirmLoopModels`, collapsible raw output).
3. Opening `+ Criar Workflow` opens `WorkflowCreateModal`, disables submit when the last stage is `worker` or `tester`, and enables submit once `reviewer` or `critic` is last (plus quick "+ Add reviewer gate" helper).
4. `LoopsPanel` renders live running banner with current stage, cycle (`Ciclo 1/2`), elapsed time, active stop button, and branch-only integrate action.

- [ ] **Step 2: Run Vitest to verify tests fail**

Run: `npm test -- src/__tests__/tchelvisLoops.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `src/components/LoopCreateModal.tsx` and `src/components/WorkflowCreateModal.tsx`**

- Follow `SettingsModal` patterns (`incrementModalCount`/`decrementModalCount`, `Escape` key closes, click backdrop closes).
- In `LoopCreateModal`:
  - Workflow selector (`preset` / `local` / `global` badges) + quick `+ Criar Workflow` button.
  - Per-stage rows built from `inspectLoopWorkflow` (`stage.id`, `stage.role`, `edits` / `verdict gate` badges):
    - Mode/CLI selector: `Default (workflow)` (when `default_model` exists), `pi`, `claude`, `agy`, `opencode`, `Custom`.
    - When `pi`: model dropdown populated from `piSetupStatus` (`configured_providers`, `available_models`, `providers[].suggested_models`) formatted as `pi:<provider>/<model>`, plus custom model text input option.
    - When `claude`/`agy`/`opencode`: optional model suffix input (`cli` or `cli:model`).
    - When `Custom`: raw `cli:model` text input.
  - Verification controls: **Verificar** button + `Teste live (--live)` toggle, structured status card (pass/fail, `auto_approve_in_sandbox` badge, one-click `Confirmar Modelos do Repo` if `pending_confirmation`, collapsible raw output).
- In `WorkflowCreateModal`:
  - Slug input, optional description, visual stage sequence with move up/down/remove, role palette, live verdict-gate check ensuring last stage is `reviewer` or `critic` with one-click `+ Adicionar Reviewer` helper.

- [ ] **Step 4: Refactor `src/panels/LoopsPanel.tsx` and add modal/live-banner styles in `src/index.css`**

- Replace inline forms with `LoopCreateModal` and `WorkflowCreateModal` triggers (`params?.draftTitle` / `params?.draftSpec` opens `LoopCreateModal` pre-filled).
- Add live running banner with pulsing dot, current stage, cycle progress, and `mm:ss` elapsed timer (1s `setInterval` only while `activeRun?.status === 'running'`).

- [ ] **Step 5: Run Vitest & `npm run build`**

Run: `npm test && npm run build`
Expected: PASS (all tests + TypeScript + Vite build clean).

- [ ] **Step 6: Commit Task 4**

```bash
git add src/components/LoopCreateModal.tsx src/components/WorkflowCreateModal.tsx src/panels/LoopsPanel.tsx src/index.css src/__tests__/tchelvisLoops.test.ts
git commit -m "feat(loops): add guided LoopCreateModal, WorkflowCreateModal, and live running banner"
```

---

### Task 5: Update READMEs (`README.md`, `README.pt-BR.md`, `README.zh-CN.md`), `docs/DECISIONS.md` & Full Verification

**Files:**
- Modify: `README.md`
- Modify: `README.pt-BR.md`
- Modify: `README.zh-CN.md`
- Modify: `docs/DECISIONS.md`

- [ ] **Step 1: Update `README.md`, `README.pt-BR.md`, and `README.zh-CN.md`**

In all three files:
1. Update **Use Cases** / **Key Differentiators** to reflect:
   - Integrated **Kanban Board** (`.hub/kanban.json`, `/kanban`, Send to Loop).
   - **Git Branch Selector / Creator** in the top bar (loops integrate onto the active branch).
   - **Tchelvis Loops Studio UI:** preset, project-local (`.loops/workflows/*.toml`), and global (`~/.config/tchelvis/loops/workflows/*.toml`) workflows, per-stage CLI/model picker, static & `--live` verification, global running-loop indicators, and half-screen responsive layout.
   - Embedded **Browser Panel** (optional WebView research/preview alongside external capture).
2. Add a dedicated **Development & Contributing (Pull Requests)** section (`Desenvolvimento & Contribuição (PRs)` / `开发与贡献 (Pull Requests)`):
   - Prerequisites: Node.js 20+, Rust stable toolchain, Tauri v2 Linux packages (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`), and optional `tchelvis` + `pi` CLIs.
   - Architecture/folder structure (`src/`, `src-tauri/` with `default` headless core vs `desktop` feature, `defaults/`, `docs/DECISIONS.md`).
   - Development commands (copied/verified against `package.json` & `src-tauri/Cargo.toml`):
     - `npm ci`
     - `npm run dev` (frontend browser/mock mode)
     - `npm test` (Vitest unit & component tests)
     - `cargo test --manifest-path src-tauri/Cargo.toml` (headless Rust tests)
     - `npm run build`
     - `npx tauri dev` or `cargo run --manifest-path src-tauri/Cargo.toml --features desktop`
   - Pull Request checklist (branch from `main`/target, keep changes focused, run `npm test`, `cargo test`, `npm run build`, update docs/`docs/DECISIONS.md` if behavior changes).

- [ ] **Step 2: Record architectural decision in `docs/DECISIONS.md`**

Append a concise `2026-12-02` entry documenting the half-screen responsive clamping, modal-based workflow/loop creation, dynamic per-stage discovery (`list_loop_workflows` + `inspect_loop_workflow` + `confirm_loop_models`), and running-loop visibility indicators.

- [ ] **Step 3: Run full verification suite**

Run:
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `npm test`
- `npm run build`
Expected: All Rust tests pass, all Vitest suites pass, TypeScript + Vite production build succeeds with zero errors.

- [ ] **Step 4: Commit Task 5**

```bash
git add README.md README.pt-BR.md README.zh-CN.md docs/DECISIONS.md
git commit -m "docs: update READMEs with loop UI/Studio improvements and add development/PR guide"
```
