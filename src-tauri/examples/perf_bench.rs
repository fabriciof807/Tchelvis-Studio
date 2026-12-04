use game_hub_lib::fs_watcher::{
    list_loop_runs, parse_loop_run_state, should_ignore_path, EchoSuppressionCache, LoopStateCache,
};
use game_hub_lib::kanban::{create_kanban_card, load_kanban_board, move_kanban_card, update_kanban_card};
use game_hub_lib::sidecar::{OfflinePiAdapter, PiSidecarAdapter, ProcessPiAdapter};
use game_hub_lib::types::{
    ActiveContext, AmbientEnvelope, CreateKanbanCardRequest, GlobalConfig, UpdateKanbanCardRequest,
};
use game_hub_lib::{
    cmd_get_workspace_tree, cmd_open_workspace, cmd_read_binary_file, cmd_read_markdown_file,
    AppState,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;
use tempfile::TempDir;

fn read_rss_kb() -> u64 {
    let Ok(status) = fs::read_to_string("/proc/self/status") else {
        return 0;
    };
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let kb_str = rest.trim().trim_end_matches("kB").trim();
            if let Ok(kb) = kb_str.parse::<u64>() {
                return kb;
            }
        }
    }
    0
}

fn percentile_ms(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64 - 1.0) * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

fn summarize(name: &str, mode: &str, samples_ms: &mut [f64]) {
    samples_ms.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let min = samples_ms.first().copied().unwrap_or(0.0);
    let max = samples_ms.last().copied().unwrap_or(0.0);
    let p50 = percentile_ms(samples_ms, 0.50);
    let p95 = percentile_ms(samples_ms, 0.95);
    let p99 = percentile_ms(samples_ms, 0.99);
    let stalls_16ms = samples_ms.iter().filter(|&&v| v > 16.0).count();
    println!(
        "METRIC|{}|{}|n={}|min={:.3}|p50={:.3}|p95={:.3}|p99={:.3}|max={:.3}|stalls_gt_16ms={}",
        name,
        mode,
        samples_ms.len(),
        min,
        p50,
        p95,
        p99,
        max,
        stalls_16ms
    );
}

fn build_synthetic_workspace(root: &Path) {
    // 2,000+ files across nested dirs
    for d in 0..40 {
        let dir = root.join(format!("world/region_{d:02}/sub"));
        fs::create_dir_all(&dir).unwrap();
        for f in 0..50 {
            let file_path = dir.join(format!("note_{f:02}.md"));
            fs::write(
                &file_path,
                format!("# Region {d} Note {f}\n\n[[note_00]] content for benchmarking.\n"),
            )
            .unwrap();
        }
    }

    // Binary assets: 2 MiB image + 6 MiB 3D GLB-like payload
    let assets_dir = root.join("assets");
    fs::create_dir_all(&assets_dir).unwrap();
    let img_bytes: Vec<u8> = (0..(2 * 1024 * 1024)).map(|i| (i % 251) as u8).collect();
    fs::write(assets_dir.join("sprite_2mb.png"), &img_bytes).unwrap();
    let model_bytes: Vec<u8> = (0..(6 * 1024 * 1024)).map(|i| ((i * 7) % 251) as u8).collect();
    fs::write(assets_dir.join("hero_6mb.glb"), &model_bytes).unwrap();

    // Kanban board with 500 cards
    let echo = Mutex::new(EchoSuppressionCache::default());
    for i in 0..500 {
        let col = match i % 5 {
            0 => "backlog",
            1 => "todo",
            2 => "in_progress",
            3 => "review",
            _ => "done",
        };
        let prio = match i % 4 {
            0 => "low",
            1 => "medium",
            2 => "high",
            _ => "urgent",
        };
        let _ = create_kanban_card(
            root,
            CreateKanbanCardRequest {
                title: format!("Task #{i}: Implement combat system"),
                description: Some("Detailed specification for benchmarking kanban throughput.".to_string()),
                column_id: Some(col.to_string()),
                priority: Some(prio.to_string()),
                labels: vec!["combat".to_string(), format!("sprint-{}", i % 6)],
                linked_files: vec![],
            },
            &echo,
        )
        .unwrap();
    }

    // 20 loop runs
    for r in 0..20 {
        let run_dir = root.join(format!(".loops/runs/run-{r:03}"));
        fs::create_dir_all(&run_dir).unwrap();
        fs::write(run_dir.join("input.md"), format!("# Loop Run {r}\n\nGoal description.\n")).unwrap();
        fs::write(
            run_dir.join("state.json"),
            format!(
                r#"{{"schema_version":1,"run_id":"run-{r:03}","workflow":"fast-worker-reviewer","status":"PASS","current_cycle":1,"max_cycles":3,"started_at_ms":1700000000000,"finished_at_ms":1700000050000,"executions":[{{"cycle":1,"stage_id":"implement","role":"worker","outcome":"OK","started_at_ms":1700000000000,"finished_at_ms":1700000030000}}]}}"#
            ),
        )
        .unwrap();
    }
}

fn create_fake_pi_script(dir: &Path) -> PathBuf {
    let jsonl_path = dir.join("pi_stream_payload.jsonl");
    let mut lines = String::with_capacity(256 * 1024);
    for t in 0..100 {
        lines.push_str(&format!(
            r#"{{"type":"tool_execution_start","toolCallId":"tc-{t}","toolName":"read_file","args":{{"path":"world/region_00/sub/note_00.md","idx":{t}}}}}"#
        ));
        lines.push('\n');
        lines.push_str(&format!(
            r#"{{"type":"tool_execution_end","toolCallId":"tc-{t}","toolName":"read_file","isError":false,"result":{{"ok":true,"bytes":1024}}}}"#
        ));
        lines.push('\n');
    }
    for d in 0..1500 {
        lines.push_str(&format!(
            r#"{{"type":"message_update","assistantMessageEvent":{{"type":"text_delta","delta":"token-{d} "}}}}"#
        ));
        lines.push('\n');
    }
    fs::write(&jsonl_path, lines).unwrap();

    let script_path = dir.join("fake-pi.sh");
    let script = format!("#!/bin/sh\ncat \"{}\"\n", jsonl_path.display());
    fs::write(&script_path, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script_path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    script_path
}

fn main() {
    let tmp = TempDir::new().unwrap();
    let ws_root = tmp.path().join("ws");
    fs::create_dir_all(&ws_root).unwrap();
    build_synthetic_workspace(&ws_root);

    let rss_idle_kb = read_rss_kb();
    println!("RSS|idle_kb={rss_idle_kb}");

    // 1. Cold & Warm: Startup + Open Workspace + Workspace Tree (5 samples each)
    let mut open_cold = Vec::with_capacity(5);
    let mut tree_cold = Vec::with_capacity(5);
    for _ in 0..5 {
        let state = AppState::new(GlobalConfig::default());
        let t0 = Instant::now();
        cmd_open_workspace(&state, ws_root.to_string_lossy().to_string()).unwrap();
        open_cold.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t1 = Instant::now();
        let tree = cmd_get_workspace_tree(&state).unwrap();
        assert!(!tree.is_empty());
        tree_cold.push(t1.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("open_workspace", "cold", &mut open_cold);
    summarize("workspace_tree_2000files", "cold", &mut tree_cold);

    let state = AppState::new(GlobalConfig::default());
    cmd_open_workspace(&state, ws_root.to_string_lossy().to_string()).unwrap();
    // Warmup
    let _ = cmd_get_workspace_tree(&state).unwrap();
    let mut tree_warm = Vec::with_capacity(7);
    for _ in 0..7 {
        let t0 = Instant::now();
        let tree = cmd_get_workspace_tree(&state).unwrap();
        assert!(!tree.is_empty());
        tree_warm.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("workspace_tree_2000files", "warm", &mut tree_warm);

    // 2. Kanban 500 cards: load + move/update burst
    let mut kanban_load_samples = Vec::with_capacity(7);
    for _ in 0..7 {
        let t0 = Instant::now();
        let board = load_kanban_board(&ws_root).unwrap();
        assert_eq!(board.cards.len(), 500);
        kanban_load_samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("kanban_load_500cards", "warm", &mut kanban_load_samples);

    let echo = Mutex::new(EchoSuppressionCache::default());
    let board = load_kanban_board(&ws_root).unwrap();
    let first_id = board.cards[0].id.clone();
    let mut kanban_mut_samples = Vec::with_capacity(7);
    for i in 0..7 {
        let target_col = if i % 2 == 0 { "review" } else { "in_progress" };
        let t0 = Instant::now();
        let _ = move_kanban_card(&ws_root, &first_id, target_col, Some(0), &echo).unwrap();
        let _ = update_kanban_card(
            &ws_root,
            UpdateKanbanCardRequest {
                id: first_id.clone(),
                title: Some(format!("Updated Task {i}")),
                description: None,
                column_id: None,
                priority: Some("high".to_string()),
                labels: None,
                linked_files: None,
                loop_run_id: None,
            },
            &echo,
        )
        .unwrap();
        kanban_mut_samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("kanban_move_update_500cards", "warm", &mut kanban_mut_samples);

    // 3. Binary asset loading (2MB image + 6MB 3D model) cold & warm
    let mut img_samples = Vec::with_capacity(7);
    let mut model_samples = Vec::with_capacity(7);
    for _ in 0..7 {
        let t0 = Instant::now();
        let b64_img = cmd_read_binary_file(&state, "assets/sprite_2mb.png".to_string()).unwrap();
        assert!(!b64_img.is_empty());
        img_samples.push(t0.elapsed().as_secs_f64() * 1000.0);

        let t1 = Instant::now();
        let b64_mod = cmd_read_binary_file(&state, "assets/hero_6mb.glb".to_string()).unwrap();
        assert!(!b64_mod.is_empty());
        model_samples.push(t1.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("read_binary_image_2mb", "warm", &mut img_samples);
    summarize("read_binary_model3d_6mb", "warm", &mut model_samples);

    // 4. Loop runs + Watcher filter + Pi Durable JSONL parsing
    let mut loop_samples = Vec::with_capacity(7);
    let mut loop_cache = LoopStateCache::default();
    for _ in 0..7 {
        let t0 = Instant::now();
        let runs = list_loop_runs(&ws_root, &mut loop_cache).unwrap();
        assert_eq!(runs.len(), 20);
        loop_samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("list_loop_runs_20", "warm", &mut loop_samples);

    let mut watcher_samples = Vec::with_capacity(5);
    for _ in 0..5 {
        let t0 = Instant::now();
        let mut ignored = 0usize;
        for i in 0..10_000 {
            let p = match i % 4 {
                0 => "src/target/debug/foo.o",
                1 => "node_modules/three/build/three.js",
                2 => "world/region_01/sub/note_01.md",
                _ => "game/.godot/imported/tex.ctex",
            };
            if should_ignore_path(p) {
                ignored += 1;
            }
        }
        assert!(ignored > 0);
        watcher_samples.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    summarize("watcher_filter_10k_paths", "warm", &mut watcher_samples);

    let fake_pi = create_fake_pi_script(tmp.path());
    let pi_agent_dir = tmp.path().join("pi-agent");
    fs::create_dir_all(&pi_agent_dir).unwrap();
    let mut pi_samples = Vec::with_capacity(5);
    for i in 0..5 {
        let mut adapter = ProcessPiAdapter::with_agent_dir(fake_pi.clone(), pi_agent_dir.clone());
        let env = AmbientEnvelope {
            user_message: format!("Analyze turn {i}"),
            active_context: ActiveContext {
                focused_panel: Some("md:world/region_00/sub/note_00.md".to_string()),
                open_tabs: vec!["world/region_00/sub/note_00.md".to_string()],
                dirty_files: vec!["world/region_00/sub/note_00.md".to_string()],
                latest_loop: None,
                current_branch: Some("master".to_string()),
                available_workflows: vec!["fast-worker-reviewer".to_string()],
                kanban_columns: vec![],
                studio_manual_hint: None,
            },
            one_shot_attachments: vec![],
        };
        let t0 = Instant::now();
        let ack = adapter.send_message(&ws_root, &env).unwrap();
        assert_eq!(ack.tool_calls.len(), 100);
        assert!(ack.reply_text.contains("token-1499"));
        pi_samples.push(t0.elapsed().as_secs_f64() * 1000.0);
        adapter.shutdown();
    }
    summarize("pi_durable_jsonl_1500deltas_100tools", "cold_proc", &mut pi_samples);

    // 5. Memory RSS after 50 repeated asset/markdown/echo/chat cycles
    let mut echo_cache = EchoSuppressionCache::default();
    let mut offline_pi = OfflinePiAdapter;
    for cycle in 0..50 {
        let _ = cmd_read_binary_file(&state, "assets/sprite_2mb.png".to_string()).unwrap();
        let _ = cmd_read_binary_file(&state, "assets/hero_6mb.glb".to_string()).unwrap();
        let _ = cmd_read_markdown_file(&state, "world/region_00/sub/note_00.md".to_string()).unwrap();
        echo_cache.record_write(&format!("world/tmp/file_{cycle}.md"), format!("sha-{cycle}"));
        let _ = parse_loop_run_state(
            "run-000",
            &ws_root.join(".loops/runs/run-000"),
            &fs::read_to_string(ws_root.join(".loops/runs/run-000/state.json")).unwrap(),
        )
        .unwrap();
        let _ = offline_pi
            .send_message(
                &ws_root,
                &AmbientEnvelope {
                    user_message: format!("cycle {cycle}"),
                    active_context: ActiveContext {
                        focused_panel: None,
                        open_tabs: vec![],
                        dirty_files: vec![],
                        latest_loop: None,
                        current_branch: None,
                        available_workflows: vec![],
                        kanban_columns: vec![],
                        studio_manual_hint: None,
                    },
                    one_shot_attachments: vec![],
                },
            )
            .unwrap();
    }
    let rss_after_kb = read_rss_kb();
    println!("RSS|after_50_cycles_kb={rss_after_kb}");
    println!("RSS|delta_kb={}", rss_after_kb.saturating_sub(rss_idle_kb));
}
