import type { FileTreeNode } from '../types/ipc';
import {
  getMediaKind,
  resolvePanelForWorkspaceFile as resolvePanelKind,
} from '../panels/mediaUtils';
import { flattenProjectFiles } from '../utils/workspaceMentions';

export type WorkspaceFilePanelType = 'markdown' | 'gamedata' | 'media' | 'code';

export interface WorkspaceFileRouteOptions {
  preferCode?: boolean;
  openMarkdownInNeovim?: boolean;
  nvimAvailable?: boolean;
}

export interface WorkspaceFileRoute {
  panelType: WorkspaceFilePanelType;
  title: string;
  params: Record<string, unknown>;
}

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
  for (const file of flattenProjectFiles(nodes)) {
    out.add(normalizeWorkspacePath(file.rel_path));
  }
  return out;
}

export function resolveWorkspaceFileRoute(
  relPath: string,
  options?: WorkspaceFileRouteOptions
): WorkspaceFileRoute {
  const normalized = normalizeWorkspacePath(relPath);
  const title = normalized.split('/').pop() ?? normalized;

  if (options?.preferCode) {
    return {
      panelType: 'code',
      title,
      params: { relPath: normalized },
    };
  }

  const panelType = resolvePanelKind(normalized, {
    openMarkdownInNeovim: options?.openMarkdownInNeovim,
    nvimAvailable: options?.nvimAvailable,
  });

  if (panelType === 'media') {
    const mediaKind = getMediaKind(normalized) ?? 'image';
    return {
      panelType: 'media',
      title,
      params: { relPath: normalized, mediaKind },
    };
  }

  return {
    panelType,
    title,
    params: { relPath: normalized },
  };
}

/** @deprecated Prefer `resolveWorkspaceFileRoute` or `useWorkspaceStore.getState().openWorkspaceFile` */
export const resolvePanelForWorkspaceFile = resolveWorkspaceFileRoute;
