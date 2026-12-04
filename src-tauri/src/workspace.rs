use crate::types::{
    CaptureSaved, FileTreeNode, GlobalConfig, MarkdownFilePayload, ProjectConfig, RecentWorkspace,
    WriteMarkdownResult,
};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_CAPTURE_QUOTA_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct HubLock {
    pub pid: u32,
    pub socket_path: String,
}

/// Computes lowercase hex SHA-256 digest of `data`.
pub fn sha256_hex(data: &[u8]) -> String {
    const HEX_LUT: &[u8; 16] = b"0123456789abcdef";
    let mut hasher = Sha256::new();
    hasher.update(data);
    let result = hasher.finalize();
    let mut out = String::with_capacity(64);
    for &b in result.as_slice() {
        out.push(HEX_LUT[(b >> 4) as usize] as char);
        out.push(HEX_LUT[(b & 0x0f) as usize] as char);
    }
    out
}

/// Returns `$XDG_RUNTIME_DIR/game-hub` (never `/tmp`), falling back to
/// `~/.local/state/game-hub/run` when `XDG_RUNTIME_DIR` is not set.
pub fn runtime_socket_dir() -> Result<PathBuf, String> {
    let base = if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR") {
        if !xdg.trim().is_empty() {
            PathBuf::from(xdg)
        } else {
            fallback_runtime_base()?
        }
    } else {
        fallback_runtime_base()?
    };
    let dir = base.join("game-hub");
    fs::create_dir_all(&dir).map_err(|e| format!("failed to create runtime socket dir: {e}"))?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("failed to set runtime socket dir permissions: {e}"))?;
    Ok(dir)
}

fn fallback_runtime_base() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join(".local/state"))
}

/// Returns the per-process control socket path in `$XDG_RUNTIME_DIR/game-hub/<pid>.sock`.
pub fn current_socket_path() -> Result<PathBuf, String> {
    let dir = runtime_socket_dir()?;
    Ok(dir.join(format!("{}.sock", std::process::id())))
}

/// Returns `~/.config/game-hub`.
pub fn config_dir() -> Result<PathBuf, String> {
    if let Ok(xdg_cfg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg_cfg.trim().is_empty() {
            return Ok(PathBuf::from(xdg_cfg).join("game-hub"));
        }
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join(".config/game-hub"))
}

/// Copies `defaults/` into `~/.config/game-hub/` on first run if files are absent.
pub fn ensure_default_config(defaults_dir: Option<&Path>) -> Result<GlobalConfig, String> {
    let cfg_root = config_dir()?;
    fs::create_dir_all(&cfg_root).map_err(|e| format!("failed to create config dir: {e}"))?;

    if let Some(src_root) = defaults_dir {
        if src_root.exists() {
            copy_missing_recursive(src_root, &cfg_root)?;
        }
    }

    let config_toml = cfg_root.join("config.toml");
    if config_toml.exists() {
        let raw = fs::read_to_string(&config_toml)
            .map_err(|e| format!("failed to read config.toml: {e}"))?;
        let parsed: GlobalConfig =
            toml::from_str(&raw).map_err(|e| format!("failed to parse config.toml: {e}"))?;
        Ok(parsed)
    } else {
        Ok(GlobalConfig::default())
    }
}

fn copy_missing_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("failed to create {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("failed to read {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_missing_recursive(&src_path, &dst_path)?;
        } else if !dst_path.exists() {
            fs::copy(&src_path, &dst_path)
                .map_err(|e| format!("failed to copy {}: {e}", src_path.display()))?;
        }
    }
    Ok(())
}

/// Validates that `rel_path` stays strictly inside `workspace_root`, rejecting
/// absolute paths, `..` traversal, and symlinks pointing outside `workspace_root`.
pub fn canonicalize_in_workspace(workspace_root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let canonical_root = fs::canonicalize(workspace_root)
        .map_err(|e| format!("failed to canonicalize workspace root: {e}"))?;
    canonicalize_in_canonical_workspace(&canonical_root, rel_path)
}

/// Validates that `rel_path` stays strictly inside an already-canonicalized
/// `canonical_root`, avoiding a redundant `fs::canonicalize(workspace_root)` syscall.
pub fn canonicalize_in_canonical_workspace(
    canonical_root: &Path,
    rel_path: &str,
) -> Result<PathBuf, String> {
    if rel_path.trim().is_empty() {
        return Err("path must not be empty".to_string());
    }
    let rel = Path::new(rel_path);
    if rel.is_absolute() {
        return Err(format!("absolute paths are not allowed: {rel_path}"));
    }

    let mut clean_parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(p) => clean_parts.push(p.to_os_string()),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("path traversal is not allowed: {rel_path}"));
            }
        }
    }
    if clean_parts.is_empty() {
        return Err("path resolves to workspace root".to_string());
    }

    let candidate = clean_parts
        .iter()
        .fold(canonical_root.to_path_buf(), |acc, p| acc.join(p));

    if candidate.exists() {
        let resolved = fs::canonicalize(&candidate)
            .map_err(|e| format!("failed to canonicalize path {rel_path}: {e}"))?;
        if !resolved.starts_with(canonical_root) {
            return Err(format!(
                "symlink escapes workspace root: {}",
                resolved.display()
            ));
        }
        return Ok(resolved);
    }

    // For non-existent target files (e.g. creating a new markdown note or capture),
    // canonicalize the deepest existing ancestor and verify it stays inside root.
    let mut ancestor = candidate.as_path();
    let mut tail = Vec::new();
    while !ancestor.exists() {
        if let Some(name) = ancestor.file_name() {
            tail.push(name.to_os_string());
        }
        ancestor = ancestor
            .parent()
            .ok_or_else(|| format!("invalid path: {rel_path}"))?;
    }
    let resolved_ancestor = fs::canonicalize(ancestor)
        .map_err(|e| format!("failed to canonicalize ancestor for {rel_path}: {e}"))?;
    if !resolved_ancestor.starts_with(canonical_root) {
        return Err(format!(
            "target ancestor escapes workspace root: {}",
            resolved_ancestor.display()
        ));
    }
    let mut final_path = resolved_ancestor;
    for part in tail.into_iter().rev() {
        final_path.push(part);
    }
    Ok(final_path)
}

/// Returns `true` when `.hub/project.json` does NOT exist AND the directory
/// contains no entries other than `.git`.
pub fn is_workspace_uninitialized(workspace_root: &Path) -> Result<bool, String> {
    if workspace_root.join(".hub/project.json").exists() {
        return Ok(false);
    }
    let entries = fs::read_dir(workspace_root)
        .map_err(|e| format!("failed to read workspace dir: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_name() != ".git" {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Reads `.hub/project.json` if present.
pub fn read_project_config(workspace_root: &Path) -> Result<Option<ProjectConfig>, String> {
    let path = workspace_root.join(".hub/project.json");
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("failed to read .hub/project.json: {e}"))?;
    let cfg: ProjectConfig = serde_json::from_str(&raw)
        .map_err(|e| format!("failed to parse .hub/project.json: {e}"))?;
    Ok(Some(cfg))
}

/// Persists `.hub/project.json` into the workspace.
pub fn write_project_config(workspace_root: &Path, cfg: &ProjectConfig) -> Result<(), String> {
    let hub_dir = workspace_root.join(".hub");
    fs::create_dir_all(&hub_dir).map_err(|e| format!("failed to create .hub dir: {e}"))?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("failed to serialize project.json: {e}"))?;
    fs::write(hub_dir.join("project.json"), json)
        .map_err(|e| format!("failed to write .hub/project.json: {e}"))
}

const STACK_SCAN_SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "Library",
    "Temp",
    "Logs",
    "obj",
    "__pycache__",
];

fn collect_stack_candidate_dirs(workspace_root: &Path) -> Vec<(PathBuf, String)> {
    let mut dirs = vec![(workspace_root.to_path_buf(), ".".to_string())];
    let mut depth1 = Vec::new();

    let push_children = |parent: &Path, parent_rel: &str, out: &mut Vec<(PathBuf, String)>| {
        let Ok(entries) = fs::read_dir(parent) else {
            return;
        };
        let mut children = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || STACK_SCAN_SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            let rel = if parent_rel == "." {
                name
            } else {
                format!("{parent_rel}/{name}")
            };
            children.push((path, rel));
        }
        children.sort_by(|a, b| a.1.cmp(&b.1));
        out.extend(children);
    };

    push_children(workspace_root, ".", &mut depth1);
    dirs.extend(depth1.iter().cloned());

    let mut depth2 = Vec::new();
    for (dir_path, rel) in &depth1 {
        push_children(dir_path, rel, &mut depth2);
    }
    dirs.extend(depth2);
    dirs
}

fn rel_marker_path(game_dir: &str, filename: &str) -> String {
    if game_dir == "." || game_dir.is_empty() {
        filename.to_string()
    } else {
        format!("{game_dir}/{filename}")
    }
}

fn read_text_snippet(path: &Path, max_bytes: usize) -> Option<String> {
    let raw = fs::read(path).ok()?;
    let slice = if raw.len() > max_bytes {
        &raw[..max_bytes]
    } else {
        &raw[..]
    };
    Some(String::from_utf8_lossy(slice).into_owned())
}

fn preferred_godot_cmd_name() -> String {
    if let Some(bin) = crate::preview::resolve_godot_binary() {
        if let Some(name) = bin.file_name().and_then(|n| n.to_str()) {
            if !name.trim().is_empty() {
                return name.to_string();
            }
        }
    }
    "godot4".to_string()
}

fn detect_web_commands(dir: &Path, game_dir: &str) -> (String, String) {
    let (dev_cmd, build_cmd) = if dir.join("pnpm-lock.yaml").is_file() {
        ("pnpm dev", "pnpm build")
    } else if dir.join("bun.lock").is_file() || dir.join("bun.lockb").is_file() {
        ("bun run dev", "bun run build")
    } else if dir.join("yarn.lock").is_file() {
        ("yarn dev", "yarn build")
    } else {
        ("npm run dev", "npm run build")
    };

    if game_dir == "." || game_dir.is_empty() {
        (dev_cmd.to_string(), build_cmd.to_string())
    } else {
        (
            format!("cd {game_dir} && {dev_cmd}"),
            format!("cd {game_dir} && {build_cmd}"),
        )
    }
}

fn has_package_json_web_project(dir: &Path) -> bool {
    let pkg = dir.join("package.json");
    if !pkg.is_file() {
        return false;
    }
    let Some(raw) = read_text_snippet(&pkg, 64 * 1024) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    val.get("scripts")
        .and_then(|s| s.get("dev").or_else(|| s.get("start")))
        .and_then(|d| d.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
        || dir.join("index.html").is_file()
}

fn is_bevy_cargo_toml(path: &Path) -> bool {
    let Some(raw) = read_text_snippet(path, 64 * 1024) else {
        return false;
    };
    raw.lines().any(|line| {
        let trimmed = line.trim();
        !trimmed.starts_with('#')
            && (trimmed.starts_with("bevy ")
                || trimmed.starts_with("bevy=")
                || trimmed.starts_with("[dependencies.bevy")
                || trimmed.contains("\"bevy\""))
    })
}

fn mentions_raylib(dir: &Path) -> Option<&'static str> {
    for candidate in [
        "CMakeLists.txt",
        "Makefile",
        "src/main.c",
        "src/main.cpp",
        "main.c",
        "main.cpp",
    ] {
        let p = dir.join(candidate);
        if p.is_file() {
            if let Some(raw) = read_text_snippet(&p, 32 * 1024) {
                if raw.to_ascii_lowercase().contains("raylib") {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

/// Automatically inspects an existing workspace directory (root + shallow subdirs up to depth 2)
/// to detect the game engine / technology stack when `.hub/project.json` is absent.
pub fn detect_project_stack(workspace_root: &Path) -> Option<ProjectConfig> {
    let candidates = collect_stack_candidate_dirs(workspace_root);

    // 1. Godot (project.godot)
    for (dir, rel) in &candidates {
        let marker = dir.join("project.godot");
        if marker.is_file() {
            let godot_bin = preferred_godot_cmd_name();
            let version_tag = read_text_snippet(&marker, 4096)
                .map(|raw| {
                    if raw.contains("config_version=5") {
                        "Godot 4"
                    } else if raw.contains("config_version=4") {
                        "Godot 3"
                    } else {
                        "Godot"
                    }
                })
                .unwrap_or("Godot");
            let marker_rel = rel_marker_path(rel, "project.godot");
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "godot".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(format!("{godot_bin} --path {rel}")),
                build_command: Some(format!(
                    "{godot_bin} --headless --path {rel} --export-debug \"Linux\""
                )),
                detected_from: Some(format!("{marker_rel} ({version_tag})")),
            });
        }
    }

    // 2. Bevy (Cargo.toml with bevy dependency)
    for (dir, rel) in &candidates {
        let cargo_toml = dir.join("Cargo.toml");
        if cargo_toml.is_file() && is_bevy_cargo_toml(&cargo_toml) {
            let run_cmd = if rel == "." {
                "cargo run".to_string()
            } else {
                format!("cd {rel} && cargo run")
            };
            let build_cmd = if rel == "." {
                "cargo build --release".to_string()
            } else {
                format!("cd {rel} && cargo build --release")
            };
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "bevy".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(format!("{} (Bevy)", rel_marker_path(rel, "Cargo.toml"))),
            });
        }
    }

    // 3. LÖVE 2D (main.lua + conf.lua or love.* API calls)
    for (dir, rel) in &candidates {
        let main_lua = dir.join("main.lua");
        if main_lua.is_file() {
            let has_conf = dir.join("conf.lua").is_file();
            let mentions_love = read_text_snippet(&main_lua, 16 * 1024)
                .map(|raw| raw.contains("love."))
                .unwrap_or(false);
            if has_conf || mentions_love {
                return Some(ProjectConfig {
                    schema_version: 1,
                    engine: "love".to_string(),
                    game_dir: rel.clone(),
                    default_branch: "main".to_string(),
                    run_command: Some(format!("love {rel}")),
                    build_command: Some("zip -9 -r build/game.love . -x \".git/*\"".to_string()),
                    detected_from: Some(format!("{} (LÖVE 2D)", rel_marker_path(rel, "main.lua"))),
                });
            }
        }
    }

    // 4. Raylib (CMakeLists.txt / Makefile / C/C++ entry referencing raylib)
    for (dir, rel) in &candidates {
        if let Some(marker) = mentions_raylib(dir) {
            let uses_cmake = dir.join("CMakeLists.txt").is_file() && !dir.join("Makefile").is_file();
            let (run_cmd, build_cmd) = if uses_cmake {
                (
                    if rel == "." {
                        "cmake -B build && cmake --build build".to_string()
                    } else {
                        format!("cd {rel} && cmake -B build && cmake --build build")
                    },
                    if rel == "." {
                        "cmake --build build".to_string()
                    } else {
                        format!("cd {rel} && cmake --build build")
                    },
                )
            } else {
                (
                    if rel == "." {
                        "make run".to_string()
                    } else {
                        format!("cd {rel} && make run")
                    },
                    if rel == "." {
                        "make".to_string()
                    } else {
                        format!("cd {rel} && make")
                    },
                )
            };
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "raylib".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(format!("{} (Raylib)", rel_marker_path(rel, marker))),
            });
        }
    }

    // 5. Web (package.json with dev/start script or index.html)
    for (dir, rel) in &candidates {
        if has_package_json_web_project(dir) {
            let (run_cmd, build_cmd) = detect_web_commands(dir, rel);
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "web".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(rel_marker_path(rel, "package.json")),
            });
        }
    }

    // 6. Other known native / custom stacks (Unity, Unreal, Rust, Zig, Python, Makefile)
    for (dir, rel) in &candidates {
        if dir.join("ProjectSettings/ProjectVersion.txt").is_file() && dir.join("Assets").is_dir() {
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "custom".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(format!("unity-editor -projectPath {rel}")),
                build_command: None,
                detected_from: Some(format!(
                    "{} (Unity)",
                    rel_marker_path(rel, "ProjectSettings/ProjectVersion.txt")
                )),
            });
        }

        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file()
                    && path.extension().and_then(|e| e.to_str()) == Some("uproject")
                {
                    let fname = entry.file_name().to_string_lossy().into_owned();
                    let marker = rel_marker_path(rel, &fname);
                    return Some(ProjectConfig {
                        schema_version: 1,
                        engine: "custom".to_string(),
                        game_dir: rel.clone(),
                        default_branch: "main".to_string(),
                        run_command: Some(format!("UnrealEditor {marker}")),
                        build_command: None,
                        detected_from: Some(format!("{marker} (Unreal Engine)")),
                    });
                }
            }
        }

        if dir.join("Cargo.toml").is_file() {
            let run_cmd = if rel == "." {
                "cargo run".to_string()
            } else {
                format!("cd {rel} && cargo run")
            };
            let build_cmd = if rel == "." {
                "cargo build".to_string()
            } else {
                format!("cd {rel} && cargo build")
            };
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "custom".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(format!("{} (Rust)", rel_marker_path(rel, "Cargo.toml"))),
            });
        }

        if dir.join("build.zig").is_file() {
            let run_cmd = if rel == "." {
                "zig build run".to_string()
            } else {
                format!("cd {rel} && zig build run")
            };
            let build_cmd = if rel == "." {
                "zig build".to_string()
            } else {
                format!("cd {rel} && zig build")
            };
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "custom".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(format!("{} (Zig)", rel_marker_path(rel, "build.zig"))),
            });
        }

        for py_entry in ["main.py", "src/main.py", "game.py"] {
            if dir.join(py_entry).is_file() {
                let entry_rel = rel_marker_path(rel, py_entry);
                return Some(ProjectConfig {
                    schema_version: 1,
                    engine: "custom".to_string(),
                    game_dir: rel.clone(),
                    default_branch: "main".to_string(),
                    run_command: Some(format!("python3 {entry_rel}")),
                    build_command: None,
                    detected_from: Some(format!("{entry_rel} (Python)")),
                });
            }
        }

        if dir.join("Makefile").is_file() {
            let run_cmd = if rel == "." {
                "make run".to_string()
            } else {
                format!("cd {rel} && make run")
            };
            let build_cmd = if rel == "." {
                "make".to_string()
            } else {
                format!("cd {rel} && make")
            };
            return Some(ProjectConfig {
                schema_version: 1,
                engine: "custom".to_string(),
                game_dir: rel.clone(),
                default_branch: "main".to_string(),
                run_command: Some(run_cmd),
                build_command: Some(build_cmd),
                detected_from: Some(rel_marker_path(rel, "Makefile")),
            });
        }
    }

    None
}

/// Resolves workspace project config: prefers `.hub/project.json`, enriching missing run/build
/// commands if detected engine matches; otherwise auto-detects the stack of existing projects.
pub fn resolve_project_config(workspace_root: &Path) -> Result<Option<ProjectConfig>, String> {
    if let Some(mut cfg) = read_project_config(workspace_root)? {
        if cfg.run_command.is_none() || cfg.build_command.is_none() {
            if let Some(detected) = detect_project_stack(workspace_root) {
                if detected.engine == cfg.engine {
                    if cfg.run_command.is_none() {
                        cfg.run_command = detected.run_command;
                    }
                    if cfg.build_command.is_none() {
                        cfg.build_command = detected.build_command;
                    }
                    if cfg.detected_from.is_none() {
                        cfg.detected_from = detected.detected_from;
                    }
                }
            }
        }
        return Ok(Some(cfg));
    }
    Ok(detect_project_stack(workspace_root))
}

/// Checks if a process with `pid` is currently alive.
pub fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // SAFETY: kill(pid, 0) only probes process existence without sending a signal.
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// Acquires `.hub/hub.lock` for `workspace_root`, or fails if another live Hub
/// instance already holds the lock.
pub fn acquire_workspace_lock(
    workspace_root: &Path,
    socket_path: &Path,
) -> Result<PathBuf, String> {
    let hub_dir = workspace_root.join(".hub");
    fs::create_dir_all(&hub_dir).map_err(|e| format!("failed to create .hub dir: {e}"))?;
    let lock_path = hub_dir.join("hub.lock");

    if lock_path.exists() {
        if let Ok(raw) = fs::read_to_string(&lock_path) {
            if let Ok(existing) = serde_json::from_str::<HubLock>(&raw) {
                if existing.pid != std::process::id() && is_pid_alive(existing.pid) {
                    return Err(format!(
                        "workspace already open in PID {} (socket: {})",
                        existing.pid, existing.socket_path
                    ));
                }
            }
        }
    }

    let lock = HubLock {
        pid: std::process::id(),
        socket_path: socket_path.to_string_lossy().to_string(),
    };
    let json = serde_json::to_string_pretty(&lock).map_err(|e| e.to_string())?;
    fs::write(&lock_path, json).map_err(|e| format!("failed to write hub.lock: {e}"))?;
    fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("failed to set hub.lock permissions: {e}"))?;
    Ok(lock_path)
}

/// Releases `.hub/hub.lock` if owned by the current process.
pub fn release_workspace_lock(workspace_root: &Path) {
    let lock_path = workspace_root.join(".hub/hub.lock");
    if let Ok(raw) = fs::read_to_string(&lock_path) {
        if let Ok(existing) = serde_json::from_str::<HubLock>(&raw) {
            if existing.pid == std::process::id() {
                let _ = fs::remove_file(&lock_path);
            }
        }
    }
}

/// Lists recent workspaces from `~/.config/game-hub/recent.json`.
pub fn list_recent_workspaces_in(cfg_dir: &Path) -> Result<Vec<RecentWorkspace>, String> {
    let path = cfg_dir.join("recent.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("failed to read recent.json: {e}"))?;
    let list: Vec<RecentWorkspace> =
        serde_json::from_str(&raw).map_err(|e| format!("failed to parse recent.json: {e}"))?;
    Ok(list)
}

/// Records `workspace_root` at the top of `recent.json` (deduplicated, max 20 entries).
pub fn record_recent_workspace_in(cfg_dir: &Path, workspace_root: &Path) -> Result<(), String> {
    fs::create_dir_all(cfg_dir).map_err(|e| format!("failed to create config dir: {e}"))?;
    let mut list = list_recent_workspaces_in(cfg_dir).unwrap_or_default();
    let canonical = fs::canonicalize(workspace_root)
        .unwrap_or_else(|_| workspace_root.to_path_buf())
        .to_string_lossy()
        .to_string();
    let name = workspace_root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workspace")
        .to_string();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".to_string());

    list.retain(|item| item.path != canonical);
    list.insert(
        0,
        RecentWorkspace {
            path: canonical,
            name,
            last_opened: now,
        },
    );
    list.truncate(20);

    let json = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    fs::write(cfg_dir.join("recent.json"), json)
        .map_err(|e| format!("failed to write recent.json: {e}"))?;
    Ok(())
}

/// Builds an agnostic file tree for the workspace, skipping heavy/noisy folders.
pub fn build_workspace_tree(workspace_root: &Path) -> Result<Vec<FileTreeNode>, String> {
    let canonical_root = fs::canonicalize(workspace_root)
        .map_err(|e| format!("failed to canonicalize workspace root: {e}"))?;
    read_dir_tree(&canonical_root, "")
}

fn should_skip_tree_entry(name: &str, rel_path: &str) -> bool {
    matches!(name, ".git" | "node_modules" | "target")
        || rel_path == "game/.godot"
        || rel_path == ".hub/hub.lock"
}

fn read_dir_tree(dir: &Path, rel_prefix: &str) -> Result<Vec<FileTreeNode>, String> {
    let mut nodes = Vec::new();
    let entries =
        fs::read_dir(dir).map_err(|e| format!("failed to read {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = if rel_prefix.is_empty() {
            name.clone()
        } else {
            let mut s = String::with_capacity(rel_prefix.len() + 1 + name.len());
            s.push_str(rel_prefix);
            s.push('/');
            s.push_str(&name);
            s
        };
        if should_skip_tree_entry(&name, &rel) {
            continue;
        }
        let ft = entry.file_type().map_err(|e| e.to_string())?;
        let is_dir = ft.is_dir();
        let children = if is_dir {
            read_dir_tree(&entry.path(), &rel)?
        } else {
            Vec::new()
        };
        nodes.push(FileTreeNode {
            name,
            rel_path: rel,
            is_dir,
            children,
        });
    }
    nodes.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));
    Ok(nodes)
}

/// Reads a Markdown file (UTF-8) within the workspace and returns its content + SHA-256.
pub fn read_markdown_file(
    workspace_root: &Path,
    rel_path: &str,
) -> Result<MarkdownFilePayload, String> {
    let abs = canonicalize_in_workspace(workspace_root, rel_path)?;
    let bytes = fs::read(&abs).map_err(|e| format!("failed to read {rel_path}: {e}"))?;
    let content =
        String::from_utf8(bytes).map_err(|e| format!("{rel_path} is not valid UTF-8: {e}"))?;
    let sha256 = sha256_hex(content.as_bytes());
    Ok(MarkdownFilePayload {
        rel_path: rel_path.to_string(),
        content,
        sha256,
    })
}

const MAX_BINARY_READ_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB

/// Reads a binary asset (image or 3D model) inside the workspace as base64.
pub fn read_binary_file_base64(workspace_root: &Path, rel_path: &str) -> Result<String, String> {
    let abs = canonicalize_in_workspace(workspace_root, rel_path)?;
    let meta = fs::metadata(&abs).map_err(|e| format!("failed to stat {rel_path}: {e}"))?;
    if meta.len() > MAX_BINARY_READ_BYTES {
        return Err(format!(
            "file {rel_path} exceeds maximum preview size ({} > {MAX_BINARY_READ_BYTES} bytes)",
            meta.len()
        ));
    }
    let bytes = fs::read(&abs).map_err(|e| format!("failed to read {rel_path}: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

/// Writes a Markdown file within the workspace and returns the new SHA-256.
pub fn write_markdown_file(
    workspace_root: &Path,
    rel_path: &str,
    content: &str,
) -> Result<WriteMarkdownResult, String> {
    let abs = canonicalize_in_workspace(workspace_root, rel_path)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create parent dir: {e}"))?;
    }
    fs::write(&abs, content.as_bytes()).map_err(|e| format!("failed to write {rel_path}: {e}"))?;
    Ok(WriteMarkdownResult {
        rel_path: rel_path.to_string(),
        sha256: sha256_hex(content.as_bytes()),
    })
}

/// Saves `.hub/layout.json`.
pub fn save_layout(workspace_root: &Path, layout_json: &str) -> Result<(), String> {
    let hub_dir = workspace_root.join(".hub");
    fs::create_dir_all(&hub_dir).map_err(|e| format!("failed to create .hub dir: {e}"))?;
    fs::write(hub_dir.join("layout.json"), layout_json)
        .map_err(|e| format!("failed to save layout.json: {e}"))
}

/// Loads `.hub/layout.json` if present.
pub fn load_layout(workspace_root: &Path) -> Result<Option<String>, String> {
    let path = workspace_root.join(".hub/layout.json");
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("failed to read layout.json: {e}"))?;
    Ok(Some(raw))
}

/// Lists preset names from `.hub/presets/*.json`.
pub fn list_presets(workspace_root: &Path) -> Result<Vec<String>, String> {
    let dir = workspace_root.join(".hub/presets");
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut presets = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("failed to read presets dir: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("json") {
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                presets.push(stem.to_string());
            }
        }
    }
    presets.sort();
    Ok(presets)
}

/// Loads a named preset from `.hub/presets/<name>.json`.
pub fn load_preset(workspace_root: &Path, name: &str) -> Result<String, String> {
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.is_empty() {
        return Err(format!("invalid preset name: {name}"));
    }
    let rel = format!(".hub/presets/{name}.json");
    let abs = canonicalize_in_workspace(workspace_root, &rel)?;
    fs::read_to_string(&abs).map_err(|e| format!("failed to read preset {name}: {e}"))
}

/// Saves a base64-encoded capture image into `.hub/captures/<filename>` and checks quota.
pub fn save_capture(
    workspace_root: &Path,
    filename: &str,
    bytes_base64: &str,
    quota_bytes: u64,
) -> Result<CaptureSaved, String> {
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return Err(format!("invalid capture filename: {filename}"));
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(bytes_base64.trim())
        .map_err(|e| format!("invalid base64 capture payload: {e}"))?;

    let rel_path = format!(".hub/captures/{filename}");
    let abs = canonicalize_in_workspace(workspace_root, &rel_path)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create captures dir: {e}"))?;
    }
    fs::write(&abs, &decoded).map_err(|e| format!("failed to write capture: {e}"))?;

    let captures_dir = workspace_root.join(".hub/captures");
    let total_bytes = dir_size_bytes(&captures_dir)?;
    Ok(CaptureSaved {
        rel_path,
        total_captures_bytes: total_bytes,
        quota_exceeded: total_bytes > quota_bytes,
    })
}

pub fn dir_size_bytes(dir: &Path) -> Result<u64, String> {
    if !dir.exists() {
        return Ok(0);
    }
    let mut total = 0u64;
    for entry in fs::read_dir(dir).map_err(|e| format!("failed to read {}: {e}", dir.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.is_dir() {
            total = total.saturating_add(dir_size_bytes(&path)?);
        } else if let Ok(meta) = entry.metadata() {
            total = total.saturating_add(meta.len());
        }
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use tempfile::TempDir;

    #[test]
    fn canonicalize_blocks_traversal_and_escape_symlinks() {
        let root = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let secret = outside.path().join("secret.txt");
        fs::write(&secret, "top-secret").unwrap();

        fs::create_dir_all(root.path().join("gdd")).unwrap();
        fs::write(root.path().join("gdd/01.md"), "# GDD").unwrap();
        symlink(&secret, root.path().join("gdd/escape.md")).unwrap();

        assert!(canonicalize_in_workspace(root.path(), "gdd/01.md").is_ok());
        assert!(canonicalize_in_workspace(root.path(), "gdd/new-note.md").is_ok());
        assert!(canonicalize_in_workspace(root.path(), "../outside").is_err());
        assert!(canonicalize_in_workspace(root.path(), "/etc/passwd").is_err());
        assert!(canonicalize_in_workspace(root.path(), "gdd/escape.md").is_err());
    }

    #[test]
    fn uninitialized_check_handles_empty_and_dot_git_only() {
        let dir = TempDir::new().unwrap();
        assert!(is_workspace_uninitialized(dir.path()).unwrap());

        fs::create_dir(dir.path().join(".git")).unwrap();
        assert!(is_workspace_uninitialized(dir.path()).unwrap());

        fs::write(dir.path().join("README.md"), "hello").unwrap();
        assert!(!is_workspace_uninitialized(dir.path()).unwrap());

        fs::remove_file(dir.path().join("README.md")).unwrap();
        fs::create_dir_all(dir.path().join(".hub")).unwrap();
        fs::write(dir.path().join(".hub/project.json"), "{}").unwrap();
        assert!(!is_workspace_uninitialized(dir.path()).unwrap());
    }

    #[test]
    fn markdown_read_write_computes_sha256() {
        let dir = TempDir::new().unwrap();
        let wrote = write_markdown_file(dir.path(), "gdd/01.md", "# Hello\n").unwrap();
        let read = read_markdown_file(dir.path(), "gdd/01.md").unwrap();
        assert_eq!(wrote.sha256, read.sha256);
        assert_eq!(read.content, "# Hello\n");
    }

    #[test]
    fn save_capture_enforces_filename_and_quota() {
        let dir = TempDir::new().unwrap();
        let payload = base64::engine::general_purpose::STANDARD.encode(b"1234567890");

        assert!(save_capture(dir.path(), "../bad.png", &payload, 100).is_err());

        let res = save_capture(dir.path(), "shot.png", &payload, 5).unwrap();
        assert_eq!(res.rel_path, ".hub/captures/shot.png");
        assert_eq!(res.total_captures_bytes, 10);
        assert!(res.quota_exceeded);
    }

    #[test]
    fn lockfile_and_recent_workspaces_work() {
        let ws = TempDir::new().unwrap();
        let cfg = TempDir::new().unwrap();
        let sock = ws.path().join("123.sock");

        let lock_path = acquire_workspace_lock(ws.path(), &sock).unwrap();
        assert!(lock_path.exists());
        let mode = fs::metadata(&lock_path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        release_workspace_lock(ws.path());
        assert!(!lock_path.exists());

        record_recent_workspace_in(cfg.path(), ws.path()).unwrap();
        let recents = list_recent_workspaces_in(cfg.path()).unwrap();
        assert_eq!(recents.len(), 1);
    }

    #[test]
    fn read_binary_file_base64_reads_and_blocks_traversal() {
        let dir = TempDir::new().unwrap();
        fs::create_dir_all(dir.path().join("assets")).unwrap();
        fs::write(dir.path().join("assets/cube.glb"), b"glTF\x02\x00\x00\x00").unwrap();

        let b64 = read_binary_file_base64(dir.path(), "assets/cube.glb").unwrap();
        let decoded = base64::engine::general_purpose::STANDARD.decode(&b64).unwrap();
        assert_eq!(decoded, b"glTF\x02\x00\x00\x00");
        assert!(read_binary_file_base64(dir.path(), "../secret.glb").is_err());
    }

    #[test]
    fn detect_project_stack_handles_godot_root_and_nested() {
        let root_ws = TempDir::new().unwrap();
        fs::write(
            root_ws.path().join("project.godot"),
            "config_version=5\n[application]\nconfig/name=\"MeuJogo\"\n",
        )
        .unwrap();
        let detected = detect_project_stack(root_ws.path()).expect("should detect root godot");
        assert_eq!(detected.engine, "godot");
        assert_eq!(detected.game_dir, ".");
        assert!(detected.run_command.as_deref().unwrap_or("").contains("--path ."));
        assert!(detected.detected_from.as_deref().unwrap_or("").contains("project.godot"));

        let nested_ws = TempDir::new().unwrap();
        fs::create_dir_all(nested_ws.path().join("game")).unwrap();
        fs::write(nested_ws.path().join("game/project.godot"), "config_version=5\n").unwrap();
        let nested = detect_project_stack(nested_ws.path()).expect("should detect nested godot");
        assert_eq!(nested.engine, "godot");
        assert_eq!(nested.game_dir, "game");
        assert!(nested.run_command.as_deref().unwrap_or("").contains("--path game"));
    }

    #[test]
    fn detect_project_stack_handles_bevy_love_raylib_web_and_empty() {
        let empty = TempDir::new().unwrap();
        assert!(detect_project_stack(empty.path()).is_none());

        let bevy_ws = TempDir::new().unwrap();
        fs::write(
            bevy_ws.path().join("Cargo.toml"),
            "[package]\nname = \"demo\"\n[dependencies]\nbevy = \"0.15\"\n",
        )
        .unwrap();
        let bevy = detect_project_stack(bevy_ws.path()).expect("should detect bevy");
        assert_eq!(bevy.engine, "bevy");
        assert_eq!(bevy.run_command.as_deref(), Some("cargo run"));

        let love_ws = TempDir::new().unwrap();
        fs::write(love_ws.path().join("main.lua"), "function love.load() end\n").unwrap();
        let love = detect_project_stack(love_ws.path()).expect("should detect love");
        assert_eq!(love.engine, "love");
        assert_eq!(love.run_command.as_deref(), Some("love ."));

        let raylib_ws = TempDir::new().unwrap();
        fs::write(raylib_ws.path().join("Makefile"), "all:\n\tcc main.c -lraylib\n").unwrap();
        let raylib = detect_project_stack(raylib_ws.path()).expect("should detect raylib");
        assert_eq!(raylib.engine, "raylib");
        assert_eq!(raylib.run_command.as_deref(), Some("make run"));

        let web_ws = TempDir::new().unwrap();
        fs::write(
            web_ws.path().join("package.json"),
            "{\"name\":\"web-game\",\"scripts\":{\"dev\":\"vite\"}}",
        )
        .unwrap();
        fs::write(web_ws.path().join("pnpm-lock.yaml"), "lockfileVersion: '9.0'\n").unwrap();
        let web = detect_project_stack(web_ws.path()).expect("should detect web");
        assert_eq!(web.engine, "web");
        assert_eq!(web.run_command.as_deref(), Some("pnpm dev"));
    }
}
