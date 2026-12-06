use crate::fs_watcher::{format_epoch_ms_rfc3339, parse_loop_run_state};
use crate::types::{
    AmbientEnvelope, DispatchLoopOptions, LensInfo, LoopArtifactEntry, LoopCheckResult,
    LoopInspectResult, LoopLogEntry, LoopRunState, LoopStage, LoopWorkflowDetails,
    LoopWorkflowInfo, LoopWorkflowStageInfo, PiAuthCheckResult, PiConfigureProviderRequest,
    PiProviderCatalogEntry, PiSetupStatus, PiToolCall, PiTurnAck, ProviderModelsDiscovery,
    ResumeLoopOptions, TchelvisLoopSyncStatus,
};
use crate::workspace::{canonicalize_in_workspace, config_dir, current_socket_path, sha256_hex};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const PI_TURN_CANCELLED_ERR: &str = "PI_TURN_CANCELLED";

/// Lock-free cancellation handle shared between `AppState` and `ProcessPiAdapter`.
/// Allows `pi_cancel_turn` to immediately signal cancellation and terminate the active
/// sidecar process group without waiting on `pi_adapter`'s mutex.
#[derive(Clone, Default)]
pub struct PiCancellationHandle {
    cancel_flag: Arc<AtomicBool>,
    active_pgid: Arc<AtomicI32>,
}

impl PiCancellationHandle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset_for_new_turn(&self) {
        self.cancel_flag.store(false, Ordering::SeqCst);
        self.active_pgid.store(0, Ordering::SeqCst);
    }

    pub fn set_active_pgid(&self, pgid: libc::pid_t) {
        self.active_pgid.store(pgid, Ordering::SeqCst);
    }

    pub fn clear_active_pgid(&self) {
        self.active_pgid.store(0, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancel_flag.load(Ordering::SeqCst)
    }

    pub fn cancel_flag_arc(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel_flag)
    }

    pub fn cancel(&self) {
        self.cancel_flag.store(true, Ordering::SeqCst);
        let pgid = self.active_pgid.load(Ordering::SeqCst);
        if pgid > 0 {
            // SAFETY: send SIGTERM to the isolated process group created via setsid().
            unsafe {
                libc::killpg(pgid, libc::SIGTERM);
            }
        }
    }
}

/// Archives (or removes) active `.hub/pi-session/*.jsonl` files so the next `pi` turn
/// begins a clean session without `--continue`.
pub fn reset_pi_session(workspace_root: &Path) -> Result<usize, String> {
    let session_dir = workspace_root.join(".hub/pi-session");
    if !session_dir.exists() {
        return Ok(0);
    }
    let archive_dir = session_dir.join("archive");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut archived = 0usize;
    let entries = fs::read_dir(&session_dir)
        .map_err(|e| format!("failed to read pi-session dir: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|ext| ext.to_str()) == Some("jsonl") {
            let _ = fs::create_dir_all(&archive_dir);
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("session.jsonl");
            let dest = archive_dir.join(format!("{stamp}-{archived}-{file_name}"));
            if fs::rename(&path, &dest).is_err() {
                fs::remove_file(&path)
                    .map_err(|e| format!("failed to clear pi session file: {e}"))?;
            }
            archived += 1;
        }
    }
    Ok(archived)
}

static TURN_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Generates a per-boot session token without external RNG dependencies.
pub fn generate_session_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seed = format!("{}-{}-{}", std::process::id(), nanos, TURN_COUNTER.fetch_add(1, Ordering::Relaxed));
    sha256_hex(seed.as_bytes())
}

/// Checks if `bin_name` is executable on `$PATH` (or as an explicit path).
pub fn find_binary_in_path(bin_name: &str) -> Option<PathBuf> {
    let candidate = Path::new(bin_name);
    if candidate.components().count() > 1 {
        return candidate.is_file().then(|| candidate.to_path_buf());
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let full = dir.join(bin_name);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn parse_log_filename_meta(name: &str) -> (Option<u32>, Option<String>) {
    let stem = name.strip_suffix(".log").unwrap_or(name);
    let mut parts = stem.splitn(3, '-');
    let Some(first) = parts.next() else {
        return (None, None);
    };
    let Some(cycle_str) = first.strip_prefix('c') else {
        return (None, None);
    };
    let Ok(cycle) = cycle_str.parse::<u32>() else {
        return (None, None);
    };
    let Some(_seq) = parts.next() else {
        return (Some(cycle), None);
    };
    let stage = parts
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    (Some(cycle), stage)
}

fn extract_run_id_from_output(stdout: &str, stderr: &str) -> Option<String> {
    if let Some(id) = extract_run_id_from_log(stdout).or_else(|| extract_run_id_from_log(stderr)) {
        return Some(id);
    }
    for line in stdout.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.contains(' ') {
            continue;
        }
        if validate_loop_run_id(trimmed).is_ok() {
            return Some(trimmed.to_string());
        }
    }
    None
}

/// Resolves the Pi Durable CLI binary, falling back from legacy `dpi-backend` to `pi`.
pub fn resolve_pi_binary(bin_name: &str) -> Option<PathBuf> {
    if let Some(path) = find_binary_in_path(bin_name) {
        return Some(path);
    }
    if bin_name == "dpi-backend" {
        return find_binary_in_path("pi");
    }
    None
}

/// Returns the default Pi coding agent directory (`$PI_CODING_AGENT_DIR` or `~/.pi/agent`).
pub fn default_pi_agent_dir() -> Result<PathBuf, String> {
    if let Ok(dir) = std::env::var("PI_CODING_AGENT_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    Ok(PathBuf::from(home).join(".pi/agent"))
}

/// Validates a provider slug against `^[a-z0-9-]+$` (1..=64 chars).
pub fn validate_provider_slug(provider: &str) -> Result<(), String> {
    if provider.is_empty() || provider.len() > 64 {
        return Err("provider must be 1..=64 characters".to_string());
    }
    if !provider
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(format!(
            "invalid provider '{provider}': must match ^[a-z0-9-]+$"
        ));
    }
    Ok(())
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
struct PiSetupRecord {
    first_run_completed: bool,
    mode: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    completed_at: Option<String>,
}

struct ProviderSeed {
    id: &'static str,
    label: &'static str,
    supports_api_key: bool,
    supports_oauth: bool,
    env_var_hint: Option<&'static str>,
    suggested_models: &'static [&'static str],
}

const CURATED_PROVIDERS: &[ProviderSeed] = &[
    ProviderSeed {
        id: "opencode-go",
        label: "OpenCode Go",
        supports_api_key: true,
        supports_oauth: true,
        env_var_hint: Some("OPENCODE_API_KEY"),
        suggested_models: &["deepseek-v4.1-flash", "hy4-flash-free", "claude-haiku-5-5"],
    },
    ProviderSeed {
        id: "openrouter",
        label: "OpenRouter",
        supports_api_key: true,
        supports_oauth: true,
        env_var_hint: Some("OPENROUTER_API_KEY"),
        suggested_models: &[
            "anthropic/claude-sonnet-4.5",
            "deepseek/deepseek-chat",
            "google/gemini-2.5-flash",
        ],
    },
    ProviderSeed {
        id: "anthropic",
        label: "Anthropic (Claude)",
        supports_api_key: true,
        supports_oauth: true,
        env_var_hint: Some("ANTHROPIC_API_KEY"),
        suggested_models: &["claude-sonnet-4-5", "claude-haiku-5-5"],
    },
    ProviderSeed {
        id: "openai",
        label: "OpenAI",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("OPENAI_API_KEY"),
        suggested_models: &["gpt-5", "gpt-4.1", "gpt-4.1-mini"],
    },
    ProviderSeed {
        id: "openai-codex",
        label: "OpenAI Codex (ChatGPT OAuth)",
        supports_api_key: false,
        supports_oauth: true,
        env_var_hint: None,
        suggested_models: &["codex-mini-latest", "gpt-5-codex"],
    },
    ProviderSeed {
        id: "google",
        label: "Google Gemini",
        supports_api_key: true,
        supports_oauth: true,
        env_var_hint: Some("GEMINI_API_KEY"),
        suggested_models: &["gemini-2.5-pro", "gemini-2.5-flash"],
    },
    ProviderSeed {
        id: "deepseek",
        label: "DeepSeek",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("DEEPSEEK_API_KEY"),
        suggested_models: &["deepseek-chat", "deepseek-reasoner"],
    },
    ProviderSeed {
        id: "groq",
        label: "Groq",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("GROQ_API_KEY"),
        suggested_models: &["llama-3.3-70b-versatile", "qwen-qwq-32b"],
    },
    ProviderSeed {
        id: "xai",
        label: "xAI (Grok)",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("XAI_API_KEY"),
        suggested_models: &["grok-3", "grok-3-mini"],
    },
    ProviderSeed {
        id: "github-copilot",
        label: "GitHub Copilot",
        supports_api_key: false,
        supports_oauth: true,
        env_var_hint: None,
        suggested_models: &["claude-sonnet-4", "gpt-4.1"],
    },
    ProviderSeed {
        id: "mistral",
        label: "Mistral AI",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("MISTRAL_API_KEY"),
        suggested_models: &["mistral-large-latest", "codestral-latest"],
    },
    ProviderSeed {
        id: "cerebras",
        label: "Cerebras",
        supports_api_key: true,
        supports_oauth: false,
        env_var_hint: Some("CEREBRAS_API_KEY"),
        suggested_models: &["llama-3.3-70b"],
    },
];

/// Returns the curated catalog of Pi Durable providers.
pub fn providers_catalog() -> Vec<PiProviderCatalogEntry> {
    CURATED_PROVIDERS
        .iter()
        .map(|seed| PiProviderCatalogEntry {
            id: seed.id.to_string(),
            label: seed.label.to_string(),
            supports_api_key: seed.supports_api_key,
            supports_oauth: seed.supports_oauth,
            configured: false,
            auth_type: None,
            env_var_hint: seed.env_var_hint.map(|s| s.to_string()),
            suggested_models: seed
                .suggested_models
                .iter()
                .map(|m| (*m).to_string())
                .collect(),
        })
        .collect()
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("failed to create dir {}: {e}", dir.display()))?;
    fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
        .map_err(|e| format!("failed to set dir permissions {}: {e}", dir.display()))?;
    Ok(())
}

fn write_json_atomic(path: &Path, value: &serde_json::Value, mode: u32) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create parent dir {}: {e}", parent.display()))?;
    }
    let tmp_name = format!(
        "{}.tmp.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file.json"),
        std::process::id()
    );
    let tmp_path = path.with_file_name(tmp_name);
    let serialized =
        serde_json::to_string_pretty(value).map_err(|e| format!("json serialize error: {e}"))?;
    {
        let mut f = fs::File::create(&tmp_path)
            .map_err(|e| format!("failed to create temp file {}: {e}", tmp_path.display()))?;
        f.write_all(serialized.as_bytes())
            .map_err(|e| format!("failed to write temp file {}: {e}", tmp_path.display()))?;
        f.write_all(b"\n")
            .map_err(|e| format!("failed to write newline {}: {e}", tmp_path.display()))?;
    }
    fs::set_permissions(&tmp_path, fs::Permissions::from_mode(mode))
        .map_err(|e| format!("failed to set permissions {}: {e}", tmp_path.display()))?;
    fs::rename(&tmp_path, path)
        .map_err(|e| format!("failed to rename {} -> {}: {e}", tmp_path.display(), path.display()))?;
    Ok(())
}

fn read_json_map(path: &Path) -> serde_json::Map<String, serde_json::Value> {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Reads ONLY top-level provider keys and their `"type"` field from `auth.json`.
/// Never copies or serializes secret values (`"key"`, `"access"`, `"refresh"`).
fn read_configured_auth_types(pi_agent_dir: &Path) -> BTreeMap<String, Option<String>> {
    let mut out = BTreeMap::new();
    let map = read_json_map(&pi_agent_dir.join("auth.json"));
    for (provider, val) in map {
        if let Some(obj) = val.as_object() {
            if !obj.is_empty() {
                let auth_type = obj
                    .get("type")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                out.insert(provider, auth_type);
            }
        }
    }
    out
}

fn read_pi_settings_defaults(pi_agent_dir: &Path) -> (Option<String>, Option<String>) {
    let map = read_json_map(&pi_agent_dir.join("settings.json"));
    let provider = map
        .get("defaultProvider")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let model = map
        .get("defaultModel")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (provider, model)
}

fn read_pi_setup_record(hub_config_dir: &Path) -> PiSetupRecord {
    fs::read_to_string(hub_config_dir.join("pi_setup.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<PiSetupRecord>(&raw).ok())
        .unwrap_or_default()
}

fn collect_models_from_store(pi_agent_dir: &Path, provider: &str) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(pi_agent_dir.join("models-store.json")) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    let mut models = Vec::new();
    let push_entry = |entry: &serde_json::Value, out: &mut Vec<String>| {
        if let Some(s) = entry.as_str() {
            if !s.trim().is_empty() {
                out.push(s.trim().to_string());
            }
        } else if let Some(obj) = entry.as_object() {
            if let Some(id) = obj.get("id").and_then(|v| v.as_str()) {
                if !id.trim().is_empty() {
                    out.push(id.trim().to_string());
                }
            }
        }
    };
    if let Some(obj) = val.as_object() {
        if let Some(arr) = obj.get(provider).and_then(|v| v.as_array()) {
            for item in arr {
                push_entry(item, &mut models);
            }
        }
        if let Some(arr) = obj.get("models").and_then(|v| v.as_array()) {
            for item in arr {
                if item
                    .as_object()
                    .and_then(|m| m.get("provider"))
                    .and_then(|v| v.as_str())
                    == Some(provider)
                {
                    push_entry(item, &mut models);
                }
            }
        }
    }
    models
}

fn strip_ansi_escape_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                let _ = chars.next();
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

fn is_valid_model_id_token(token: &str) -> bool {
    let t = token.trim();
    if t.is_empty() || t.len() > 160 {
        return false;
    }
    if t.starts_with('-') || t.starts_with("http://") || t.starts_with("https://") {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "provider"
            | "model"
            | "models"
            | "context"
            | "max-out"
            | "thinking"
            | "images"
            | "usage"
            | "error"
            | "warning"
            | "help"
            | "available"
    ) {
        return false;
    }
    if t.bytes().all(|b| matches!(b, b'-' | b'=' | b'_' | b'.')) {
        return false;
    }
    t.bytes().all(|b| {
        b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'/' | b':' | b'@' | b'+')
    })
}

fn is_valid_cli_provider_token(token: &str) -> bool {
    let t = token.trim();
    if t.is_empty() || t.len() > 64 {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "provider" | "model" | "models" | "name" | "id" | "total" | "available" | "default"
    ) {
        return false;
    }
    if t.bytes().all(|b| matches!(b, b'-' | b'=' | b'_' | b'.')) {
        return false;
    }
    t.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

fn strip_jsonc_comments(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < len {
        let ch = bytes[i] as char;
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == '/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            if i + 1 < len {
                i += 2;
            }
            continue;
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn parse_json_or_jsonc(raw: &str) -> Option<serde_json::Value> {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .or_else(|| {
            let stripped = strip_jsonc_comments(raw);
            serde_json::from_str::<serde_json::Value>(&stripped).ok()
        })
}

fn parse_pi_cli_models_output(output: &str) -> Vec<String> {
    let clean = strip_ansi_escape_codes(output);
    let mut out = Vec::new();
    for raw_line in clean.lines() {
        let line = raw_line
            .trim()
            .trim_start_matches(['-', '*', '•', '│', '|'])
            .trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line
            .split(|c: char| c.is_whitespace() || c == '│' || c == '|')
            .filter(|s| !s.is_empty())
            .collect();
        if parts.is_empty() {
            continue;
        }
        if parts[0].starts_with("pi:") && is_valid_model_id_token(parts[0]) {
            out.push(parts[0].to_string());
            continue;
        }
        if parts[0].contains('/') && is_valid_model_id_token(parts[0]) {
            out.push(format!("pi:{}", parts[0]));
            continue;
        }
        if parts.len() >= 2
            && is_valid_cli_provider_token(parts[0])
            && is_valid_model_id_token(parts[1])
        {
            out.push(format!("pi:{}/{}", parts[0], parts[1]));
        }
    }
    out
}

fn parse_generic_cli_models_output(output: &str, require_slash_or_known_prefix: bool) -> Vec<String> {
    let clean = strip_ansi_escape_codes(output);
    let mut out = Vec::new();
    let mut current_provider_heading: Option<String> = None;

    for raw_line in clean.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Detect provider section headers like `opencode-go:` or `[anthropic]`
        if !raw_line.starts_with(' ') && !raw_line.starts_with('\t') {
            if let Some(heading) = trimmed.strip_suffix(':') {
                if is_valid_cli_provider_token(heading) && !heading.contains('/') {
                    current_provider_heading = Some(heading.to_string());
                    continue;
                }
            }
        }
        let line = trimmed.trim_start_matches(['-', '*', '•']).trim();
        if line.is_empty() {
            continue;
        }
        let token = line.split_whitespace().next().unwrap_or("");
        if !is_valid_model_id_token(token) {
            continue;
        }
        let candidate = if !token.contains('/')
            && (raw_line.starts_with(' ') || raw_line.starts_with('\t'))
        {
            if let Some(ref prov) = current_provider_heading {
                format!("{prov}/{token}")
            } else {
                token.to_string()
            }
        } else {
            token.to_string()
        };
        if require_slash_or_known_prefix {
            let lower = candidate.to_ascii_lowercase();
            let known = candidate.contains('/')
                || lower.starts_with("claude")
                || lower.starts_with("gemini")
                || lower.starts_with("gpt-")
                || lower.starts_with("o1")
                || lower.starts_with("o3")
                || lower.starts_with("o4")
                || lower.starts_with("deepseek")
                || lower.starts_with("qwen")
                || lower.starts_with("glm")
                || lower.starts_with("kimi")
                || lower.starts_with("minimax")
                || matches!(lower.as_str(), "sonnet" | "opus" | "haiku");
            if !known {
                continue;
            }
        }
        out.push(candidate);
    }
    out
}

fn push_pi_model_entries(prov_name: &str, arr: &[serde_json::Value], out: &mut Vec<String>) {
    let prov = prov_name.trim();
    if prov.is_empty() {
        return;
    }
    for item in arr {
        let id = item
            .as_str()
            .or_else(|| item.as_object().and_then(|m| m.get("id")).and_then(|v| v.as_str()))
            .or_else(|| {
                item.as_object()
                    .and_then(|m| m.get("model"))
                    .and_then(|v| v.as_str())
            });
        if let Some(id_str) = id {
            let clean = id_str.trim();
            if !clean.is_empty() && is_valid_model_id_token(clean) {
                if clean.starts_with("pi:") {
                    out.push(clean.to_string());
                } else {
                    out.push(format!("pi:{prov}/{clean}"));
                }
            }
        }
    }
}

fn collect_pi_models_from_json_file(path: &Path) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Some(val) = parse_json_or_jsonc(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(obj) = val.as_object() {
        // Pi's ~/.pi/agent/models.json format: { "providers": { "<prov>": { "models": [...] } } }
        if let Some(providers_obj) = obj.get("providers").and_then(|v| v.as_object()) {
            for (prov_name, prov_val) in providers_obj {
                if let Some(arr) = prov_val.get("models").and_then(|v| v.as_array()) {
                    push_pi_model_entries(prov_name, arr, &mut out);
                } else if let Some(map) = prov_val.get("models").and_then(|v| v.as_object()) {
                    for model_key in map.keys() {
                        if is_valid_model_id_token(model_key) {
                            out.push(format!("pi:{}/{}", prov_name.trim(), model_key.trim()));
                        }
                    }
                }
            }
        }

        for (key, value) in obj {
            if key == "providers" {
                continue;
            }
            if key == "models" {
                if let Some(arr) = value.as_array() {
                    for item in arr {
                        if let Some(mobj) = item.as_object() {
                            let prov = mobj.get("provider").and_then(|v| v.as_str()).unwrap_or("");
                            let id = mobj.get("id").and_then(|v| v.as_str()).unwrap_or("");
                            if !prov.trim().is_empty() && !id.trim().is_empty() {
                                out.push(format!("pi:{}/{}", prov.trim(), id.trim()));
                            }
                        } else if let Some(s) = item.as_str() {
                            let clean = s.trim();
                            if clean.starts_with("pi:") && is_valid_model_id_token(clean) {
                                out.push(clean.to_string());
                            } else if clean.contains('/') && is_valid_model_id_token(clean) {
                                out.push(format!("pi:{clean}"));
                            }
                        }
                    }
                }
            } else if let Some(arr) = value.as_array() {
                push_pi_model_entries(key, arr, &mut out);
            } else if let Some(sub_obj) = value.as_object() {
                if let Some(arr) = sub_obj.get("models").and_then(|v| v.as_array()) {
                    push_pi_model_entries(key, arr, &mut out);
                }
            }
        }
    }
    out
}

fn collect_all_models_from_pi_store(pi_agent_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    out.extend(collect_pi_models_from_json_file(&pi_agent_dir.join("models-store.json")));
    out.extend(collect_pi_models_from_json_file(&pi_agent_dir.join("models.json")));
    out
}

fn collect_pi_models_from_settings(pi_agent_dir: &Path) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(pi_agent_dir.join("settings.json")) else {
        return Vec::new();
    };
    let Some(val) = parse_json_or_jsonc(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let dp = val
        .get("defaultProvider")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let dm = val
        .get("defaultModel")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let (Some(p), Some(m)) = (dp, dm) {
        out.push(format!("pi:{p}/{m}"));
    }
    for field in ["enabledModels", "scopedModels", "favoriteModels", "models"] {
        if let Some(arr) = val.get(field).and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let clean = s.trim();
                    if clean.starts_with("pi:") && is_valid_model_id_token(clean) {
                        out.push(clean.to_string());
                    } else if clean.contains('/') && is_valid_model_id_token(clean) {
                        out.push(format!("pi:{clean}"));
                    }
                } else if let Some(obj) = item.as_object() {
                    let prov = obj
                        .get("provider")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .unwrap_or("");
                    let id = obj
                        .get("model")
                        .or_else(|| obj.get("id"))
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .unwrap_or("");
                    if !prov.is_empty() && !id.is_empty() && is_valid_model_id_token(id) {
                        out.push(format!("pi:{prov}/{id}"));
                    }
                }
            }
        }
    }
    out
}

fn collect_models_from_json_config(path: &Path) -> Vec<String> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Some(val) = parse_json_or_jsonc(&raw) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(obj) = val.as_object() {
        for field in ["model", "small_model", "defaultModel", "default_model"] {
            if let Some(s) = obj.get(field).and_then(|v| v.as_str()) {
                if is_valid_model_id_token(s) {
                    out.push(s.trim().to_string());
                }
            }
        }
        for field in ["models", "availableModels", "available_models"] {
            if let Some(arr) = obj.get(field).and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        if is_valid_model_id_token(s) {
                            out.push(s.trim().to_string());
                        }
                    } else if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                        if is_valid_model_id_token(id) {
                            out.push(id.trim().to_string());
                        }
                    }
                }
            }
        }
        for container_key in ["provider", "providers"] {
            if let Some(providers_obj) = obj.get(container_key).and_then(|v| v.as_object()) {
                for (prov_name, prov_val) in providers_obj {
                    if let Some(models_obj) = prov_val.get("models").and_then(|v| v.as_object()) {
                        for model_key in models_obj.keys() {
                            let candidate = if model_key.contains('/') {
                                model_key.clone()
                            } else {
                                format!("{prov_name}/{model_key}")
                            };
                            if is_valid_model_id_token(&candidate) {
                                out.push(candidate);
                            }
                        }
                    } else if let Some(models_arr) =
                        prov_val.get("models").and_then(|v| v.as_array())
                    {
                        for item in models_arr {
                            let id = item
                                .as_str()
                                .or_else(|| item.get("id").and_then(|v| v.as_str()));
                            if let Some(model_key) = id {
                                let candidate = if model_key.contains('/') {
                                    model_key.to_string()
                                } else {
                                    format!("{prov_name}/{model_key}")
                                };
                                if is_valid_model_id_token(&candidate) {
                                    out.push(candidate);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

fn collect_opencode_cached_models(home_dir: &Path) -> Vec<String> {
    let mut configured_providers = HashSet::new();

    // Collect authenticated providers from ~/.local/share/opencode/auth.json
    if let Ok(raw) = fs::read_to_string(home_dir.join(".local/share/opencode/auth.json")) {
        if let Some(obj) = parse_json_or_jsonc(&raw).and_then(|v| v.as_object().cloned()) {
            for k in obj.keys() {
                configured_providers.insert(k.to_ascii_lowercase());
            }
        }
    }

    // Collect explicitly configured providers from opencode.json / opencode.jsonc
    for rel in [
        ".config/opencode/opencode.json",
        ".config/opencode/opencode.jsonc",
        ".config/opencode/config.json",
        ".opencode.json",
    ] {
        if let Ok(raw) = fs::read_to_string(home_dir.join(rel)) {
            if let Some(val) = parse_json_or_jsonc(&raw) {
                if let Some(prov_obj) = val.get("provider").and_then(|v| v.as_object()) {
                    for k in prov_obj.keys() {
                        configured_providers.insert(k.to_ascii_lowercase());
                    }
                }
                if let Some(enabled) = val.get("enabled_providers").and_then(|v| v.as_array()) {
                    for item in enabled {
                        if let Some(s) = item.as_str() {
                            configured_providers.insert(s.trim().to_ascii_lowercase());
                        }
                    }
                }
            }
        }
    }

    if configured_providers.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    for cache_rel in [
        ".cache/opencode/models.json",
        ".local/share/opencode/models.json",
    ] {
        let Ok(raw) = fs::read_to_string(home_dir.join(cache_rel)) else {
            continue;
        };
        let Some(val) = parse_json_or_jsonc(&raw) else {
            continue;
        };
        let Some(root_obj) = val.as_object() else {
            continue;
        };
        for (prov_id, prov_val) in root_obj {
            if !configured_providers.contains(&prov_id.to_ascii_lowercase()) {
                continue;
            }
            if let Some(models_obj) = prov_val.get("models").and_then(|v| v.as_object()) {
                for model_key in models_obj.keys() {
                    let candidate = if model_key.contains('/') {
                        model_key.clone()
                    } else {
                        format!("{prov_id}/{model_key}")
                    };
                    if is_valid_model_id_token(&candidate) {
                        out.push(candidate);
                    }
                }
            }
        }
    }
    out
}

fn walk_toml_for_provider_models(val: &toml::Value, provider: &str, out: &mut Vec<String>) {
    match val {
        toml::Value::String(s) => {
            let trimmed = s.trim();
            let prefix = format!("{provider}:");
            if let Some(rest) = trimmed.strip_prefix(&prefix) {
                let rest = rest.trim();
                if !rest.is_empty() && is_valid_model_id_token(trimmed) {
                    if provider == "pi" {
                        out.push(trimmed.to_string());
                    } else {
                        out.push(rest.to_string());
                    }
                }
            }
        }
        toml::Value::Array(arr) => {
            for item in arr {
                walk_toml_for_provider_models(item, provider, out);
            }
        }
        toml::Value::Table(tbl) => {
            for (_k, v) in tbl {
                walk_toml_for_provider_models(v, provider, out);
            }
        }
        _ => {}
    }
}

/// Extracts model specs configured in tchelvis global and project TOML files
/// (e.g. `~/.config/tchelvis/config.toml`, `.loops/models.toml`) for `provider`.
fn collect_tchelvis_config_models(
    provider: &str,
    home_dir: &Path,
    workspace_root: Option<&Path>,
) -> Vec<String> {
    let mut candidate_paths = vec![
        home_dir.join(".config/tchelvis/config.toml"),
        home_dir.join(".config/tchelvis/models.toml"),
        home_dir.join(".tchelvis/config.toml"),
        home_dir.join(".tchelvis/models.toml"),
    ];
    if let Some(ws) = workspace_root {
        candidate_paths.push(ws.join(".loops/models.toml"));
        candidate_paths.push(ws.join(".loops/config.toml"));
    }

    let mut out = Vec::new();
    for path in candidate_paths {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(parsed) = toml::from_str::<toml::Value>(&raw) {
            walk_toml_for_provider_models(&parsed, provider, &mut out);
        }
    }
    out
}

fn curated_fallback_models_for_provider(provider: &str) -> Vec<String> {
    match provider {
        "pi" => {
            let mut out = Vec::new();
            for seed in CURATED_PROVIDERS {
                for m in seed.suggested_models {
                    out.push(format!("pi:{}/{}", seed.id, m));
                }
            }
            out
        }
        "claude" => vec![
            "sonnet".to_string(),
            "opus".to_string(),
            "haiku".to_string(),
            "claude-sonnet-5-5".to_string(),
            "claude-sonnet-4-5".to_string(),
            "claude-opus-4-1".to_string(),
            "claude-haiku-4-5".to_string(),
        ],
        "opencode" => vec![
            "anthropic/claude-sonnet-4-5".to_string(),
            "anthropic/claude-haiku-4-5".to_string(),
            "openai/gpt-5".to_string(),
            "openai/gpt-4.1".to_string(),
            "google/gemini-2.5-pro".to_string(),
            "google/gemini-2.5-flash".to_string(),
            "deepseek/deepseek-chat".to_string(),
        ],
        "agy" => vec![
            "gemini-2.5-pro".to_string(),
            "gemini-2.5-flash".to_string(),
            "claude-sonnet-4-5".to_string(),
            "claude-opus-4-1".to_string(),
            "gpt-5".to_string(),
        ],
        _ => Vec::new(),
    }
}

/// Discovers available models for a loop stage CLI provider (`pi`, `claude`, `agy`, `opencode`)
/// using local CLI probing + local configuration files (including tchelvis `config.toml`),
/// merged with a curated fallback catalog.
pub fn discover_provider_models(provider: &str) -> Result<ProviderModelsDiscovery, String> {
    discover_provider_models_with_workspace(provider, None)
}

/// Workspace-aware variant of `discover_provider_models` that also inspects `<workspace>/.loops/models.toml`.
pub fn discover_provider_models_with_workspace(
    provider: &str,
    workspace_root: Option<&Path>,
) -> Result<ProviderModelsDiscovery, String> {
    let pi_dir = default_pi_agent_dir().unwrap_or_else(|_| PathBuf::from(".pi/agent"));
    let home_dir = std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    discover_provider_models_in_workspace(provider, None, &pi_dir, &home_dir, workspace_root)
}

/// Testable implementation of `discover_provider_models` accepting isolated binary/config paths.
pub fn discover_provider_models_in(
    provider_raw: &str,
    bin_override: Option<&Path>,
    pi_agent_dir: &Path,
    home_dir: &Path,
) -> Result<ProviderModelsDiscovery, String> {
    discover_provider_models_in_workspace(provider_raw, bin_override, pi_agent_dir, home_dir, None)
}

/// Full testable implementation of `discover_provider_models` with optional workspace root.
pub fn discover_provider_models_in_workspace(
    provider_raw: &str,
    bin_override: Option<&Path>,
    pi_agent_dir: &Path,
    home_dir: &Path,
    workspace_root: Option<&Path>,
) -> Result<ProviderModelsDiscovery, String> {
    let provider = provider_raw.trim().to_ascii_lowercase();
    if !matches!(provider.as_str(), "pi" | "claude" | "agy" | "opencode") {
        return Err(format!("unsupported provider '{provider_raw}'"));
    }

    let resolved_bin: Option<PathBuf> = match bin_override {
        Some(p) => Some(p.to_path_buf()),
        None => match provider.as_str() {
            "pi" => resolve_pi_binary("pi").or_else(|| resolve_pi_binary("dpi-backend")),
            other => find_binary_in_path(other),
        },
    };
    let cli_available = resolved_bin.is_some();

    let mut cli_models: Vec<String> = Vec::new();
    let mut config_models: Vec<String> = Vec::new();

    // Always include models explicitly declared in tchelvis config.toml / .loops/models.toml first.
    config_models.extend(collect_tchelvis_config_models(
        &provider,
        home_dir,
        workspace_root,
    ));

    match provider.as_str() {
        "pi" => {
            config_models.extend(collect_pi_models_from_settings(pi_agent_dir));
            config_models.extend(collect_all_models_from_pi_store(pi_agent_dir));

            if let Some(ref bin) = resolved_bin {
                let mut cmd = Command::new(bin);
                cmd.args(["--list-models"])
                    .env("PI_CODING_AGENT_DIR", pi_agent_dir)
                    .stdin(Stdio::null());
                if let Ok((st, stdout, _)) =
                    run_command_capture_with_timeout(&mut cmd, Duration::from_secs(8))
                {
                    if st.success() {
                        cli_models.extend(parse_pi_cli_models_output(&stdout));
                    }
                }
            }
        }
        "opencode" => {
            for rel in [
                ".config/opencode/opencode.json",
                ".config/opencode/opencode.jsonc",
                ".config/opencode/config.json",
                ".opencode.json",
            ] {
                config_models.extend(collect_models_from_json_config(&home_dir.join(rel)));
            }
            config_models.extend(collect_opencode_cached_models(home_dir));

            if let Some(ref bin) = resolved_bin {
                let mut cmd = Command::new(bin);
                cmd.args(["models"]).stdin(Stdio::null());
                if let Ok((st, stdout, _)) =
                    run_command_capture_with_timeout(&mut cmd, Duration::from_secs(10))
                {
                    if st.success() {
                        cli_models.extend(parse_generic_cli_models_output(&stdout, true));
                    }
                }
            }
        }
        "claude" => {
            // Note: Claude Code CLI does not provide a `models` subcommand;
            // spawning `claude models` hangs waiting for interactive/prompt input.
            // Rely on tchelvis config.toml defaults, ~/.claude/settings.json, and ANTHROPIC_MODEL.
            for rel in [".claude/settings.json", ".claude.json"] {
                config_models.extend(collect_models_from_json_config(&home_dir.join(rel)));
            }
            if let Ok(env_model) = std::env::var("ANTHROPIC_MODEL") {
                if is_valid_model_id_token(&env_model) {
                    config_models.push(env_model.trim().to_string());
                }
            }
        }
        "agy" => {
            for rel in [
                ".config/agy/config.json",
                ".agy/config.json",
                ".config/antigravity/config.json",
            ] {
                config_models.extend(collect_models_from_json_config(&home_dir.join(rel)));
            }
            if let Some(ref bin) = resolved_bin {
                let mut cmd = Command::new(bin);
                cmd.args(["models"]).stdin(Stdio::null());
                if let Ok((st, stdout, _)) =
                    run_command_capture_with_timeout(&mut cmd, Duration::from_secs(6))
                {
                    if st.success() {
                        cli_models.extend(parse_generic_cli_models_output(&stdout, true));
                    }
                }
            }
        }
        _ => {}
    }

    let has_cli = !cli_models.is_empty();
    let has_config = !config_models.is_empty();
    let source = match (has_cli, has_config) {
        (true, true) => "hybrid",
        (true, false) => "cli",
        (false, true) => "config",
        (false, false) => "fallback",
    }
    .to_string();

    let mut models = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |list: Vec<String>| {
        for m in list {
            let trimmed = m.trim().to_string();
            if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
                models.push(trimmed);
            }
        }
    };

    push_unique(config_models);
    push_unique(cli_models);
    push_unique(curated_fallback_models_for_provider(&provider));

    let note = if provider == "claude" {
        if has_config {
            Some("Loaded from tchelvis config.toml / local Claude settings (Claude CLI has no models list command).".to_string())
        } else {
            Some("Claude CLI has no models list command; using tchelvis defaults and curated catalog.".to_string())
        }
    } else if !cli_available && source == "fallback" {
        Some(format!("CLI '{provider}' not found on PATH; using curated fallback models."))
    } else if source == "fallback" {
        Some(format!("No local models reported by '{provider}'; using curated fallback models."))
    } else {
        None
    };

    Ok(ProviderModelsDiscovery {
        provider,
        models,
        source,
        cli_available,
        note,
    })
}

fn is_executable_file_busy(err: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        err.raw_os_error() == Some(libc::ETXTBSY)
    }
    #[cfg(not(unix))]
    {
        let _ = err;
        false
    }
}

fn spawn_command_retry_etxtbsy(cmd: &mut Command) -> std::io::Result<std::process::Child> {
    let mut attempts = 0u8;
    loop {
        match cmd.spawn() {
            Ok(child) => return Ok(child),
            Err(err) if is_executable_file_busy(&err) && attempts < 8 => {
                attempts += 1;
                thread::sleep(Duration::from_millis(10 * u64::from(attempts)));
            }
            Err(err) => return Err(err),
        }
    }
}

fn output_command_retry_etxtbsy(cmd: &mut Command) -> std::io::Result<std::process::Output> {
    let mut attempts = 0u8;
    loop {
        match cmd.output() {
            Ok(output) => return Ok(output),
            Err(err) if is_executable_file_busy(&err) && attempts < 8 => {
                attempts += 1;
                thread::sleep(Duration::from_millis(10 * u64::from(attempts)));
            }
            Err(err) => return Err(err),
        }
    }
}

fn run_command_capture_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
) -> Result<(std::process::ExitStatus, String, String), String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = spawn_command_retry_etxtbsy(cmd)
        .map_err(|e| format!("failed to spawn command: {e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut r) = stdout_pipe {
            let _ = r.read_to_string(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut r) = stderr_pipe {
            let _ = r.read_to_string(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let mut poll_ms = 1u64;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("command timed out after {}s", timeout.as_secs()));
                }
                let sleep_dur = Duration::from_millis(poll_ms).min(deadline - now);
                thread::sleep(sleep_dur);
                poll_ms = match poll_ms {
                    1 => 2,
                    2 => 5,
                    _ => 10,
                };
            }
            Err(e) => return Err(format!("failed waiting for command: {e}")),
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok((status, stdout, stderr))
}

/// Runs `pi auth check --provider <provider> --no-refresh --json` with a 5s timeout.
pub fn check_pi_provider_auth(
    pi_bin: &Path,
    pi_agent_dir: &Path,
    provider: &str,
) -> Result<PiAuthCheckResult, String> {
    validate_provider_slug(provider)?;
    let mut cmd = Command::new(pi_bin);
    cmd.args(["auth", "check", "--provider", provider, "--no-refresh", "--json"])
        .env("PI_CODING_AGENT_DIR", pi_agent_dir);

    let (_status, stdout, stderr) = run_command_capture_with_timeout(&mut cmd, Duration::from_secs(5))?;
    let trimmed = stdout.trim();
    let json_line = trimmed.lines().rev().find(|l| l.trim_start().starts_with('{'));
    let Some(raw) = json_line else {
        return Err(format!(
            "pi auth check returned non-json output: {}",
            stderr.trim()
        ));
    };
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid pi auth check JSON: {e}"))?;
    Ok(PiAuthCheckResult {
        status: val
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("not_ready")
            .to_string(),
        provider: val
            .get("provider")
            .and_then(|v| v.as_str())
            .unwrap_or(provider)
            .to_string(),
        auth_type: val
            .get("authType")
            .or_else(|| val.get("auth_type"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        reason: val
            .get("reason")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

/// Computes `PiSetupStatus` using explicit `pi_bin`, `pi_agent_dir`, and `hub_config_dir`.
pub fn get_pi_setup_status_in(
    pi_bin_override: Option<&Path>,
    pi_agent_dir: &Path,
    hub_config_dir: &Path,
) -> Result<PiSetupStatus, String> {
    let setup_rec = read_pi_setup_record(hub_config_dir);
    let (settings_provider, settings_model) = read_pi_settings_defaults(pi_agent_dir);
    let auth_types = read_configured_auth_types(pi_agent_dir);
    let configured_providers: Vec<String> = auth_types.keys().cloned().collect();

    let mut providers = providers_catalog();
    let mut known_ids = HashSet::new();
    for entry in &mut providers {
        known_ids.insert(entry.id.clone());
        if let Some(auth_type) = auth_types.get(&entry.id) {
            entry.configured = true;
            entry.auth_type = auth_type.clone();
        }
    }
    for (extra_id, auth_type) in &auth_types {
        if !known_ids.contains(extra_id) {
            providers.push(PiProviderCatalogEntry {
                id: extra_id.clone(),
                label: extra_id.clone(),
                supports_api_key: true,
                supports_oauth: true,
                configured: true,
                auth_type: auth_type.clone(),
                env_var_hint: None,
                suggested_models: Vec::new(),
            });
        }
    }

    let active_provider = settings_provider
        .or_else(|| setup_rec.provider.clone())
        .or_else(|| configured_providers.first().cloned());

    let active_model = settings_model
        .or_else(|| setup_rec.model.clone())
        .or_else(|| {
            active_provider.as_ref().and_then(|p| {
                providers
                    .iter()
                    .find(|entry| &entry.id == p)
                    .and_then(|entry| entry.suggested_models.first().cloned())
            })
        });

    let provider_ready = match active_provider.as_deref() {
        Some(p) => {
            if let Some(bin) = pi_bin_override {
                match check_pi_provider_auth(bin, pi_agent_dir, p) {
                    Ok(res) => res.status == "ready",
                    Err(_) => auth_types.contains_key(p),
                }
            } else {
                auth_types.contains_key(p)
            }
        }
        None => false,
    };

    let mut available_models = Vec::new();
    let mut seen_models = HashSet::new();
    if let Some(ref p) = active_provider {
        for m in collect_models_from_store(pi_agent_dir, p) {
            if seen_models.insert(m.clone()) {
                available_models.push(m);
            }
        }
        if let Some(entry) = providers.iter().find(|e| &e.id == p) {
            for m in &entry.suggested_models {
                if seen_models.insert(m.clone()) {
                    available_models.push(m.clone());
                }
            }
        }
    }

    let first_run_completed = setup_rec.first_run_completed;
    let needs_setup = if first_run_completed && setup_rec.mode.as_deref() == Some("offline") {
        false
    } else {
        !first_run_completed || !provider_ready
    };

    Ok(PiSetupStatus {
        pi_available: pi_bin_override.is_some(),
        pi_bin: pi_bin_override.map(|p| p.to_string_lossy().to_string()),
        first_run_completed,
        needs_setup,
        active_provider,
        active_model,
        provider_ready,
        configured_providers,
        providers,
        available_models,
    })
}

/// Configures a Pi provider (API key, defaultProvider/defaultModel, or offline mode) in isolated dirs.
pub fn configure_pi_provider_in(
    pi_bin_override: Option<&Path>,
    pi_agent_dir: &Path,
    hub_config_dir: &Path,
    req: &PiConfigureProviderRequest,
) -> Result<PiSetupStatus, String> {
    let provider = req.provider.trim();
    let now_iso = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| format_epoch_ms_rfc3339(d.as_millis() as u64))
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string());

    if provider == "offline" && req.mark_completed {
        let rec = serde_json::json!({
            "first_run_completed": true,
            "mode": "offline",
            "provider": serde_json::Value::Null,
            "model": serde_json::Value::Null,
            "completed_at": now_iso,
        });
        write_json_atomic(&hub_config_dir.join("pi_setup.json"), &rec, 0o600)?;
        return get_pi_setup_status_in(pi_bin_override, pi_agent_dir, hub_config_dir);
    }

    validate_provider_slug(provider)?;

    if let Some(ref raw_key) = req.api_key {
        let trimmed_key = raw_key.trim();
        if !trimmed_key.is_empty() {
            ensure_private_dir(pi_agent_dir)?;
            let auth_path = pi_agent_dir.join("auth.json");
            let mut auth_map = read_json_map(&auth_path);
            auth_map.insert(
                provider.to_string(),
                serde_json::json!({
                    "type": "api_key",
                    "key": trimmed_key,
                }),
            );
            write_json_atomic(&auth_path, &serde_json::Value::Object(auth_map), 0o600)?;
        }
    }

    ensure_private_dir(pi_agent_dir)?;
    let settings_path = pi_agent_dir.join("settings.json");
    let mut settings_map = read_json_map(&settings_path);
    settings_map.insert(
        "defaultProvider".to_string(),
        serde_json::Value::String(provider.to_string()),
    );
    let trimmed_model = req
        .model
        .as_deref()
        .map(|m| m.trim())
        .filter(|m| !m.is_empty())
        .map(|m| m.to_string());
    if let Some(ref m) = trimmed_model {
        settings_map.insert(
            "defaultModel".to_string(),
            serde_json::Value::String(m.clone()),
        );
    }
    write_json_atomic(
        &settings_path,
        &serde_json::Value::Object(settings_map),
        0o600,
    )?;

    if req.mark_completed {
        let rec = serde_json::json!({
            "first_run_completed": true,
            "mode": "pi",
            "provider": provider,
            "model": trimmed_model,
            "completed_at": now_iso,
        });
        write_json_atomic(&hub_config_dir.join("pi_setup.json"), &rec, 0o600)?;
    }

    get_pi_setup_status_in(pi_bin_override, pi_agent_dir, hub_config_dir)
}

/// Removes a provider's credentials from `auth.json` atomically.
pub fn logout_pi_provider_in(
    pi_bin_override: Option<&Path>,
    pi_agent_dir: &Path,
    hub_config_dir: &Path,
    provider: &str,
) -> Result<PiSetupStatus, String> {
    let provider = provider.trim();
    validate_provider_slug(provider)?;
    let auth_path = pi_agent_dir.join("auth.json");
    if auth_path.exists() {
        let mut auth_map = read_json_map(&auth_path);
        auth_map.remove(provider);
        write_json_atomic(&auth_path, &serde_json::Value::Object(auth_map), 0o600)?;
    }
    get_pi_setup_status_in(pi_bin_override, pi_agent_dir, hub_config_dir)
}

/// Convenience wrapper using default `~/.pi/agent` and `~/.config/game-hub`.
pub fn get_pi_setup_status(bin_name: &str) -> Result<PiSetupStatus, String> {
    let pi_bin = resolve_pi_binary(bin_name);
    let pi_agent_dir = default_pi_agent_dir()?;
    let hub_config_dir = config_dir()?;
    get_pi_setup_status_in(pi_bin.as_deref(), &pi_agent_dir, &hub_config_dir)
}

/// Convenience wrapper for `pi auth check` using default `~/.pi/agent`.
pub fn check_pi_provider(bin_name: &str, provider: &str) -> Result<PiAuthCheckResult, String> {
    let pi_bin = resolve_pi_binary(bin_name)
        .ok_or_else(|| format!("Pi CLI binary '{bin_name}' not found in $PATH"))?;
    let pi_agent_dir = default_pi_agent_dir()?;
    check_pi_provider_auth(&pi_bin, &pi_agent_dir, provider)
}

/// Convenience wrapper for configuring a Pi provider in default dirs.
pub fn configure_pi_provider(
    bin_name: &str,
    req: &PiConfigureProviderRequest,
) -> Result<PiSetupStatus, String> {
    let pi_bin = resolve_pi_binary(bin_name);
    let pi_agent_dir = default_pi_agent_dir()?;
    let hub_config_dir = config_dir()?;
    configure_pi_provider_in(pi_bin.as_deref(), &pi_agent_dir, &hub_config_dir, req)
}

/// Convenience wrapper for logging out a Pi provider in default dirs.
pub fn logout_pi_provider(bin_name: &str, provider: &str) -> Result<PiSetupStatus, String> {
    let pi_bin = resolve_pi_binary(bin_name);
    let pi_agent_dir = default_pi_agent_dir()?;
    let hub_config_dir = config_dir()?;
    logout_pi_provider_in(pi_bin.as_deref(), &pi_agent_dir, &hub_config_dir, provider)
}

/// Validates a lens slug against `^[a-z0-9-]+$`.
pub fn validate_lens_slug(lens_id: &str) -> Result<(), String> {
    if lens_id.is_empty() {
        return Err("lens_id must not be empty".to_string());
    }
    if !lens_id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(format!(
            "invalid lens_id '{lens_id}': must match ^[a-z0-9-]+$"
        ));
    }
    Ok(())
}

/// Converts an arbitrary title into a safe `[a-z0-9-]+` slug.
pub fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.chars() {
        let lc = ch.to_ascii_lowercase();
        if lc.is_ascii_alphanumeric() {
            out.push(lc);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "untitled".to_string()
    } else {
        out
    }
}

/// Publishes a read-only HTML lens to `.hub/views/<lens_id>.html`.
pub fn publish_lens(
    workspace_root: &Path,
    lens_id: &str,
    title: &str,
    html_content: &str,
) -> Result<LensInfo, String> {
    validate_lens_slug(lens_id)?;
    let rel_path = format!(".hub/views/{lens_id}.html");
    let abs = canonicalize_in_workspace(workspace_root, &rel_path)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("failed to create .hub/views: {e}"))?;
    }
    let meta_comment = format!("<!-- hub-lens-title: {} -->\n", title.replace("-->", ""));
    let final_html = if html_content.trim_start().starts_with("<!-- hub-lens-title:") {
        html_content.to_string()
    } else {
        format!("{meta_comment}{html_content}")
    };
    fs::write(&abs, final_html.as_bytes())
        .map_err(|e| format!("failed to write lens {lens_id}: {e}"))?;

    Ok(LensInfo {
        lens_id: lens_id.to_string(),
        title: title.to_string(),
        rel_path,
    })
}

/// Lists all lenses in `.hub/views/*.html`.
pub fn list_lenses(workspace_root: &Path) -> Result<Vec<LensInfo>, String> {
    let views_dir = workspace_root.join(".hub/views");
    if !views_dir.exists() {
        return Ok(Vec::new());
    }
    let mut lenses = Vec::new();
    for entry in fs::read_dir(&views_dir).map_err(|e| format!("failed to read .hub/views: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("html") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_lens_slug(stem).is_err() {
            continue;
        }
        let content = fs::read_to_string(&path).unwrap_or_default();
        let title = extract_lens_title(&content).unwrap_or_else(|| stem.to_string());
        lenses.push(LensInfo {
            lens_id: stem.to_string(),
            title,
            rel_path: format!(".hub/views/{stem}.html"),
        });
    }
    lenses.sort_by(|a, b| a.lens_id.cmp(&b.lens_id));
    Ok(lenses)
}

fn extract_lens_title(html: &str) -> Option<String> {
    let prefix = "<!-- hub-lens-title:";
    let first_line = html.lines().next()?.trim();
    if let Some(rest) = first_line.strip_prefix(prefix) {
        if let Some(title) = rest.strip_suffix("-->") {
            let trimmed = title.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Reads the HTML contents of a published lens.
pub fn read_lens_html(workspace_root: &Path, lens_id: &str) -> Result<String, String> {
    validate_lens_slug(lens_id)?;
    let rel_path = format!(".hub/views/{lens_id}.html");
    let abs = canonicalize_in_workspace(workspace_root, &rel_path)?;
    fs::read_to_string(&abs).map_err(|e| format!("failed to read lens {lens_id}: {e}"))
}

/// Tool schema exposed to `dpi-backend` for generating visual references via Google Flow.
pub fn flow_tool_definition() -> serde_json::Value {
    serde_json::json!({
        "name": "generate_flow_reference",
        "description": "Generates a reference image via Google Flow (or configured Gemini image fallback) and saves it directly inside the active workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "prompt": {
                    "type": "string",
                    "description": "Detailed visual description in English."
                },
                "save_path": {
                    "type": "string",
                    "description": "Workspace-relative image path (e.g. world/personagens/img/ferreiro.png)."
                },
                "aspect_ratio": {
                    "type": "string",
                    "enum": ["16:9", "1:1", "3:4", "4:3", "9:16"],
                    "description": "Optional image aspect ratio."
                }
            },
            "required": ["prompt", "save_path"]
        }
    })
}

/// Tool schema exposed to `dpi-backend` for dispatching autonomous `tchelvis loop` runs.
pub fn loop_tool_definition() -> serde_json::Value {
    serde_json::json!({
        "name": "dispatch_tchelvis_loop",
        "description": "Dispatches an autonomous multi-agent `tchelvis loop` workflow in the active workspace.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "workflow": {
                    "type": "string",
                    "description": "Workflow name (e.g. worker-reviewer, planner-worker-reviewer, worker)."
                },
                "title": {
                    "type": "string",
                    "description": "Short descriptive title for the loop task."
                },
                "spec_markdown": {
                    "type": "string",
                    "description": "Task specification / prompt in Markdown."
                },
                "max_cycles": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 20,
                    "description": "Optional max loop cycles (1..=20)."
                },
                "from_head": {
                    "type": "boolean",
                    "description": "Start from HEAD even if the workspace has uncommitted changes."
                },
                "commit_on_pass": {
                    "type": "boolean",
                    "description": "Publish/commit the loop branch only if the loop finishes with PASS (--commit-on-pass)."
                },
                "use_overrides": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional stage model overrides formatted as stage=cli:model."
                }
            },
            "required": ["workflow", "title", "spec_markdown"]
        }
    })
}

/// Tool schema exposed to `dpi-backend` for creating Kanban cards in `.hub/kanban.json`.
pub fn kanban_tool_definition() -> serde_json::Value {
    serde_json::json!({
        "name": "create_kanban_card",
        "description": "Creates a task card on the workspace Kanban board (.hub/kanban.json).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "Short task title."
                },
                "description": {
                    "type": "string",
                    "description": "Optional task description in Markdown."
                },
                "column_id": {
                    "type": "string",
                    "enum": ["backlog", "todo", "in_progress", "review", "done"],
                    "description": "Target Kanban column (default: todo)."
                },
                "priority": {
                    "type": "string",
                    "enum": ["low", "medium", "high", "urgent"],
                    "description": "Card priority (default: medium)."
                },
                "labels": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional labels."
                },
                "linked_files": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional workspace-relative file paths."
                }
            },
            "required": ["title"]
        }
    })
}

/// Adapter boundary for `Pi Durable` (`dpi-backend`).
pub trait PiSidecarAdapter: Send {
    fn mode(&self) -> &'static str;
    fn send_message(
        &mut self,
        workspace_root: &Path,
        envelope: &AmbientEnvelope,
    ) -> Result<PiTurnAck, String>;
    fn shutdown(&mut self);
}

/// Offline fallback used when `dpi-backend` is not present in `$PATH`.
#[derive(Debug, Default)]
pub struct OfflinePiAdapter;

impl PiSidecarAdapter for OfflinePiAdapter {
    fn mode(&self) -> &'static str {
        "offline"
    }

    fn send_message(
        &mut self,
        _workspace_root: &Path,
        envelope: &AmbientEnvelope,
    ) -> Result<PiTurnAck, String> {
        let turn_id = format!("turn-{}", TURN_COUNTER.fetch_add(1, Ordering::Relaxed));
        let reply_text = format!(
            "[Chat offline fallback: `dpi-backend` not found in $PATH] Received message ({} chars) with focused_panel='{}', {} dirty file(s), {} one-shot attachment(s).",
            envelope.user_message.len(),
            envelope
                .active_context
                .focused_panel
                .as_deref()
                .unwrap_or("none"),
            envelope.active_context.dirty_files.len(),
            envelope.one_shot_attachments.len()
        );
        Ok(PiTurnAck {
            turn_id,
            mode: "offline".to_string(),
            reply_text,
            tool_calls: Vec::new(),
        })
    }

    fn shutdown(&mut self) {}
}

/// Subprocess-backed adapter for Pi Durable (`pi`) running in its own process group.
pub struct ProcessPiAdapter {
    bin_path: PathBuf,
    pi_agent_dir_override: Option<PathBuf>,
    child: Option<Child>,
    cancel_handle: PiCancellationHandle,
}

const MAX_TOOL_PAYLOAD_BYTES: usize = 16_384;

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n... [truncated]", &s[..end])
}

impl ProcessPiAdapter {
    pub fn new(bin_path: PathBuf) -> Self {
        Self {
            bin_path,
            pi_agent_dir_override: None,
            child: None,
            cancel_handle: PiCancellationHandle::default(),
        }
    }

    pub fn with_agent_dir(bin_path: PathBuf, pi_agent_dir: PathBuf) -> Self {
        Self {
            bin_path,
            pi_agent_dir_override: Some(pi_agent_dir),
            child: None,
            cancel_handle: PiCancellationHandle::default(),
        }
    }

    pub fn with_cancellation(mut self, cancel_handle: PiCancellationHandle) -> Self {
        self.cancel_handle = cancel_handle;
        self
    }

    fn build_contextualized_prompt(envelope: &AmbientEnvelope) -> String {
        let mut ctx_lines = Vec::new();
        ctx_lines.push(format!(
            "focused_panel: {}",
            envelope
                .active_context
                .focused_panel
                .as_deref()
                .unwrap_or("none")
        ));
        if !envelope.active_context.open_tabs.is_empty() {
            ctx_lines.push(format!(
                "open_tabs: {}",
                envelope.active_context.open_tabs.join(", ")
            ));
        }
        if !envelope.active_context.dirty_files.is_empty() {
            ctx_lines.push(format!(
                "dirty_files: {}",
                envelope.active_context.dirty_files.join(", ")
            ));
        }
        if let Some(ref loop_ref) = envelope.active_context.latest_loop {
            ctx_lines.push(format!(
                "latest_loop: {} ({})",
                loop_ref.run_id, loop_ref.status
            ));
        }
        if let Some(ref branch) = envelope.active_context.current_branch {
            if !branch.trim().is_empty() {
                ctx_lines.push(format!("current_branch: {}", branch.trim()));
            }
        }
        if !envelope.active_context.available_workflows.is_empty() {
            ctx_lines.push(format!(
                "available_workflows: {}",
                envelope.active_context.available_workflows.join(", ")
            ));
        }
        for att in &envelope.one_shot_attachments {
            let note = att.user_note.as_deref().unwrap_or("");
            if note.is_empty() {
                ctx_lines.push(format!("attachment: {} ({})", att.image_path, att.r#type));
            } else {
                ctx_lines.push(format!(
                    "attachment: {} ({}) — {}",
                    att.image_path, att.r#type, note
                ));
            }
        }

        let branch_label = envelope
            .active_context
            .current_branch
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("unknown");
        let workflows_label = if envelope.active_context.available_workflows.is_empty() {
            "worker-reviewer, planner-worker-reviewer, worker".to_string()
        } else {
            envelope.active_context.available_workflows.join(", ")
        };
        let kanban_columns_label = if envelope.active_context.kanban_columns.is_empty() {
            "backlog (Backlog), todo (To Do), in_progress (In Progress), review (Review), done (Done)".to_string()
        } else {
            envelope
                .active_context
                .kanban_columns
                .iter()
                .map(|c| format!("{} ({})", c.id, c.title))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let manual_extra = envelope
            .active_context
            .studio_manual_hint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("\n{s}"))
            .unwrap_or_default();
        let capabilities_hint = format!(
            "current_branch: {branch_label}\navailable_workflows: {workflows_label}\nkanban_columns: {kanban_columns_label}\nTo create Kanban cards at the user's request (when referencing a ticket via @tickets/... or @.loops/{{feature}}/..., derive title, description, priority, and labels/tags from the ticket, include it in linked_files, and always end description with @<ticket_path>), emit a fenced block:\n```hub-action\n{{\"action\":\"kanban_create_cards\",\"cards\":[{{\"title\":\"...\",\"description\":\"...\\n\\n@tickets/ticket-01.md\",\"column_id\":\"todo\",\"priority\":\"medium\",\"labels\":[],\"linked_files\":[\"tickets/ticket-01.md\"]}}]}}\n```\nTo create or update an Entity & Balance Editor JSON file in data/ (ONLY when the user EXPLICITLY asks to generate/save/convert a JSON/balance file — NEVER automatically during casual brainstorming; review session history when requested to consolidate agreed values), emit:\n```hub-action\n{{\"action\":\"gamedata_upsert\",\"path\":\"data/custom-entities.json\",\"mode\":\"create\",\"open_editor\":true,\"data\":[{{\"id\":\"mage\",\"name\":\"Mage\",\"hp\":5,\"mana\":10,\"vel\":7}}]}}\n```\nTo add or delete Kanban columns (boards), emit:\n```hub-action\n{{\"action\":\"kanban_create_column\",\"title\":\"Playtest\"}}\n```\n```hub-action\n{{\"action\":\"kanban_delete_column\",\"column_id\":\"backlog\"}}\n```\nTo run/execute a Tchelvis loop (optionally from a branch/commit via from_ref), emit:\n```hub-action\n{{\"action\":\"dispatch_loop\",\"workflow\":\"<name>\",\"title\":\"...\",\"spec_markdown\":\"...\",\"max_cycles\":3,\"from_head\":true}}\n```\nTo inspect or resume a stopped/escalated Tchelvis loop, emit:\n```hub-action\n{{\"action\":\"inspect_loop\",\"run_id\":\"<run_id>\"}}\n```\n```hub-action\n{{\"action\":\"resume_loop\",\"run_id\":\"<run_id>\",\"extra_cycles\":2,\"note\":\"...\"}}\n```\nTo open a Studio panel (loops, kanban, gamedata, assets, preview, mcp, code, markdown; optional relPath), emit:\n```hub-action\n{{\"action\":\"open_panel\",\"panel\":\"kanban\"}}\n```{manual_extra}"
        );

        format!(
            "[Hub Context]\n{}\n\n[Hub Capabilities]\n{}\n\n{}",
            ctx_lines.join("\n"),
            capabilities_hint,
            envelope.user_message
        )
    }

    #[cfg(test)]
    fn parse_pi_jsonl_output(stdout: &str) -> Result<(String, Vec<PiToolCall>), String> {
        let mut parser = PiJsonlParser::new();
        for line in stdout.lines() {
            parser.push_line(line)?;
        }
        Ok(parser.finish())
    }
}

#[derive(Deserialize)]
struct PiJsonlLine<'a> {
    #[serde(rename = "type", default, borrow)]
    event_type: Cow<'a, str>,
    #[serde(rename = "assistantMessageEvent", default, borrow)]
    assistant_message_event: Option<PiAssistantEvent<'a>>,
    #[serde(rename = "toolCallId", default, borrow)]
    tool_call_id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(rename = "toolName", default, borrow)]
    tool_name: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(default)]
    args: Option<serde_json::Value>,
    #[serde(default)]
    arguments: Option<serde_json::Value>,
    #[serde(default)]
    result: Option<serde_json::Value>,
    #[serde(rename = "isError", default)]
    is_error: Option<bool>,
    #[serde(default, borrow)]
    message: Option<PiMessage<'a>>,
}

#[derive(Deserialize)]
struct PiAssistantEvent<'a> {
    #[serde(rename = "type", default, borrow)]
    event_type: Cow<'a, str>,
    #[serde(default, borrow)]
    delta: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(rename = "toolCallId", default, borrow)]
    tool_call_id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(rename = "toolName", default, borrow)]
    tool_name: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct PiMessage<'a> {
    #[serde(default, borrow)]
    role: Cow<'a, str>,
    #[serde(rename = "stopReason", default, borrow)]
    stop_reason: Option<Cow<'a, str>>,
    #[serde(rename = "errorMessage", default, borrow)]
    error_message: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    content: Option<Vec<PiContentBlock<'a>>>,
}

#[derive(Deserialize)]
struct PiContentBlock<'a> {
    #[serde(rename = "type", default, borrow)]
    block_type: Cow<'a, str>,
    #[serde(default, borrow)]
    text: Option<Cow<'a, str>>,
}

struct PiJsonlParser {
    streamed_text: String,
    final_text: String,
    tool_calls: Vec<PiToolCall>,
    tool_index: std::collections::HashMap<String, usize>,
}

impl PiJsonlParser {
    fn new() -> Self {
        Self {
            streamed_text: String::with_capacity(4096),
            final_text: String::new(),
            tool_calls: Vec::new(),
            tool_index: std::collections::HashMap::new(),
        }
    }

    fn push_line(&mut self, line: &str) -> Result<(), String> {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            return Ok(());
        }
        let Ok(ev) = serde_json::from_str::<PiJsonlLine<'_>>(trimmed) else {
            return Ok(());
        };
        match ev.event_type.as_ref() {
            "message_update" => {
                if let Some(ame) = ev.assistant_message_event {
                    if ame.event_type == "text_delta" {
                        if let Some(delta) = ame.delta {
                            self.streamed_text.push_str(&delta);
                        }
                    } else if ame.event_type == "toolcall_start" {
                        let id_cow = ame.id.or(ame.tool_call_id);
                        if let Some(ref s) = id_cow {
                            if self.tool_index.contains_key(s.as_ref()) {
                                return Ok(());
                            }
                        }
                        let id = match id_cow {
                            Some(s) => s.into_owned(),
                            None => format!("tool-{}", self.tool_calls.len()),
                        };
                        let name = ame
                            .name
                            .or(ame.tool_name)
                            .map(|c| c.into_owned())
                            .unwrap_or_else(|| "tool".to_string());
                        let idx = self.tool_calls.len();
                        self.tool_index.insert(id.clone(), idx);
                        self.tool_calls.push(PiToolCall {
                            id,
                            name,
                            arguments_json: "{}".to_string(),
                            result_json: None,
                            status: "running".to_string(),
                        });
                    }
                }
            }
            "tool_execution_start" => {
                let id_cow = ev.tool_call_id.or(ev.id);
                let existing_idx = id_cow
                    .as_deref()
                    .and_then(|s| self.tool_index.get(s).copied());
                let name = ev
                    .tool_name
                    .or(ev.name)
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|| "tool".to_string());
                let arguments_json = match ev.args.or(ev.arguments) {
                    Some(v) => truncate_utf8(
                        &serde_json::to_string(&v).unwrap_or_else(|_| "{}".to_string()),
                        MAX_TOOL_PAYLOAD_BYTES,
                    ),
                    None => "{}".to_string(),
                };
                if let Some(idx) = existing_idx {
                    let existing = &mut self.tool_calls[idx];
                    existing.name = name;
                    existing.arguments_json = arguments_json;
                    if existing.status != "running" {
                        existing.status = "running".to_string();
                    }
                } else {
                    let id = id_cow
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|| format!("tool-{}", self.tool_calls.len()));
                    let idx = self.tool_calls.len();
                    self.tool_index.insert(id.clone(), idx);
                    self.tool_calls.push(PiToolCall {
                        id,
                        name,
                        arguments_json,
                        result_json: None,
                        status: "running".to_string(),
                    });
                }
            }
            "tool_execution_end" => {
                let id_cow = ev.tool_call_id.or(ev.id);
                let existing_idx = id_cow
                    .as_deref()
                    .and_then(|s| self.tool_index.get(s).copied());
                let is_error = ev.is_error.unwrap_or(false);
                let result_json = ev.result.map(|v| {
                    truncate_utf8(
                        &serde_json::to_string(&v).unwrap_or_default(),
                        MAX_TOOL_PAYLOAD_BYTES,
                    )
                });
                let status = if is_error { "error" } else { "completed" }.to_string();
                if let Some(idx) = existing_idx {
                    let existing = &mut self.tool_calls[idx];
                    existing.result_json = result_json;
                    existing.status = status;
                } else {
                    let id = id_cow
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|| format!("tool-{}", self.tool_calls.len()));
                    let name = ev
                        .tool_name
                        .or(ev.name)
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|| "tool".to_string());
                    let idx = self.tool_calls.len();
                    self.tool_index.insert(id.clone(), idx);
                    self.tool_calls.push(PiToolCall {
                        id,
                        name,
                        arguments_json: "{}".to_string(),
                        result_json,
                        status,
                    });
                }
            }
            "message_end" => {
                if let Some(msg) = ev.message {
                    if msg.role == "assistant" {
                        if msg.stop_reason.as_deref() == Some("error") {
                            let err_msg = msg
                                .error_message
                                .as_deref()
                                .unwrap_or("Unknown Pi assistant error");
                            return Err(err_msg.to_string());
                        }
                        if let Some(content) = msg.content {
                            let mut saw_text = false;
                            for block in content {
                                if block.block_type == "text" {
                                    if let Some(t) = block.text {
                                        if !saw_text {
                                            self.final_text.clear();
                                            saw_text = true;
                                        }
                                        self.final_text.push_str(&t);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn finish(self) -> (String, Vec<PiToolCall>) {
        let reply = if !self.final_text.trim().is_empty() {
            self.final_text
        } else {
            self.streamed_text
        };
        (reply, self.tool_calls)
    }
}

impl PiSidecarAdapter for ProcessPiAdapter {
    fn mode(&self) -> &'static str {
        "pi-durable"
    }

    fn send_message(
        &mut self,
        workspace_root: &Path,
        envelope: &AmbientEnvelope,
    ) -> Result<PiTurnAck, String> {
        self.shutdown();

        let session_dir = workspace_root.join(".hub/pi-session");
        fs::create_dir_all(&session_dir)
            .map_err(|e| format!("failed to create pi-session dir: {e}"))?;

        let has_existing_session = fs::read_dir(&session_dir)
            .ok()
            .map(|entries| {
                entries.flatten().any(|entry| {
                    entry.path().extension().and_then(|ext| ext.to_str()) == Some("jsonl")
                })
            })
            .unwrap_or(false);

        let pi_agent_dir = match &self.pi_agent_dir_override {
            Some(d) => d.clone(),
            None => default_pi_agent_dir()?,
        };
        let (default_provider, default_model) = read_pi_settings_defaults(&pi_agent_dir);

        let tools_json = serde_json::to_string(&vec![
            flow_tool_definition(),
            loop_tool_definition(),
            kanban_tool_definition(),
        ])
        .unwrap_or_default();
        let prompt = Self::build_contextualized_prompt(envelope);

        let mut attachment_args = Vec::new();
        for att in &envelope.one_shot_attachments {
            if let Ok(abs) = canonicalize_in_workspace(workspace_root, &att.image_path) {
                attachment_args.push(format!("@{}", abs.display()));
            }
        }

        let mut cmd = Command::new(&self.bin_path);
        cmd.current_dir(workspace_root)
            .env("GAME_HUB_TOOLS_JSON", tools_json)
            .env("GAME_HUB_WORKSPACE_ROOT", workspace_root)
            .env("PI_CODING_AGENT_DIR", &pi_agent_dir)
            .args(["--mode", "json", "--no-themes", "--no-approve", "--session-dir"])
            .arg(&session_dir);

        if has_existing_session {
            cmd.arg("--continue");
        }
        if let Some(ref p) = default_provider {
            cmd.args(["--provider", p]);
        }
        if let Some(ref m) = default_model {
            cmd.args(["--model", m]);
        }
        cmd.arg("--");
        for att_arg in attachment_args {
            cmd.arg(att_arg);
        }
        cmd.arg(prompt);

        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // SAFETY: setsid() creates a new session/process group for clean group termination.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }

        if self.cancel_handle.is_cancelled() {
            return Err(PI_TURN_CANCELLED_ERR.to_string());
        }

        let mut child = spawn_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to spawn pi: {e}"))?;
        let pid = child.id() as libc::pid_t;
        self.cancel_handle.set_active_pgid(pid);

        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdout_handle = thread::spawn(move || -> Result<(String, Vec<PiToolCall>), String> {
            let mut parser = PiJsonlParser::new();
            if let Some(r) = stdout_pipe {
                let mut reader = BufReader::new(r);
                let mut raw_line = Vec::with_capacity(1024);
                while let Ok(n) = reader.read_until(b'\n', &mut raw_line) {
                    if n == 0 {
                        break;
                    }
                    match std::str::from_utf8(&raw_line) {
                        Ok(s) => parser.push_line(s)?,
                        Err(_) => {
                            let lossy = String::from_utf8_lossy(&raw_line);
                            parser.push_line(&lossy)?;
                        }
                    }
                    raw_line.clear();
                }
            }
            Ok(parser.finish())
        });
        let stderr_handle = thread::spawn(move || {
            let mut buf = String::new();
            if let Some(mut r) = stderr_pipe {
                let _ = r.read_to_string(&mut buf);
            }
            buf
        });

        self.child = Some(child);

        let timeout = Duration::from_secs(180);
        let deadline = Instant::now() + timeout;
        let mut poll_ms = 1u64;
        let status = loop {
            if self.cancel_handle.is_cancelled() {
                self.shutdown();
                self.cancel_handle.clear_active_pgid();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(PI_TURN_CANCELLED_ERR.to_string());
            }
            let Some(ref mut c) = self.child else {
                self.cancel_handle.clear_active_pgid();
                return Err("pi process was terminated".to_string());
            };
            match c.try_wait() {
                Ok(Some(st)) => {
                    self.child = None;
                    self.cancel_handle.clear_active_pgid();
                    break st;
                }
                Ok(None) => {
                    let now = Instant::now();
                    if now >= deadline {
                        unsafe {
                            libc::killpg(pid, libc::SIGTERM);
                        }
                        self.shutdown();
                        self.cancel_handle.clear_active_pgid();
                        return Err("pi timed out after 180s".to_string());
                    }
                    let sleep_dur = Duration::from_millis(poll_ms).min(deadline - now);
                    thread::sleep(sleep_dur);
                    poll_ms = match poll_ms {
                        1 => 2,
                        2 => 5,
                        _ => 10,
                    };
                }
                Err(e) => {
                    self.child = None;
                    self.cancel_handle.clear_active_pgid();
                    return Err(format!("failed waiting for pi: {e}"));
                }
            }
        };

        if self.cancel_handle.is_cancelled() {
            let _ = stdout_handle.join();
            let _ = stderr_handle.join();
            return Err(PI_TURN_CANCELLED_ERR.to_string());
        }

        let (reply_text, tool_calls) = stdout_handle
            .join()
            .map_err(|_| "pi stdout reader thread panicked".to_string())??;
        let stderr = stderr_handle.join().unwrap_or_default();

        if !status.success() && reply_text.trim().is_empty() {
            let detail = stderr.trim();
            return Err(if detail.is_empty() {
                format!("pi exited with status {status}")
            } else {
                detail.to_string()
            });
        }

        let turn_id = format!("turn-{}", TURN_COUNTER.fetch_add(1, Ordering::Relaxed));
        Ok(PiTurnAck {
            turn_id,
            mode: "pi-durable".to_string(),
            reply_text,
            tool_calls,
        })
    }

    fn shutdown(&mut self) {
        self.cancel_handle.clear_active_pgid();
        if let Some(mut child) = self.child.take() {
            let pid = child.id() as libc::pid_t;
            // SAFETY: terminate the sidecar's process group cleanly.
            unsafe {
                libc::killpg(pid, libc::SIGTERM);
            }
            let deadline = Instant::now() + Duration::from_millis(400);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                thread::sleep(Duration::from_millis(20));
            }
            unsafe {
                libc::killpg(pid, libc::SIGKILL);
            }
            let _ = child.wait();
        }
    }
}

impl Drop for ProcessPiAdapter {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Creates the appropriate `PiSidecarAdapter` depending on `$PATH`.
pub fn create_pi_adapter(bin_name: &str) -> Box<dyn PiSidecarAdapter> {
    create_pi_adapter_with_cancel(bin_name, PiCancellationHandle::default())
}

/// Creates a `PiSidecarAdapter` wired to a shared lock-free cancellation handle.
pub fn create_pi_adapter_with_cancel(
    bin_name: &str,
    cancel_handle: PiCancellationHandle,
) -> Box<dyn PiSidecarAdapter> {
    if let Some(path) = resolve_pi_binary(bin_name) {
        Box::new(ProcessPiAdapter::new(path).with_cancellation(cancel_handle))
    } else {
        Box::new(OfflinePiAdapter)
    }
}

/// Validates a workflow name against `^[a-zA-Z0-9_-]+$`.
pub fn validate_workflow_name(workflow: &str) -> Result<(), String> {
    if workflow.is_empty()
        || !workflow
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(format!(
            "invalid workflow '{workflow}': must match ^[a-zA-Z0-9_-]+$"
        ));
    }
    Ok(())
}

/// Validates a newly created project-local workflow name against `^[a-z0-9-]+$` (1..=64 chars).
pub fn validate_new_workflow_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(format!(
            "invalid workflow name '{name}': must be 1..=64 chars matching ^[a-z0-9-]+$"
        ));
    }
    Ok(())
}

const SUPPORTED_LOOP_STAGES: &[&str] = &[
    "planner",
    "designer",
    "worker",
    "reviewer",
    "tester",
    "critic",
];

const VERDICT_GATE_ROLES: &[&str] = &["reviewer", "critic"];

/// Validates that `stages` is non-empty, each stage is a supported tchelvis role,
/// and the last stage is a verdict gate (`reviewer` or `critic`).
pub fn validate_workflow_stages(stages: &[String]) -> Result<(), String> {
    if stages.is_empty() {
        return Err("workflow must have at least one stage".to_string());
    }
    for stage in stages {
        let valid_chars = !stage.is_empty()
            && stage.bytes().all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-'
            });
        if !valid_chars || !SUPPORTED_LOOP_STAGES.contains(&stage.as_str()) {
            return Err(format!(
                "invalid workflow stage '{stage}': expected one of {}",
                SUPPORTED_LOOP_STAGES.join(", ")
            ));
        }
    }
    if let Some(last) = stages.last() {
        if !VERDICT_GATE_ROLES.contains(&last.as_str()) {
            return Err(format!(
                "invalid workflow ending stage '{last}': last stage must be a verdict gate (reviewer or critic)"
            ));
        }
    }
    Ok(())
}

/// Validates a `--use` override against `^[a-zA-Z0-9_-]+=[a-zA-Z0-9_./:-]+$`.
pub fn validate_use_override(entry: &str) -> Result<(), String> {
    let Some((stage, target)) = entry.split_once('=') else {
        return Err(format!(
            "invalid --use override '{entry}': expected stage=cli:model"
        ));
    };
    let stage_ok = !stage.is_empty()
        && stage
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let target_ok = !target.is_empty()
        && target.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'/' | b':' | b'-')
        });
    if !stage_ok || !target_ok {
        return Err(format!(
            "invalid --use override '{entry}': must match ^[a-zA-Z0-9_-]+=[a-zA-Z0-9_./:-]+$"
        ));
    }
    Ok(())
}

/// Validates a loop `run_id` against `^[a-zA-Z0-9_-]+$`.
pub fn validate_loop_run_id(run_id: &str) -> Result<(), String> {
    if run_id.is_empty()
        || !run_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(format!(
            "invalid run_id '{run_id}': must match ^[a-zA-Z0-9_-]+$"
        ));
    }
    Ok(())
}

fn role_default_edits(role: &str) -> bool {
    matches!(role, "worker" | "tester")
}

fn role_default_verdict_gate(role: &str) -> bool {
    matches!(role, "reviewer" | "critic")
}

fn derive_stage_ids(roles: &[String]) -> Vec<String> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut ids = Vec::with_capacity(roles.len());
    for role in roles {
        let count = counts.entry(role.clone()).or_insert(0);
        *count += 1;
        if *count == 1 {
            ids.push(role.clone());
        } else {
            ids.push(format!("{role}-{count}"));
        }
    }
    ids
}

fn parse_workflow_toml(path: &Path, stem: &str, source: &str) -> LoopWorkflowInfo {
    let mut name = stem.to_string();
    let mut description = String::new();
    let mut stages = Vec::new();
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(val) = toml::from_str::<toml::Value>(&raw) {
            if let Some(n) = val.get("name").and_then(|v| v.as_str()) {
                if !n.trim().is_empty() {
                    name = n.trim().to_string();
                }
            }
            if let Some(d) = val.get("description").and_then(|v| v.as_str()) {
                description = d.trim().to_string();
            }
            if let Some(arr) = val.get("stages").and_then(|v| v.as_array()) {
                let mut role_counts: HashMap<String, usize> = HashMap::new();
                for item in arr {
                    let Some(tbl) = item.as_table() else {
                        continue;
                    };
                    let command_val = tbl
                        .get("command")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty());
                    let role = tbl
                        .get("role")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            if command_val.is_some() {
                                "command".to_string()
                            } else {
                                "worker".to_string()
                            }
                        });
                    let count = role_counts.entry(role.clone()).or_insert(0);
                    *count += 1;
                    let fallback_id = if *count == 1 {
                        role.clone()
                    } else {
                        format!("{role}-{count}")
                    };
                    let id = tbl
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(fallback_id);
                    let is_command = role == "command";
                    let edits = if is_command {
                        false
                    } else {
                        tbl.get("edits")
                            .and_then(|v| v.as_bool())
                            .unwrap_or_else(|| role_default_edits(&role))
                    };
                    let verdict_gate = if is_command {
                        false
                    } else {
                        tbl.get("verdict_gate")
                            .and_then(|v| v.as_bool())
                            .unwrap_or_else(|| role_default_verdict_gate(&role))
                    };
                    stages.push(LoopWorkflowStageInfo {
                        id,
                        role,
                        edits,
                        verdict_gate,
                        default_model: if is_command { command_val } else { None },
                        model_source: if is_command {
                            Some("command".to_string())
                        } else {
                            None
                        },
                    });
                }
            }
        }
    }
    LoopWorkflowInfo {
        name,
        source: source.to_string(),
        description,
        stages,
    }
}

fn scan_workflows_in_dir(dir: &Path, source: &str) -> Vec<LoopWorkflowInfo> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("toml") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_workflow_name(stem).is_err() {
            continue;
        }
        found.push(parse_workflow_toml(&path, stem, source));
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn scan_local_workflows(workspace_root: &Path) -> Vec<LoopWorkflowInfo> {
    scan_workflows_in_dir(&workspace_root.join(".loops/workflows"), "local")
}

fn scan_global_workflows() -> Vec<LoopWorkflowInfo> {
    let Ok(home) = std::env::var("HOME") else {
        return Vec::new();
    };
    if home.trim().is_empty() {
        return Vec::new();
    }
    scan_workflows_in_dir(
        &PathBuf::from(home).join(".config/tchelvis/loops/workflows"),
        "global",
    )
}

fn preset_stages(name: &str) -> Vec<LoopWorkflowStageInfo> {
    let make = |id: &str, role: &str, edits: bool, verdict_gate: bool| LoopWorkflowStageInfo {
        id: id.to_string(),
        role: role.to_string(),
        edits,
        verdict_gate,
        default_model: None,
        model_source: None,
    };
    let make_gate = || LoopWorkflowStageInfo {
        id: "gate".to_string(),
        role: "command".to_string(),
        edits: false,
        verdict_gate: false,
        default_model: Some("auto-detect".to_string()),
        model_source: Some("command".to_string()),
    };
    match name {
        "worker-reviewer" => vec![
            make("implement", "worker", true, false),
            make_gate(),
            make("review", "reviewer", false, true),
        ],
        "planner-worker-reviewer" => vec![
            make("plan", "planner", false, false),
            make("implement", "worker", true, false),
            make_gate(),
            make("review", "reviewer", false, true),
        ],
        "worker" => vec![
            make("implement", "worker", true, false),
            make_gate(),
        ],
        // Legacy preset definitions kept for older custom .loops/workflows/ compatibility
        "fast-worker-reviewer" => vec![
            make("implement", "worker", true, false),
            make("review", "reviewer", false, true),
        ],
        "designer-worker-reviewer" => vec![
            make("design", "designer", false, false),
            make("implement", "worker", true, false),
            make("review", "reviewer", false, true),
        ],
        "worker-reviewer-critic" => vec![
            make("implement", "worker", true, false),
            make("review", "reviewer", false, false),
            make("audit", "critic", false, true),
        ],
        "planner-worker-tester-critic" => vec![
            make("plan", "planner", false, false),
            make("implement", "worker", true, false),
            make("test", "tester", true, false),
            make("audit", "critic", false, true),
        ],
        _ => Vec::new(),
    }
}

fn merge_workflows_with_priority(
    base: Vec<LoopWorkflowInfo>,
    global: Vec<LoopWorkflowInfo>,
    local: Vec<LoopWorkflowInfo>,
) -> Vec<LoopWorkflowInfo> {
    let mut merged: Vec<LoopWorkflowInfo> = base
        .into_iter()
        .map(|mut wf| {
            if wf.stages.is_empty() {
                wf.stages = preset_stages(&wf.name);
            }
            wf
        })
        .collect();

    let apply_overlay = |list: &mut Vec<LoopWorkflowInfo>, overlay: Vec<LoopWorkflowInfo>, override_existing: bool| {
        for item in overlay {
            if let Some(pos) = list.iter().position(|w| w.name == item.name) {
                if override_existing || list[pos].stages.is_empty() {
                    list[pos] = item;
                }
            } else {
                list.push(item);
            }
        }
    };

    apply_overlay(&mut merged, global, true);
    apply_overlay(&mut merged, local, true);
    merged
}

fn default_preset_workflows() -> Vec<LoopWorkflowInfo> {
    vec![
        LoopWorkflowInfo {
            name: "worker-reviewer".to_string(),
            source: "preset".to_string(),
            description: "Implementa, valida com gate determinístico e revisa".to_string(),
            stages: preset_stages("worker-reviewer"),
        },
        LoopWorkflowInfo {
            name: "planner-worker-reviewer".to_string(),
            source: "preset".to_string(),
            description: "Planeja, implementa, valida com gate e revisa antes de aprovar".to_string(),
            stages: preset_stages("planner-worker-reviewer"),
        },
        LoopWorkflowInfo {
            name: "worker".to_string(),
            source: "preset".to_string(),
            description: "Implementa e encerra automaticamente quando o gate determinístico passa".to_string(),
            stages: preset_stages("worker"),
        },
    ]
}

fn parse_workflow_list_output(stdout: &str) -> Vec<LoopWorkflowInfo> {
    let mut workflows = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (name_part, rest_part) = if let Some((n, r)) = trimmed.split_once('\t') {
            (n.trim(), r.trim())
        } else if let Some((n, r)) = trimmed.split_once(char::is_whitespace) {
            (n.trim(), r.trim())
        } else {
            (trimmed, "")
        };
        if validate_workflow_name(name_part).is_err() {
            continue;
        }
        let mut source = "preset".to_string();
        let mut description = rest_part.to_string();
        if let Some(open_idx) = rest_part.find('[') {
            if let Some(close_rel) = rest_part[open_idx + 1..].find(']') {
                let close_idx = open_idx + 1 + close_rel;
                let src = rest_part[open_idx + 1..close_idx].trim();
                if !src.is_empty() {
                    source = match src {
                        "projeto" => "local".to_string(),
                        other => other.to_string(),
                    };
                }
                let after = rest_part[close_idx + 1..].trim();
                description = after
                    .trim_start_matches(['—', '-', '–', ':'])
                    .trim()
                    .to_string();
            }
        }
        workflows.push(LoopWorkflowInfo {
            name: name_part.to_string(),
            source,
            description,
            stages: preset_stages(name_part),
        });
    }
    workflows
}

fn parse_loop_models_output(output: &str, workflow: &mut LoopWorkflowInfo) -> (bool, bool, Vec<String>) {
    let mut warnings = Vec::new();
    let mut pending_confirmation = false;

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("confirmação pendente") || lower.contains("confirmacao pendente") {
            pending_confirmation = true;
            continue;
        }
        if lower.starts_with("modelos efetivos") {
            continue;
        }

        // Missing-default error line:
        // "Erro: etapa 'plan': provider ausente e sem padrão em [defaults.planner] para o role 'planner'"
        let cleaned_err = trimmed.strip_prefix("Erro:").map(str::trim).unwrap_or(trimmed);
        if cleaned_err.starts_with("etapa '") {
            warnings.push(cleaned_err.to_string());
            continue;
        }
        if trimmed.starts_with("Erro:") {
            warnings.push(cleaned_err.to_string());
            continue;
        }

        // Resolved stage line:
        // "<stage_id> (<role>): <cli:model> — origem: <source>"
        if let Some((left, right)) = trimmed.split_once("):") {
            if let Some((stage_id_part, role_part)) = left.split_once('(') {
                let stage_id = stage_id_part.trim();
                let role = role_part.trim();
                let right_trimmed = right.trim();
                let (model_part, source_part) = if let Some((m, s)) = right_trimmed.split_once("— origem:") {
                    (m.trim(), Some(s.trim().to_string()))
                } else if let Some((m, s)) = right_trimmed.split_once("- origem:") {
                    (m.trim(), Some(s.trim().to_string()))
                } else {
                    (right_trimmed, None)
                };
                if !stage_id.is_empty() && !model_part.is_empty() {
                    let is_command = role == "command";
                    if let Some(existing) = workflow.stages.iter_mut().find(|s| s.id == stage_id) {
                        if is_command {
                            existing.role = "command".to_string();
                            existing.edits = false;
                            existing.verdict_gate = false;
                        }
                        existing.default_model = Some(model_part.to_string());
                        existing.model_source = source_part;
                    } else {
                        workflow.stages.push(LoopWorkflowStageInfo {
                            id: stage_id.to_string(),
                            role: role.to_string(),
                            edits: if is_command { false } else { role_default_edits(role) },
                            verdict_gate: if is_command {
                                false
                            } else {
                                role_default_verdict_gate(role)
                            },
                            default_model: Some(model_part.to_string()),
                            model_source: source_part,
                        });
                    }
                }
            }
        }
    }

    let models_configured = !workflow.stages.is_empty()
        && workflow
            .stages
            .iter()
            .all(|s| s.role == "command" || s.default_model.is_some())
        && warnings.is_empty();
    (models_configured, pending_confirmation, warnings)
}

fn detect_auto_approve_status(output: &str) -> Option<bool> {
    let lower = output.to_ascii_lowercase();
    if !lower.contains("auto_approve_in_sandbox") {
        return None;
    }
    for line in lower.lines() {
        if !line.contains("auto_approve_in_sandbox") {
            continue;
        }
        if line.contains("false")
            || line.contains("desabilitad")
            || line.contains("disabled")
            || line.contains("não habilitad")
            || line.contains("nao habilitad")
            || line.contains("missing")
        {
            return Some(false);
        }
        if line.contains("true") || line.contains("habilitad") || line.contains("enabled") {
            return Some(true);
        }
    }
    None
}

fn snapshot_run_dirs(runs_dir: &Path) -> HashSet<String> {
    let mut set = HashSet::new();
    if let Ok(entries) = fs::read_dir(runs_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                set.insert(entry.file_name().to_string_lossy().to_string());
            }
        }
    }
    set
}

fn extract_run_id_from_log(log_text: &str) -> Option<String> {
    for line in log_text.lines() {
        let trimmed = line.trim();
        for prefix in ["RUN_ID:", "RUN_ID=", "run_id:", "run_id="] {
            if let Some(idx) = trimmed.find(prefix) {
                let after = trimmed[idx + prefix.len()..].trim();
                let token = after.split_whitespace().next().unwrap_or("");
                if validate_loop_run_id(token).is_ok() {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
}

fn try_detect_started_run(
    runs_dir: &Path,
    existing_runs: &HashSet<String>,
    launch_log_path: &Path,
) -> Option<LoopRunState> {
    if let Ok(log_text) = fs::read_to_string(launch_log_path) {
        if let Some(run_id) = extract_run_id_from_log(&log_text) {
            let run_dir = runs_dir.join(&run_id);
            let state_path = run_dir.join("state.json");
            if state_path.exists() {
                if let Ok(raw) = fs::read_to_string(&state_path) {
                    if let Ok(state) = parse_loop_run_state(&run_id, &run_dir, &raw) {
                        return Some(state);
                    }
                }
            }
        }
    }
    if let Ok(entries) = fs::read_dir(runs_dir) {
        let mut candidates: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        candidates.sort();
        for run_dir in candidates.into_iter().rev() {
            let Some(name) = run_dir.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if existing_runs.contains(name) {
                continue;
            }
            let state_path = run_dir.join("state.json");
            if state_path.exists() {
                if let Ok(raw) = fs::read_to_string(&state_path) {
                    if let Ok(state) = parse_loop_run_state(name, &run_dir, &raw) {
                        return Some(state);
                    }
                }
            }
        }
    }
    None
}

const TCHELVIS_LOOP_STATE_FILE: &str = "tchelvis-loop-state.json";

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default)]
struct TchelvisLoopSyncRecord {
    synced_version: Option<String>,
    synced_commit: Option<String>,
    channel: Option<String>,
    synced_at: Option<String>,
    workflows: Vec<LoopWorkflowInfo>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct TchelvisUpdateCheckJson {
    current_version: Option<String>,
    current_commit: Option<String>,
    channel: Option<String>,
    latest_version: Option<String>,
    latest_commit: Option<String>,
    update_available: bool,
}

/// Parses `tchelvis --version` output into `(version, channel, commit)`.
/// Examples:
/// - `tchelvis 0.2.0 (nightly 0a21cc7)` -> `(Some("0.2.0"), Some("nightly"), Some("0a21cc7"))`
/// - `tchelvis 0.2.0` -> `(Some("0.2.0"), None, None)`
pub fn parse_tchelvis_version_output(raw: &str) -> (Option<String>, Option<String>, Option<String>) {
    let Some(line) = raw.lines().map(str::trim).find(|l| !l.is_empty()) else {
        return (None, None, None);
    };
    let Some(rest) = line.strip_prefix("tchelvis") else {
        return (None, None, None);
    };
    if !rest.starts_with(char::is_whitespace) {
        return (None, None, None);
    }
    let rest = rest.trim();
    if rest.is_empty() {
        return (None, None, None);
    }
    let (version_str, tail) = match rest.split_once(char::is_whitespace) {
        Some((v, t)) => (v.trim(), t.trim()),
        None => (rest, ""),
    };
    if version_str.is_empty() {
        return (None, None, None);
    }
    let version = Some(version_str.to_string());
    if tail.is_empty() {
        return (version, None, None);
    }
    if let (Some(open), Some(close)) = (tail.find('('), tail.rfind(')')) {
        if close > open + 1 {
            let inner = tail[open + 1..close].trim();
            let mut parts = inner.split_whitespace();
            let first = parts.next().map(|s| s.to_string());
            let second = parts.next().map(|s| s.to_string());
            return match (first, second) {
                (Some(ch), Some(cm)) => (version, Some(ch), Some(cm)),
                (Some(only), None) => (version, Some(only), None),
                _ => (version, None, None),
            };
        }
    }
    (version, None, None)
}

fn parse_tchelvis_update_check_json(raw: &str) -> Option<TchelvisUpdateCheckJson> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<TchelvisUpdateCheckJson>(trimmed).ok()
}

fn read_tchelvis_loop_state(hub_config_dir: &Path) -> TchelvisLoopSyncRecord {
    let path = hub_config_dir.join(TCHELVIS_LOOP_STATE_FILE);
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<TchelvisLoopSyncRecord>(&s).ok())
        .unwrap_or_default()
}

fn cached_or_default_workflows(hub_config_dir: &Path) -> Vec<LoopWorkflowInfo> {
    let record = read_tchelvis_loop_state(hub_config_dir);
    if record.workflows.is_empty() {
        default_preset_workflows()
    } else {
        record.workflows
    }
}

fn current_rfc3339_timestamp() -> Option<String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| format_epoch_ms_rfc3339(d.as_millis() as u64))
}

fn run_tchelvis_version(bin: &Path) -> (Option<String>, Option<String>, Option<String>) {
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    match run_command_capture_with_timeout(&mut cmd, Duration::from_secs(5)) {
        Ok((status, stdout, stderr)) if status.success() => {
            let parsed = parse_tchelvis_version_output(&stdout);
            if parsed.0.is_some() {
                parsed
            } else {
                parse_tchelvis_version_output(&stderr)
            }
        }
        _ => (None, None, None),
    }
}

/// Checks installed `tchelvis` version, checks for updates, auto-updates when safe
/// (no running loops), and syncs internal loop workflows into `<hub_config_dir>/tchelvis-loop-state.json`.
pub fn sync_tchelvis_loop_in(
    bin_path: Option<&Path>,
    workspace_root: Option<&Path>,
    hub_config_dir: &Path,
    auto_update: bool,
    has_running_loops: bool,
) -> Result<TchelvisLoopSyncStatus, String> {
    let state_path = hub_config_dir.join(TCHELVIS_LOOP_STATE_FILE);
    let mut record = read_tchelvis_loop_state(hub_config_dir);

    let Some(bin) = bin_path else {
        return Ok(TchelvisLoopSyncStatus {
            tchelvis_available: false,
            tchelvis_bin: None,
            installed_version: None,
            installed_commit: None,
            channel: record.channel.clone(),
            internal_synced_version: record.synced_version.clone(),
            internal_synced_commit: record.synced_commit.clone(),
            latest_version: None,
            latest_commit: None,
            update_available: false,
            auto_updated: false,
            internal_loop_synced: false,
            workflows_count: record.workflows.len(),
            synced_at: record.synced_at.clone(),
            message: "tchelvis binary not found on PATH; using cached or preset workflows."
                .to_string(),
        });
    };

    let tchelvis_bin = Some(bin.to_string_lossy().to_string());
    let (mut installed_version, mut channel, mut installed_commit) = run_tchelvis_version(bin);

    let mut update_cmd = Command::new(bin);
    update_cmd.args(["update", "--check", "--json"]);
    let mut latest_version = None;
    let mut latest_commit = None;
    let mut update_available = false;
    if let Ok((status, stdout, _stderr)) =
        run_command_capture_with_timeout(&mut update_cmd, Duration::from_secs(10))
    {
        if status.success() {
            if let Some(info) = parse_tchelvis_update_check_json(&stdout) {
                if installed_version.is_none() {
                    installed_version = info.current_version.filter(|s| !s.trim().is_empty());
                }
                if installed_commit.is_none() {
                    installed_commit = info.current_commit.filter(|s| !s.trim().is_empty());
                }
                if channel.is_none() {
                    channel = info.channel.filter(|s| !s.trim().is_empty());
                }
                latest_version = info.latest_version.filter(|s| !s.trim().is_empty());
                latest_commit = info.latest_commit.filter(|s| !s.trim().is_empty());
                update_available = info.update_available;
            }
        }
    }

    let mut auto_updated = false;
    let mut deferred_update = false;
    if auto_update && update_available {
        if has_running_loops {
            deferred_update = true;
        } else {
            let mut apply_cmd = Command::new(bin);
            apply_cmd.args(["update", "--no-setup"]);
            if let Ok((status, _stdout, _stderr)) =
                run_command_capture_with_timeout(&mut apply_cmd, Duration::from_secs(60))
            {
                if status.success() {
                    auto_updated = true;
                    update_available = false;
                    let (new_ver, new_ch, new_commit) = run_tchelvis_version(bin);
                    if new_ver.is_some() {
                        installed_version = new_ver;
                    }
                    if new_ch.is_some() {
                        channel = new_ch;
                    }
                    if new_commit.is_some() {
                        installed_commit = new_commit;
                    }
                }
            }
        }
    }

    let version_changed =
        installed_version != record.synced_version || installed_commit != record.synced_commit;
    let needs_sync = version_changed || auto_updated || record.workflows.is_empty();
    let mut internal_loop_synced = false;

    if needs_sync {
        let mut list_cmd = Command::new(bin);
        if let Some(ws) = workspace_root {
            list_cmd.current_dir(ws);
        }
        list_cmd.args(["loop", "list"]);
        if let Ok((status, stdout, _stderr)) =
            run_command_capture_with_timeout(&mut list_cmd, Duration::from_secs(5))
        {
            if status.success() {
                let parsed = parse_workflow_list_output(&stdout);
                record.synced_version = installed_version.clone();
                record.synced_commit = installed_commit.clone();
                if channel.is_some() {
                    record.channel = channel.clone();
                }
                record.synced_at = current_rfc3339_timestamp();
                record.workflows = parsed;
                let value = serde_json::to_value(&record)
                    .map_err(|e| format!("failed to serialize tchelvis loop state: {e}"))?;
                write_json_atomic(&state_path, &value, 0o600)?;
                internal_loop_synced = true;
            }
        }
    }

    let message = if auto_updated && internal_loop_synced {
        "Updated tchelvis and synced internal loop workflows.".to_string()
    } else if auto_updated {
        "Updated tchelvis binary.".to_string()
    } else if deferred_update && internal_loop_synced {
        "Synced internal loop workflows; tchelvis update deferred while loops are running."
            .to_string()
    } else if deferred_update {
        "tchelvis update available; binary update deferred while loops are running.".to_string()
    } else if update_available && internal_loop_synced {
        "Synced internal loop workflows; tchelvis update available.".to_string()
    } else if update_available {
        "tchelvis update available.".to_string()
    } else if internal_loop_synced {
        "Synced internal loop workflows with tchelvis.".to_string()
    } else {
        "tchelvis and internal loop workflows are up to date.".to_string()
    };

    Ok(TchelvisLoopSyncStatus {
        tchelvis_available: true,
        tchelvis_bin,
        installed_version,
        installed_commit,
        channel: channel.or_else(|| record.channel.clone()),
        internal_synced_version: record.synced_version.clone(),
        internal_synced_commit: record.synced_commit.clone(),
        latest_version,
        latest_commit,
        update_available,
        auto_updated,
        internal_loop_synced,
        workflows_count: record.workflows.len(),
        synced_at: record.synced_at.clone(),
        message,
    })
}

/// Adapter boundary for `tchelvis loop`.
pub trait TchelvisAdapter: Send + Sync {
    fn list_workflows(&self, workspace_root: &Path) -> Result<Vec<LoopWorkflowInfo>, String>;
    fn inspect_workflow(
        &self,
        workspace_root: &Path,
        workflow: &str,
    ) -> Result<LoopWorkflowDetails, String>;
    fn confirm_workflow_models(&self, workspace_root: &Path, workflow: &str)
        -> Result<String, String>;
    fn sync_tchelvis_loops(
        &self,
        workspace_root: Option<&Path>,
        auto_update: bool,
        has_running_loops: bool,
    ) -> Result<TchelvisLoopSyncStatus, String>;
    fn create_workflow(
        &self,
        workspace_root: &Path,
        name: &str,
        stages: &[String],
        description: Option<&str>,
    ) -> Result<LoopWorkflowInfo, String>;
    fn check_loop(
        &self,
        workspace_root: &Path,
        workflow: &str,
        use_overrides: &[String],
        live: bool,
    ) -> Result<LoopCheckResult, String>;
    fn dispatch_loop(
        &self,
        workspace_root: &Path,
        workflow: &str,
        title: &str,
        spec_markdown: &str,
        options: &DispatchLoopOptions,
    ) -> Result<LoopRunState, String>;
    fn read_loop_spec(&self, workspace_root: &Path, run_id: &str) -> Result<String, String>;
    fn inspect_loop(&self, workspace_root: &Path, run_id: &str) -> Result<LoopInspectResult, String>;
    fn read_loop_artifact(
        &self,
        workspace_root: &Path,
        run_id: &str,
        artifact_name: &str,
    ) -> Result<String, String>;
    fn read_loop_logs(
        &self,
        workspace_root: &Path,
        run_id: &str,
        stage: Option<&str>,
    ) -> Result<String, String>;
    fn read_loop_diff(&self, workspace_root: &Path, run_id: &str) -> Result<String, String>;
    fn read_loop_report_markdown(
        &self,
        workspace_root: &Path,
        run_id: &str,
    ) -> Result<String, String>;
    fn resume_loop(
        &self,
        workspace_root: &Path,
        run_id: &str,
        extra_instruction: Option<&str>,
        options: &DispatchLoopOptions,
        resume_options: Option<&ResumeLoopOptions>,
    ) -> Result<LoopRunState, String>;
    fn stop_loop(&self, workspace_root: &Path, run_id: &str) -> Result<(), String>;
}

/// Default `TchelvisAdapter` that writes `.loops/inputs/<timestamp>-<slug>.md`
/// and invokes `tchelvis loop` CLI commands if available, or records an offline stub run.
pub struct DefaultTchelvisAdapter {
    pub bin_name: String,
}

impl DefaultTchelvisAdapter {
    pub fn new(bin_name: impl Into<String>) -> Self {
        Self {
            bin_name: bin_name.into(),
        }
    }
}

impl TchelvisAdapter for DefaultTchelvisAdapter {
    fn list_workflows(&self, workspace_root: &Path) -> Result<Vec<LoopWorkflowInfo>, String> {
        let local = scan_local_workflows(workspace_root);
        let global = scan_global_workflows();
        let fallback_workflows = || match config_dir() {
            Ok(dir) => cached_or_default_workflows(&dir),
            Err(_) => default_preset_workflows(),
        };
        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Ok(merge_workflows_with_priority(
                fallback_workflows(),
                global,
                local,
            ));
        };
        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root).args(["loop", "list"]);
        let out = output_command_retry_etxtbsy(&mut cmd);
        match out {
            Ok(output) if output.status.success() => {
                let parsed = parse_workflow_list_output(&String::from_utf8_lossy(&output.stdout));
                if parsed.is_empty() {
                    Ok(merge_workflows_with_priority(
                        fallback_workflows(),
                        global,
                        local,
                    ))
                } else {
                    Ok(merge_workflows_with_priority(parsed, global, local))
                }
            }
            _ => Ok(merge_workflows_with_priority(
                fallback_workflows(),
                global,
                local,
            )),
        }
    }

    fn inspect_workflow(
        &self,
        workspace_root: &Path,
        workflow: &str,
    ) -> Result<LoopWorkflowDetails, String> {
        validate_workflow_name(workflow)?;
        let workflows = self.list_workflows(workspace_root)?;
        let mut wf = workflows
            .into_iter()
            .find(|w| w.name == workflow)
            .unwrap_or_else(|| LoopWorkflowInfo {
                name: workflow.to_string(),
                source: "preset".to_string(),
                description: String::new(),
                stages: preset_stages(workflow),
            });

        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Ok(LoopWorkflowDetails {
                workflow: wf,
                models_configured: false,
                pending_confirmation: false,
                warnings: vec!["tchelvis binary not found in $PATH".to_string()],
                raw_models_output: String::new(),
            });
        };

        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root)
            .args(["loop", "models", workflow]);
        let out = output_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to run tchelvis loop models: {e}"))?;

        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        let combined = match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
            (false, false) => format!("{}\n{}", stdout.trim(), stderr.trim()),
            (false, true) => stdout.trim().to_string(),
            (true, false) => stderr.trim().to_string(),
            (true, true) => String::new(),
        };
        let (models_configured, pending_confirmation, warnings) =
            parse_loop_models_output(&combined, &mut wf);

        Ok(LoopWorkflowDetails {
            workflow: wf,
            models_configured,
            pending_confirmation,
            warnings,
            raw_models_output: combined,
        })
    }

    fn confirm_workflow_models(
        &self,
        workspace_root: &Path,
        workflow: &str,
    ) -> Result<String, String> {
        validate_workflow_name(workflow)?;
        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Err("tchelvis binary not found in $PATH".to_string());
        };
        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root)
            .args(["loop", "models", "confirm", workflow])
            .stdin(Stdio::null());
        let out = output_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to run tchelvis loop models confirm: {e}"))?;
        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        let combined = match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
            (false, false) => format!("{}\n{}", stdout.trim(), stderr.trim()),
            (false, true) => stdout.trim().to_string(),
            (true, false) => stderr.trim().to_string(),
            (true, true) => String::new(),
        };
        if !out.status.success() {
            return Err(if combined.is_empty() {
                format!("tchelvis loop models confirm failed with {}", out.status)
            } else {
                combined
            });
        }
        Ok(if combined.is_empty() {
            format!("Confirmed models for '{workflow}'.")
        } else {
            combined
        })
    }

    fn sync_tchelvis_loops(
        &self,
        workspace_root: Option<&Path>,
        auto_update: bool,
        has_running_loops: bool,
    ) -> Result<TchelvisLoopSyncStatus, String> {
        let cfg_dir = config_dir()?;
        let bin_path = find_binary_in_path(&self.bin_name);
        sync_tchelvis_loop_in(
            bin_path.as_deref(),
            workspace_root,
            &cfg_dir,
            auto_update,
            has_running_loops,
        )
    }

    fn create_workflow(
        &self,
        workspace_root: &Path,
        name: &str,
        stages: &[String],
        description: Option<&str>,
    ) -> Result<LoopWorkflowInfo, String> {
        validate_new_workflow_name(name)?;
        validate_workflow_stages(stages)?;

        let rel_path = format!(".loops/workflows/{name}.toml");
        let abs_path = canonicalize_in_workspace(workspace_root, &rel_path)?;
        if abs_path.exists() {
            return Err(format!(
                "workflow '{name}' already exists at {rel_path}"
            ));
        }

        let trimmed_desc = description
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if let Some(bin_path) = find_binary_in_path(&self.bin_name) {
            let stages_arg = stages.join(",");
            let mut cmd = Command::new(bin_path);
            cmd.current_dir(workspace_root)
                .args(["loop", "new", "--stages", &stages_arg, name]);
            let out = output_command_retry_etxtbsy(&mut cmd)
                .map_err(|e| format!("failed to run tchelvis loop new: {e}"))?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                let detail = if stderr.trim().is_empty() {
                    stdout.trim()
                } else {
                    stderr.trim()
                };
                return Err(format!("tchelvis loop new failed: {detail}"));
            }
            if let Some(ref desc) = trimmed_desc {
                if abs_path.exists() {
                    if let Ok(raw) = fs::read_to_string(&abs_path) {
                        if let Ok(mut doc) = toml::from_str::<toml::map::Map<String, toml::Value>>(&raw) {
                            doc.insert(
                                "description".to_string(),
                                toml::Value::String(desc.clone()),
                            );
                            if let Ok(updated) = toml::to_string_pretty(&doc) {
                                let _ = fs::write(&abs_path, updated);
                            }
                        }
                    }
                }
            }
        } else {
            if let Some(parent) = abs_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create .loops/workflows: {e}"))?;
            }
            let desc_value = trimmed_desc
                .clone()
                .unwrap_or_else(|| format!("Custom workflow ({})", stages.join(" -> ")));
            let mut root_table = toml::map::Map::new();
            root_table.insert("name".to_string(), toml::Value::String(name.to_string()));
            root_table.insert("description".to_string(), toml::Value::String(desc_value));
            let stage_ids = derive_stage_ids(stages);
            let stage_tables: Vec<toml::Value> = stages
                .iter()
                .zip(stage_ids.iter())
                .map(|(role, id)| {
                    let mut tbl = toml::map::Map::new();
                    tbl.insert("id".to_string(), toml::Value::String(id.clone()));
                    tbl.insert("role".to_string(), toml::Value::String(role.clone()));
                    if role_default_edits(role) {
                        tbl.insert("edits".to_string(), toml::Value::Boolean(true));
                    }
                    if role_default_verdict_gate(role) {
                        tbl.insert("verdict_gate".to_string(), toml::Value::Boolean(true));
                    }
                    toml::Value::Table(tbl)
                })
                .collect();
            root_table.insert("stages".to_string(), toml::Value::Array(stage_tables));
            let serialized = toml::to_string_pretty(&root_table)
                .map_err(|e| format!("failed to serialize workflow TOML: {e}"))?;
            fs::write(&abs_path, serialized)
                .map_err(|e| format!("failed to write {rel_path}: {e}"))?;
        }

        if abs_path.exists() {
            let mut parsed = parse_workflow_toml(&abs_path, name, "local");
            if let Some(desc) = trimmed_desc {
                parsed.description = desc;
            }
            return Ok(parsed);
        }

        let stage_ids = derive_stage_ids(stages);
        let stage_infos = stages
            .iter()
            .zip(stage_ids.iter())
            .map(|(role, id)| LoopWorkflowStageInfo {
                id: id.clone(),
                role: role.clone(),
                edits: role_default_edits(role),
                verdict_gate: role_default_verdict_gate(role),
                default_model: None,
                model_source: None,
            })
            .collect();
        let final_desc = trimmed_desc.unwrap_or_else(|| stages.join(" -> "));
        Ok(LoopWorkflowInfo {
            name: name.to_string(),
            source: "local".to_string(),
            description: final_desc,
            stages: stage_infos,
        })
    }

    fn check_loop(
        &self,
        workspace_root: &Path,
        workflow: &str,
        use_overrides: &[String],
        live: bool,
    ) -> Result<LoopCheckResult, String> {
        validate_workflow_name(workflow)?;
        for entry in use_overrides {
            validate_use_override(entry)?;
        }

        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Ok(LoopCheckResult {
                ok: false,
                tchelvis_available: false,
                auto_approve_enabled: None,
                workflow: workflow.to_string(),
                output: "tchelvis binary not found in $PATH".to_string(),
            });
        };

        let mut args: Vec<String> = vec![
            "loop".to_string(),
            "check".to_string(),
            workflow.to_string(),
        ];
        if live {
            args.push("--live".to_string());
        }
        for entry in use_overrides {
            args.push("--use".to_string());
            args.push(entry.clone());
        }

        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root).args(&args);
        let out = output_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to run tchelvis loop check: {e}"))?;

        let stdout = String::from_utf8_lossy(&out.stdout);
        let stderr = String::from_utf8_lossy(&out.stderr);
        let combined = match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
            (false, false) => format!("{}\n{}", stdout.trim(), stderr.trim()),
            (false, true) => stdout.trim().to_string(),
            (true, false) => stderr.trim().to_string(),
            (true, true) => String::new(),
        };
        let auto_approve_enabled = detect_auto_approve_status(&combined);
        Ok(LoopCheckResult {
            ok: out.status.success(),
            tchelvis_available: true,
            auto_approve_enabled,
            workflow: workflow.to_string(),
            output: combined,
        })
    }

    fn dispatch_loop(
        &self,
        workspace_root: &Path,
        workflow: &str,
        title: &str,
        spec_markdown: &str,
        options: &DispatchLoopOptions,
    ) -> Result<LoopRunState, String> {
        validate_workflow_name(workflow)?;
        if let Some(mc) = options.max_cycles {
            if !(1..=20).contains(&mc) {
                return Err(format!("invalid max_cycles {mc}: must be between 1 and 20"));
            }
        }
        for entry in &options.use_overrides {
            validate_use_override(entry)?;
        }

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let slug = slugify(title);
        let run_stem = format!("{ts}-{slug}");

        let input_rel = format!(".loops/inputs/{run_stem}.md");
        let input_abs = canonicalize_in_workspace(workspace_root, &input_rel)?;
        if let Some(parent) = input_abs.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create .loops/inputs: {e}"))?;
        }

        let trimmed_title = title.trim();
        let trimmed_spec = spec_markdown.trim_start();
        let final_spec = if !trimmed_title.is_empty()
            && !trimmed_spec.starts_with(&format!("# {trimmed_title}"))
        {
            format!("# {trimmed_title}\n\n{spec_markdown}")
        } else {
            spec_markdown.to_string()
        };
        fs::write(&input_abs, final_spec.as_bytes())
            .map_err(|e| format!("failed to write loop spec: {e}"))?;

        let normalized_from_ref = options
            .from_ref
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(ref_val) = normalized_from_ref {
            if ref_val.starts_with('-') || ref_val.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(format!("invalid from_ref '{ref_val}'"));
            }
            crate::git_ops::ensure_ref_or_create_branch(workspace_root, ref_val)?;
        }

        if let Some(bin_path) = find_binary_in_path(&self.bin_name) {
            let runs_dir = workspace_root.join(".loops/runs");
            let existing_runs = snapshot_run_dirs(&runs_dir);

            let launch_log_rel = format!(".loops/inputs/{run_stem}.launch.log");
            let launch_log_abs = canonicalize_in_workspace(workspace_root, &launch_log_rel)?;
            let log_stdout = fs::File::create(&launch_log_abs)
                .map_err(|e| format!("failed to create launch log: {e}"))?;
            let log_stderr = log_stdout
                .try_clone()
                .map_err(|e| format!("failed to clone launch log handle: {e}"))?;

            let mut args: Vec<String> = vec![
                "loop".to_string(),
                "run".to_string(),
                workflow.to_string(),
                "--input-file".to_string(),
                input_abs.to_string_lossy().to_string(),
            ];
            if let Some(ref_val) = normalized_from_ref {
                args.push("--from-ref".to_string());
                args.push(ref_val.to_string());
            } else if options.from_head {
                args.push("--from-head".to_string());
            }
            if let Some(mc) = options.max_cycles {
                args.push("--max-cycles".to_string());
                args.push(mc.to_string());
            }
            for entry in &options.use_overrides {
                args.push("--use".to_string());
                args.push(entry.clone());
            }
            if options.commit_on_pass {
                args.push("--commit-on-pass".to_string());
            }

            let mut cmd = Command::new(bin_path);
            cmd.current_dir(workspace_root)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::from(log_stdout))
                .stderr(Stdio::from(log_stderr));
            // Detached background session so the loop survives Hub close.
            unsafe {
                cmd.pre_exec(|| {
                    libc::setsid();
                    Ok(())
                });
            }
            let mut child = spawn_command_retry_etxtbsy(&mut cmd)
                .map_err(|e| format!("failed to launch tchelvis loop: {e}"))?;

            for _ in 0..50 {
                if let Some(state) =
                    try_detect_started_run(&runs_dir, &existing_runs, &launch_log_abs)
                {
                    return Ok(state);
                }
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if let Some(state) =
                            try_detect_started_run(&runs_dir, &existing_runs, &launch_log_abs)
                        {
                            if status.success() {
                                return Ok(state);
                            }
                        }
                        let log_output = fs::read_to_string(&launch_log_abs).unwrap_or_default();
                        let detail = log_output.trim();
                        if !status.success() {
                            return Err(if detail.is_empty() {
                                format!("tchelvis loop run exited early with status {status}")
                            } else {
                                detail.to_string()
                            });
                        }
                        return Err(if detail.is_empty() {
                            "tchelvis loop run exited without creating state.json".to_string()
                        } else {
                            format!(
                                "tchelvis loop run exited without creating state.json: {detail}"
                            )
                        });
                    }
                    Ok(None) => {}
                    Err(e) => {
                        return Err(format!("failed to poll tchelvis process: {e}"));
                    }
                }
                thread::sleep(Duration::from_millis(50));
            }

            let now_iso = format_epoch_ms_rfc3339(ts * 1000);
            let display_title = if trimmed_title.is_empty() {
                workflow.to_string()
            } else {
                trimmed_title.to_string()
            };
            Ok(LoopRunState {
                run_id: run_stem,
                workflow: workflow.to_string(),
                title: display_title,
                status: "running".to_string(),
                raw_status: Some("RUNNING".to_string()),
                branch: None,
                worktree_path: None,
                current_stage: Some("starting".to_string()),
                current_cycle: Some(1),
                max_cycles: options.max_cycles,
                created_at: now_iso.clone(),
                updated_at: now_iso,
                stages: Vec::new(),
                files: Vec::new(),
                summary: Some("Iniciando execução do tchelvis loop...".to_string()),
                error: None,
                engine_pid: Some(child.id()),
                resumed_from: None,
            })
        } else {
            // Offline fallback: record initial state.json so LoopsPanel can display the dispatched run.
            let run_dir = workspace_root.join(".loops/runs").join(&run_stem);
            fs::create_dir_all(&run_dir)
                .map_err(|e| format!("failed to create offline run dir: {e}"))?;
            let now_iso = format_epoch_ms_rfc3339(ts * 1000);
            let display_title = if trimmed_title.is_empty() {
                workflow.to_string()
            } else {
                trimmed_title.to_string()
            };
            let state = LoopRunState {
                run_id: run_stem.clone(),
                workflow: workflow.to_string(),
                title: display_title,
                status: "queued-offline".to_string(),
                raw_status: Some("QUEUED_OFFLINE".to_string()),
                branch: options.from_ref.clone(),
                worktree_path: None,
                current_stage: Some("spec-written".to_string()),
                current_cycle: Some(0),
                max_cycles: options.max_cycles,
                created_at: now_iso.clone(),
                updated_at: now_iso,
                stages: vec![LoopStage {
                    name: "spec-written".to_string(),
                    status: "pending".to_string(),
                    ..Default::default()
                }],
                files: Vec::new(),
                summary: Some(
                    "tchelvis binary not found in $PATH; spec saved for manual/offline execution."
                        .to_string(),
                ),
                error: None,
                engine_pid: None,
                resumed_from: None,
            };
            let json = serde_json::to_string_pretty(&state).map_err(|e| e.to_string())?;
            fs::write(run_dir.join("state.json"), json)
                .map_err(|e| format!("failed to write offline state.json: {e}"))?;
            Ok(state)
        }
    }

    fn read_loop_spec(&self, workspace_root: &Path, run_id: &str) -> Result<String, String> {
        validate_loop_run_id(run_id)?;
        let run_dir = workspace_root.join(".loops/runs").join(run_id);
        if let Ok(input_md) = fs::read_to_string(run_dir.join("input.md")) {
            if !input_md.trim().is_empty() {
                return Ok(input_md);
            }
        }
        if let Ok(raw_frozen) = fs::read_to_string(run_dir.join("frozen.json")) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw_frozen) {
                if let Some(prompt) = val.get("input_prompt").and_then(|v| v.as_str()) {
                    if !prompt.trim().is_empty() {
                        return Ok(prompt.to_string());
                    }
                }
            }
        }
        if let Ok(raw_state) = fs::read_to_string(run_dir.join("state.json")) {
            if let Ok(state) = parse_loop_run_state(run_id, &run_dir, &raw_state) {
                if let Some(summary) = state.summary.filter(|s| !s.trim().is_empty()) {
                    return Ok(format!("# {}\n\n{}", state.title, summary));
                }
                return Ok(format!("# {}", state.title));
            }
        }
        Err(format!("Could not find original spec for loop '{run_id}'."))
    }

    fn inspect_loop(&self, workspace_root: &Path, run_id: &str) -> Result<LoopInspectResult, String> {
        validate_loop_run_id(run_id)?;
        if let Some(bin_path) = find_binary_in_path(&self.bin_name) {
            let out = Command::new(bin_path)
                .current_dir(workspace_root)
                .args(["loop", "inspect", run_id, "--json"])
                .output();
            if let Ok(output) = out {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    if let Ok(mut parsed) = serde_json::from_str::<LoopInspectResult>(&stdout) {
                        parsed.source = "cli".to_string();
                        if parsed.run_id.is_empty() {
                            parsed.run_id = run_id.to_string();
                        }
                        return Ok(parsed);
                    }
                }
            }
        }

        // Local fallback: inspect .loops/runs/<run_id>/ directly when tchelvis is offline or older
        let run_dir = workspace_root.join(".loops/runs").join(run_id);
        let raw_state = fs::read_to_string(run_dir.join("state.json"))
            .map_err(|e| format!("failed to read state.json for '{run_id}': {e}"))?;
        let state = parse_loop_run_state(run_id, &run_dir, &raw_state)?;

        let mut artifacts: Vec<LoopArtifactEntry> = Vec::new();
        if let Ok(entries) = fs::read_dir(&run_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else { continue };
                if meta.file_type().is_symlink() || !meta.is_file() {
                    continue;
                }
                let Some(name) = entry.file_name().into_string().ok() else { continue };
                if matches!(
                    name.as_str(),
                    "state.json" | "frozen.json" | "report.md" | "report.html" | ".hub-notified"
                ) {
                    continue;
                }
                if name.ends_with(".md") || name.ends_with(".txt") || name.ends_with(".diff") {
                    artifacts.push(LoopArtifactEntry {
                        name,
                        path: path.to_string_lossy().to_string(),
                        bytes: meta.len(),
                    });
                }
            }
        }
        artifacts.sort_by(|a, b| a.name.cmp(&b.name));

        let mut logs: Vec<LoopLogEntry> = Vec::new();
        let logs_dir = run_dir.join("logs");
        if let Ok(entries) = fs::read_dir(&logs_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else { continue };
                if meta.file_type().is_symlink() || !meta.is_file() {
                    continue;
                }
                let Some(name) = entry.file_name().into_string().ok() else { continue };
                if !name.ends_with(".log") {
                    continue;
                }
                let (cycle, stage_id) = parse_log_filename_meta(&name);
                logs.push(LoopLogEntry {
                    name,
                    path: path.to_string_lossy().to_string(),
                    stage_id,
                    cycle,
                    bytes: meta.len(),
                });
            }
        }
        logs.sort_by(|a, b| a.name.cmp(&b.name));

        let last_stage = state.stages.last().map(|s| s.name.clone()).or(state.current_stage.clone());
        let last_outcome = state
            .stages
            .last()
            .and_then(|s| s.verdict.clone().or_else(|| Some(s.status.clone())));
        let stop_hint = state
            .stages
            .iter()
            .rev()
            .find_map(|s| s.stop_hint.clone());
        let report_path = ["report.md", "report.html"]
            .iter()
            .map(|f| run_dir.join(f))
            .find(|p| p.is_file())
            .map(|p| p.to_string_lossy().to_string());
        let norm_status = state.status.trim().to_ascii_lowercase();
        let resumable = norm_status != "running" && norm_status != "completed";

        Ok(LoopInspectResult {
            run_id: state.run_id,
            workflow: state.workflow,
            status: state.raw_status.unwrap_or(state.status),
            current_cycle: state.current_cycle,
            max_cycles: state.max_cycles,
            sandbox: None,
            branch: state.branch,
            base_commit: None,
            resumed_from: state.resumed_from,
            run_dir: Some(run_dir.to_string_lossy().to_string()),
            reason: state.error,
            summary: state.summary.unwrap_or_default(),
            last_stage,
            last_outcome,
            stop: None,
            stop_hint,
            files: state.files,
            artifacts,
            logs,
            report_path,
            executions_count: state.stages.len(),
            resumable,
            source: "local_fallback".to_string(),
        })
    }

    fn read_loop_artifact(
        &self,
        workspace_root: &Path,
        run_id: &str,
        artifact_name: &str,
    ) -> Result<String, String> {
        validate_loop_run_id(run_id)?;
        const MAX_BYTES: usize = 256 * 1024;
        let trimmed = artifact_name.trim().trim_start_matches('/');
        if trimmed.is_empty() || trimmed.contains("..") || trimmed.contains('\\') {
            return Err(format!("invalid artifact name '{artifact_name}'"));
        }
        let run_dir = workspace_root.join(".loops/runs").join(run_id);
        let rel = Path::new(trimmed);
        for comp in rel.components() {
            if !matches!(comp, std::path::Component::Normal(_)) {
                return Err(format!("invalid artifact path '{artifact_name}'"));
            }
        }
        let candidate = if run_dir.join(rel).exists() {
            run_dir.join(rel)
        } else if !trimmed.contains('/') && run_dir.join("logs").join(trimmed).exists() {
            run_dir.join("logs").join(trimmed)
        } else {
            return Err(format!("artifact '{artifact_name}' not found in run '{run_id}'"));
        };
        let meta = fs::symlink_metadata(&candidate)
            .map_err(|e| format!("failed to stat artifact '{artifact_name}': {e}"))?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(format!("artifact '{artifact_name}' is not a regular file"));
        }
        let raw = fs::read_to_string(&candidate)
            .map_err(|e| format!("failed to read artifact '{artifact_name}': {e}"))?;
        if raw.len() > MAX_BYTES {
            let mut cut = MAX_BYTES;
            while cut > 0 && !raw.is_char_boundary(cut) {
                cut -= 1;
            }
            return Ok(format!("{}\n[truncado em 256 KiB]\n", &raw[..cut]));
        }
        Ok(raw)
    }

    fn read_loop_logs(
        &self,
        workspace_root: &Path,
        run_id: &str,
        stage: Option<&str>,
    ) -> Result<String, String> {
        validate_loop_run_id(run_id)?;
        const MAX_LOG_BYTES: usize = 256 * 1024;
        if let Some(bin_path) = find_binary_in_path(&self.bin_name) {
            let mut cmd = Command::new(bin_path);
            cmd.current_dir(workspace_root).args(["loop", "logs", run_id]);
            if let Some(st) = stage.map(str::trim).filter(|s| !s.is_empty()) {
                cmd.args(["--stage", st]);
            }
            if let Ok(out) = cmd.output() {
                if out.status.success() {
                    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
                    if !stdout.trim().is_empty() {
                        return Ok(stdout.chars().take(MAX_LOG_BYTES).collect());
                    }
                }
            }
        }
        let logs_dir = workspace_root.join(".loops/runs").join(run_id).join("logs");
        if !logs_dir.is_dir() {
            return Ok(format!(
                "Nenhum log gravado em .loops/runs/{run_id}/logs/."
            ));
        }
        let mut names: Vec<String> = fs::read_dir(&logs_dir)
            .map_err(|e| format!("failed to list logs dir: {e}"))?
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n.ends_with(".log"))
            .collect();
        names.sort();
        if let Some(st) = stage.map(str::trim).filter(|s| !s.is_empty()) {
            names.retain(|n| n.contains(st));
        }
        if names.is_empty() {
            return Ok(format!(
                "Nenhum log encontrado para run '{run_id}'{}.",
                stage.map(|s| format!(" (estágio '{s}')")).unwrap_or_default()
            ));
        }
        let mut combined = String::new();
        for name in names {
            if let Ok(content) = fs::read_to_string(logs_dir.join(&name)) {
                combined.push_str(&format!("=== {name} ===\n"));
                combined.push_str(&content);
                if !combined.ends_with('\n') {
                    combined.push('\n');
                }
                if combined.len() >= MAX_LOG_BYTES {
                    let mut cut = MAX_LOG_BYTES.min(combined.len());
                    while cut > 0 && !combined.is_char_boundary(cut) {
                        cut -= 1;
                    }
                    combined.truncate(cut);
                    combined.push_str("\n[log truncado em 256 KiB]\n");
                    break;
                }
            }
        }
        Ok(combined)
    }

    fn read_loop_diff(&self, workspace_root: &Path, run_id: &str) -> Result<String, String> {
        validate_loop_run_id(run_id)?;
        const MAX_DIFF_CHARS: usize = 256 * 1024;
        let run_dir = workspace_root.join(".loops/runs").join(run_id);
        let mut branch: Option<String> = None;
        let mut base_commit: Option<String> = None;
        if let Ok(raw_state) = fs::read_to_string(run_dir.join("state.json")) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw_state) {
                branch = val
                    .get("branch")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string());
                base_commit = val
                    .get("base_commit")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.to_string());
            }
        }
        if branch.is_none() || base_commit.is_none() {
            if let Ok(raw_frozen) = fs::read_to_string(run_dir.join("frozen.json")) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw_frozen) {
                    if branch.is_none() {
                        branch = val
                            .get("branch")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.to_string());
                    }
                    if base_commit.is_none() {
                        base_commit = val
                            .get("base_commit")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.to_string());
                    }
                }
            }
        }
        let Some(branch_ref) = branch else {
            return Ok(format!(
                "Nenhuma branch Git registrada para o loop '{run_id}'."
            ));
        };
        let mut cmd = Command::new("git");
        cmd.current_dir(workspace_root);
        if let Some(base) = base_commit {
            cmd.args(["diff", "--stat", "--patch", &format!("{base}..{branch_ref}")]);
        } else {
            cmd.args(["show", "--stat", "--patch", &branch_ref]);
        }
        let out = cmd
            .output()
            .map_err(|e| format!("failed to run git diff for loop '{run_id}': {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(format!("git diff failed for '{branch_ref}': {}", stderr.trim()));
        }
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        if stdout.trim().is_empty() {
            return Ok(format!(
                "Sem diferenças commitadas na branch '{branch_ref}'."
            ));
        }
        if stdout.len() > MAX_DIFF_CHARS {
            let mut truncated: String = stdout.chars().take(MAX_DIFF_CHARS).collect();
            truncated.push_str("\n[diff truncado em 256 KiB]\n");
            return Ok(truncated);
        }
        Ok(stdout)
    }

    fn read_loop_report_markdown(
        &self,
        workspace_root: &Path,
        run_id: &str,
    ) -> Result<String, String> {
        validate_loop_run_id(run_id)?;
        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Err(format!("no report found for run {run_id}"));
        };
        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root)
            .args(["loop", "report", run_id]);
        let out = output_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to run tchelvis loop report: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(format!(
                "tchelvis loop report failed: {}",
                stderr.trim()
            ));
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    }

    fn resume_loop(
        &self,
        workspace_root: &Path,
        run_id: &str,
        extra_instruction: Option<&str>,
        options: &DispatchLoopOptions,
        resume_options: Option<&ResumeLoopOptions>,
    ) -> Result<LoopRunState, String> {
        validate_loop_run_id(run_id)?;
        let resume_opts = resume_options.cloned().unwrap_or_default();

        let effective_note = resume_opts
            .note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| extra_instruction.map(str::trim).filter(|s| !s.is_empty()))
            .map(|s| s.to_string());

        let effective_overrides: Vec<String> = if !resume_opts.use_overrides.is_empty() {
            resume_opts.use_overrides.clone()
        } else {
            options.use_overrides.clone()
        };
        for entry in &effective_overrides {
            validate_use_override(entry)?;
        }
        if let Some(ec) = resume_opts.extra_cycles {
            if !(1..=20).contains(&ec) {
                return Err(format!("invalid extra_cycles {ec}: must be between 1 and 20"));
            }
        }
        let effective_max_cycles = resume_opts.max_cycles.or(options.max_cycles);
        if let Some(mc) = effective_max_cycles {
            if !(1..=20).contains(&mc) {
                return Err(format!("invalid max_cycles {mc}: must be between 1 and 20"));
            }
        }
        let from_stage = resume_opts
            .from_stage
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        if let Some(ref st) = from_stage {
            if !st
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Err(format!("invalid from_stage '{st}'"));
            }
        }

        // Native path: spawn `tchelvis loop resume <run_id>` in a detached setsid() session
        // (avoiding `--detach`, which in Tchelvis requires running inside a Herdr terminal).
        if let Some(bin_path) = find_binary_in_path(&self.bin_name) {
            let runs_dir = workspace_root.join(".loops/runs");
            let existing_runs = snapshot_run_dirs(&runs_dir);

            let ts = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let launch_log_rel = format!(".loops/inputs/resume-{ts}-{run_id}.launch.log");
            let launch_log_abs = canonicalize_in_workspace(workspace_root, &launch_log_rel)?;
            if let Some(parent) = launch_log_abs.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("failed to create .loops/inputs: {e}"))?;
            }
            let log_stdout = fs::File::create(&launch_log_abs)
                .map_err(|e| format!("failed to create resume launch log: {e}"))?;
            let log_stderr = log_stdout
                .try_clone()
                .map_err(|e| format!("failed to clone resume launch log handle: {e}"))?;

            let mut args: Vec<String> = vec![
                "loop".to_string(),
                "resume".to_string(),
                run_id.to_string(),
            ];
            if let Some(ec) = resume_opts.extra_cycles {
                args.push("--extra-cycles".to_string());
                args.push(ec.to_string());
            } else if let Some(mc) = effective_max_cycles {
                args.push("--max-cycles".to_string());
                args.push(mc.to_string());
            }
            if let Some(ref st) = from_stage {
                args.push("--from-stage".to_string());
                args.push(st.clone());
            }
            for entry in &effective_overrides {
                args.push("--use".to_string());
                args.push(entry.clone());
            }
            if let Some(ref note) = effective_note {
                args.push("--note".to_string());
                args.push(note.clone());
            }

            let mut cmd = Command::new(&bin_path);
            cmd.current_dir(workspace_root)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::from(log_stdout))
                .stderr(Stdio::from(log_stderr));
            unsafe {
                cmd.pre_exec(|| {
                    libc::setsid();
                    Ok(())
                });
            }
            let mut child = spawn_command_retry_etxtbsy(&mut cmd)
                .map_err(|e| format!("failed to launch tchelvis loop resume: {e}"))?;

            let mut early_legacy_cli = false;
            for _ in 0..50 {
                if let Some(mut st) =
                    try_detect_started_run(&runs_dir, &existing_runs, &launch_log_abs)
                {
                    if st.resumed_from.is_none() {
                        st.resumed_from = Some(run_id.to_string());
                    }
                    return Ok(st);
                }
                match child.try_wait() {
                    Ok(Some(status)) => {
                        let log_output = fs::read_to_string(&launch_log_abs).unwrap_or_default();
                        if let Some(mut st) =
                            try_detect_started_run(&runs_dir, &existing_runs, &launch_log_abs)
                        {
                            if st.resumed_from.is_none() {
                                st.resumed_from = Some(run_id.to_string());
                            }
                            if status.success() {
                                return Ok(st);
                            }
                        }
                        if !status.success() {
                            let err_lower = log_output.to_ascii_lowercase();
                            let is_legacy_cli = err_lower.contains("unrecognized subcommand")
                                || err_lower.contains("unknown subcommand")
                                || err_lower.contains("invalid subcommand")
                                || err_lower.contains("unexpected argument 'resume'");
                            if is_legacy_cli {
                                early_legacy_cli = true;
                                break;
                            }
                            let detail = log_output.trim();
                            return Err(if detail.is_empty() {
                                format!("tchelvis loop resume failed with status {status}")
                            } else {
                                detail.to_string()
                            });
                        }
                        break;
                    }
                    Ok(None) => {}
                    Err(e) => {
                        return Err(format!("failed to poll tchelvis resume process: {e}"));
                    }
                }
                thread::sleep(Duration::from_millis(50));
            }

            if !early_legacy_cli {
                let log_output = fs::read_to_string(&launch_log_abs).unwrap_or_default();
                let parsed_id = extract_run_id_from_output(&log_output, "");
                let parent_dir = runs_dir.join(run_id);
                let parent_state = fs::read_to_string(parent_dir.join("state.json"))
                    .ok()
                    .and_then(|raw| parse_loop_run_state(run_id, &parent_dir, &raw).ok());
                let now_iso = format_epoch_ms_rfc3339(
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0),
                );
                let fallback_id = parsed_id.unwrap_or_else(|| format!("{run_id}-resumed"));
                return Ok(LoopRunState {
                    run_id: fallback_id,
                    workflow: parent_state
                        .as_ref()
                        .map(|s| s.workflow.clone())
                        .unwrap_or_else(|| "worker-reviewer".to_string()),
                    title: parent_state
                        .as_ref()
                        .map(|s| s.title.clone())
                        .unwrap_or_else(|| format!("Resume {run_id}")),
                    status: "running".to_string(),
                    raw_status: Some("RUNNING".to_string()),
                    branch: parent_state.as_ref().and_then(|s| s.branch.clone()),
                    worktree_path: None,
                    current_stage: from_stage.or_else(|| {
                        parent_state.as_ref().and_then(|s| s.current_stage.clone())
                    }),
                    current_cycle: parent_state.as_ref().and_then(|s| s.current_cycle),
                    max_cycles: effective_max_cycles
                        .or_else(|| parent_state.as_ref().and_then(|s| s.max_cycles)),
                    created_at: now_iso.clone(),
                    updated_at: now_iso,
                    stages: Vec::new(),
                    files: Vec::new(),
                    summary: Some(format!("Retomado de {run_id} via tchelvis loop resume.")),
                    error: None,
                    engine_pid: Some(child.id()),
                    resumed_from: Some(run_id.to_string()),
                });
            }
        }

        // Legacy CLI / offline fallback: reconstruct spec and dispatch a fresh run
        let run_dir = workspace_root.join(".loops/runs").join(run_id);
        let raw_state = fs::read_to_string(run_dir.join("state.json"))
            .map_err(|e| format!("failed to read state.json for '{run_id}': {e}"))?;
        let existing = parse_loop_run_state(run_id, &run_dir, &raw_state)?;

        let workflow = if existing.workflow.trim().is_empty() {
            "worker-reviewer".to_string()
        } else {
            existing.workflow.clone()
        };
        let base_spec = self
            .read_loop_spec(workspace_root, run_id)
            .unwrap_or_else(|_| format!("# {}", existing.title));

        let mut combined_spec = base_spec;
        let status_label = existing
            .raw_status
            .as_deref()
            .unwrap_or(&existing.status);
        let mut prev_notes: Vec<String> = Vec::new();
        if let Some(branch) = existing.branch.as_deref().filter(|s| !s.trim().is_empty()) {
            prev_notes.push(format!("- Previous branch: `{branch}`"));
        }
        if let Some(err) = existing.error.as_deref().filter(|s| !s.trim().is_empty()) {
            prev_notes.push(format!("- Reason / Error: {err}"));
        }
        if let Some(last_stage) = existing.stages.last() {
            if let Some(hint) = last_stage.stop_hint.as_deref().filter(|s| !s.trim().is_empty()) {
                prev_notes.push(format!(
                    "- Stop diagnostic ({}): {hint}",
                    last_stage.name
                ));
            }
        }
        for artifact in ["review.md", "critic.md", "audit.md"] {
            if let Ok(content) = fs::read_to_string(run_dir.join(artifact)) {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    let snippet: String = trimmed.chars().take(2000).collect();
                    prev_notes.push(format!("### Last `{artifact}` feedback\n{snippet}"));
                    break;
                }
            }
        }
        if !prev_notes.is_empty() {
            combined_spec.push_str(&format!(
                "\n\n## Previous Run Outcome ({run_id}: {status_label})\n{}",
                prev_notes.join("\n")
            ));
        }
        if let Some(extra) = effective_note.as_deref() {
            combined_spec.push_str(&format!(
                "\n\n## Additional Guidance for Restart\n{extra}"
            ));
        }

        let effective_opts = DispatchLoopOptions {
            use_overrides: effective_overrides,
            max_cycles: effective_max_cycles.or(existing.max_cycles),
            from_head: true,
            from_ref: None,
            commit_on_pass: options.commit_on_pass,
        };
        let mut dispatched = self.dispatch_loop(
            workspace_root,
            &workflow,
            &existing.title,
            &combined_spec,
            &effective_opts,
        )?;
        dispatched.resumed_from = Some(run_id.to_string());
        Ok(dispatched)
    }

    fn stop_loop(&self, workspace_root: &Path, run_id: &str) -> Result<(), String> {
        validate_loop_run_id(run_id)?;
        let Some(bin_path) = find_binary_in_path(&self.bin_name) else {
            return Err("tchelvis binary not found in $PATH".to_string());
        };
        let mut cmd = Command::new(bin_path);
        cmd.current_dir(workspace_root)
            .args(["loop", "stop", run_id]);
        let out = output_command_retry_etxtbsy(&mut cmd)
            .map_err(|e| format!("failed to run tchelvis loop stop: {e}"))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            return Err(format!(
                "tchelvis loop stop failed: {} {}",
                stderr.trim(),
                stdout.trim()
            )
            .trim()
            .to_string());
        }
        Ok(())
    }
}

/// Binds the local control Unix socket in `$XDG_RUNTIME_DIR/game-hub/<pid>.sock`
/// with `0600` permissions and a per-boot session token.
pub struct ControlSocket {
    pub socket_path: PathBuf,
    pub session_token: String,
    _listener: UnixListener,
}

impl ControlSocket {
    pub fn bind() -> Result<Self, String> {
        let socket_path = current_socket_path()?;
        if socket_path.exists() {
            let _ = fs::remove_file(&socket_path);
        }
        let listener = UnixListener::bind(&socket_path)
            .map_err(|e| format!("failed to bind control socket: {e}"))?;
        fs::set_permissions(&socket_path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("failed to set socket 0600 permissions: {e}"))?;
        Ok(Self {
            socket_path,
            session_token: generate_session_token(),
            _listener: listener,
        })
    }
}

impl Drop for ControlSocket {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.socket_path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ActiveContext;
    use tempfile::TempDir;

    #[test]
    fn lens_slug_validation_and_publish_works() {
        assert!(validate_lens_slug("combat-stats-v2").is_ok());
        assert!(validate_lens_slug("BadSlug").is_err());
        assert!(validate_lens_slug("../escape").is_err());
        assert!(validate_lens_slug("a/b").is_err());
        assert!(validate_lens_slug("").is_err());

        let dir = TempDir::new().unwrap();
        let info = publish_lens(dir.path(), "map-view", "World Map", "<h1>Map</h1>").unwrap();
        assert_eq!(info.rel_path, ".hub/views/map-view.html");

        let list = list_lenses(dir.path()).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "World Map");

        let html = read_lens_html(dir.path(), "map-view").unwrap();
        assert!(html.contains("<h1>Map</h1>"));
    }

    #[test]
    fn offline_pi_adapter_handles_ambient_envelope() {
        let dir = TempDir::new().unwrap();
        let mut adapter = OfflinePiAdapter;
        let env = AmbientEnvelope {
            user_message: "Test".to_string(),
            active_context: ActiveContext {
                focused_panel: Some("markdown".to_string()),
                open_tabs: vec!["gdd/01.md".to_string()],
                dirty_files: vec!["gdd/01.md".to_string()],
                latest_loop: None,
                current_branch: None,
                available_workflows: vec![],
                ..Default::default()
            },
            one_shot_attachments: vec![],
        };
        let ack = adapter.send_message(dir.path(), &env).unwrap();
        assert_eq!(ack.mode, "offline");
        assert!(ack.reply_text.contains("1 dirty file"));
    }

    #[test]
    fn dispatch_loop_writes_spec_and_offline_state() {
        let dir = TempDir::new().unwrap();
        let adapter = DefaultTchelvisAdapter {
            bin_name: "__nonexistent_tchelvis_bin__".to_string(),
        };
        let state = adapter
            .dispatch_loop(
                dir.path(),
                "fast-worker-reviewer",
                "Player Dash",
                "Implement dash",
                &DispatchLoopOptions::default(),
            )
            .unwrap();
        assert_eq!(state.status, "queued-offline");
        let input_path = dir.path().join(format!(".loops/inputs/{}.md", state.run_id));
        assert!(input_path.exists());
        let input_content = fs::read_to_string(input_path).unwrap();
        assert!(input_content.starts_with("# Player Dash\n\n"));
        assert!(dir
            .path()
            .join(format!(".loops/runs/{}/state.json", state.run_id))
            .exists());
    }

    #[test]
    fn tchelvis_adapter_parses_list_check_dispatch_and_early_error_with_fake_binary() {
        let dir = TempDir::new().unwrap();
        let fake_bin = dir.path().join("fake-tchelvis");
        fs::write(
            &fake_bin,
            r#"#!/usr/bin/env bash
set -euo pipefail
sub1="${1:-}"
sub2="${2:-}"
if [[ "$sub1" == "loop" && "$sub2" == "list" ]]; then
  printf "fast-worker-reviewer\t[preset] — Implementa e revisa\n"
  printf "custom-flow\t[local] — Fluxo custom\n"
  exit 0
fi
if [[ "$sub1" == "loop" && "$sub2" == "check" ]]; then
  echo "Workflow '$3' válido (sandbox: bwrap)."
  echo "auto_approve_in_sandbox = false"
  exit 0
fi
if [[ "$sub1" == "loop" && "$sub2" == "run" ]]; then
  shift 2
  wf="$1"; shift
  echo "ARGS=$wf $*"
  if [[ "$wf" == "fail-early" ]]; then
    echo "erro simulado: working tree sujo" >&2
    exit 2
  fi
  run_id="20261125-999999-test"
  mkdir -p ".loops/runs/$run_id"
  cat > ".loops/runs/$run_id/input.md" <<'EOF'
# Titulo Fake
EOF
  cat > ".loops/runs/$run_id/state.json" <<EOF
{"schema_version":1,"run_id":"$run_id","workflow":"$wf","status":"RUNNING","current_cycle":1,"max_cycles":3,"branch":"loop/$wf-$run_id","started_at_ms":1795573858846,"executions":[]}
EOF
  echo "RUN_ID: $run_id"
  exit 0
fi
if [[ "$sub1" == "loop" && "$sub2" == "stop" ]]; then
  exit 0
fi
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: fake_bin.to_string_lossy().to_string(),
        };

        let workflows = adapter.list_workflows(dir.path()).unwrap();
        assert_eq!(workflows.len(), 2);
        assert_eq!(workflows[0].name, "fast-worker-reviewer");
        assert_eq!(workflows[1].source, "local");

        let check = adapter
            .check_loop(
                dir.path(),
                "fast-worker-reviewer",
                &["implement=pi:opencode-go/deepseek-v4.1-flash".to_string()],
                false,
            )
            .unwrap();
        assert!(check.ok);
        assert!(check.tchelvis_available);
        assert_eq!(check.auto_approve_enabled, Some(false));

        let opts = DispatchLoopOptions {
            use_overrides: vec!["implement=pi:opencode-go/deepseek-v4.1-flash".to_string()],
            max_cycles: Some(3),
            from_head: true,
            from_ref: None,
            commit_on_pass: true,
        };
        let state = adapter
            .dispatch_loop(
                dir.path(),
                "fast-worker-reviewer",
                "Titulo Fake",
                "Detalhes",
                &opts,
            )
            .unwrap();
        assert_eq!(state.run_id, "20261125-999999-test");
        assert_eq!(state.status, "running");
        assert_eq!(
            state.branch.as_deref(),
            Some("loop/fast-worker-reviewer-20261125-999999-test")
        );

        let err = adapter
            .dispatch_loop(dir.path(), "fail-early", "Erro", "Spec", &opts)
            .unwrap_err();
        assert!(err.contains("working tree sujo"));

        assert!(adapter
            .stop_loop(dir.path(), "20261125-999999-test")
            .is_ok());

        // Validation guards
        assert!(adapter
            .dispatch_loop(
                dir.path(),
                "bad workflow!",
                "T",
                "S",
                &DispatchLoopOptions::default()
            )
            .is_err());
        assert!(adapter
            .check_loop(dir.path(), "fast-worker-reviewer", &["bad".to_string()], false)
            .is_err());
        assert!(adapter.stop_loop(dir.path(), "../escape").is_err());
    }

    #[test]
    fn pi_setup_first_run_save_api_key_preserves_settings_and_logout() {
        let dir = TempDir::new().unwrap();
        let pi_agent_dir = dir.path().join("pi-agent");
        let hub_cfg_dir = dir.path().join("hub-cfg");
        fs::create_dir_all(&pi_agent_dir).unwrap();
        fs::create_dir_all(&hub_cfg_dir).unwrap();

        // Pre-populate settings.json with unrelated keys that must be preserved.
        fs::write(
            pi_agent_dir.join("settings.json"),
            r#"{"packages":["foo-pkg"],"skills":["bar-skill"],"lastChangelogVersion":"1.5.2"}"#,
        )
        .unwrap();

        let status0 = get_pi_setup_status_in(None, &pi_agent_dir, &hub_cfg_dir).unwrap();
        assert!(!status0.first_run_completed);
        assert!(status0.needs_setup);
        assert!(!status0.provider_ready);

        let secret = "sk-test-secret-never-leak-12345";
        let status1 = configure_pi_provider_in(
            None,
            &pi_agent_dir,
            &hub_cfg_dir,
            &PiConfigureProviderRequest {
                provider: "openrouter".to_string(),
                model: Some("anthropic/claude-sonnet-4.5".to_string()),
                api_key: Some(secret.to_string()),
                mark_completed: true,
            },
        )
        .unwrap();

        assert!(status1.first_run_completed);
        assert!(!status1.needs_setup);
        assert!(status1.provider_ready);
        assert_eq!(status1.active_provider.as_deref(), Some("openrouter"));
        assert_eq!(
            status1.active_model.as_deref(),
            Some("anthropic/claude-sonnet-4.5")
        );
        assert_eq!(status1.configured_providers, vec!["openrouter".to_string()]);

        // Never leak raw key in serialized PiSetupStatus.
        let serialized_status = serde_json::to_string(&status1).unwrap();
        assert!(!serialized_status.contains(secret));

        // auth.json has 0600 permissions.
        let auth_meta = fs::metadata(pi_agent_dir.join("auth.json")).unwrap();
        assert_eq!(auth_meta.permissions().mode() & 0o777, 0o600);

        // settings.json preserved existing keys.
        let settings_raw = fs::read_to_string(pi_agent_dir.join("settings.json")).unwrap();
        let settings_val: serde_json::Value = serde_json::from_str(&settings_raw).unwrap();
        assert_eq!(settings_val["packages"][0], "foo-pkg");
        assert_eq!(settings_val["skills"][0], "bar-skill");
        assert_eq!(settings_val["lastChangelogVersion"], "1.5.2");
        assert_eq!(settings_val["defaultProvider"], "openrouter");
        assert_eq!(
            settings_val["defaultModel"],
            "anthropic/claude-sonnet-4.5"
        );

        // Also add a second provider and verify logout removes only the target provider.
        configure_pi_provider_in(
            None,
            &pi_agent_dir,
            &hub_cfg_dir,
            &PiConfigureProviderRequest {
                provider: "deepseek".to_string(),
                model: Some("deepseek-chat".to_string()),
                api_key: Some("sk-deepseek-other".to_string()),
                mark_completed: false,
            },
        )
        .unwrap();

        let status2 =
            logout_pi_provider_in(None, &pi_agent_dir, &hub_cfg_dir, "openrouter").unwrap();
        assert_eq!(status2.configured_providers, vec!["deepseek".to_string()]);
    }

    #[test]
    fn pi_setup_offline_skip_clears_needs_setup() {
        let dir = TempDir::new().unwrap();
        let pi_agent_dir = dir.path().join("pi-agent");
        let hub_cfg_dir = dir.path().join("hub-cfg");
        fs::create_dir_all(&pi_agent_dir).unwrap();
        fs::create_dir_all(&hub_cfg_dir).unwrap();

        let status = configure_pi_provider_in(
            None,
            &pi_agent_dir,
            &hub_cfg_dir,
            &PiConfigureProviderRequest {
                provider: "offline".to_string(),
                model: None,
                api_key: None,
                mark_completed: true,
            },
        )
        .unwrap();
        assert!(status.first_run_completed);
        assert!(!status.needs_setup);
        assert!(!status.provider_ready);
    }

    #[test]
    fn process_pi_adapter_executes_json_mode_session_continue_and_tool_calls() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("ws");
        let pi_agent_dir = dir.path().join("pi-agent");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&pi_agent_dir).unwrap();
        fs::write(
            pi_agent_dir.join("settings.json"),
            r#"{"defaultProvider":"opencode-go","defaultModel":"deepseek-v4.1-flash"}"#,
        )
        .unwrap();

        let args_log = dir.path().join("pi-args.log");
        let fake_pi = dir.path().join("pi");
        let script = format!(
            r#"#!/usr/bin/env bash
set -euo pipefail
printf '%s ' "$@" | tr '\n' ' ' >> "{log}"
printf '\n' >> "{log}"
session_dir=""
prev=""
for arg in "$@"; do
  if [[ "$prev" == "--session-dir" ]]; then
    session_dir="$arg"
  fi
  prev="$arg"
done
mkdir -p "$session_dir"
touch "$session_dir/session-1.jsonl"
echo '{{"type":"tool_execution_start","toolCallId":"tc-1","toolName":"read","args":{{"path":"gdd/01.md"}}}}'
echo '{{"type":"tool_execution_end","toolCallId":"tc-1","toolName":"read","result":{{"ok":true}},"isError":false}}'
echo '{{"type":"message_update","assistantMessageEvent":{{"type":"text_delta","delta":"Olá "}}}}'
echo '{{"type":"message_end","message":{{"role":"assistant","content":[{{"type":"text","text":"Olá mundo!"}}]}}}}'
"#,
            log = args_log.display()
        );
        fs::write(&fake_pi, script).unwrap();
        fs::set_permissions(&fake_pi, fs::Permissions::from_mode(0o755)).unwrap();

        let mut adapter = ProcessPiAdapter::with_agent_dir(fake_pi, pi_agent_dir);
        let env = AmbientEnvelope {
            user_message: "Oi Pi".to_string(),
            active_context: ActiveContext {
                focused_panel: Some("markdown".to_string()),
                open_tabs: vec!["gdd/01.md".to_string()],
                dirty_files: vec![],
                latest_loop: None,
                current_branch: None,
                available_workflows: vec![],
                ..Default::default()
            },
            one_shot_attachments: vec![],
        };

        // Turn 1: should NOT pass --continue
        let ack1 = adapter.send_message(&ws, &env).unwrap();
        assert_eq!(ack1.mode, "pi-durable");
        assert_eq!(ack1.reply_text, "Olá mundo!");
        assert_eq!(ack1.tool_calls.len(), 1);
        assert_eq!(ack1.tool_calls[0].name, "read");
        assert_eq!(ack1.tool_calls[0].status, "completed");

        // Turn 2: session-1.jsonl now exists -> MUST pass --continue
        let ack2 = adapter.send_message(&ws, &env).unwrap();
        assert_eq!(ack2.reply_text, "Olá mundo!");

        let logged = fs::read_to_string(&args_log).unwrap();
        let lines: Vec<&str> = logged.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("--mode json"));
        assert!(lines[0].contains("--session-dir"));
        assert!(lines[0].contains("--provider opencode-go"));
        assert!(lines[0].contains("--model deepseek-v4.1-flash"));
        assert!(!lines[0].contains("--continue"));
        assert!(lines[1].contains("--continue"));
    }

    #[test]
    fn contextualized_prompt_handles_none_focused_panel() {
        let env: AmbientEnvelope = serde_json::from_str(
            r#"{
                "user_message": "hello",
                "active_context": {
                    "focused_panel": null,
                    "open_tabs": [],
                    "dirty_files": [],
                    "latest_loop": null
                },
                "one_shot_attachments": []
            }"#,
        )
        .unwrap();
        assert_eq!(env.active_context.focused_panel, None);
        let prompt = ProcessPiAdapter::build_contextualized_prompt(&env);
        assert!(prompt.contains("focused_panel: none"));
        assert!(prompt.ends_with("hello"));
    }

    #[test]
    fn parse_pi_jsonl_output_truncates_large_payloads_on_utf8_boundary_and_uses_unique_fallback_ids()
    {
        // Construct a multi-byte UTF-8 string that straddles MAX_TOOL_PAYLOAD_BYTES (16384)
        let prefix = "a".repeat(MAX_TOOL_PAYLOAD_BYTES - 2);
        let big_text = format!("{prefix}🚀end");
        let line1 = serde_json::json!({
            "type": "tool_execution_start",
            "toolName": "read",
            "args": { "content": big_text }
        })
        .to_string();
        let line2 = serde_json::json!({
            "type": "tool_execution_end",
            "toolName": "read",
            "result": { "output": big_text },
            "isError": false
        })
        .to_string();
        let line3 = serde_json::json!({
            "type": "tool_execution_start",
            "toolName": "bash",
            "args": { "cmd": "ls" }
        })
        .to_string();
        let line4 = serde_json::json!({
            "type": "message_end",
            "message": {
                "role": "assistant",
                "content": [{ "type": "text", "text": "Done" }]
            }
        })
        .to_string();

        let stdout = format!("{line1}\n{line2}\n{line3}\n{line4}\n");
        let (reply, tools) = ProcessPiAdapter::parse_pi_jsonl_output(&stdout).unwrap();
        assert_eq!(reply, "Done");
        assert_eq!(tools.len(), 3);
        assert_eq!(tools[0].id, "tool-0");
        assert_eq!(tools[1].id, "tool-1");
        assert_eq!(tools[2].id, "tool-2");
        assert!(tools[0].arguments_json.ends_with("\n... [truncated]"));
        assert!(tools[0].arguments_json.len() <= MAX_TOOL_PAYLOAD_BYTES + 20);
        let res = tools[1].result_json.as_deref().unwrap();
        assert!(res.ends_with("\n... [truncated]"));
        assert!(res.len() <= MAX_TOOL_PAYLOAD_BYTES + 20);
    }

    #[test]
    fn create_workflow_offline_fallback_and_list_workflows_scans_local_toml() {
        let dir = TempDir::new().unwrap();
        let adapter = DefaultTchelvisAdapter {
            bin_name: "__nonexistent_tchelvis_bin__".to_string(),
        };

        // Invalid name / stage rejections
        assert!(adapter
            .create_workflow(dir.path(), "Bad_Name", &["worker".to_string()], None)
            .is_err());
        assert!(adapter
            .create_workflow(dir.path(), "valid-name", &[], None)
            .is_err());
        assert!(adapter
            .create_workflow(
                dir.path(),
                "valid-name",
                &["unknown_role".to_string()],
                None
            )
            .is_err());

        let created = adapter
            .create_workflow(
                dir.path(),
                "combat-loop",
                &["designer".to_string(), "worker".to_string(), "reviewer".to_string()],
                Some("Design, implement, and test combat mechanics"),
            )
            .unwrap();
        assert_eq!(created.name, "combat-loop");
        assert_eq!(created.source, "local");
        assert_eq!(
            created.description,
            "Design, implement, and test combat mechanics"
        );
        assert_eq!(
            created.stages.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["designer", "worker", "reviewer"]
        );

        // Last stage with edits (e.g. tester/worker) must be rejected
        assert!(adapter
            .create_workflow(
                dir.path(),
                "invalid-end-loop",
                &["designer".to_string(), "worker".to_string(), "tester".to_string()],
                None,
            )
            .is_err());

        let toml_path = dir.path().join(".loops/workflows/combat-loop.toml");
        assert!(toml_path.exists());
        let raw_toml = fs::read_to_string(&toml_path).unwrap();
        assert!(raw_toml.contains("combat-loop"));
        assert!(raw_toml.contains("designer"));

        // Duplicate workflow rejection
        let dup_err = adapter
            .create_workflow(dir.path(), "combat-loop", &["worker".to_string(), "reviewer".to_string()], None)
            .unwrap_err();
        assert!(dup_err.contains("already exists"));

        // Offline list_workflows includes local .loops/workflows/*.toml with stages
        let workflows = adapter.list_workflows(dir.path()).unwrap();
        let found = workflows.iter().find(|w| w.name == "combat-loop").unwrap();
        assert_eq!(found.source, "local");
        assert_eq!(
            found.description,
            "Design, implement, and test combat mechanics"
        );
        assert_eq!(found.stages.len(), 3);
        assert!(found.stages[1].edits);
        assert!(found.stages[2].verdict_gate);
    }

    #[test]
    fn create_workflow_with_fake_binary_runs_loop_new() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("ws");
        fs::create_dir_all(&ws).unwrap();

        let args_log = dir.path().join("tchelvis-args.log");
        let fake_bin = dir.path().join("fake-tchelvis-new");
        let script = format!(
            r#"#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "{log}"
if [[ "${{1:-}}" == "loop" && "${{2:-}}" == "new" ]]; then
  mkdir -p .loops/workflows
  name="${{5}}"
  printf 'name = "%s"\n[[stages]]\nrole = "worker"\n' "$name" > ".loops/workflows/$name.toml"
  exit 0
fi
exit 1
"#,
            log = args_log.display()
        );
        fs::write(&fake_bin, script).unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: fake_bin.to_string_lossy().to_string(),
        };
        let created = adapter
            .create_workflow(
                &ws,
                "boss-fight",
                &["worker".to_string(), "reviewer".to_string()],
                Some("Boss AI loop"),
            )
            .unwrap();
        assert_eq!(created.name, "boss-fight");
        assert_eq!(created.source, "local");

        let logged = fs::read_to_string(&args_log).unwrap();
        assert!(logged.contains("loop new --stages worker,reviewer boss-fight"));

        let generated = fs::read_to_string(ws.join(".loops/workflows/boss-fight.toml")).unwrap();
        assert!(generated.contains("Boss AI loop"));
    }

    #[test]
    fn contextualized_prompt_includes_branch_workflows_and_hub_capabilities() {
        let env = AmbientEnvelope {
            user_message: "Create a card for jump physics".to_string(),
            active_context: ActiveContext {
                focused_panel: Some("kanban".to_string()),
                open_tabs: vec![],
                dirty_files: vec![],
                latest_loop: None,
                current_branch: Some("feat/combat".to_string()),
                available_workflows: vec![
                    "fast-worker-reviewer".to_string(),
                    "combat-loop".to_string(),
                ],
                ..Default::default()
            },
            one_shot_attachments: vec![],
        };
        let prompt = ProcessPiAdapter::build_contextualized_prompt(&env);
        assert!(prompt.contains("current_branch: feat/combat"));
        assert!(prompt.contains("available_workflows: fast-worker-reviewer, combat-loop"));
        assert!(prompt.contains("[Hub Capabilities]"));
        assert!(prompt.contains("kanban_create_cards"));
        assert!(prompt.contains("dispatch_loop"));
        assert!(prompt.ends_with("Create a card for jump physics"));
    }

    #[test]
    fn parse_workflow_toml_derives_missing_stage_ids_and_defaults() {
        let dir = TempDir::new().unwrap();
        let wf_dir = dir.path().join(".loops/workflows");
        fs::create_dir_all(&wf_dir).unwrap();
        fs::write(
            wf_dir.join("dup-stages.toml"),
            r#"name = "dup-stages"
description = "Repeated worker"

[[stages]]
role = "worker"

[[stages]]
role = "worker"

[[stages]]
role = "reviewer"
"#,
        )
        .unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: "__nonexistent_tchelvis_bin__".to_string(),
        };
        let workflows = adapter.list_workflows(dir.path()).unwrap();
        let dup = workflows.iter().find(|w| w.name == "dup-stages").unwrap();
        assert_eq!(
            dup.stages.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["worker", "worker-2", "reviewer"]
        );
        assert!(dup.stages[0].edits);
        assert!(dup.stages[1].edits);
        assert!(!dup.stages[2].edits);
        assert!(dup.stages[2].verdict_gate);
    }

    #[test]
    fn list_workflows_respects_local_over_preset_precedence() {
        let dir = TempDir::new().unwrap();
        let wf_dir = dir.path().join(".loops/workflows");
        fs::create_dir_all(&wf_dir).unwrap();
        fs::write(
            wf_dir.join("fast-worker-reviewer.toml"),
            r#"name = "fast-worker-reviewer"
description = "Local override"

[[stages]]
id = "plan"
role = "planner"

[[stages]]
id = "implement"
role = "worker"
edits = true

[[stages]]
id = "audit"
role = "critic"
verdict_gate = true
"#,
        )
        .unwrap();

        let fake_bin = dir.path().join("fake-tchelvis-prec");
        fs::write(
            &fake_bin,
            r#"#!/usr/bin/env bash
if [[ "${1:-}" == "loop" && "${2:-}" == "list" ]]; then
  printf "fast-worker-reviewer\t[preset] — Implementa e revisa\n"
  exit 0
fi
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: fake_bin.to_string_lossy().to_string(),
        };
        let workflows = adapter.list_workflows(dir.path()).unwrap();
        let fwr: Vec<_> = workflows
            .iter()
            .filter(|w| w.name == "fast-worker-reviewer")
            .collect();
        assert_eq!(fwr.len(), 1);
        assert_eq!(fwr[0].source, "local");
        assert_eq!(fwr[0].description, "Local override");
        assert_eq!(
            fwr[0].stages.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["plan", "implement", "audit"]
        );
    }

    #[test]
    fn inspect_workflow_parses_configured_models_and_missing_defaults_non_fatal() {
        let dir = TempDir::new().unwrap();
        let fake_bin = dir.path().join("fake-tchelvis-models");
        fs::write(
            &fake_bin,
            r#"#!/usr/bin/env bash
if [[ "${1:-}" == "loop" && "${2:-}" == "models" && "${3:-}" == "designer-worker-reviewer" ]]; then
  cat <<'EOF'
Modelos efetivos de 'designer-worker-reviewer':
  design (designer): pi:opencode-go/deepseek-v4.1-flash — origem: projeto (.loops/models.toml padrão) [repositório]
  implement (worker): pi:opencode-go/deepseek-v4.1-flash — origem: global (~/.config/tchelvis/loops.toml)
  review (reviewer): pi:opencode-go/hy4-flash-free — origem: projeto (.loops/models.toml padrão) [repositório]
Confirmação pendente para este repositório: rode 'tchelvis loop models confirm designer-worker-reviewer'.
EOF
  exit 0
fi
if [[ "${1:-}" == "loop" && "${2:-}" == "models" && "${3:-}" == "planner-worker-tester-critic" ]]; then
  cat >&2 <<'EOF'
Erro: etapa 'plan': provider ausente e sem padrão em [defaults.planner] para o role 'planner'
etapa 'implement': provider ausente e sem padrão em [defaults.worker] para o role 'worker'
etapa 'test': provider ausente e sem padrão em [defaults.tester] para o role 'tester'
etapa 'audit': provider ausente e sem padrão em [defaults.critic] para o role 'critic'
EOF
  exit 2
fi
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: fake_bin.to_string_lossy().to_string(),
        };

        let ok_details = adapter
            .inspect_workflow(dir.path(), "designer-worker-reviewer")
            .unwrap();
        assert!(ok_details.models_configured);
        assert!(ok_details.pending_confirmation);
        assert_eq!(ok_details.workflow.stages.len(), 3);
        assert_eq!(
            ok_details.workflow.stages[0].default_model.as_deref(),
            Some("pi:opencode-go/deepseek-v4.1-flash")
        );
        assert_eq!(
            ok_details.workflow.stages[2].default_model.as_deref(),
            Some("pi:opencode-go/hy4-flash-free")
        );

        let missing_details = adapter
            .inspect_workflow(dir.path(), "planner-worker-tester-critic")
            .unwrap();
        assert!(!missing_details.models_configured);
        assert!(!missing_details.pending_confirmation);
        assert_eq!(missing_details.workflow.stages.len(), 4);
        assert!(missing_details.workflow.stages.iter().all(|s| s.default_model.is_none()));
        assert_eq!(missing_details.warnings.len(), 4);
    }

    #[test]
    fn check_loop_passes_live_flag_and_confirm_models_runs_confirm() {
        let dir = TempDir::new().unwrap();
        let args_log = dir.path().join("args.log");
        let fake_bin = dir.path().join("fake-tchelvis-live");
        fs::write(
            &fake_bin,
            format!(
                r#"#!/usr/bin/env bash
echo "$*" >> "{log}"
if [[ "${{1:-}}" == "loop" && "${{2:-}}" == "check" ]]; then
  echo "auto_approve_in_sandbox = true"
  exit 0
fi
if [[ "${{1:-}}" == "loop" && "${{2:-}}" == "models" && "${{3:-}}" == "confirm" ]]; then
  echo "Confirmado workflow ${{4}}"
  exit 0
fi
exit 1
"#,
                log = args_log.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let adapter = DefaultTchelvisAdapter {
            bin_name: fake_bin.to_string_lossy().to_string(),
        };

        let res = adapter
            .check_loop(
                dir.path(),
                "fast-worker-reviewer",
                &["implement=pi:opencode-go/deepseek-v4.1-flash".to_string()],
                true,
            )
            .unwrap();
        assert!(res.ok);

        let confirm_msg = adapter
            .confirm_workflow_models(dir.path(), "fast-worker-reviewer")
            .unwrap();
        assert!(confirm_msg.contains("Confirmado"));

        let logged = fs::read_to_string(&args_log).unwrap();
        assert!(logged.contains("loop check fast-worker-reviewer --live --use implement=pi:opencode-go/deepseek-v4.1-flash")
            || logged.contains("--live"));
        assert!(logged.contains("loop models confirm fast-worker-reviewer"));
    }

    #[test]
    fn parse_tchelvis_version_output_handles_nightly_stable_and_malformed() {
        assert_eq!(
            parse_tchelvis_version_output("tchelvis 0.2.0 (nightly 0a21cc7)\n"),
            (
                Some("0.2.0".to_string()),
                Some("nightly".to_string()),
                Some("0a21cc7".to_string())
            )
        );
        assert_eq!(
            parse_tchelvis_version_output("tchelvis 0.2.0"),
            (Some("0.2.0".to_string()), None, None)
        );
        assert_eq!(parse_tchelvis_version_output(""), (None, None, None));
        assert_eq!(parse_tchelvis_version_output("other 1.2.3"), (None, None, None));
        assert_eq!(parse_tchelvis_version_output("tchelvis"), (None, None, None));
    }

    #[test]
    fn sync_tchelvis_loop_in_auto_updates_and_persists_state_when_idle() {
        let dir = tempfile::tempdir().unwrap();
        let ws = dir.path().join("ws");
        let cfg = dir.path().join("cfg");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&cfg).unwrap();

        // Seed an older synced version in tchelvis-loop-state.json
        let seed_state = serde_json::json!({
            "synced_version": "0.1.0",
            "synced_commit": "old1111",
            "channel": "nightly",
            "synced_at": "2026-01-01T00:00:00Z",
            "workflows": []
        });
        write_json_atomic(&cfg.join(TCHELVIS_LOOP_STATE_FILE), &seed_state, 0o600).unwrap();

        let version_marker = dir.path().join("updated_marker");
        let fake_bin = dir.path().join("tchelvis");
        let script = format!(
            "#!/usr/bin/env bash\n\
             set -euo pipefail\n\
             if [ \"$1\" = \"--version\" ]; then\n\
               if [ -f \"{marker}\" ]; then\n\
                 echo \"tchelvis 0.3.0 (nightly new9999)\"\n\
               else\n\
                 echo \"tchelvis 0.2.0 (nightly mid2222)\"\n\
               fi\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"update\" ] && [ \"${{2:-}}\" = \"--check\" ]; then\n\
               echo '{{\"current_version\":\"0.2.0\",\"current_commit\":\"mid2222\",\"channel\":\"nightly\",\"latest_version\":\"0.3.0\",\"latest_commit\":\"new9999\",\"update_available\":true}}'\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"update\" ] && [ \"${{2:-}}\" = \"--no-setup\" ]; then\n\
               touch \"{marker}\"\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"loop\" ] && [ \"${{2:-}}\" = \"list\" ]; then\n\
               printf \"fast-worker-reviewer\\t[preset] Fast loop\\n\"\n\
               printf \"critic-loop\\t[preset] Critic loop\\n\"\n\
               exit 0\n\
             fi\n\
             exit 1\n",
            marker = version_marker.display()
        );
        fs::write(&fake_bin, script).unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let status = sync_tchelvis_loop_in(Some(&fake_bin), Some(&ws), &cfg, true, false).unwrap();
        assert!(status.tchelvis_available);
        assert!(status.auto_updated);
        assert!(!status.update_available);
        assert!(status.internal_loop_synced);
        assert_eq!(status.installed_version.as_deref(), Some("0.3.0"));
        assert_eq!(status.installed_commit.as_deref(), Some("new9999"));
        assert_eq!(status.internal_synced_version.as_deref(), Some("0.3.0"));
        assert_eq!(status.internal_synced_commit.as_deref(), Some("new9999"));
        assert_eq!(status.workflows_count, 2);

        let persisted = read_tchelvis_loop_state(&cfg);
        assert_eq!(persisted.synced_version.as_deref(), Some("0.3.0"));
        assert_eq!(persisted.workflows.len(), 2);
        assert_eq!(persisted.workflows[0].name, "fast-worker-reviewer");
    }

    #[test]
    fn sync_tchelvis_loop_in_defers_update_when_loops_running_and_handles_missing_binary() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("cfg");
        fs::create_dir_all(&cfg).unwrap();

        let update_marker = dir.path().join("should_not_exist");
        let fake_bin = dir.path().join("tchelvis");
        let script = format!(
            "#!/usr/bin/env bash\n\
             set -euo pipefail\n\
             if [ \"$1\" = \"--version\" ]; then\n\
               echo \"tchelvis 0.2.0 (nightly abc1234)\"\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"update\" ] && [ \"${{2:-}}\" = \"--check\" ]; then\n\
               echo '{{\"current_version\":\"0.2.0\",\"current_commit\":\"abc1234\",\"channel\":\"nightly\",\"latest_version\":\"0.3.0\",\"latest_commit\":\"def5678\",\"update_available\":true}}'\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"update\" ] && [ \"${{2:-}}\" = \"--no-setup\" ]; then\n\
               touch \"{marker}\"\n\
               exit 0\n\
             fi\n\
             if [ \"$1\" = \"loop\" ] && [ \"${{2:-}}\" = \"list\" ]; then\n\
               printf \"fast-worker-reviewer\\t[preset] Fast loop\\n\"\n\
               exit 0\n\
             fi\n\
             exit 1\n",
            marker = update_marker.display()
        );
        fs::write(&fake_bin, script).unwrap();
        fs::set_permissions(&fake_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let status = sync_tchelvis_loop_in(Some(&fake_bin), None, &cfg, true, true).unwrap();
        assert!(status.tchelvis_available);
        assert!(status.update_available);
        assert!(!status.auto_updated);
        assert!(!update_marker.exists());
        assert!(status.message.contains("deferred"));
        assert!(status.internal_loop_synced);
        assert_eq!(status.workflows_count, 1);

        // Missing binary preserves synced metadata and reports unavailable
        let missing = sync_tchelvis_loop_in(None, None, &cfg, true, false).unwrap();
        assert!(!missing.tchelvis_available);
        assert!(!missing.internal_loop_synced);
        assert_eq!(missing.internal_synced_version.as_deref(), Some("0.2.0"));
        assert_eq!(missing.internal_synced_commit.as_deref(), Some("abc1234"));
        assert_eq!(missing.workflows_count, 1);
    }

    #[test]
    fn discover_provider_models_probes_cli_config_and_merges_fallback() {
        let dir = tempfile::tempdir().unwrap();
        let pi_dir = dir.path().join("pi-agent");
        let home_dir = dir.path().join("home");
        fs::create_dir_all(&pi_dir).unwrap();
        fs::create_dir_all(home_dir.join(".config/opencode")).unwrap();

        fs::write(
            pi_dir.join("settings.json"),
            r#"{"defaultProvider":"anthropic","defaultModel":"claude-sonnet-4-5"}"#,
        )
        .unwrap();
        fs::write(
            home_dir.join(".config/opencode/opencode.json"),
            r#"{"model":"openai/gpt-5-mini"}"#,
        )
        .unwrap();

        let fake_opencode = dir.path().join("fake-opencode");
        fs::write(
            &fake_opencode,
            "#!/usr/bin/env bash\n\
             if [ \"${1:-}\" = \"models\" ]; then\n\
               printf \"anthropic/claude-opus-4-1\\nopenai/gpt-5\\n\"\n\
               exit 0\n\
             fi\n\
             exit 1\n",
        )
        .unwrap();
        fs::set_permissions(&fake_opencode, fs::Permissions::from_mode(0o755)).unwrap();

        let oc = discover_provider_models_in("opencode", Some(&fake_opencode), &pi_dir, &home_dir)
            .unwrap();
        assert_eq!(oc.source, "hybrid");
        assert!(oc.cli_available);
        assert!(oc.models.contains(&"openai/gpt-5-mini".to_string()));
        assert!(oc.models.contains(&"anthropic/claude-opus-4-1".to_string()));
        assert!(oc.models.contains(&"openai/gpt-5".to_string()));

        // Missing CLI still returns curated fallback models cleanly
        let claude =
            discover_provider_models_in("claude", None, &pi_dir, &home_dir).unwrap();
        assert!(!claude.models.is_empty());
        assert!(claude.models.contains(&"sonnet".to_string()));

        // tchelvis config.toml models are discovered for claude and pi without spawning `claude models`
        fs::create_dir_all(home_dir.join(".config/tchelvis")).unwrap();
        fs::write(
            home_dir.join(".config/tchelvis/config.toml"),
            r#"
[models]
worker = "pi:opencode-go/deepseek-v4.1-flash:high"
reviewer = "claude:claude-sonnet-5-5"
"#,
        )
        .unwrap();
        fs::write(
            pi_dir.join("models.json"),
            r#"{"providers":{"opencode-go":{"models":[{"id":"qwen3-coder"}]}}}"#,
        )
        .unwrap();

        let claude_cfg =
            discover_provider_models_in("claude", None, &pi_dir, &home_dir).unwrap();
        assert_eq!(claude_cfg.source, "config");
        assert!(claude_cfg.models.contains(&"claude-sonnet-5-5".to_string()));

        let pi_cfg = discover_provider_models_in("pi", None, &pi_dir, &home_dir).unwrap();
        assert!(pi_cfg
            .models
            .contains(&"pi:opencode-go/deepseek-v4.1-flash:high".to_string()));
        assert!(pi_cfg.models.contains(&"pi:opencode-go/qwen3-coder".to_string()));
    }

    #[test]
    fn resume_loop_reads_original_spec_and_restarts_escalated_run() {
        let dir = tempfile::tempdir().unwrap();
        let run_dir = dir.path().join(".loops/runs/run-esc-1");
        fs::create_dir_all(&run_dir).unwrap();
        fs::write(run_dir.join("input.md"), "# Fix dash collision\n\nHandle wall corners.").unwrap();
        fs::write(
            run_dir.join("state.json"),
            r#"{
              "schema_version": 1,
              "run_id": "run-esc-1",
              "workflow": "fast-worker-reviewer",
              "status": "ESCALATE",
              "current_cycle": 3,
              "max_cycles": 3,
              "error": "ESCALATE on cycle 3"
            }"#,
        )
        .unwrap();

        let adapter = DefaultTchelvisAdapter::new("nonexistent-tchelvis-bin");
        let spec = adapter.read_loop_spec(dir.path(), "run-esc-1").unwrap();
        assert!(spec.contains("Fix dash collision"));

        let resumed = adapter
            .resume_loop(
                dir.path(),
                "run-esc-1",
                Some("Use swept AABB before applying i-frames"),
                &DispatchLoopOptions::default(),
                None,
            )
            .unwrap();
        assert_eq!(resumed.workflow, "fast-worker-reviewer");
        assert_eq!(resumed.title, "Fix dash collision");
        assert_eq!(resumed.resumed_from.as_deref(), Some("run-esc-1"));
    }

    #[test]
    fn pi_cancellation_handle_tracks_state_without_locks() {
        let handle = PiCancellationHandle::new();
        let cloned = handle.clone();
        assert!(!handle.is_cancelled());
        assert!(!cloned.is_cancelled());

        handle.reset_for_new_turn();
        assert!(!handle.is_cancelled());
        handle.set_active_pgid(0);
        cloned.cancel();
        assert!(handle.is_cancelled());
        assert!(handle.cancel_flag_arc().load(Ordering::SeqCst));

        handle.clear_active_pgid();
        handle.reset_for_new_turn();
        assert!(!handle.is_cancelled());
        assert!(!cloned.is_cancelled());
    }

    #[test]
    fn reset_pi_session_archives_jsonl_files_for_fresh_chat() {
        let dir = tempfile::tempdir().unwrap();
        let session_dir = dir.path().join(".hub/pi-session");
        fs::create_dir_all(&session_dir).unwrap();
        fs::write(session_dir.join("turn-1.jsonl"), "{\"role\":\"user\"}\n").unwrap();
        fs::write(session_dir.join("turn-2.jsonl"), "{\"role\":\"assistant\"}\n").unwrap();
        fs::write(session_dir.join("readme.txt"), "keep").unwrap();

        let archived = reset_pi_session(dir.path()).unwrap();
        assert_eq!(archived, 2);
        assert!(!session_dir.join("turn-1.jsonl").exists());
        assert!(!session_dir.join("turn-2.jsonl").exists());
        assert!(session_dir.join("readme.txt").exists());

        let archive_dir = session_dir.join("archive");
        let archived_count = fs::read_dir(&archive_dir)
            .unwrap()
            .filter_map(Result::ok)
            .count();
        assert_eq!(archived_count, 2);

        // Calling reset again when already empty is idempotent
        assert_eq!(reset_pi_session(dir.path()).unwrap(), 0);
    }
}
