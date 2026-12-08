use crate::fs_watcher::parse_loop_run_state;
use crate::types::{
    GitBranchDiffResult, GitBranchFileChange, GitBranchInfo, GitBranchListResult, GitCommitResult,
    GitDeleteBranchResult, GitSwitchBranchResult, LoopRunState, MergeCheckResult, MergeResult,
};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn run_git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .map_err(|e| format!("failed to run git {:?}: {e}", args))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(format!(
            "git {:?} failed ({}): {} {}",
            args,
            out.status,
            stderr.trim(),
            stdout.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn validate_run_id(run_id: &str) -> Result<(), String> {
    if run_id.is_empty() || run_id.contains('/') || run_id.contains('\\') || run_id.contains("..") {
        return Err(format!("invalid run_id: {run_id}"));
    }
    Ok(())
}

fn branch_exists(workspace_root: &Path, branch: &str) -> bool {
    let ref_name = format!("refs/heads/{branch}");
    run_git(workspace_root, &["show-ref", "--verify", "--quiet", &ref_name]).is_ok()
}

/// Resolves `default_branch`: if `refs/heads/<default_branch>` does not exist,
/// falls back to the repository's current checked-out branch (`HEAD`).
pub fn resolve_default_branch(workspace_root: &Path, default_branch: &str) -> Result<String, String> {
    if !default_branch.trim().is_empty() && branch_exists(workspace_root, default_branch) {
        return Ok(default_branch.to_string());
    }
    let current = run_git(workspace_root, &["rev-parse", "--abbrev-ref", "HEAD"])?
        .trim()
        .to_string();
    if current.is_empty() || current == "HEAD" {
        return Err(format!(
            "default branch '{default_branch}' not found and HEAD is detached"
        ));
    }
    Ok(current)
}

fn read_run_state_if_present(workspace_root: &Path, run_id: &str) -> Option<LoopRunState> {
    let run_dir = workspace_root.join(".loops/runs").join(run_id);
    let state_path = run_dir.join("state.json");
    let raw = fs::read_to_string(&state_path).ok()?;
    parse_loop_run_state(run_id, &run_dir, &raw).ok()
}

fn resolve_worktree_and_branch(
    workspace_root: &Path,
    run_id: &str,
) -> Result<(Option<PathBuf>, String), String> {
    validate_run_id(run_id)?;
    let state = read_run_state_if_present(workspace_root, run_id);

    let candidate_wt = state
        .as_ref()
        .and_then(|s| s.worktree_path.as_ref())
        .map(|wt| {
            let p = PathBuf::from(wt);
            if p.is_absolute() {
                p
            } else {
                workspace_root.join(p)
            }
        })
        .filter(|p| p.exists())
        .or_else(|| {
            let wt = workspace_root.join(".loops/worktrees").join(run_id);
            wt.exists().then_some(wt)
        })
        .or_else(|| {
            let ws = workspace_root
                .join(".loops/runs")
                .join(run_id)
                .join("workspace");
            ws.exists().then_some(ws)
        });

    if let Some(wt_path) = candidate_wt {
        let branch = run_git(&wt_path, &["rev-parse", "--abbrev-ref", "HEAD"])?
            .trim()
            .to_string();
        return Ok((Some(wt_path), branch));
    }

    if let Some(st) = state {
        if let Some(branch) = st.branch.filter(|b| !b.trim().is_empty()) {
            if branch_exists(workspace_root, &branch) {
                return Ok((None, branch));
            }
            return Err(format!(
                "loop branch '{branch}' for run '{run_id}' does not exist in repository"
            ));
        }
        if !st.workflow.trim().is_empty() {
            let conventional = format!("loop/{}-{run_id}", st.workflow);
            if branch_exists(workspace_root, &conventional) {
                return Ok((None, conventional));
            }
        }
    }

    let fallback_branch = format!("loop/{run_id}");
    if branch_exists(workspace_root, &fallback_branch) {
        return Ok((None, fallback_branch));
    }

    Err(format!(
        "no worktree or branch found for run '{run_id}'"
    ))
}

/// Resolves the worktree path for `run_id` from `.loops/runs/<run_id>/state.json`
/// or the default `.loops/worktrees/<run_id>`.
pub fn resolve_worktree_path(workspace_root: &Path, run_id: &str) -> Result<PathBuf, String> {
    validate_run_id(run_id)?;
    if let Some(state) = read_run_state_if_present(workspace_root, run_id) {
        if let Some(wt) = state.worktree_path {
            let p = PathBuf::from(&wt);
            return Ok(if p.is_absolute() {
                p
            } else {
                workspace_root.join(p)
            });
        }
    }
    Ok(workspace_root.join(".loops/worktrees").join(run_id))
}

fn run_git_with_author_fallback(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let has_name = run_git(cwd, &["config", "--get", "user.name"])
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_email = run_git(cwd, &["config", "--get", "user.email"])
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if has_name && has_email {
        return run_git(cwd, args);
    }
    let mut full_args: Vec<&str> = Vec::with_capacity(args.len() + 4);
    if !has_name {
        full_args.push("-c");
        full_args.push("user.name=Tchelvis Game Studio");
    }
    if !has_email {
        full_args.push("-c");
        full_args.push("user.email=studio@tchelvis.local");
    }
    full_args.extend_from_slice(args);
    run_git(cwd, &full_args)
}

fn unquote_git_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        trimmed[1..trimmed.len() - 1].replace("\\\"", "\"")
    } else {
        trimmed.to_string()
    }
}

fn list_dirty_files(workspace_root: &Path) -> Result<Vec<String>, String> {
    let out = run_git(workspace_root, &["status", "--porcelain", "-uall"])?;
    let mut dirty = Vec::new();
    for line in out.lines() {
        if line.len() >= 4 {
            let path = line[3..].trim();
            // Handle rename syntax `old -> new`
            let actual = path.rsplit(" -> ").next().unwrap_or(path);
            let clean = unquote_git_path(actual);
            if !clean.is_empty() && !clean.starts_with(".hub/branch-preview") {
                dirty.push(clean);
            }
        }
    }
    Ok(dirty)
}

/// Checks whether merging the loop branch/worktree for `run_id` into `default_branch`
/// collides with uncommitted dirty files in `workspace_root`.
pub fn check_worktree_merge(
    workspace_root: &Path,
    run_id: &str,
    default_branch: &str,
) -> Result<MergeCheckResult, String> {
    let target_default = resolve_default_branch(workspace_root, default_branch)?;
    let (opt_wt, branch) = resolve_worktree_and_branch(workspace_root, run_id)?;

    let range = format!("{target_default}...{branch}");
    let changed_out = run_git(workspace_root, &["diff", "--name-only", &range])?;
    let branch_changed: HashSet<String> = changed_out
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();

    let dirty_files = list_dirty_files(workspace_root)?;
    let colliding: Vec<String> = dirty_files
        .iter()
        .filter(|f| branch_changed.contains(*f))
        .cloned()
        .collect();
    let can_merge = colliding.is_empty();

    Ok(MergeCheckResult {
        can_merge,
        can_merge_cleanly: can_merge,
        dirty_files,
        colliding_files: colliding.clone(),
        conflicting_dirty_files: colliding,
        requires_stash: !can_merge,
        worktree_path: opt_wt.map(|p| p.to_string_lossy().to_string()),
        branch,
    })
}

/// Merges the loop branch/worktree into `default_branch`, optionally stashing dirty
/// colliding files, and removes any worktree on disk only after merge succeeds.
pub fn merge_worktree(
    workspace_root: &Path,
    run_id: &str,
    default_branch: &str,
    stash_dirty: bool,
) -> Result<MergeResult, String> {
    let target_default = resolve_default_branch(workspace_root, default_branch)?;
    let check = check_worktree_merge(workspace_root, run_id, &target_default)?;
    if !check.can_merge && !stash_dirty {
        return Ok(MergeResult {
            merged: false,
            stashed: false,
            cleaned_worktree: false,
            message: format!(
                "Aborted merge due to dirty file collision: {}",
                check.conflicting_dirty_files.join(", ")
            ),
        });
    }

    let mut stashed = false;
    if !check.can_merge && stash_dirty {
        let msg = format!("game-hub auto-stash before merge {run_id}");
        run_git(workspace_root, &["stash", "push", "-u", "-m", &msg])?;
        stashed = true;
    }

    let current_branch = run_git(workspace_root, &["rev-parse", "--abbrev-ref", "HEAD"])?
        .trim()
        .to_string();
    if current_branch != target_default {
        run_git(workspace_root, &["checkout", &target_default])?;
    }

    let merge_msg = format!("Merge loop {run_id} ({})", check.branch);
    if let Err(err) = run_git(
        workspace_root,
        &["merge", "--no-ff", &check.branch, "-m", &merge_msg],
    ) {
        let _ = run_git(workspace_root, &["merge", "--abort"]);
        if stashed {
            let _ = run_git(workspace_root, &["stash", "pop"]);
        }
        return Err(format!("merge failed (branch/worktree preserved): {err}"));
    }

    let cleaned_worktree = if let Some(wt_path) = check.worktree_path.as_deref() {
        let removed = run_git(workspace_root, &["worktree", "remove", "--force", wt_path]).is_ok();
        let _ = run_git(workspace_root, &["worktree", "prune"]);
        removed
    } else {
        false
    };

    let mut extra = String::new();
    if stashed {
        if let Err(pop_err) = run_git(workspace_root, &["stash", "pop"]) {
            extra = format!(" (warning: git stash pop reported: {pop_err})");
        }
    }

    Ok(MergeResult {
        merged: true,
        stashed,
        cleaned_worktree,
        message: format!("Merged '{}' into '{}'{extra}", check.branch, target_default),
    })
}

/// Lists non-main worktrees (e.g. `.loops/worktrees/*`) so the user can clean up orphans.
pub fn list_orphan_worktrees(workspace_root: &Path) -> Result<Vec<String>, String> {
    if !workspace_root.join(".git").exists() {
        return Ok(Vec::new());
    }
    let out = run_git(workspace_root, &["worktree", "list", "--porcelain"])?;
    let canonical_root = fs::canonicalize(workspace_root)
        .unwrap_or_else(|_| workspace_root.to_path_buf())
        .to_string_lossy()
        .to_string();

    let preview_wt = workspace_root.join(".hub/branch-preview");
    let canonical_preview_wt = fs::canonicalize(&preview_wt)
        .unwrap_or_else(|_| preview_wt.clone())
        .to_string_lossy()
        .to_string();

    let mut orphans = Vec::new();
    for line in out.lines() {
        if let Some(wt_path) = line.strip_prefix("worktree ") {
            let trimmed = wt_path.trim();
            if trimmed != canonical_root
                && trimmed != workspace_root.to_string_lossy()
                && trimmed != canonical_preview_wt
                && trimmed != preview_wt.to_string_lossy()
            {
                orphans.push(trimmed.to_string());
            }
        }
    }
    Ok(orphans)
}

/// Force-removes a worktree for `run_id` and prunes Git worktree metadata.
pub fn cleanup_worktree(workspace_root: &Path, run_id: &str) -> Result<(), String> {
    let wt_path = resolve_worktree_path(workspace_root, run_id)?;
    if wt_path.exists() {
        let wt_str = wt_path.to_string_lossy().to_string();
        run_git(workspace_root, &["worktree", "remove", "--force", &wt_str])?;
    }
    let _ = run_git(workspace_root, &["worktree", "prune"]);
    Ok(())
}

/// Validates a Git branch name against standard git-check-ref-format rules.
pub fn validate_branch_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 200 || name.trim() != name {
        return Err("branch name cannot be empty or have leading/trailing whitespace".to_string());
    }
    if name == "HEAD" || name == "@" {
        return Err(format!("invalid branch name '{name}'"));
    }
    if name.starts_with('-') || name.starts_with('.') || name.starts_with('/') {
        return Err(format!("invalid branch name '{name}': cannot start with '-', '.' or '/'"));
    }
    if name.ends_with('/') || name.ends_with('.') || name.ends_with(".lock") {
        return Err(format!("invalid branch name '{name}': invalid suffix"));
    }
    if name.contains("..") || name.contains("//") || name.contains("@{") || name.contains('\\') {
        return Err(format!("invalid branch name '{name}': contains forbidden sequence"));
    }
    if name.chars().any(|c| {
        c.is_whitespace() || c.is_control() || matches!(c, '~' | '^' | ':' | '?' | '*' | '[')
    }) {
        return Err(format!("invalid branch name '{name}': contains forbidden character"));
    }
    Ok(())
}

/// Returns the currently checked-out branch name, or `None` if not a git repo or HEAD is detached.
pub fn current_branch(workspace_root: &Path) -> Result<Option<String>, String> {
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(None);
    }
    match run_git(workspace_root, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
        Ok(out) => {
            let trimmed = out.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Err(_) => Ok(None),
    }
}

/// Lists local and remote branches along with current branch and dirty file count.
pub fn list_branches(workspace_root: &Path) -> Result<GitBranchListResult, String> {
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(GitBranchListResult {
            is_git_repo: false,
            current_branch: None,
            is_detached: false,
            dirty_files_count: 0,
            branches: Vec::new(),
        });
    }

    let cur = current_branch(workspace_root)?;
    let is_detached =
        cur.is_none() && run_git(workspace_root, &["rev-parse", "--verify", "HEAD"]).is_ok();
    let dirty_files_count = list_dirty_files(workspace_root)
        .map(|v| v.len())
        .unwrap_or(0);

    let base_branch = resolve_merge_target_branch(workspace_root, "main").ok();
    let mut merged_into_base: HashSet<String> = HashSet::new();
    if let Some(ref base) = base_branch {
        let merged_arg = format!("--merged={base}");
        if let Ok(merged_out) = run_git(
            workspace_root,
            &["for-each-ref", &merged_arg, "--format=%(refname:short)", "refs/heads"],
        ) {
            for line in merged_out.lines().map(str::trim).filter(|l| !l.is_empty()) {
                merged_into_base.insert(line.to_string());
            }
        }
    }

    let mut branches = Vec::new();

    if let Ok(local_out) = run_git(
        workspace_root,
        &[
            "for-each-ref",
            "--format=%(refname:short)\t%(objectname:short)",
            "refs/heads",
        ],
    ) {
        for line in local_out.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let (name, commit) = trimmed
                .split_once('\t')
                .map(|(n, c)| (n.trim().to_string(), Some(c.trim().to_string())))
                .unwrap_or_else(|| (trimmed.to_string(), None));
            let is_current = cur.as_deref() == Some(name.as_str());
            let is_protected = name == "main"
                || name == "master"
                || base_branch.as_deref() == Some(name.as_str());
            let is_merged = !is_protected && merged_into_base.contains(&name);
            branches.push(GitBranchInfo {
                name,
                is_current,
                is_remote: false,
                is_merged,
                last_commit_short: commit.filter(|c| !c.is_empty()),
            });
        }
    }

    if let Ok(remote_out) = run_git(
        workspace_root,
        &[
            "for-each-ref",
            "--format=%(refname:short)\t%(objectname:short)",
            "refs/remotes",
        ],
    ) {
        for line in remote_out.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let (name, commit) = trimmed
                .split_once('\t')
                .map(|(n, c)| (n.trim().to_string(), Some(c.trim().to_string())))
                .unwrap_or_else(|| (trimmed.to_string(), None));
            if name.ends_with("/HEAD") {
                continue;
            }
            branches.push(GitBranchInfo {
                name,
                is_current: false,
                is_remote: true,
                is_merged: false,
                last_commit_short: commit.filter(|c| !c.is_empty()),
            });
        }
    }

    // Put current branch first, then local branches, then remote branches.
    branches.sort_by(|a, b| {
        b.is_current
            .cmp(&a.is_current)
            .then(a.is_remote.cmp(&b.is_remote))
            .then(a.name.cmp(&b.name))
    });

    Ok(GitBranchListResult {
        is_git_repo: true,
        current_branch: cur,
        is_detached,
        dirty_files_count,
        branches,
    })
}

/// Switches to an existing local branch (fails cleanly if working tree has uncommitted changes).
pub fn switch_branch(
    workspace_root: &Path,
    branch_name: &str,
) -> Result<GitSwitchBranchResult, String> {
    validate_branch_name(branch_name)?;
    if !branch_exists(workspace_root, branch_name) {
        return Err(format!("branch '{branch_name}' does not exist"));
    }

    let previous_branch = current_branch(workspace_root)?;
    if previous_branch.as_deref() == Some(branch_name) {
        return Ok(GitSwitchBranchResult {
            previous_branch,
            current_branch: branch_name.to_string(),
            created: false,
            message: format!("Already on branch '{branch_name}'"),
        });
    }

    let dirty = list_dirty_files(workspace_root)?;
    if !dirty.is_empty() {
        return Err(format!(
            "working tree has {} uncommitted change(s); commit or stash before switching branches",
            dirty.len()
        ));
    }

    run_git(workspace_root, &["checkout", branch_name])?;
    Ok(GitSwitchBranchResult {
        previous_branch,
        current_branch: branch_name.to_string(),
        created: false,
        message: format!("Switched to branch '{branch_name}'"),
    })
}

/// Creates a new local branch (optionally from `from_ref`) and checks it out.
pub fn create_branch(
    workspace_root: &Path,
    branch_name: &str,
    from_ref: Option<&str>,
) -> Result<GitSwitchBranchResult, String> {
    validate_branch_name(branch_name)?;
    if branch_exists(workspace_root, branch_name) {
        return Err(format!("branch '{branch_name}' already exists"));
    }

    let previous_branch = current_branch(workspace_root)?;
    let mut args = vec!["checkout", "-b", branch_name];
    let trimmed_ref = from_ref.map(str::trim).filter(|s| !s.is_empty());
    if let Some(r) = trimmed_ref {
        args.push(r);
    }

    run_git(workspace_root, &args)?;
    Ok(GitSwitchBranchResult {
        previous_branch,
        current_branch: branch_name.to_string(),
        created: true,
        message: format!("Created and switched to branch '{branch_name}'"),
    })
}

/// Ensures `ref_name` resolves to an existing commit in the repository; if it does not exist yet,
/// validates it as a Git branch name and creates a new local branch at `HEAD` without switching
/// the working tree. Returns `Ok(true)` if a new branch was created, `Ok(false)` otherwise.
pub fn ensure_ref_or_create_branch(workspace_root: &Path, ref_name: &str) -> Result<bool, String> {
    let trimmed = ref_name.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(false);
    }
    let commit_ref = format!("{trimmed}^{{commit}}");
    if run_git(workspace_root, &["rev-parse", "--verify", "--quiet", &commit_ref]).is_ok() {
        return Ok(false);
    }
    validate_branch_name(trimmed)?;
    run_git(workspace_root, &["branch", trimmed, "HEAD"])?;
    Ok(true)
}

/// Resolves the canonical integration target branch (`main`, `master`, configured default, or HEAD).
pub fn resolve_merge_target_branch(
    workspace_root: &Path,
    configured_default: &str,
) -> Result<String, String> {
    let trimmed = configured_default.trim();
    if !trimmed.is_empty() && branch_exists(workspace_root, trimmed) {
        return Ok(trimmed.to_string());
    }
    if branch_exists(workspace_root, "main") {
        return Ok("main".to_string());
    }
    if branch_exists(workspace_root, "master") {
        return Ok("master".to_string());
    }
    resolve_default_branch(workspace_root, configured_default)
}

fn truncate_utf8(input: &str, max_bytes: usize) -> (String, bool) {
    if input.len() <= max_bytes {
        return (input.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    (input[..end].to_string(), true)
}

fn parse_name_status_lines(raw: &str) -> Vec<GitBranchFileChange> {
    let mut files = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split('\t');
        let status_raw = parts.next().unwrap_or("M").trim();
        let first_path = parts.next().unwrap_or("").trim();
        let second_path = parts.next().map(str::trim).filter(|s| !s.is_empty());
        if first_path.is_empty() {
            continue;
        }
        let status = status_raw.chars().next().unwrap_or('M').to_string();
        let path = match second_path {
            Some(new_path) => format!("{first_path} -> {new_path}"),
            None => first_path.to_string(),
        };
        files.push(GitBranchFileChange { status, path });
    }
    files
}

/// Computes commits, changed files, and unified diff for `branch_name` relative to `base_branch`
/// (typically `main`). When inspecting the currently checked-out branch, uncommitted working-tree
/// changes are also included so users can review everything before playtesting or merging.
pub fn diff_branch(
    workspace_root: &Path,
    branch_name: &str,
    default_branch: &str,
) -> Result<GitBranchDiffResult, String> {
    validate_branch_name(branch_name)?;
    if !branch_exists(workspace_root, branch_name) {
        return Err(format!("branch '{branch_name}' does not exist"));
    }

    let base_branch = resolve_merge_target_branch(workspace_root, default_branch)?;
    let cur = current_branch(workspace_root)?;
    let is_current = cur.as_deref() == Some(branch_name);

    let mut ahead_count = 0usize;
    let mut behind_count = 0usize;
    let mut commits = Vec::new();
    let mut files = Vec::new();
    let mut diff_combined = String::new();

    if branch_name != base_branch {
        let rev_range = format!("{base_branch}...{branch_name}");
        if let Ok(counts_raw) =
            run_git(workspace_root, &["rev-list", "--left-right", "--count", &rev_range])
        {
            let mut nums = counts_raw.split_whitespace();
            behind_count = nums.next().and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
            ahead_count = nums.next().and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
        }

        let log_range = format!("{base_branch}..{branch_name}");
        if let Ok(log_raw) = run_git(workspace_root, &["log", "--oneline", "-n", "50", &log_range])
        {
            commits = log_raw
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(String::from)
                .collect();
        }

        let name_status_raw =
            run_git(workspace_root, &["diff", "--name-status", &rev_range]).unwrap_or_default();
        files = parse_name_status_lines(&name_status_raw);

        diff_combined =
            run_git(workspace_root, &["diff", "--no-color", &rev_range]).unwrap_or_default();
    }

    let mut uncommitted_count = 0usize;
    if is_current {
        let dirty = list_dirty_files(workspace_root).unwrap_or_default();
        uncommitted_count = dirty.len();
        if uncommitted_count > 0 {
            let mut existing_paths: HashSet<String> =
                files.iter().map(|f| f.path.clone()).collect();
            for path in &dirty {
                if existing_paths.insert(path.clone()) {
                    files.push(GitBranchFileChange {
                        status: "W".to_string(),
                        path: path.clone(),
                    });
                }
            }
            let wt_diff = run_git(workspace_root, &["diff", "--no-color", "HEAD"])
                .unwrap_or_default();
            if !wt_diff.trim().is_empty() {
                if !diff_combined.trim().is_empty() {
                    diff_combined.push_str("\n# --- Uncommitted working tree changes ---\n");
                }
                diff_combined.push_str(&wt_diff);
            }
        }
    }

    const MAX_DIFF_BYTES: usize = 180_000;
    let (diff, truncated) = truncate_utf8(&diff_combined, MAX_DIFF_BYTES);

    Ok(GitBranchDiffResult {
        branch: branch_name.to_string(),
        base_branch,
        is_current,
        ahead_count,
        behind_count,
        uncommitted_count,
        commits,
        files,
        diff,
        truncated,
    })
}

/// Stages (optionally all) changes and creates a Git commit on the current branch.
pub fn commit_changes(
    workspace_root: &Path,
    message: &str,
    stage_all: bool,
) -> Result<GitCommitResult, String> {
    let clean_msg = message.trim();
    if clean_msg.is_empty() {
        return Err("commit message cannot be empty".to_string());
    }
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Err("workspace is not a Git repository".to_string());
    }

    // Ensure any temporary branch preview worktree is removed before `git add -A`
    let _ = cleanup_branch_preview_worktree(workspace_root);

    if stage_all {
        run_git(workspace_root, &["add", "-A"])?;
    }

    let staged_out = run_git(workspace_root, &["diff", "--cached", "--name-only"])?;
    let staged_files: Vec<String> = staged_out
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();

    let branch = current_branch(workspace_root)?
        .unwrap_or_else(|| "HEAD".to_string());

    if staged_files.is_empty() {
        return Ok(GitCommitResult {
            committed: false,
            branch,
            commit_short: None,
            files_count: 0,
            message: "Nothing to commit (no staged or modified changes).".to_string(),
        });
    }

    run_git_with_author_fallback(workspace_root, &["commit", "-m", clean_msg])?;
    let commit_short = run_git(workspace_root, &["rev-parse", "--short", "HEAD"])
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    Ok(GitCommitResult {
        committed: true,
        branch: branch.clone(),
        commit_short: commit_short.clone(),
        files_count: staged_files.len(),
        message: format!(
            "Committed {} file(s) on '{}' ({}): {}",
            staged_files.len(),
            branch,
            commit_short.as_deref().unwrap_or("HEAD"),
            clean_msg
        ),
    })
}

/// Checks whether `source_branch` can be merged cleanly into `target_default` without
/// colliding with uncommitted working-tree files.
pub fn check_branch_merge(
    workspace_root: &Path,
    source_branch: &str,
    default_branch: &str,
) -> Result<MergeCheckResult, String> {
    validate_branch_name(source_branch)?;
    if !branch_exists(workspace_root, source_branch) {
        return Err(format!("branch '{source_branch}' does not exist"));
    }

    let target_default = resolve_merge_target_branch(workspace_root, default_branch)?;
    if source_branch == target_default {
        return Err(format!(
            "cannot merge branch '{source_branch}' into itself"
        ));
    }

    let mut affected: HashSet<String> = HashSet::new();
    let merge_range = format!("{target_default}...{source_branch}");
    if let Ok(changed_out) = run_git(workspace_root, &["diff", "--name-only", &merge_range]) {
        for l in changed_out.lines().map(str::trim).filter(|l| !l.is_empty()) {
            affected.insert(unquote_git_path(l));
        }
    }
    if let Ok(two_dot_out) =
        run_git(workspace_root, &["diff", "--name-only", &target_default, source_branch])
    {
        for l in two_dot_out.lines().map(str::trim).filter(|l| !l.is_empty()) {
            affected.insert(unquote_git_path(l));
        }
    }

    // Include any staged index changes because `git merge` rejects dirty staged entries
    let mut staged_set: HashSet<String> = HashSet::new();
    if let Ok(staged_out) = run_git(workspace_root, &["diff", "--cached", "--name-only"]) {
        for l in staged_out.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let p = unquote_git_path(l);
            affected.insert(p.clone());
            staged_set.insert(p);
        }
    }

    // If we also need to switch branches to `target_default`, include files that differ
    // between current HEAD and `target_default` so `git checkout` won't fail unexpectedly.
    let cur = current_branch(workspace_root)?;
    let needs_branch_switch = cur.as_deref() != Some(target_default.as_str());
    if needs_branch_switch {
        if let Ok(switch_diff) =
            run_git(workspace_root, &["diff", "--name-only", &target_default, "HEAD"])
        {
            for l in switch_diff.lines().map(str::trim).filter(|l| !l.is_empty()) {
                affected.insert(unquote_git_path(l));
            }
        }
    }

    let dirty_files = list_dirty_files(workspace_root)?;
    let colliding: Vec<String> = dirty_files
        .iter()
        .filter(|f| affected.contains(*f) || staged_set.contains(*f))
        .cloned()
        .collect();
    let can_merge = colliding.is_empty();

    Ok(MergeCheckResult {
        can_merge,
        can_merge_cleanly: can_merge,
        dirty_files,
        colliding_files: colliding.clone(),
        conflicting_dirty_files: colliding,
        requires_stash: !can_merge,
        worktree_path: None,
        branch: source_branch.to_string(),
    })
}

/// Merges `source_branch` into the resolved default branch (`main` / `master`),
/// optionally auto-stashing dirty files before checkout/merge and restoring them afterward.
pub fn merge_branch(
    workspace_root: &Path,
    source_branch: &str,
    default_branch: &str,
    stash_dirty: bool,
) -> Result<MergeResult, String> {
    let _ = cleanup_branch_preview_worktree(workspace_root);
    let target_default = resolve_merge_target_branch(workspace_root, default_branch)?;
    let check = check_branch_merge(workspace_root, source_branch, &target_default)?;
    if !check.can_merge && !stash_dirty {
        return Ok(MergeResult {
            merged: false,
            stashed: false,
            cleaned_worktree: false,
            message: format!(
                "Aborted merge due to dirty file collision: {}",
                check.conflicting_dirty_files.join(", ")
            ),
        });
    }

    let previous_branch = current_branch(workspace_root)?;
    let mut stashed = false;
    if !check.dirty_files.is_empty() && stash_dirty {
        let msg = format!("game-hub auto-stash before merge {source_branch}");
        let stash_out = run_git(workspace_root, &["stash", "push", "-u", "-m", &msg])?;
        if !stash_out.contains("No local changes to save") {
            stashed = true;
        }
    }

    if previous_branch.as_deref() != Some(target_default.as_str()) {
        if let Err(checkout_err) = run_git(workspace_root, &["checkout", &target_default]) {
            if stashed {
                let _ = run_git(workspace_root, &["stash", "pop"]);
            }
            return Err(format!(
                "failed to switch to '{target_default}' before merge: {checkout_err}"
            ));
        }
    }

    let merge_msg = format!("Merge branch '{source_branch}' into {target_default}");
    if let Err(err) = run_git_with_author_fallback(
        workspace_root,
        &["merge", "--no-ff", source_branch, "-m", &merge_msg],
    ) {
        let conflict_files: Vec<String> =
            run_git(workspace_root, &["diff", "--name-only", "--diff-filter=U"])
                .map(|out| {
                    out.lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
        let _ = run_git(workspace_root, &["merge", "--abort"]);
        if let Some(prev) = previous_branch.as_deref() {
            if prev != target_default {
                let _ = run_git(workspace_root, &["checkout", prev]);
            }
        }
        if stashed {
            let _ = run_git(workspace_root, &["stash", "pop"]);
        }
        if !conflict_files.is_empty() {
            return Err(format!(
                "merge conflict in {} (branch preserved; resolve conflicts or commit pending changes first)",
                conflict_files.join(", ")
            ));
        }
        return Err(format!("merge failed (branch preserved): {err}"));
    }

    let mut extra = String::new();
    if stashed {
        if let Err(pop_err) = run_git(workspace_root, &["stash", "pop"]) {
            extra = format!(" (warning: git stash pop reported: {pop_err})");
        }
    }

    Ok(MergeResult {
        merged: true,
        stashed,
        cleaned_worktree: false,
        message: format!("Merged '{source_branch}' into '{target_default}'{extra}"),
    })
}

/// Safely deletes a clean/merged local branch (`git branch -d`, never `-D`).
/// Refuses to delete protected base branches (`main`, `master`, default branch),
/// the currently checked-out branch, branches checked out in another worktree,
/// or branches that still have commits not merged into the base branch.
pub fn delete_clean_branch(
    workspace_root: &Path,
    branch_name: &str,
    default_branch: &str,
) -> Result<GitDeleteBranchResult, String> {
    validate_branch_name(branch_name)?;
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Err("workspace is not a Git repository".to_string());
    }
    if !branch_exists(workspace_root, branch_name) {
        return Err(format!("branch '{branch_name}' does not exist"));
    }

    let base_branch = resolve_merge_target_branch(workspace_root, default_branch)?;
    if branch_name == "main" || branch_name == "master" || branch_name == base_branch {
        return Err(format!(
            "cannot delete protected base branch '{branch_name}'"
        ));
    }

    let cur = current_branch(workspace_root)?;
    if cur.as_deref() == Some(branch_name) {
        return Err(format!(
            "cannot delete currently checked-out branch '{branch_name}'; switch to '{base_branch}' first"
        ));
    }

    let _ = cleanup_branch_preview_worktree(workspace_root);

    if let Some(wt) = find_worktree_for_branch(workspace_root, branch_name) {
        return Err(format!(
            "branch '{branch_name}' is currently checked out in worktree '{}'",
            wt.display()
        ));
    }

    let branch_ref = format!("refs/heads/{branch_name}");
    let base_ref = format!("refs/heads/{base_branch}");
    if run_git(
        workspace_root,
        &["merge-base", "--is-ancestor", &branch_ref, &base_ref],
    )
    .is_err()
    {
        return Err(format!(
            "branch '{branch_name}' is not clean/merged into '{base_branch}'; only merged branches with no unmerged commits can be deleted"
        ));
    }

    run_git(workspace_root, &["branch", "-d", branch_name])?;

    Ok(GitDeleteBranchResult {
        deleted: true,
        branch: branch_name.to_string(),
        message: format!("Deleted clean branch '{branch_name}'"),
    })
}

fn find_worktree_for_branch(workspace_root: &Path, branch_name: &str) -> Option<PathBuf> {
    let out = run_git(workspace_root, &["worktree", "list", "--porcelain"]).ok()?;
    let target_ref = format!("refs/heads/{branch_name}");
    let mut current_wt: Option<PathBuf> = None;
    for line in out.lines() {
        let trimmed = line.trim();
        if let Some(path_str) = trimmed.strip_prefix("worktree ") {
            current_wt = Some(PathBuf::from(path_str.trim()));
        } else if let Some(br) = trimmed.strip_prefix("branch ") {
            if br.trim() == target_ref {
                if let Some(wt) = current_wt.clone() {
                    if wt.exists() {
                        return Some(wt);
                    }
                }
            }
        } else if trimmed.is_empty() {
            current_wt = None;
        }
    }
    None
}

/// Prepares a directory to playtest/run `branch_name` without altering the user's active branch:
/// - If `branch_name` is the currently checked-out branch, returns `(workspace_root, false)`.
/// - If `branch_name` is already checked out in a worktree (e.g. a loop worktree), reuses it.
/// - Otherwise checks out a detached preview worktree at `<workspace_root>/.hub/branch-preview`.
pub fn prepare_branch_preview_worktree(
    workspace_root: &Path,
    branch_name: &str,
) -> Result<(PathBuf, bool), String> {
    validate_branch_name(branch_name)?;
    if !branch_exists(workspace_root, branch_name) {
        return Err(format!("branch '{branch_name}' does not exist"));
    }

    let cur = current_branch(workspace_root)?;
    if cur.as_deref() == Some(branch_name) {
        return Ok((workspace_root.to_path_buf(), false));
    }

    if let Some(existing) = find_worktree_for_branch(workspace_root, branch_name) {
        return Ok((existing, true));
    }

    let preview_wt = workspace_root.join(".hub/branch-preview");
    if preview_wt.exists() {
        let wt_str = preview_wt.to_string_lossy().to_string();
        let _ = run_git(workspace_root, &["worktree", "remove", "--force", &wt_str]);
        if preview_wt.exists() {
            let _ = fs::remove_dir_all(&preview_wt);
        }
        let _ = run_git(workspace_root, &["worktree", "prune"]);
    }

    if let Some(parent) = preview_wt.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create .hub directory: {e}"))?;
    }

    let wt_str = preview_wt.to_string_lossy().to_string();
    let ref_name = format!("refs/heads/{branch_name}");
    run_git(
        workspace_root,
        &["worktree", "add", "--detach", &wt_str, &ref_name],
    )?;

    Ok((preview_wt, true))
}

/// Cleans up the managed `.hub/branch-preview` worktree if present.
pub fn cleanup_branch_preview_worktree(workspace_root: &Path) -> Result<(), String> {
    let preview_wt = workspace_root.join(".hub/branch-preview");
    if preview_wt.exists() {
        let wt_str = preview_wt.to_string_lossy().to_string();
        let _ = run_git(workspace_root, &["worktree", "remove", "--force", &wt_str]);
        if preview_wt.exists() {
            let _ = fs::remove_dir_all(&preview_wt);
        }
    }
    let _ = run_git(workspace_root, &["worktree", "prune"]);
    Ok(())
}

fn validate_rel_path(rel_path: &str) -> Result<String, String> {
    let clean = rel_path.trim().replace('\\', "/");
    if clean.is_empty()
        || clean.starts_with('/')
        || clean.contains("..")
        || clean.starts_with('-')
    {
        return Err(format!("invalid relative path: '{rel_path}'"));
    }
    Ok(clean)
}

/// Reads the UTF-8 contents of `rel_path` at a specific Git ref/branch (e.g. `main`).
/// Returns `Ok(None)` when the file does not exist in that ref.
pub fn read_file_at_ref(
    workspace_root: &Path,
    git_ref: &str,
    rel_path: &str,
) -> Result<Option<String>, String> {
    validate_branch_name(git_ref)?;
    let clean_path = validate_rel_path(rel_path)?;
    if run_git(workspace_root, &["rev-parse", "--is-inside-work-tree"]).is_err() {
        return Ok(None);
    }
    let spec = format!("{git_ref}:{clean_path}");
    match run_git(workspace_root, &["show", &spec]) {
        Ok(content) => Ok(Some(content)),
        Err(err) => {
            let lower = err.to_lowercase();
            if lower.contains("does not exist")
                || lower.contains("exists on disk, but not in")
                || lower.contains("invalid object name")
                || lower.contains("not a valid object name")
            {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }
}

/// Discards uncommitted working tree changes either for a single `rel_path` or the whole workspace.
/// Preserves `.hub/branch-preview` worktree files. Returns the count of discarded files.
pub fn discard_changes(workspace_root: &Path, rel_path: Option<&str>) -> Result<usize, String> {
    let dirty = list_dirty_files(workspace_root)?;
    if dirty.is_empty() {
        return Ok(0);
    }
    if let Some(target_raw) = rel_path.map(str::trim).filter(|s| !s.is_empty()) {
        let target = validate_rel_path(target_raw)?;
        let spec = format!("HEAD:{target}");
        if run_git(workspace_root, &["cat-file", "-e", &spec]).is_ok() {
            run_git(workspace_root, &["checkout", "HEAD", "--", &target])?;
        } else {
            let full = workspace_root.join(&target);
            if full.exists() {
                fs::remove_file(&full)
                    .map_err(|e| format!("failed to remove untracked file '{target}': {e}"))?;
            }
        }
        return Ok(1);
    }

    run_git(workspace_root, &["reset", "--hard", "HEAD"])?;
    run_git(
        workspace_root,
        &["clean", "-fd", "-e", ".hub/branch-preview"],
    )?;
    Ok(dirty.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn init_temp_repo() -> TempDir {
        let dir = TempDir::new().unwrap();
        run_git(dir.path(), &["init", "-b", "main"]).unwrap();
        run_git(dir.path(), &["config", "user.email", "test@example.com"]).unwrap();
        run_git(dir.path(), &["config", "user.name", "Test User"]).unwrap();
        fs::write(dir.path().join("README.md"), "base\n").unwrap();
        run_git(dir.path(), &["add", "README.md"]).unwrap();
        run_git(dir.path(), &["commit", "-m", "initial"]).unwrap();
        dir
    }

    #[test]
    fn dirty_collision_blocks_until_stashed_and_merges_cleanly() {
        let repo = init_temp_repo();
        let wt_path = repo.path().join(".loops/worktrees/run-1");
        fs::create_dir_all(wt_path.parent().unwrap()).unwrap();
        run_git(
            repo.path(),
            &[
                "worktree",
                "add",
                "-b",
                "loop/run-1",
                wt_path.to_str().unwrap(),
                "main",
            ],
        )
        .unwrap();

        // Modify README.md in the worktree and commit
        fs::write(wt_path.join("README.md"), "base\nfrom loop\n").unwrap();
        run_git(&wt_path, &["add", "README.md"]).unwrap();
        run_git(&wt_path, &["commit", "-m", "loop change"]).unwrap();

        // Create a dirty edit on README.md in the main workspace
        fs::write(repo.path().join("README.md"), "dirty local edit\n").unwrap();

        let check = check_worktree_merge(repo.path(), "run-1", "main").unwrap();
        assert!(!check.can_merge);
        assert_eq!(check.conflicting_dirty_files, vec!["README.md"]);

        // Merge with stash_dirty = false must abort cleanly
        let aborted = merge_worktree(repo.path(), "run-1", "main", false).unwrap();
        assert!(!aborted.merged);
        assert!(wt_path.exists());

        // Merge with stash_dirty = true must stash, merge, and clean worktree
        let merged = merge_worktree(repo.path(), "run-1", "main", true).unwrap();
        assert!(merged.merged);
        assert!(merged.stashed);
        assert!(merged.cleaned_worktree);
        assert!(!wt_path.exists());
    }

    #[test]
    fn orphan_worktrees_list_and_cleanup_work() {
        let repo = init_temp_repo();
        let wt_path = repo.path().join(".loops/worktrees/run-orphan");
        fs::create_dir_all(wt_path.parent().unwrap()).unwrap();
        run_git(
            repo.path(),
            &[
                "worktree",
                "add",
                "-b",
                "loop/orphan",
                wt_path.to_str().unwrap(),
                "main",
            ],
        )
        .unwrap();

        let orphans = list_orphan_worktrees(repo.path()).unwrap();
        assert_eq!(orphans.len(), 1);

        cleanup_worktree(repo.path(), "run-orphan").unwrap();
        assert!(list_orphan_worktrees(repo.path()).unwrap().is_empty());
    }

    #[test]
    fn branch_only_loop_merge_and_master_fallback_work() {
        let repo = TempDir::new().unwrap();
        run_git(repo.path(), &["init", "-b", "master"]).unwrap();
        run_git(repo.path(), &["config", "user.email", "test@example.com"]).unwrap();
        run_git(repo.path(), &["config", "user.name", "Test User"]).unwrap();
        fs::write(repo.path().join("README.md"), "base\n").unwrap();
        run_git(repo.path(), &["add", "README.md"]).unwrap();
        run_git(repo.path(), &["commit", "-m", "initial"]).unwrap();

        let run_id = "20261125-023057-eec8";
        let loop_branch = format!("loop/fast-worker-reviewer-{run_id}");
        run_git(repo.path(), &["checkout", "-b", &loop_branch]).unwrap();
        fs::write(repo.path().join("README.md"), "base\nfrom branch loop\n").unwrap();
        run_git(repo.path(), &["add", "README.md"]).unwrap();
        run_git(repo.path(), &["commit", "-m", "loop commit"]).unwrap();
        run_git(repo.path(), &["checkout", "master"]).unwrap();

        // Write real tchelvis state.json with no worktree on disk
        let run_dir = repo.path().join(".loops/runs").join(run_id);
        fs::create_dir_all(&run_dir).unwrap();
        fs::write(
            run_dir.join("state.json"),
            format!(
                r#"{{"schema_version":1,"run_id":"{run_id}","workflow":"fast-worker-reviewer","status":"PASS","branch":"{loop_branch}","started_at_ms":1795573858846,"executions":[]}}"#
            ),
        )
        .unwrap();

        // Dirty file collision on master while config says "main" -> falls back to "master"
        fs::write(repo.path().join("README.md"), "dirty edit\n").unwrap();
        let check = check_worktree_merge(repo.path(), run_id, "main").unwrap();
        assert!(!check.can_merge);
        assert!(!check.can_merge_cleanly);
        assert!(check.requires_stash);
        assert_eq!(check.worktree_path, None);
        assert_eq!(check.branch, loop_branch);
        assert_eq!(check.colliding_files, vec!["README.md"]);

        let merged = merge_worktree(repo.path(), run_id, "main", true).unwrap();
        assert!(merged.merged);
        assert!(merged.stashed);
        assert!(!merged.cleaned_worktree);
        assert!(merged.message.contains("into 'master'"));
    }

    #[test]
    fn validate_branch_name_accepts_valid_and_rejects_invalid() {
        assert!(validate_branch_name("main").is_ok());
        assert!(validate_branch_name("feat/combat-v2").is_ok());
        assert!(validate_branch_name("fix_123").is_ok());

        assert!(validate_branch_name("").is_err());
        assert!(validate_branch_name("HEAD").is_err());
        assert!(validate_branch_name("-leading-dash").is_err());
        assert!(validate_branch_name("feat..bar").is_err());
        assert!(validate_branch_name("feat//bar").is_err());
        assert!(validate_branch_name("feat bar").is_err());
        assert!(validate_branch_name("feat.lock").is_err());
        assert!(validate_branch_name("feat@{0}").is_err());
    }

    #[test]
    fn list_create_switch_branch_and_dirty_tree_handling() {
        let dir = TempDir::new().unwrap();
        // Non-git directory returns is_git_repo = false
        let non_git = list_branches(dir.path()).unwrap();
        assert!(!non_git.is_git_repo);
        assert!(non_git.branches.is_empty());

        run_git(dir.path(), &["init", "-b", "main"]).unwrap();
        run_git(dir.path(), &["config", "user.email", "test@example.com"]).unwrap();
        run_git(dir.path(), &["config", "user.name", "Test User"]).unwrap();
        fs::write(dir.path().join("README.md"), "hello\n").unwrap();
        run_git(dir.path(), &["add", "README.md"]).unwrap();
        run_git(dir.path(), &["commit", "-m", "init"]).unwrap();

        let initial = list_branches(dir.path()).unwrap();
        assert!(initial.is_git_repo);
        assert_eq!(initial.current_branch.as_deref(), Some("main"));
        assert!(!initial.is_detached);
        assert_eq!(initial.dirty_files_count, 0);
        assert_eq!(initial.branches.len(), 1);
        assert!(initial.branches[0].is_current);

        let created = create_branch(dir.path(), "feat/kanban", None).unwrap();
        assert!(created.created);
        assert_eq!(created.previous_branch.as_deref(), Some("main"));
        assert_eq!(created.current_branch, "feat/kanban");
        assert_eq!(current_branch(dir.path()).unwrap().as_deref(), Some("feat/kanban"));

        // Duplicate create fails
        assert!(create_branch(dir.path(), "feat/kanban", None).is_err());

        // Dirty working tree blocks switch_branch
        fs::write(dir.path().join("README.md"), "dirty\n").unwrap();
        let dirty_err = switch_branch(dir.path(), "main").unwrap_err();
        assert!(dirty_err.contains("uncommitted"));

        // Clean up dirty file, then switch back to main
        run_git(dir.path(), &["checkout", "--", "README.md"]).unwrap();
        let switched = switch_branch(dir.path(), "main").unwrap();
        assert!(!switched.created);
        assert_eq!(switched.previous_branch.as_deref(), Some("feat/kanban"));
        assert_eq!(switched.current_branch, "main");
        assert_eq!(current_branch(dir.path()).unwrap().as_deref(), Some("main"));
    }

    #[test]
    fn diff_branch_preview_worktree_and_merge_branch_into_main_work() {
        let repo = init_temp_repo();

        // Create feature branch with a new file and a modified file
        run_git(repo.path(), &["checkout", "-b", "dash-mission"]).unwrap();
        fs::write(repo.path().join("README.md"), "base\ndash mission\n").unwrap();
        fs::write(repo.path().join("dash.gd"), "extends Node\nfunc dash(): pass\n").unwrap();
        run_git(repo.path(), &["add", "."]).unwrap();
        run_git(repo.path(), &["commit", "-m", "feat: add dash mission"]).unwrap();

        // Switch back to main
        run_git(repo.path(), &["checkout", "main"]).unwrap();

        // Inspect diff of dash-mission vs main
        let diff_res = diff_branch(repo.path(), "dash-mission", "main").unwrap();
        assert_eq!(diff_res.branch, "dash-mission");
        assert_eq!(diff_res.base_branch, "main");
        assert!(!diff_res.is_current);
        assert_eq!(diff_res.ahead_count, 1);
        assert_eq!(diff_res.behind_count, 0);
        assert_eq!(diff_res.commits.len(), 1);
        assert!(diff_res.files.iter().any(|f| f.path == "dash.gd" && f.status == "A"));
        assert!(diff_res.files.iter().any(|f| f.path == "README.md" && f.status == "M"));
        assert!(diff_res.diff.contains("func dash(): pass"));

        // Prepare branch preview worktree without touching main
        let (wt_path, is_wt) =
            prepare_branch_preview_worktree(repo.path(), "dash-mission").unwrap();
        assert!(is_wt);
        assert!(wt_path.join("dash.gd").exists());
        assert!(!repo.path().join("dash.gd").exists());
        // Preview worktree must not show up as an orphan loop worktree
        assert!(list_orphan_worktrees(repo.path()).unwrap().is_empty());

        // Current branch returns workspace root directly
        let (main_path, is_main_wt) =
            prepare_branch_preview_worktree(repo.path(), "main").unwrap();
        assert!(!is_main_wt);
        assert_eq!(main_path, repo.path());

        cleanup_branch_preview_worktree(repo.path()).unwrap();
        assert!(!wt_path.exists());

        // Dirty file collision on main blocks merge until stash_dirty = true
        fs::write(repo.path().join("README.md"), "dirty edit on main\n").unwrap();
        let check = check_branch_merge(repo.path(), "dash-mission", "main").unwrap();
        assert!(!check.can_merge);
        assert!(check.requires_stash);
        assert_eq!(check.conflicting_dirty_files, vec!["README.md"]);

        let aborted = merge_branch(repo.path(), "dash-mission", "main", false).unwrap();
        assert!(!aborted.merged);

        let merged = merge_branch(repo.path(), "dash-mission", "main", true).unwrap();
        assert!(merged.merged);
        assert!(merged.stashed);
        assert!(repo.path().join("dash.gd").exists());
        assert_eq!(current_branch(repo.path()).unwrap().as_deref(), Some("main"));
    }

    #[test]
    fn commit_changes_and_untracked_subdir_merge_work() {
        let repo = init_temp_repo();
        create_branch(repo.path(), "feat/abilities", None).unwrap();

        let scripts_dir = repo.path().join("scripts/abilities");
        fs::create_dir_all(&scripts_dir).unwrap();
        fs::write(scripts_dir.join("dash.gd"), "extends Node\n").unwrap();

        let committed = commit_changes(repo.path(), "feat: add dash ability", true).unwrap();
        assert!(committed.committed);
        assert_eq!(committed.branch, "feat/abilities");
        assert_eq!(committed.files_count, 1);
        assert!(committed.commit_short.is_some());

        // Second commit with nothing staged returns committed = false cleanly
        let noop = commit_changes(repo.path(), "chore: empty", true).unwrap();
        assert!(!noop.committed);
        assert_eq!(noop.files_count, 0);

        // Merge directly while still checked out on feat/abilities
        let merged = merge_branch(repo.path(), "feat/abilities", "main", false).unwrap();
        assert!(merged.merged);
        assert_eq!(current_branch(repo.path()).unwrap().as_deref(), Some("main"));
        assert!(repo.path().join("scripts/abilities/dash.gd").exists());
    }

    #[test]
    fn delete_clean_branch_removes_merged_and_blocks_unmerged_or_protected() {
        let repo = init_temp_repo();

        // Create an unmerged branch with a commit
        create_branch(repo.path(), "feat/unmerged", None).unwrap();
        fs::write(repo.path().join("wip.txt"), "wip\n").unwrap();
        commit_changes(repo.path(), "wip commit", true).unwrap();

        // Create a clean branch at main (zero unmerged commits)
        switch_branch(repo.path(), "main").unwrap();
        create_branch(repo.path(), "chore/clean-empty", None).unwrap();

        // Cannot delete currently checked-out branch
        let cur_err = delete_clean_branch(repo.path(), "chore/clean-empty", "main").unwrap_err();
        assert!(cur_err.contains("currently checked-out"));

        switch_branch(repo.path(), "main").unwrap();

        // Cannot delete protected base branch
        let main_err = delete_clean_branch(repo.path(), "main", "main").unwrap_err();
        assert!(main_err.contains("protected"));

        // Cannot delete unmerged branch
        let unmerged_err = delete_clean_branch(repo.path(), "feat/unmerged", "main").unwrap_err();
        assert!(unmerged_err.contains("not clean/merged"));

        // list_branches marks clean/merged branch with is_merged = true and unmerged = false
        let listed = list_branches(repo.path()).unwrap();
        let clean_info = listed.branches.iter().find(|b| b.name == "chore/clean-empty").unwrap();
        let unmerged_info = listed.branches.iter().find(|b| b.name == "feat/unmerged").unwrap();
        assert!(clean_info.is_merged);
        assert!(!unmerged_info.is_merged);

        // Clean branch deletes safely
        let deleted = delete_clean_branch(repo.path(), "chore/clean-empty", "main").unwrap();
        assert!(deleted.deleted);
        assert_eq!(deleted.branch, "chore/clean-empty");
        assert!(!branch_exists(repo.path(), "chore/clean-empty"));

        // After merging feat/unmerged, it becomes clean/merged and can be deleted
        let merged = merge_branch(repo.path(), "feat/unmerged", "main", false).unwrap();
        assert!(merged.merged);
        let deleted_merged = delete_clean_branch(repo.path(), "feat/unmerged", "main").unwrap();
        assert!(deleted_merged.deleted);
        assert!(!branch_exists(repo.path(), "feat/unmerged"));
    }

    #[test]
    fn ensure_ref_or_create_branch_creates_missing_branch_and_reuses_existing() {
        let repo = init_temp_repo();
        // Existing branch is reused without error
        assert!(!ensure_ref_or_create_branch(repo.path(), "main").unwrap());
        // Missing branch is automatically created at HEAD without switching current branch
        assert!(ensure_ref_or_create_branch(repo.path(), "feat/auto-loop-base").unwrap());
        assert!(branch_exists(repo.path(), "feat/auto-loop-base"));
        assert_eq!(current_branch(repo.path()).unwrap().as_deref(), Some("main"));
        // Second call sees it already exists
        assert!(!ensure_ref_or_create_branch(repo.path(), "feat/auto-loop-base").unwrap());
        // Invalid branch name returns an error
        assert!(ensure_ref_or_create_branch(repo.path(), "bad branch name").is_err());
    }
}
