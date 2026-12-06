export function parseFlowSlashCommand(
  trimmed: string
): { save_path: string; prompt: string; aspect_ratio?: string } | null {
  if (!trimmed.startsWith('/flow ')) return null;
  const rest = trimmed.slice(6).trim();
  if (!rest) return null;

  const firstSpace = rest.indexOf(' ');
  const firstToken = firstSpace >= 0 ? rest.slice(0, firstSpace) : rest;
  const isImagePath = /\.(png|jpe?g|webp)$/i.test(firstToken) && firstSpace > 0;

  if (isImagePath) {
    return {
      save_path: firstToken,
      prompt: rest.slice(firstSpace + 1).trim(),
    };
  }
  return {
    save_path: `brainstorm/img/flow-${Date.now()}.png`,
    prompt: rest,
  };
}

const KANBAN_COLUMN_IDS = new Set(['backlog', 'todo', 'in_progress', 'review', 'done']);

export function parseKanbanSlashCommand(
  trimmed: string,
  knownColumnIds?: ReadonlySet<string>
): { column_id: string; title: string; description: string } | null {
  if (!trimmed.startsWith('/kanban ')) return null;
  let rest = trimmed.slice(8).trim();
  if (!rest) return null;

  const validCols = knownColumnIds && knownColumnIds.size > 0 ? knownColumnIds : KANBAN_COLUMN_IDS;
  let column_id = validCols.has('todo') ? 'todo' : Array.from(validCols)[0] ?? 'todo';
  const firstSpace = rest.indexOf(' ');
  if (firstSpace > 0) {
    const firstToken = rest.slice(0, firstSpace).trim();
    if (validCols.has(firstToken)) {
      column_id = firstToken;
      rest = rest.slice(firstSpace + 1).trim();
    }
  }

  const pipeIdx = rest.indexOf('|');
  const title = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
  const description = (pipeIdx >= 0 ? rest.slice(pipeIdx + 1) : '').trim();
  if (!title) return null;

  return { column_id, title, description };
}

export function parseLoopSlashCommand(
  trimmed: string
): { workflow: string; title: string; prompt: string; commitOnPass?: boolean } | null {
  if (!trimmed.startsWith('/loop ')) return null;
  let rest = trimmed.slice(6).trim();
  if (!rest) return null;

  let commitOnPass = false;
  if (/(?:^|\s)--commit-on-pass(?:\s|$)/.test(rest)) {
    commitOnPass = true;
    rest = rest.replace(/(?:^|\s)--commit-on-pass(?=\s|$)/g, ' ').trim();
  }
  if (!rest) return null;

  let workflow = 'worker-reviewer';
  let prompt = rest;

  if (rest.startsWith('--workflow ')) {
    const afterFlag = rest.slice('--workflow '.length).trim();
    const spaceIdx = afterFlag.search(/\s/);
    if (spaceIdx > 0) {
      workflow = afterFlag.slice(0, spaceIdx).trim();
      prompt = afterFlag.slice(spaceIdx + 1).trim();
    }
  } else {
    const colonMatch = /^([a-z0-9-]+):\s+([\s\S]+)$/.exec(rest);
    if (colonMatch) {
      workflow = colonMatch[1];
      prompt = colonMatch[2].trim();
    }
  }

  if (!prompt) return null;
  const firstLine = prompt.split('\n')[0]?.trim() ?? prompt;
  const title = firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine;
  return commitOnPass ? { workflow, title, prompt, commitOnPass } : { workflow, title, prompt };
}

export function parseMcpSlashCommand(
  trimmed: string
): { serverId: string; toolName: string; argsJson: string } | null {
  if (!trimmed.startsWith('/mcp ')) return null;
  const rest = trimmed.slice(5).trim();
  if (!rest) return null;
  const firstSpace = rest.search(/\s/);
  const target = firstSpace >= 0 ? rest.slice(0, firstSpace).trim() : rest;
  const argsJson = firstSpace >= 0 ? rest.slice(firstSpace + 1).trim() || '{}' : '{}';
  const dotIdx = target.indexOf('.');
  if (dotIdx <= 0 || dotIdx === target.length - 1) return null;
  return {
    serverId: target.slice(0, dotIdx),
    toolName: target.slice(dotIdx + 1),
    argsJson,
  };
}

export type ParsedGitSlashCommand =
  | { kind: 'status' }
  | { kind: 'commit'; message: string }
  | { kind: 'create_branch'; branch: string; fromRef?: string }
  | { kind: 'switch_branch'; branch: string }
  | { kind: 'merge'; branch?: string; stashDirty: boolean }
  | { kind: 'diff'; branch?: string }
  | { kind: 'delete_branch'; branch: string };

export function parseGitSlashCommand(trimmed: string): ParsedGitSlashCommand | null {
  if (/^\/commit(?:\s+|$)/i.test(trimmed)) {
    const message = trimmed.replace(/^\/commit\s*/i, '').trim().replace(/^["']|["']$/g, '');
    return { kind: 'commit', message };
  }
  if (/^\/branch(?:\s+|$)/i.test(trimmed)) {
    const tokens = trimmed.replace(/^\/branch\s*/i, '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { kind: 'status' };
    return { kind: 'create_branch', branch: tokens[0], fromRef: tokens[1] };
  }
  if (/^\/merge(?:\s+|$)/i.test(trimmed)) {
    const tokens = trimmed.replace(/^\/merge\s*/i, '').trim().split(/\s+/).filter(Boolean);
    const stashDirty = tokens.some((t) => t === '--stash' || t === '-s');
    const branch = tokens.find((t) => t !== '--stash' && t !== '-s');
    return { kind: 'merge', branch, stashDirty };
  }
  if (!/^\/git(?:\s+|$)/i.test(trimmed)) {
    return null;
  }
  const rest = trimmed.replace(/^\/git\s*/i, '').trim();
  if (!rest || /^status$/i.test(rest)) {
    return { kind: 'status' };
  }
  const spaceIdx = rest.search(/\s/);
  const sub = (spaceIdx >= 0 ? rest.slice(0, spaceIdx) : rest).toLowerCase();
  const argStr = spaceIdx >= 0 ? rest.slice(spaceIdx + 1).trim() : '';

  if (sub === 'commit') {
    const message = argStr.replace(/^(?:-m\s+)?/, '').trim().replace(/^["']|["']$/g, '');
    return { kind: 'commit', message };
  }
  if (sub === 'branch' || sub === 'new-branch' || sub === 'create') {
    const tokens = argStr.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return { kind: 'status' };
    return { kind: 'create_branch', branch: tokens[0], fromRef: tokens[1] };
  }
  if (sub === 'switch' || sub === 'checkout') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0] ?? '';
    if (!branch) return { kind: 'status' };
    return { kind: 'switch_branch', branch };
  }
  if (sub === 'merge') {
    const tokens = argStr.split(/\s+/).filter(Boolean);
    const stashDirty = tokens.some((t) => t === '--stash' || t === '-s');
    const branch = tokens.find((t) => t !== '--stash' && t !== '-s');
    return { kind: 'merge', branch, stashDirty };
  }
  if (sub === 'diff' || sub === 'review') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0];
    return { kind: 'diff', branch };
  }
  if (sub === 'delete' || sub === 'delete-branch' || sub === 'rm' || sub === 'clean-branch') {
    const branch = argStr.split(/\s+/).filter(Boolean)[0] ?? '';
    if (!branch) return { kind: 'status' };
    return { kind: 'delete_branch', branch };
  }
  return null;
}

export function parseHubActionBlocks(text: string): Array<Record<string, unknown>> {
  const results: Array<Record<string, unknown>> = [];
  const regex = /```hub-action\s*([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        results.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed hub-action JSON block
    }
  }
  return results;
}
