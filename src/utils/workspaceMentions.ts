import type { FileTreeNode } from '../types/ipc';

export interface ActiveAtMention {
  start: number;
  end: number;
  query: string;
}

export interface MentionFileCandidate {
  name: string;
  rel_path: string;
  isTicket: boolean;
  ticketOrigin: 'tickets' | 'loop-feature' | null;
  featureName: string | null;
  dirLabel: string;
}

export interface MentionPartition {
  tickets: MentionFileCandidate[];
  otherFiles: MentionFileCandidate[];
  flat: MentionFileCandidate[];
}

const IGNORED_LOOP_SUBDIRS = new Set(['runs', 'workflows', 'inputs', 'cache', 'tmp']);

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Detects whether a workspace-relative path is a ticket living under
 * `tickets/` or `.loops/{feature}/`.
 */
export function isTicketFilePath(rawRelPath: string): boolean {
  const rel = normalizeRelPath(rawRelPath);
  const lower = rel.toLowerCase();
  if (lower.startsWith('tickets/') && lower.length > 'tickets/'.length) {
    return true;
  }
  if (lower.startsWith('.loops/')) {
    const parts = rel.split('/');
    // Expect `.loops/{feature}/{file...}` (at least 3 segments)
    if (parts.length < 3) return false;
    const featureDir = parts[1].toLowerCase();
    if (!featureDir || IGNORED_LOOP_SUBDIRS.has(featureDir)) {
      return false;
    }
    const fileName = parts[parts.length - 1].toLowerCase();
    if (fileName.endsWith('.log') || fileName === '.ds_store') {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Returns the feature folder name for `.loops/{feature}/...` files, or null.
 */
export function getTicketFeatureName(rawRelPath: string): string | null {
  const rel = normalizeRelPath(rawRelPath);
  if (!rel.toLowerCase().startsWith('.loops/')) return null;
  const parts = rel.split('/');
  if (parts.length < 3) return null;
  const featureDir = parts[1];
  if (!featureDir || IGNORED_LOOP_SUBDIRS.has(featureDir.toLowerCase())) return null;
  return featureDir;
}

function shouldSkipFromMentionSuggestions(rawRelPath: string): boolean {
  const lower = normalizeRelPath(rawRelPath).toLowerCase();
  if (lower === '.hub/hub.lock') return true;
  if (lower.startsWith('.hub/captures/')) return true;
  if (lower.startsWith('.loops/runs/') && lower.includes('/logs/')) return true;
  if (lower.endsWith('.launch.log')) return true;
  return false;
}

export function flattenProjectFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  const walk = (list: FileTreeNode[]) => {
    for (const node of list) {
      if (node.is_dir) {
        if (node.children) walk(node.children);
      } else {
        out.push(node);
      }
    }
  };
  walk(nodes);
  return out;
}

export function collectMentionCandidates(nodes: FileTreeNode[]): MentionFileCandidate[] {
  const files = flattenProjectFiles(nodes);
  const out: MentionFileCandidate[] = [];
  for (const file of files) {
    const rel = normalizeRelPath(file.rel_path);
    if (shouldSkipFromMentionSuggestions(rel)) continue;
    const isTicket = isTicketFilePath(rel);
    const featureName = getTicketFeatureName(rel);
    const ticketOrigin: MentionFileCandidate['ticketOrigin'] = isTicket
      ? rel.toLowerCase().startsWith('tickets/')
        ? 'tickets'
        : 'loop-feature'
      : null;
    const lastSlash = rel.lastIndexOf('/');
    const dirLabel = lastSlash >= 0 ? rel.slice(0, lastSlash) : '.';
    out.push({
      name: file.name,
      rel_path: rel,
      isTicket,
      ticketOrigin,
      featureName,
      dirLabel,
    });
  }
  return out;
}

export function findActiveAtMention(text: string, cursorPos: number): ActiveAtMention | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const query = match[1];
  const start = safeCursor - query.length - 1;
  return { start, end: safeCursor, query };
}

/**
 * Extracts all `@path` tokens from free text that match a valid set of workspace file paths.
 */
export function extractValidAtMentions(text: string, validPaths: Set<string>): string[] {
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const regex = /(?:^|\s)@([^\s@,;!?()[\]{}"']+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const candidate = normalizeRelPath(match[1].replace(/[.:]+$/, ''));
    if (!candidate) continue;
    if (validPaths.has(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found;
}

function isTicketKeywordQuery(q: string): boolean {
  if (!q) return false;
  return (
    'tickets/'.startsWith(q) ||
    'ticket'.startsWith(q) ||
    q === 'tick' ||
    q === 'tkt' ||
    q.startsWith('tick') ||
    q.startsWith('ticket')
  );
}

function scoreMatch(candidate: MentionFileCandidate, q: string): number {
  if (!q) return 10;
  const nameLower = candidate.name.toLowerCase();
  const relLower = candidate.rel_path.toLowerCase();
  const featureLower = candidate.featureName?.toLowerCase() ?? '';
  if (nameLower === q || relLower === q) return 0;
  if (nameLower.startsWith(q)) return 1;
  if (relLower.startsWith(q)) return 2;
  if (featureLower && featureLower.startsWith(q)) return 3;
  if (nameLower.includes(q)) return 4;
  if (relLower.includes(q)) return 5;
  if (candidate.isTicket && isTicketKeywordQuery(q)) return 6;
  return -1;
}

/**
 * Strict two-tier partition:
 * 1. Top block: matching tickets from `tickets/` and `.loops/{feature}/`
 * 2. Bottom block: all remaining matching workspace files
 * Never interleaves regular project files above tickets.
 */
export function partitionMentionMatches(
  candidates: MentionFileCandidate[],
  rawQuery: string,
  options?: { maxTickets?: number; maxOthers?: number }
): MentionPartition {
  const q = rawQuery.trim().toLowerCase();
  const maxTickets = options?.maxTickets ?? 8;
  const maxOthers = options?.maxOthers ?? 8;

  const ticketScored: Array<{ item: MentionFileCandidate; score: number }> = [];
  const otherScored: Array<{ item: MentionFileCandidate; score: number }> = [];

  for (const cand of candidates) {
    const score = scoreMatch(cand, q);
    if (score < 0) continue;
    if (cand.isTicket) {
      ticketScored.push({ item: cand, score });
    } else {
      otherScored.push({ item: cand, score });
    }
  }

  const sortScored = (
    a: { item: MentionFileCandidate; score: number },
    b: { item: MentionFileCandidate; score: number }
  ) => {
    if (a.score !== b.score) return a.score - b.score;
    return a.item.rel_path.localeCompare(b.item.rel_path);
  };

  ticketScored.sort(sortScored);
  otherScored.sort(sortScored);

  const tickets = ticketScored.slice(0, maxTickets).map((s) => s.item);
  const otherFiles = otherScored.slice(0, maxOthers).map((s) => s.item);

  return {
    tickets,
    otherFiles,
    flat: [...tickets, ...otherFiles],
  };
}
