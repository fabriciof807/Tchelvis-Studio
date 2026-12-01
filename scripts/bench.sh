#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "=== Building & Running Rust --release Benchmark ==="
cargo run --release --manifest-path src-tauri/Cargo.toml --example perf_bench

echo ""
echo "=== Building Frontend Production Bundle & Running Node Benchmark ==="
npm run build >/dev/null
node scripts/frontend_bench.mjs
