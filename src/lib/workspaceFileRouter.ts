import type { FileTreeNode } from '../types/ipc';
import { getMediaKind } from '../panels/mediaUtils';

export type WorkspaceFilePanelType = 'markdown' | 'gamedata' | 'media' | 'code';

export function normalizeWorkspacePath(raw: string): string {
  return raw.trim().replace(/^@/, '').replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isSafeWorkspacePath(raw: string): boolean {
  const norm = normalizeWorkspacePath(raw);
  if (!norm || norm.startsWith('/') || norm.includes('\0')) return false;
  const segments = norm.split('/');
  return segments.every((seg) => seg !== '..' && seg !== '');
}

export function collectWorkspaceFilePaths(nodes: FileTreeNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (list: FileTreeNode[]) => {
    for (const node of list) {
      if (node.is_dir) {
        if (node.children && node.children.length > 0) {
          walk(node.children);
        }
      } else {
        out.add(normalizeWorkspacePath(node.rel_path));
      }
    }
  };
  walk(nodes);
  return out;
}

export function resolvePanelForWorkspaceFile(
  relPath: string,
  options?: { preferCode?: boolean }
): { panelType: WorkspaceFilePanelType; title: string; params: Record<string, unknown> } {
  const normalized = normalizeWorkspacePath(relPath);
  const title = normalized.split('/').pop() ?? normalized;
  const lower = normalized.toLowerCase();

  if (options?.preferCode) {
    return {
      panelType: 'code',
      title,
      params: { relPath: normalized },
    };
  }

  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return {
      panelType: 'markdown',
      title,
      params: { relPath: normalized },
    };
  }

  if (lower.endsWith('.json') && (lower.startsWith('data/') || lower.includes('/data/'))) {
    return {
      panelType: 'gamedata',
      title,
      params: { relPath: normalized },
    };
  }

  const mediaKind = getMediaKind(normalized);
  if (mediaKind === 'image' || mediaKind === 'model3d') {
    return {
      panelType: 'media',
      title,
      params: { relPath: normalized, mediaKind },
    };
  }

  return {
    panelType: 'code',
    title,
    params: { relPath: normalized },
  };
}
