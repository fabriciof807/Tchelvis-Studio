use crate::compositor::CompositorAdapter;
use crate::sidecar::find_binary_in_path;
use crate::types::{CaptureResult, PreviewStatus};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_LOG_LINES: usize = 200;
const SKIP_SCAN_DIRS: &[&str] = &["node_modules", "target", "dist", "build"];

/// Resolves the Godot binary from `GODOT_BIN` or `$PATH` (`godot`, `godot4`, `godot-mono`).
pub fn resolve_godot_binary() -> Option<PathBuf> {
    if let Ok(env_bin) = std::env::var("GODOT_BIN") {
        let trimmed = env_bin.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
            if let Some(found) = find_binary_in_path(trimmed) {
                return Some(found);
            }
        }
    }
    for candidate in ["godot", "godot4", "godot-mono"] {
        if let Some(found) = find_binary_in_path(candidate) {
            return Some(found);
        }
    }
    None
}

fn should_skip_scan_dir(name: &str) -> bool {
    name.starts_with('.') || SKIP_SCAN_DIRS.contains(&name)
}

fn sorted_visible_subdirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut subdirs: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if !path.is_dir() {
                return None;
            }
            let name = e.file_name();
            let name_str = name.to_string_lossy();
            if should_skip_scan_dir(&name_str) {
                return None;
            }
            Some(path)
        })
        .collect();
    subdirs.sort();
    subdirs
}

fn shallow_find_project_dir(base: &Path, matches: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let depth1 = sorted_visible_subdirs(base);
    for dir in &depth1 {
        if matches(dir) {
            return Some(dir.clone());
        }
    }
    for dir in &depth1 {
        for subdir in sorted_visible_subdirs(dir) {
            if matches(&subdir) {
                return Some(subdir);
            }
        }
    }
    None
}

/// Resolves a Godot project directory containing `project.godot`.
pub fn resolve_godot_project_dir(base: &Path, configured_game_dir: &str) -> Option<PathBuf> {
    if base.join("project.godot").is_file() {
        return Some(base.to_path_buf());
    }
    if !configured_game_dir.is_empty() && configured_game_dir != "." {
        let configured = base.join(configured_game_dir);
        if configured.join("project.godot").is_file() {
            return Some(configured);
        }
    }
    shallow_find_project_dir(base, |dir| dir.join("project.godot").is_file())
}

fn has_web_dev_script(dir: &Path) -> bool {
    let pkg_path = dir.join("package.json");
    if !pkg_path.is_file() {
        return false;
    }
    let Ok(raw) = fs::read_to_string(&pkg_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    val.get("scripts")
        .and_then(|s| s.get("dev"))
        .and_then(|d| d.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

/// Resolves a Web/Vite project directory containing `package.json` with a `"dev"` script.
pub fn resolve_web_project_dir(base: &Path, configured_game_dir: &str) -> Option<PathBuf> {
    if !configured_game_dir.is_empty() && configured_game_dir != "." {
        let configured = base.join(configured_game_dir);
        if has_web_dev_script(&configured) {
            return Some(configured);
        }
    }
    if has_web_dev_script(base) {
        return Some(base.to_path_buf());
    }
    shallow_find_project_dir(base, has_web_dev_script)
}

/// Allocates a free ephemeral TCP port on `127.0.0.1:0`.
pub fn allocate_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("failed to bind ephemeral port: {e}"))?;
    let addr = listener
        .local_addr()
        .map_err(|e| format!("failed to read local_addr: {e}"))?;
    Ok(addr.port())
}

/// Polls `GET http://127.0.0.1:<port>/` until a `200` HTTP response is received or `timeout` expires.
pub fn wait_for_http_ok(port: u16, timeout: Duration) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    let addr = format!("127.0.0.1:{port}");
    while Instant::now() < deadline {
        if let Ok(mut stream) = TcpStream::connect_timeout(
            &addr.parse().map_err(|e| format!("invalid addr: {e}"))?,
            Duration::from_millis(200),
        ) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let req = format!("GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
            if stream.write_all(req.as_bytes()).is_ok() {
                let mut buf = [0u8; 256];
                if let Ok(n) = stream.read(&mut buf) {
                    let resp = String::from_utf8_lossy(&buf[..n]);
                    if resp.starts_with("HTTP/1.1 200") || resp.starts_with("HTTP/1.0 200") {
                        return Ok(());
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(format!(
        "preview HTTP healthcheck timed out on http://{addr}/ after {}ms",
        timeout.as_millis()
    ))
}

/// Syncs `<root>/<game_dir>/.godot/imported` into `<worktree>/<game_dir>/.godot/imported`
/// using `cp --reflink=auto -r` when `<worktree>/<game_dir>/.godot` does not yet exist.
pub fn sync_godot_imported_cache(
    workspace_root: &Path,
    worktree_root: &Path,
    game_dir: &str,
) -> Result<bool, String> {
    let dst_godot = worktree_root.join(game_dir).join(".godot");
    if dst_godot.exists() {
        return Ok(false);
    }
    let src_imported = workspace_root.join(game_dir).join(".godot/imported");
    if !src_imported.exists() {
        return Ok(false);
    }
    fs::create_dir_all(&dst_godot)
        .map_err(|e| format!("failed to create {}: {e}", dst_godot.display()))?;
    let status = Command::new("cp")
        .args(["--reflink=auto", "-r"])
        .arg(&src_imported)
        .arg(&dst_godot)
        .status()
        .map_err(|e| format!("failed to run cp --reflink=auto: {e}"))?;
    if !status.success() {
        return Err(format!("cp --reflink=auto exited with {status}"));
    }
    Ok(true)
}

struct ActivePreview {
    mode: String,
    engine: String,
    port: Option<u16>,
    url: Option<String>,
    worktree_path: Option<String>,
    project_dir: Option<String>,
    child: Child,
    log_tail: Arc<Mutex<VecDeque<String>>>,
}

/// Manages the lifecycle of the local Vite or Godot preview process.
pub struct PreviewManager {
    active: Option<ActivePreview>,
}

impl Default for PreviewManager {
    fn default() -> Self {
        Self { active: None }
    }
}

impl PreviewManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn status(&mut self, compositor: &dyn CompositorAdapter) -> PreviewStatus {
        if let Some(ref mut p) = self.active {
            if let Ok(Some(_)) = p.child.try_wait() {
                self.active = None;
            }
        }
        let degraded_reason = compositor.degraded_reason();
        let compositor_available = degraded_reason.is_none();
        match &self.active {
            Some(p) => {
                let logs = p
                    .log_tail
                    .lock()
                    .map(|q| q.iter().cloned().collect())
                    .unwrap_or_default();
                PreviewStatus {
                    running: true,
                    mode: p.mode.clone(),
                    engine: p.engine.clone(),
                    port: p.port,
                    url: p.url.clone(),
                    pid: Some(p.child.id()),
                    worktree_path: p.worktree_path.clone(),
                    project_dir: p.project_dir.clone(),
                    compositor_available,
                    can_capture: compositor_available,
                    degraded_reason,
                    logs,
                }
            }
            None => PreviewStatus {
                running: false,
                mode: "idle".to_string(),
                engine: "none".to_string(),
                port: None,
                url: None,
                pid: None,
                worktree_path: None,
                project_dir: None,
                compositor_available,
                can_capture: false,
                degraded_reason,
                logs: Vec::new(),
            },
        }
    }

    pub fn start_web(
        &mut self,
        mode: &str,
        workspace_root: &Path,
        worktree_path: Option<&Path>,
        game_dir: &str,
        timeout: Duration,
        compositor: &dyn CompositorAdapter,
    ) -> Result<PreviewStatus, String> {
        self.stop();
        let base = worktree_path.unwrap_or(workspace_root);
        let project_dir = resolve_web_project_dir(base, game_dir).ok_or_else(|| {
            format!(
                "no web project (package.json with \"dev\" script) found in {}",
                base.display()
            )
        })?;

        let port = allocate_free_port()?;
        let npm_bin = find_binary_in_path("npm").ok_or("`npm` not found in $PATH")?;

        let mut cmd = Command::new(npm_bin);
        cmd.current_dir(&project_dir)
            .args([
                "run",
                "dev",
                "--",
                "--port",
                &port.to_string(),
                "--strictPort",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn Vite preview: {e}"))?;
        let log_tail = attach_log_readers(&mut child);

        if let Err(err) = wait_for_http_ok(port, timeout) {
            terminate_process_group(&mut child);
            return Err(err);
        }

        let url = format!("http://127.0.0.1:{port}/");
        self.active = Some(ActivePreview {
            mode: mode.to_string(),
            engine: "web".to_string(),
            port: Some(port),
            url: Some(url),
            worktree_path: worktree_path.map(|p| p.to_string_lossy().to_string()),
            project_dir: Some(project_dir.to_string_lossy().to_string()),
            child,
            log_tail,
        });
        Ok(self.status(compositor))
    }

    pub fn start_godot(
        &mut self,
        mode: &str,
        workspace_root: &Path,
        worktree_path: Option<&Path>,
        game_dir: &str,
        width: u32,
        height: u32,
        compositor: &dyn CompositorAdapter,
    ) -> Result<PreviewStatus, String> {
        self.stop();
        let base = worktree_path.unwrap_or(workspace_root);
        let project_dir = resolve_godot_project_dir(base, game_dir).ok_or_else(|| {
            format!(
                "no Godot project (project.godot) found in {}",
                base.display()
            )
        })?;

        let godot_bin = resolve_godot_binary().ok_or(
            "`godot` binary not found in $PATH (checked GODOT_BIN, godot, godot4, godot-mono)",
        )?;

        if let Some(wt) = worktree_path {
            let rel_game_dir = project_dir
                .strip_prefix(wt)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let copied = sync_godot_imported_cache(workspace_root, wt, &rel_game_dir)?;
            if copied {
                let _ = Command::new(&godot_bin)
                    .current_dir(&project_dir)
                    .arg("--headless")
                    .arg("--path")
                    .arg(&project_dir)
                    .arg("--import")
                    .status();
            }
        }

        let res = format!("{width}x{height}");
        let mut cmd = Command::new(&godot_bin);
        cmd.current_dir(&project_dir)
            .arg("--path")
            .arg(&project_dir)
            .arg("--windowed")
            .arg("--resolution")
            .arg(&res)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn Godot preview: {e}"))?;
        let pid = child.id();
        let log_tail = attach_log_readers(&mut child);

        thread::sleep(Duration::from_millis(150));
        if let Ok(Some(exit_status)) = child.try_wait() {
            if !exit_status.success() {
                let tail: Vec<String> = log_tail
                    .lock()
                    .map(|q| q.iter().cloned().collect())
                    .unwrap_or_default();
                let detail = tail.join("\n");
                return Err(if detail.is_empty() {
                    format!("Godot preview exited immediately with {exit_status}")
                } else {
                    format!("Godot preview exited immediately with {exit_status}: {detail}")
                });
            }
        }

        let _ = compositor.float_and_center_pid(pid, width, height);

        self.active = Some(ActivePreview {
            mode: mode.to_string(),
            engine: "godot".to_string(),
            port: None,
            url: None,
            worktree_path: worktree_path.map(|p| p.to_string_lossy().to_string()),
            project_dir: Some(project_dir.to_string_lossy().to_string()),
            child,
            log_tail,
        });
        Ok(self.status(compositor))
    }

    pub fn stop(&mut self) {
        if let Some(mut active) = self.active.take() {
            terminate_process_group(&mut active.child);
        }
    }

    pub fn capture(
        &self,
        workspace_root: &Path,
        compositor: &dyn CompositorAdapter,
    ) -> Result<CaptureResult, String> {
        let Some(active) = &self.active else {
            return Err("no active preview running".to_string());
        };
        let log_tail: Vec<String> = active
            .log_tail
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default();

        let captures_dir = workspace_root.join(".hub/captures");
        fs::create_dir_all(&captures_dir)
            .map_err(|e| format!("failed to create .hub/captures: {e}"))?;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let rel_path = format!(".hub/captures/preview-{ts}.png");
        let abs_path: PathBuf = workspace_root.join(&rel_path);

        match compositor.capture_pid_region(active.child.id(), &abs_path) {
            Ok(()) => Ok(CaptureResult {
                image_path: Some(rel_path),
                log_tail,
                error: None,
            }),
            Err(err) => Ok(CaptureResult {
                image_path: None,
                log_tail,
                error: Some(err),
            }),
        }
    }
}

impl Drop for PreviewManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn attach_log_readers(child: &mut Child) -> Arc<Mutex<VecDeque<String>>> {
    let buf = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES)));
    if let Some(stdout) = child.stdout.take() {
        let b = Arc::clone(&buf);
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                push_log_line(&b, line);
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let b = Arc::clone(&buf);
        thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                push_log_line(&b, line);
            }
        });
    }
    buf
}

fn push_log_line(buf: &Arc<Mutex<VecDeque<String>>>, line: String) {
    if let Ok(mut q) = buf.lock() {
        if q.len() >= MAX_LOG_LINES {
            q.pop_front();
        }
        q.push_back(line);
    }
}

fn terminate_process_group(child: &mut Child) {
    let pid = child.id() as libc::pid_t;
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn allocate_free_port_and_http_healthcheck_work() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let handle = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
            }
        });

        wait_for_http_ok(port, Duration::from_secs(2)).unwrap();
        handle.join().unwrap();

        let free_port = allocate_free_port().unwrap();
        assert!(free_port > 0);
    }

    #[test]
    fn sync_godot_imported_cache_copies_when_absent() {
        let root = TempDir::new().unwrap();
        let wt = TempDir::new().unwrap();
        let src_imp = root.path().join("game/.godot/imported");
        fs::create_dir_all(&src_imp).unwrap();
        fs::write(src_imp.join("tex.ctex"), b"ctex").unwrap();
        fs::create_dir_all(wt.path().join("game")).unwrap();

        let copied = sync_godot_imported_cache(root.path(), wt.path(), "game").unwrap();
        assert!(copied);
        assert!(wt.path().join("game/.godot/imported/tex.ctex").exists());

        // Second call is a no-op because .godot already exists
        let copied_again = sync_godot_imported_cache(root.path(), wt.path(), "game").unwrap();
        assert!(!copied_again);
    }

    #[test]
    fn resolve_godot_project_dir_handles_root_configured_nested_and_missing() {
        // 1. Root project.godot
        let root_ws = TempDir::new().unwrap();
        fs::write(root_ws.path().join("project.godot"), "[application]\n").unwrap();
        assert_eq!(
            resolve_godot_project_dir(root_ws.path(), "game"),
            Some(root_ws.path().to_path_buf())
        );

        // 2. Configured game_dir/project.godot
        let cfg_ws = TempDir::new().unwrap();
        fs::create_dir_all(cfg_ws.path().join("game")).unwrap();
        fs::write(cfg_ws.path().join("game/project.godot"), "[application]\n").unwrap();
        assert_eq!(
            resolve_godot_project_dir(cfg_ws.path(), "game"),
            Some(cfg_ws.path().join("game"))
        );

        // 3. Nested subdir (depth 2) and skips hidden/ignored dirs
        let nested_ws = TempDir::new().unwrap();
        fs::create_dir_all(nested_ws.path().join(".git")).unwrap();
        fs::write(nested_ws.path().join(".git/project.godot"), "ignored").unwrap();
        fs::create_dir_all(nested_ws.path().join("node_modules/pkg")).unwrap();
        fs::write(
            nested_ws.path().join("node_modules/pkg/project.godot"),
            "ignored",
        )
        .unwrap();
        fs::create_dir_all(nested_ws.path().join("client/godot")).unwrap();
        fs::write(
            nested_ws.path().join("client/godot/project.godot"),
            "[application]\n",
        )
        .unwrap();
        assert_eq!(
            resolve_godot_project_dir(nested_ws.path(), "game"),
            Some(nested_ws.path().join("client/godot"))
        );

        // 4. Missing
        let empty_ws = TempDir::new().unwrap();
        assert_eq!(resolve_godot_project_dir(empty_ws.path(), "game"), None);
    }

    #[test]
    fn resolve_web_project_dir_checks_dev_script() {
        // Root without dev script, nested with dev script
        let ws = TempDir::new().unwrap();
        fs::write(ws.path().join("package.json"), r#"{"name":"root"}"#).unwrap();
        fs::create_dir_all(ws.path().join("web")).unwrap();
        fs::write(
            ws.path().join("web/package.json"),
            r#"{"scripts":{"dev":"vite"}}"#,
        )
        .unwrap();
        assert_eq!(
            resolve_web_project_dir(ws.path(), "game"),
            Some(ws.path().join("web"))
        );

        // Configured dir preferred over root
        let ws2 = TempDir::new().unwrap();
        fs::write(
            ws2.path().join("package.json"),
            r#"{"scripts":{"dev":"vite"}}"#,
        )
        .unwrap();
        fs::create_dir_all(ws2.path().join("game")).unwrap();
        fs::write(
            ws2.path().join("game/package.json"),
            r#"{"scripts":{"dev":"vite"}}"#,
        )
        .unwrap();
        assert_eq!(
            resolve_web_project_dir(ws2.path(), "game"),
            Some(ws2.path().join("game"))
        );
    }
}
