use crate::fs_watcher::{format_epoch_ms_rfc3339, EchoSuppressionCache};
use crate::types::{
    CreateKanbanCardRequest, KanbanBoard, KanbanCard, KanbanColumn, UpdateKanbanCardRequest,
};
use crate::workspace::sha256_hex;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::NamedTempFile;

pub const KANBAN_REL_PATH: &str = ".hub/kanban.json";

const VALID_PRIORITIES: &[&str] = &["low", "medium", "high", "urgent"];

static CARD_SEQ: AtomicU64 = AtomicU64::new(1);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn now_rfc3339() -> String {
    format_epoch_ms_rfc3339(now_epoch_ms())
}

fn generate_card_id() -> String {
    let ms = now_epoch_ms();
    let seq = CARD_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("card-{ms}-{seq}")
}

/// Returns the 5 default columns for a new workspace Kanban board.
pub fn default_kanban_columns() -> Vec<KanbanColumn> {
    vec![
        KanbanColumn {
            id: "backlog".to_string(),
            title: "Backlog".to_string(),
        },
        KanbanColumn {
            id: "todo".to_string(),
            title: "To Do".to_string(),
        },
        KanbanColumn {
            id: "in_progress".to_string(),
            title: "In Progress".to_string(),
        },
        KanbanColumn {
            id: "review".to_string(),
            title: "Review".to_string(),
        },
        KanbanColumn {
            id: "done".to_string(),
            title: "Done".to_string(),
        },
    ]
}

pub fn default_kanban_board() -> KanbanBoard {
    KanbanBoard {
        schema_version: 1,
        columns: default_kanban_columns(),
        cards: Vec::new(),
    }
}

fn kanban_file_path(workspace_root: &Path) -> PathBuf {
    workspace_root.join(KANBAN_REL_PATH)
}

fn validate_title(title: &str) -> Result<String, String> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err("kanban card title cannot be empty".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_priority(priority: &str) -> Result<String, String> {
    let normalized = priority.trim().to_ascii_lowercase();
    if !VALID_PRIORITIES.contains(&normalized.as_str()) {
        return Err(format!(
            "invalid kanban priority '{}': expected one of {}",
            priority,
            VALID_PRIORITIES.join(", ")
        ));
    }
    Ok(normalized)
}

fn validate_column_exists(board: &KanbanBoard, column_id: &str) -> Result<(), String> {
    if board.columns.iter().any(|c| c.id == column_id) {
        Ok(())
    } else {
        Err(format!("unknown kanban column_id '{column_id}'"))
    }
}

/// Mtime + size validated cache for `<workspace_root>/.hub/kanban.json`.
#[derive(Debug, Default)]
pub struct KanbanBoardCache {
    cached: Option<CachedKanbanBoard>,
}

#[derive(Debug, Clone)]
struct CachedKanbanBoard {
    workspace_root: PathBuf,
    modified: Option<SystemTime>,
    len: u64,
    board: KanbanBoard,
}

impl KanbanBoardCache {
    pub fn clear(&mut self) {
        self.cached = None;
    }

    pub fn load_or_read(&mut self, workspace_root: &Path) -> Result<KanbanBoard, String> {
        let path = kanban_file_path(workspace_root);
        let meta = match fs::metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                self.cached = None;
                return Ok(default_kanban_board());
            }
            Err(e) => return Err(format!("failed to stat {}: {e}", KANBAN_REL_PATH)),
        };
        let modified = meta.modified().ok();
        let len = meta.len();
        if let Some(ref entry) = self.cached {
            if entry.workspace_root == workspace_root
                && entry.modified.is_some()
                && entry.modified == modified
                && entry.len == len
            {
                return Ok(entry.board.clone());
            }
        }
        let board = parse_kanban_file(&path)?;
        self.cached = Some(CachedKanbanBoard {
            workspace_root: workspace_root.to_path_buf(),
            modified,
            len,
            board: board.clone(),
        });
        Ok(board)
    }

    pub fn update_from_disk(&mut self, workspace_root: &Path, board: KanbanBoard) {
        let path = kanban_file_path(workspace_root);
        if let Ok(meta) = fs::metadata(&path) {
            self.cached = Some(CachedKanbanBoard {
                workspace_root: workspace_root.to_path_buf(),
                modified: meta.modified().ok(),
                len: meta.len(),
                board,
            });
        } else {
            self.cached = None;
        }
    }
}

fn parse_kanban_file(path: &Path) -> Result<KanbanBoard, String> {
    let bytes =
        fs::read(path).map_err(|e| format!("failed to read {}: {e}", KANBAN_REL_PATH))?;
    let mut board: KanbanBoard = serde_json::from_slice(&bytes)
        .map_err(|e| format!("failed to parse {}: {e}", KANBAN_REL_PATH))?;
    if board.columns.is_empty() {
        board.columns = default_kanban_columns();
    }
    if board.schema_version == 0 {
        board.schema_version = 1;
    }
    Ok(board)
}

/// Loads `<workspace_root>/.hub/kanban.json`, or returns the default 5-column board if absent.
pub fn load_kanban_board(workspace_root: &Path) -> Result<KanbanBoard, String> {
    let path = kanban_file_path(workspace_root);
    if !path.exists() {
        return Ok(default_kanban_board());
    }
    parse_kanban_file(&path)
}

/// Cached variant of `load_kanban_board` validated by file mtime and byte length.
pub fn load_kanban_board_cached(
    workspace_root: &Path,
    cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanBoard, String> {
    if let Ok(mut guard) = cache.lock() {
        return guard.load_or_read(workspace_root);
    }
    load_kanban_board(workspace_root)
}

/// Atomically writes `board` to `<workspace_root>/.hub/kanban.json` and records the write in `echo_cache`.
pub fn save_kanban_board(
    workspace_root: &Path,
    board: &KanbanBoard,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<(), String> {
    let path = kanban_file_path(workspace_root);
    let hub_dir = path
        .parent()
        .ok_or_else(|| "invalid kanban path".to_string())?;
    fs::create_dir_all(hub_dir).map_err(|e| format!("failed to create .hub dir: {e}"))?;

    let bytes = serde_json::to_vec(board)
        .map_err(|e| format!("failed to serialize kanban board: {e}"))?;
    let sha256 = sha256_hex(&bytes);

    let mut tmp = NamedTempFile::new_in(hub_dir)
        .map_err(|e| format!("failed to create temp file for kanban.json: {e}"))?;
    tmp.write_all(&bytes)
        .map_err(|e| format!("failed to write temp kanban.json: {e}"))?;
    tmp.flush()
        .map_err(|e| format!("failed to flush temp kanban.json: {e}"))?;
    tmp.persist(&path)
        .map_err(|e| format!("failed to persist {}: {}", KANBAN_REL_PATH, e.error))?;

    if let Ok(mut cache) = echo_cache.lock() {
        cache.record_write(KANBAN_REL_PATH, sha256);
    }
    Ok(())
}

fn load_with_optional_cache(
    workspace_root: &Path,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    match board_cache {
        Some(cache) => load_kanban_board_cached(workspace_root, cache),
        None => load_kanban_board(workspace_root),
    }
}

fn save_with_optional_cache(
    workspace_root: &Path,
    board: KanbanBoard,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    save_kanban_board(workspace_root, &board, echo_cache)?;
    if let Some(cache) = board_cache {
        if let Ok(mut guard) = cache.lock() {
            guard.update_from_disk(workspace_root, board.clone());
        }
    }
    Ok(board)
}

/// Creates a new card on the Kanban board and persists it atomically.
pub fn create_kanban_card(
    workspace_root: &Path,
    req: CreateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanCard, String> {
    create_kanban_card_impl(workspace_root, req, echo_cache, None)
}

/// Cached variant of `create_kanban_card`.
pub fn create_kanban_card_cached(
    workspace_root: &Path,
    req: CreateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanCard, String> {
    create_kanban_card_impl(workspace_root, req, echo_cache, Some(board_cache))
}

fn create_kanban_card_impl(
    workspace_root: &Path,
    req: CreateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanCard, String> {
    let title = validate_title(&req.title)?;
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;

    let fallback_col = if board.columns.iter().any(|c| c.id == "todo") {
        "todo".to_string()
    } else {
        board
            .columns
            .first()
            .map(|c| c.id.clone())
            .unwrap_or_else(|| "todo".to_string())
    };
    let column_id = req
        .column_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or(fallback_col);
    validate_column_exists(&board, &column_id)?;

    let priority = match req.priority.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => validate_priority(p)?,
        None => "medium".to_string(),
    };

    let now = now_rfc3339();
    let card = KanbanCard {
        id: generate_card_id(),
        title,
        description: req.description.unwrap_or_default(),
        column_id,
        priority,
        labels: req.labels,
        linked_files: req.linked_files,
        loop_run_id: None,
        created_at: now.clone(),
        updated_at: now,
    };

    board.cards.push(card.clone());
    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)?;
    Ok(card)
}

/// Updates an existing card on the Kanban board and persists it atomically.
pub fn update_kanban_card(
    workspace_root: &Path,
    req: UpdateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanCard, String> {
    update_kanban_card_impl(workspace_root, req, echo_cache, None)
}

/// Cached variant of `update_kanban_card`.
pub fn update_kanban_card_cached(
    workspace_root: &Path,
    req: UpdateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanCard, String> {
    update_kanban_card_impl(workspace_root, req, echo_cache, Some(board_cache))
}

fn update_kanban_card_impl(
    workspace_root: &Path,
    req: UpdateKanbanCardRequest,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanCard, String> {
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;

    if let Some(ref col) = req.column_id {
        validate_column_exists(&board, col.trim())?;
    }
    let validated_title = match req.title {
        Some(ref t) => Some(validate_title(t)?),
        None => None,
    };
    let validated_priority = match req.priority {
        Some(ref p) => Some(validate_priority(p)?),
        None => None,
    };

    let idx = board
        .cards
        .iter()
        .position(|c| c.id == req.id)
        .ok_or_else(|| format!("kanban card '{}' not found", req.id))?;

    {
        let card = &mut board.cards[idx];
        if let Some(title) = validated_title {
            card.title = title;
        }
        if let Some(desc) = req.description {
            card.description = desc;
        }
        if let Some(col) = req.column_id {
            card.column_id = col.trim().to_string();
        }
        if let Some(prio) = validated_priority {
            card.priority = prio;
        }
        if let Some(labels) = req.labels {
            card.labels = labels;
        }
        if let Some(linked_files) = req.linked_files {
            card.linked_files = linked_files;
        }
        if let Some(loop_run_id) = req.loop_run_id {
            card.loop_run_id = if loop_run_id.trim().is_empty() {
                None
            } else {
                Some(loop_run_id)
            };
        }
        card.updated_at = now_rfc3339();
    }

    let updated = board.cards[idx].clone();
    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)?;
    Ok(updated)
}

/// Moves a card to `target_column_id` (optionally at `target_index` within that column).
pub fn move_kanban_card(
    workspace_root: &Path,
    card_id: &str,
    target_column_id: &str,
    target_index: Option<usize>,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanBoard, String> {
    move_kanban_card_impl(
        workspace_root,
        card_id,
        target_column_id,
        target_index,
        echo_cache,
        None,
    )
}

/// Cached variant of `move_kanban_card`.
pub fn move_kanban_card_cached(
    workspace_root: &Path,
    card_id: &str,
    target_column_id: &str,
    target_index: Option<usize>,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanBoard, String> {
    move_kanban_card_impl(
        workspace_root,
        card_id,
        target_column_id,
        target_index,
        echo_cache,
        Some(board_cache),
    )
}

fn move_kanban_card_impl(
    workspace_root: &Path,
    card_id: &str,
    target_column_id: &str,
    target_index: Option<usize>,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;
    let target_col = target_column_id.trim();
    validate_column_exists(&board, target_col)?;

    let current_pos = board
        .cards
        .iter()
        .position(|c| c.id == card_id)
        .ok_or_else(|| format!("kanban card '{card_id}' not found"))?;

    let mut card = board.cards.remove(current_pos);
    card.column_id = target_col.to_string();
    card.updated_at = now_rfc3339();

    if let Some(idx) = target_index {
        let mut seen_in_col = 0usize;
        let mut insert_pos = board.cards.len();
        for (i, c) in board.cards.iter().enumerate() {
            if c.column_id == target_col {
                if seen_in_col == idx {
                    insert_pos = i;
                    break;
                }
                seen_in_col += 1;
            }
        }
        board.cards.insert(insert_pos, card);
    } else {
        board.cards.push(card);
    }

    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)
}

/// Deletes a card by `card_id` and persists the updated board.
pub fn delete_kanban_card(
    workspace_root: &Path,
    card_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanBoard, String> {
    delete_kanban_card_impl(workspace_root, card_id, echo_cache, None)
}

/// Cached variant of `delete_kanban_card`.
pub fn delete_kanban_card_cached(
    workspace_root: &Path,
    card_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanBoard, String> {
    delete_kanban_card_impl(workspace_root, card_id, echo_cache, Some(board_cache))
}

fn delete_kanban_card_impl(
    workspace_root: &Path,
    card_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;
    let pos = board
        .cards
        .iter()
        .position(|c| c.id == card_id)
        .ok_or_else(|| format!("kanban card '{card_id}' not found"))?;
    board.cards.remove(pos);
    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)
}

fn generate_column_id(title: &str, existing: &[KanbanColumn]) -> String {
    let mut base = String::new();
    let mut prev_sep = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            base.push(ch.to_ascii_lowercase());
            prev_sep = false;
        } else if !prev_sep && !base.is_empty() {
            base.push('_');
            prev_sep = true;
        }
    }
    let base = base.trim_matches('_').to_string();
    let stem = if base.is_empty() {
        "board".to_string()
    } else {
        base.chars().take(32).collect()
    };
    if !existing.iter().any(|c| c.id == stem) {
        return stem;
    }
    let mut idx = 2usize;
    loop {
        let candidate = format!("{stem}_{idx}");
        if !existing.iter().any(|c| c.id == candidate) {
            return candidate;
        }
        idx += 1;
    }
}

/// Adds a new column to the Kanban board and persists it atomically.
pub fn create_kanban_column(
    workspace_root: &Path,
    title: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanBoard, String> {
    create_kanban_column_impl(workspace_root, title, echo_cache, None)
}

/// Cached variant of `create_kanban_column`.
pub fn create_kanban_column_cached(
    workspace_root: &Path,
    title: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanBoard, String> {
    create_kanban_column_impl(workspace_root, title, echo_cache, Some(board_cache))
}

fn create_kanban_column_impl(
    workspace_root: &Path,
    title: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("kanban column title cannot be empty".to_string());
    }
    if clean_title.chars().count() > 48 {
        return Err("kanban column title must be at most 48 characters".to_string());
    }
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;
    let id = generate_column_id(clean_title, &board.columns);
    board.columns.push(KanbanColumn {
        id,
        title: clean_title.to_string(),
    });
    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)
}

/// Deletes a column and all cards inside it (preserving at least 1 column on the board).
pub fn delete_kanban_column(
    workspace_root: &Path,
    column_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
) -> Result<KanbanBoard, String> {
    delete_kanban_column_impl(workspace_root, column_id, echo_cache, None)
}

/// Cached variant of `delete_kanban_column`.
pub fn delete_kanban_column_cached(
    workspace_root: &Path,
    column_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: &Mutex<KanbanBoardCache>,
) -> Result<KanbanBoard, String> {
    delete_kanban_column_impl(workspace_root, column_id, echo_cache, Some(board_cache))
}

fn delete_kanban_column_impl(
    workspace_root: &Path,
    column_id: &str,
    echo_cache: &Mutex<EchoSuppressionCache>,
    board_cache: Option<&Mutex<KanbanBoardCache>>,
) -> Result<KanbanBoard, String> {
    let target = column_id.trim();
    let mut board = load_with_optional_cache(workspace_root, board_cache)?;
    validate_column_exists(&board, target)?;
    if board.columns.len() <= 1 {
        return Err("cannot delete the last remaining kanban column".to_string());
    }
    board.columns.retain(|c| c.id != target);
    board.cards.retain(|c| c.column_id != target);
    save_with_optional_cache(workspace_root, board, echo_cache, board_cache)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn load_returns_default_five_columns_when_missing() {
        let dir = TempDir::new().unwrap();
        let board = load_kanban_board(dir.path()).unwrap();
        assert_eq!(board.schema_version, 1);
        assert!(board.cards.is_empty());
        let ids: Vec<&str> = board.columns.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["backlog", "todo", "in_progress", "review", "done"]);
    }

    #[test]
    fn create_update_move_and_delete_card_lifecycle() {
        let dir = TempDir::new().unwrap();
        let echo = Mutex::new(EchoSuppressionCache::default());

        let c1 = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "  Implement jump physics  ".to_string(),
                description: Some("Add variable jump height".to_string()),
                column_id: Some("todo".to_string()),
                priority: Some("high".to_string()),
                labels: vec!["gameplay".to_string()],
                linked_files: vec!["game/player.gd".to_string()],
            },
            &echo,
        )
        .unwrap();
        assert_eq!(c1.title, "Implement jump physics");
        assert_eq!(c1.column_id, "todo");
        assert_eq!(c1.priority, "high");

        let raw = fs::read_to_string(dir.path().join(KANBAN_REL_PATH)).unwrap();
        let written_sha = sha256_hex(raw.as_bytes());
        assert!(echo.lock().unwrap().should_suppress(KANBAN_REL_PATH, &written_sha));

        let c2 = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "Add coyote time".to_string(),
                ..Default::default()
            },
            &echo,
        )
        .unwrap();
        assert_eq!(c2.column_id, "todo");
        assert_eq!(c2.priority, "medium");

        let updated = update_kanban_card(
            dir.path(),
            UpdateKanbanCardRequest {
                id: c1.id.clone(),
                title: Some("Implement double jump".to_string()),
                priority: Some("urgent".to_string()),
                loop_run_id: Some("run-123".to_string()),
                ..Default::default()
            },
            &echo,
        )
        .unwrap();
        assert_eq!(updated.title, "Implement double jump");
        assert_eq!(updated.priority, "urgent");
        assert_eq!(updated.loop_run_id.as_deref(), Some("run-123"));

        // Move c2 to in_progress, then move c1 to in_progress at index 0
        move_kanban_card(dir.path(), &c2.id, "in_progress", None, &echo).unwrap();
        let board = move_kanban_card(dir.path(), &c1.id, "in_progress", Some(0), &echo).unwrap();
        let in_prog: Vec<&str> = board
            .cards
            .iter()
            .filter(|c| c.column_id == "in_progress")
            .map(|c| c.id.as_str())
            .collect();
        assert_eq!(in_prog, vec![c1.id.as_str(), c2.id.as_str()]);

        let board = delete_kanban_card(dir.path(), &c1.id, &echo).unwrap();
        assert_eq!(board.cards.len(), 1);
        assert_eq!(board.cards[0].id, c2.id);

        assert!(delete_kanban_card(dir.path(), "nonexistent", &echo).is_err());
    }

    #[test]
    fn rejects_empty_title_invalid_priority_and_unknown_column() {
        let dir = TempDir::new().unwrap();
        let echo = Mutex::new(EchoSuppressionCache::default());

        let err_title = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "   ".to_string(),
                ..Default::default()
            },
            &echo,
        )
        .unwrap_err();
        assert!(err_title.contains("empty"));

        let err_prio = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "Valid".to_string(),
                priority: Some("critical".to_string()),
                ..Default::default()
            },
            &echo,
        )
        .unwrap_err();
        assert!(err_prio.contains("priority"));

        let err_col = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "Valid".to_string(),
                column_id: Some("archived".to_string()),
                ..Default::default()
            },
            &echo,
        )
        .unwrap_err();
        assert!(err_col.contains("column_id"));
    }

    #[test]
    fn create_and_delete_column_cascades_cards_and_protects_last_column() {
        let dir = TempDir::new().unwrap();
        let echo = Mutex::new(EchoSuppressionCache::default());

        let board = create_kanban_column(dir.path(), "Playtest QA", &echo).unwrap();
        assert_eq!(board.columns.len(), 6);
        assert_eq!(board.columns.last().unwrap().id, "playtest_qa");
        assert_eq!(board.columns.last().unwrap().title, "Playtest QA");

        let _ = create_kanban_card(
            dir.path(),
            CreateKanbanCardRequest {
                title: "Test boss arena".to_string(),
                column_id: Some("playtest_qa".to_string()),
                ..Default::default()
            },
            &echo,
        )
        .unwrap();

        let after_del = delete_kanban_column(dir.path(), "playtest_qa", &echo).unwrap();
        assert_eq!(after_del.columns.len(), 5);
        assert!(after_del.cards.is_empty());

        for col_id in ["backlog", "todo", "in_progress", "review"] {
            delete_kanban_column(dir.path(), col_id, &echo).unwrap();
        }
        let err = delete_kanban_column(dir.path(), "done", &echo).unwrap_err();
        assert!(err.contains("last remaining"));
    }
}
