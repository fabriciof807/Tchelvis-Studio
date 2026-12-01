import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, '.work', 'bench-bundle.mjs');
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

// Bundle production TS modules so we benchmark real compiled code (never dev/HMR).
await build({
  stdin: {
    contents: `
      export { useWorkspaceStore } from './src/store/workspaceStore.ts';
      export { base64ToUint8Array, getMediaKind, getFileExtension } from './src/panels/mediaUtils.ts';
      export { ChatMarkdown } from './src/components/ChatMarkdown.tsx';
      export { renderToStaticMarkup } from 'react-dom/server';
      export * as React from 'react';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  external: ['react', 'react-dom', 'react-dom/server'],
  outfile: OUT_FILE,
});

const mod = await import(pathToFileURL(OUT_FILE).href);
const { useWorkspaceStore, base64ToUint8Array, getMediaKind, ChatMarkdown, renderToStaticMarkup, React } = mod;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.round((sorted.length - 1) * p));
  return sorted[idx];
}

function summarize(name, mode, samplesMs) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const p99 = percentile(sorted, 0.99);
  const stalls16 = sorted.filter((v) => v > 16.0).length;
  console.log(
    `METRIC|${name}|${mode}|n=${sorted.length}|min=${min.toFixed(3)}|p50=${p50.toFixed(3)}|p95=${p95.toFixed(3)}|p99=${p99.toFixed(3)}|max=${max.toFixed(3)}|stalls_gt_16ms=${stalls16}`
  );
}

// Synthetic fixtures
function makeFileTree(dirs = 40, filesPerDir = 50) {
  const nodes = [];
  for (let d = 0; d < dirs; d++) {
    const children = [];
    for (let f = 0; f < filesPerDir; f++) {
      children.push({
        name: `note_${f}.md`,
        rel_path: `world/region_${d}/note_${f}.md`,
        is_dir: false,
        children: [],
      });
    }
    nodes.push({
      name: `region_${d}`,
      rel_path: `world/region_${d}`,
      is_dir: true,
      children,
    });
  }
  return nodes;
}

function makeKanbanCards(count = 500) {
  const cols = ['backlog', 'todo', 'in_progress', 'review', 'done'];
  const prios = ['low', 'medium', 'high', 'urgent'];
  const cards = [];
  for (let i = 0; i < count; i++) {
    cards.push({
      id: `card-${i}`,
      title: `Task #${i}: Implement combat system`,
      description: 'Detailed specification for kanban benchmarking.',
      column_id: cols[i % cols.length],
      priority: prios[i % prios.length],
      labels: ['combat', `sprint-${i % 6}`],
      linked_files: [],
      loop_run_id: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    });
  }
  return { cols, cards };
}

const rssIdleKb = Math.round(process.memoryUsage().rss / 1024);
console.log(`RSS|frontend_idle_kb=${rssIdleKb}`);

// 1. File tree traversal + dirty lookup (2,000 files, 200 dirty files)
const tree = makeFileTree(40, 50);
const dirtyList = [];
for (let i = 0; i < 200; i++) {
  dirtyList.push(`world/region_${i % 40}/note_${i % 50}.md`);
}
useWorkspaceStore.setState({ fileTree: tree, dirtyFiles: dirtyList });

function runTreePass() {
  const state = useWorkspaceStore.getState();
  const dirtyLookup = state.dirtyFilesSet ?? new Set(state.dirtyFiles);
  let dirtyCount = 0;
  let mediaCount = 0;
  const stack = [...state.fileTree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.is_dir && node.children) {
      for (let i = 0; i < node.children.length; i++) stack.push(node.children[i]);
    } else {
      if (state.dirtyFilesSet ? state.dirtyFilesSet.has(node.rel_path) : state.dirtyFiles.includes(node.rel_path)) {
        dirtyCount++;
      }
      if (getMediaKind(node.rel_path)) mediaCount++;
    }
  }
  return dirtyCount + mediaCount;
}

const treeCold = [];
for (let i = 0; i < 5; i++) {
  const t0 = performance.now();
  runTreePass();
  treeCold.push(performance.now() - t0);
}
summarize('fe_file_tree_2000_dirty_lookup', 'cold', treeCold);

const treeWarm = [];
for (let i = 0; i < 7; i++) {
  const t0 = performance.now();
  runTreePass();
  treeWarm.push(performance.now() - t0);
}
summarize('fe_file_tree_2000_dirty_lookup', 'warm', treeWarm);

// 2. Kanban 500 cards filter + column grouping
const { cols, cards } = makeKanbanCards(500);
function runKanbanGroup(query, prio) {
  const q = query.trim().toLowerCase();
  const filtered = cards.filter((card) => {
    if (prio !== 'all' && card.priority !== prio) return false;
    if (!q) return true;
    return (
      card.title.toLowerCase().includes(q) ||
      card.description.toLowerCase().includes(q) ||
      card.labels.some((l) => l.toLowerCase().includes(q))
    );
  });
  const byCol = new Map();
  for (const col of cols) byCol.set(col, []);
  for (const c of filtered) {
    const arr = byCol.get(c.column_id);
    if (arr) arr.push(c);
  }
  return byCol;
}

const kanbanSamples = [];
for (let i = 0; i < 7; i++) {
  const t0 = performance.now();
  for (let r = 0; r < 20; r++) {
    const m = runKanbanGroup(r % 2 === 0 ? 'combat' : '', r % 3 === 0 ? 'high' : 'all');
    if (m.size !== 5) throw new Error('unexpected col count');
  }
  kanbanSamples.push(performance.now() - t0);
}
summarize('fe_kanban_500cards_20x_filter_group', 'warm', kanbanSamples);

// 3. Base64 binary decode (2MB image + 4MB 3D model)
const raw2mb = Buffer.alloc(2 * 1024 * 1024, 0xab).toString('base64');
const raw4mb = Buffer.alloc(4 * 1024 * 1024, 0xcd).toString('base64');

const decode2mb = [];
const decode4mb = [];
for (let i = 0; i < 5; i++) {
  const t0 = performance.now();
  const u2 = base64ToUint8Array(raw2mb);
  if (u2.byteLength !== 2 * 1024 * 1024) throw new Error('bad 2mb');
  decode2mb.push(performance.now() - t0);

  const t1 = performance.now();
  const u4 = base64ToUint8Array(raw4mb);
  if (u4.byteLength !== 4 * 1024 * 1024) throw new Error('bad 4mb');
  decode4mb.push(performance.now() - t1);
}
summarize('fe_decode_image_2mb', 'warm', decode2mb);
summarize('fe_decode_model3d_4mb', 'warm', decode4mb);

// 4. Intense Pi Durable streaming (1,000 deltas + 50 tool_calls + 50 tool_results + ChatMarkdown render)
const sampleMarkdown = `# Combat System Architecture\n\nHere is the **updated** combat pipeline with \`tick_damage()\`:\n\n| Stage | Latency | Owner |\n| --- | --- | --- |\n| Input | 1.2ms | *Player* |\n| Physics | 2.4ms | Engine |\n\n\`\`\`rust\nfn apply_damage(hp: i32, dmg: i32) -> i32 { (hp - dmg).max(0) }\n\`\`\`\n\n- Check [docs](https://example.com) for details\n- Verify ~~old_damage~~ is removed\n`;

const streamSamples = [];
for (let run = 0; run < 5; run++) {
  useWorkspaceStore.setState({
    chatMessages: [],
    subagentStatuses: {},
    activeTurnId: null,
    isSendingChat: false,
  });
  const turnId = `turn-bench-${run}`;
  const t0 = performance.now();
  for (let t = 0; t < 50; t++) {
    useWorkspaceStore.getState().handlePiEvent({
      kind: 'tool_call',
      turn_id: turnId,
      tool_call: {
        id: `tc-${t}`,
        name: 'read_file',
        arguments_json: `{"path":"world/note_${t}.md"}`,
        status: 'running',
      },
    });
  }
  for (let d = 0; d < 1000; d++) {
    useWorkspaceStore.getState().handlePiEvent({
      kind: 'message_delta',
      turn_id: turnId,
      delta: `token-${d} `,
    });
  }
  for (let t = 0; t < 50; t++) {
    useWorkspaceStore.getState().handlePiEvent({
      kind: 'tool_result',
      turn_id: turnId,
      tool_id: `tc-${t}`,
      result_json: '{"ok":true}',
      status: 'completed',
    });
  }
  streamSamples.push(performance.now() - t0);
}
summarize('fe_pi_stream_1000deltas_100tools', 'warm', streamSamples);

const mdSamples = [];
for (let i = 0; i < 7; i++) {
  const t0 = performance.now();
  for (let r = 0; r < 20; r++) {
    const html = renderToStaticMarkup(React.createElement(ChatMarkdown, { content: sampleMarkdown }));
    if (!html.includes('Combat System Architecture')) throw new Error('md render failed');
  }
  mdSamples.push(performance.now() - t0);
}
summarize('fe_chat_markdown_20x_render', 'warm', mdSamples);

// 5. Memory after 20 repeated chat sessions
for (let s = 0; s < 20; s++) {
  useWorkspaceStore.setState({ chatMessages: [], subagentStatuses: {}, activeTurnId: null });
  const tid = `mem-${s}`;
  for (let d = 0; d < 200; d++) {
    useWorkspaceStore.getState().handlePiEvent({
      kind: 'message_delta',
      turn_id: tid,
      delta: 'chunk ',
    });
  }
}
const rssAfterKb = Math.round(process.memoryUsage().rss / 1024);
console.log(`RSS|frontend_after_kb=${rssAfterKb}`);
console.log(`RSS|frontend_delta_kb=${Math.max(0, rssAfterKb - rssIdleKb)}`);
