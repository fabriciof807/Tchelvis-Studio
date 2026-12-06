import { create } from 'zustand';
import { createWorkspaceFilesSlice } from './slices/workspaceFilesSlice';
import { createLayoutUiSlice } from './slices/layoutUiSlice';
import { createLoopsSlice } from './slices/loopsSlice';
import { createKanbanGitPreviewSlice } from './slices/kanbanGitPreviewSlice';
import { createAssetsMcpConsoleSlice } from './slices/assetsMcpConsoleSlice';
import { createPreferencesThemeSlice } from './slices/preferencesThemeSlice';
import { createChatSlice } from './slices/chatSlice';
import type { WorkspaceState } from './slices/types';

export { ARCHIVED_LOOPS_STORAGE_KEY } from './slices/loopsSlice';
export {
  parseGitSlashCommand,
  parseHubActionBlocks,
  parseKanbanSlashCommand,
  parseLoopSlashCommand,
  parseMcpSlashCommand,
  type ParsedGitSlashCommand,
} from './slices/slashParsers';
export type {
  BottomDrawerTab,
  ChatDraftIntent,
  ChatMessage,
  ExplorerViewMode,
  LeftSection,
  PanelOpenRequest,
  ProviderDiscoveryEntry,
  ToastItem,
  ToastKind,
  WorkspaceState,
} from './slices/types';

export const useWorkspaceStore = create<WorkspaceState>()((...args) => ({
  ...createWorkspaceFilesSlice(...args),
  ...createLayoutUiSlice(...args),
  ...createLoopsSlice(...args),
  ...createKanbanGitPreviewSlice(...args),
  ...createAssetsMcpConsoleSlice(...args),
  ...createPreferencesThemeSlice(...args),
  ...createChatSlice(...args),
}));
