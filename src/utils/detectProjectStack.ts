import type { FileTreeNode, ProjectConfig } from '../types/ipc';

const SKIP_DIRS = new Set([
  '.git',
  '.hub',
  '.loops',
  '.godot',
  'node_modules',
  'target',
  'dist',
  'build',
  'out',
  'vendor',
  'Library',
  'Temp',
  'Logs',
  'obj',
  '__pycache__',
]);

interface DirEntry {
  gameDir: string;
  depth: number;
  files: Map<string, FileTreeNode>;
  dirs: Set<string>;
}

function collectDirs(
  nodes: FileTreeNode[],
  parentRel: string,
  depth: number,
  out: DirEntry[]
): void {
  if (depth > 3) return;
  const files = new Map<string, FileTreeNode>();
  const dirs = new Set<string>();
  const childDirs: Array<{ node: FileTreeNode; rel: string }> = [];

  for (const node of nodes) {
    if (node.is_dir) {
      if (node.name.startsWith('.') || SKIP_DIRS.has(node.name)) continue;
      dirs.add(node.name);
      const rel = parentRel === '.' ? node.name : `${parentRel}/${node.name}`;
      childDirs.push({ node, rel });
    } else {
      files.set(node.name, node);
    }
  }

  out.push({ gameDir: parentRel, depth, files, dirs });

  childDirs.sort((a, b) => a.rel.localeCompare(b.rel));
  for (const child of childDirs) {
    collectDirs(child.node.children ?? [], child.rel, depth + 1, out);
  }
}

function relMarker(gameDir: string, filename: string): string {
  return gameDir === '.' ? filename : `${gameDir}/${filename}`;
}

function flattenFiles(nodes: FileTreeNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.is_dir) {
      if (!SKIP_DIRS.has(n.name)) {
        flattenFiles(n.children ?? [], out);
      }
    } else {
      out.push(n.rel_path);
    }
  }
  return out;
}

/**
 * Checks whether the workspace contains the built-in Forja Cinza demo balance files
 * (`data/heat-config.json` or `data/entities.json`).
 */
export function hasForjaDemoFiles(tree: FileTreeNode[]): boolean {
  const all = flattenFiles(tree);
  return all.some((p) => p === 'data/heat-config.json' || p === 'data/entities.json');
}

/**
 * Finds the best candidate entry file in the workspace for the detected engine
 * so the toolbar button opens a real file instead of a hardcoded template path.
 */
export function resolveDetectedEntryFile(
  tree: FileTreeNode[],
  config: ProjectConfig | null | undefined,
  fallbackEntryFile: string
): string {
  const all = flattenFiles(tree);
  if (all.length === 0) return fallbackEntryFile;

  const engine = config?.engine ?? 'web';
  const gameDir = config?.game_dir && config.game_dir !== '.' ? `${config.game_dir}/` : '';

  const exactCandidates: string[] = [];
  if (engine === 'godot') {
    exactCandidates.push(`${gameDir}project.godot`, 'project.godot');
  } else if (engine === 'love') {
    exactCandidates.push(`${gameDir}main.lua`, 'main.lua');
  } else if (engine === 'bevy') {
    exactCandidates.push(`${gameDir}src/main.rs`, `${gameDir}Cargo.toml`, 'src/main.rs', 'Cargo.toml');
  } else if (engine === 'raylib') {
    exactCandidates.push(
      `${gameDir}src/main.c`,
      `${gameDir}src/main.cpp`,
      `${gameDir}main.c`,
      `${gameDir}main.cpp`,
      `${gameDir}Makefile`,
      `${gameDir}CMakeLists.txt`
    );
  } else if (engine === 'web') {
    exactCandidates.push(
      `${gameDir}package.json`,
      `${gameDir}src/main.ts`,
      `${gameDir}src/main.tsx`,
      `${gameDir}index.html`,
      'package.json'
    );
  } else {
    exactCandidates.push(
      `${gameDir}main.py`,
      `${gameDir}src/main.py`,
      `${gameDir}src/main.rs`,
      `${gameDir}build.zig`,
      `${gameDir}Makefile`
    );
  }

  for (const candidate of exactCandidates) {
    if (all.includes(candidate)) return candidate;
  }

  if (engine === 'godot') {
    const firstGd = all.find((p) => p.endsWith('.gd'));
    if (firstGd) return firstGd;
  }

  if (all.includes(fallbackEntryFile)) return fallbackEntryFile;
  return all[0] ?? fallbackEntryFile;
}

/**
 * Pure TypeScript fallback stack detector that inspects a workspace file tree
 * (and optional read file contents for Cargo.toml / Makefile / CMakeLists.txt / main.lua)
 * to identify the stack of an existing project without `.hub/project.json`.
 */
export function detectProjectStackFromTree(
  tree: FileTreeNode[],
  fileContents: Record<string, string> = {}
): ProjectConfig | null {
  if (!tree || tree.length === 0) return null;

  const entries: DirEntry[] = [];
  collectDirs(tree, '.', 0, entries);
  entries.sort((a, b) => a.depth - b.depth || a.gameDir.localeCompare(b.gameDir));

  // 1. Godot (project.godot)
  for (const entry of entries) {
    const markerNode = entry.files.get('project.godot');
    if (markerNode) {
      const raw = fileContents[markerNode.rel_path] ?? '';
      const versionTag = raw.includes('config_version=5')
        ? 'Godot 4'
        : raw.includes('config_version=4')
          ? 'Godot 3'
          : 'Godot';
      return {
        schema_version: 1,
        engine: 'godot',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `godot4 --path ${entry.gameDir}`,
        build_command: `godot4 --headless --path ${entry.gameDir} --export-debug "Linux"`,
        detected_from: `${markerNode.rel_path} (${versionTag})`,
      };
    }
  }

  // 2. Bevy (Cargo.toml mentioning bevy)
  for (const entry of entries) {
    const cargoNode = entry.files.get('Cargo.toml');
    if (cargoNode) {
      const raw = fileContents[cargoNode.rel_path] ?? '';
      const isBevy = /(^|\n)\s*(bevy\s*=|\[dependencies\.bevy)/i.test(raw) || raw.includes('"bevy"');
      if (isBevy) {
        const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
        return {
          schema_version: 1,
          engine: 'bevy',
          game_dir: entry.gameDir,
          default_branch: 'main',
          run_command: `${prefix}cargo run`,
          build_command: `${prefix}cargo build --release`,
          detected_from: `${cargoNode.rel_path} (Bevy)`,
        };
      }
    }
  }

  // 3. LÖVE 2D (main.lua + conf.lua or love.* calls)
  for (const entry of entries) {
    const mainLua = entry.files.get('main.lua');
    if (mainLua) {
      const hasConf = entry.files.has('conf.lua');
      const raw = fileContents[mainLua.rel_path] ?? '';
      if (hasConf || raw.includes('love.')) {
        return {
          schema_version: 1,
          engine: 'love',
          game_dir: entry.gameDir,
          default_branch: 'main',
          run_command: `love ${entry.gameDir}`,
          build_command: 'zip -9 -r build/game.love . -x ".git/*"',
          detected_from: `${mainLua.rel_path} (LÖVE 2D)`,
        };
      }
    }
  }

  // 4. Raylib (CMakeLists.txt / Makefile / C/C++ files referencing raylib)
  for (const entry of entries) {
    for (const candidate of ['CMakeLists.txt', 'Makefile', 'main.c', 'main.cpp']) {
      const node = entry.files.get(candidate);
      if (!node) continue;
      const raw = (fileContents[node.rel_path] ?? '').toLowerCase();
      if (raw.includes('raylib')) {
        const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
        const usesCmake = entry.files.has('CMakeLists.txt') && !entry.files.has('Makefile');
        return {
          schema_version: 1,
          engine: 'raylib',
          game_dir: entry.gameDir,
          default_branch: 'main',
          run_command: usesCmake
            ? `${prefix}cmake -B build && cmake --build build`
            : `${prefix}make run`,
          build_command: usesCmake ? `${prefix}cmake --build build` : `${prefix}make`,
          detected_from: `${node.rel_path} (Raylib)`,
        };
      }
    }
  }

  // 5. Web (package.json)
  for (const entry of entries) {
    const pkgNode = entry.files.get('package.json');
    if (pkgNode) {
      const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
      const [devCmd, buildCmd] = entry.files.has('pnpm-lock.yaml')
        ? ['pnpm dev', 'pnpm build']
        : entry.files.has('bun.lock') || entry.files.has('bun.lockb')
          ? ['bun run dev', 'bun run build']
          : entry.files.has('yarn.lock')
            ? ['yarn dev', 'yarn build']
            : ['npm run dev', 'npm run build'];
      return {
        schema_version: 1,
        engine: 'web',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `${prefix}${devCmd}`,
        build_command: `${prefix}${buildCmd}`,
        detected_from: pkgNode.rel_path,
      };
    }
  }

  // 6. Other known native / custom stacks (Unity, Unreal, Rust, Zig, Python, Makefile)
  for (const entry of entries) {
    if (entry.dirs.has('ProjectSettings') && entry.dirs.has('Assets')) {
      return {
        schema_version: 1,
        engine: 'custom',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `unity-editor -projectPath ${entry.gameDir}`,
        detected_from: `${relMarker(entry.gameDir, 'ProjectSettings')} (Unity)`,
      };
    }

    for (const [name, node] of entry.files.entries()) {
      if (name.endsWith('.uproject')) {
        return {
          schema_version: 1,
          engine: 'custom',
          game_dir: entry.gameDir,
          default_branch: 'main',
          run_command: `UnrealEditor ${node.rel_path}`,
          detected_from: `${node.rel_path} (Unreal Engine)`,
        };
      }
    }

    const cargoNode = entry.files.get('Cargo.toml');
    if (cargoNode) {
      const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
      return {
        schema_version: 1,
        engine: 'custom',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `${prefix}cargo run`,
        build_command: `${prefix}cargo build`,
        detected_from: `${cargoNode.rel_path} (Rust)`,
      };
    }

    const zigNode = entry.files.get('build.zig');
    if (zigNode) {
      const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
      return {
        schema_version: 1,
        engine: 'custom',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `${prefix}zig build run`,
        build_command: `${prefix}zig build`,
        detected_from: `${zigNode.rel_path} (Zig)`,
      };
    }

    for (const pyName of ['main.py', 'game.py']) {
      const pyNode = entry.files.get(pyName);
      if (pyNode) {
        return {
          schema_version: 1,
          engine: 'custom',
          game_dir: entry.gameDir,
          default_branch: 'main',
          run_command: `python3 ${pyNode.rel_path}`,
          detected_from: `${pyNode.rel_path} (Python)`,
        };
      }
    }

    const makeNode = entry.files.get('Makefile');
    if (makeNode) {
      const prefix = entry.gameDir === '.' ? '' : `cd ${entry.gameDir} && `;
      return {
        schema_version: 1,
        engine: 'custom',
        game_dir: entry.gameDir,
        default_branch: 'main',
        run_command: `${prefix}make run`,
        build_command: `${prefix}make`,
        detected_from: makeNode.rel_path,
      };
    }
  }

  return null;
}
