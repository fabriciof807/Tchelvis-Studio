import {
  loadLayoutPrefs,
  loadWorkspaceFilters,
  saveLayoutPrefs,
  saveWorkspaceFilters,
} from '../../lib/uiPersistence';
import {
  computeZenMode,
  type LayoutUiSlice,
  type ToastItem,
  type WorkspaceSliceCreator,
} from './types';

let toastSeq = 0;
const initialLayoutPrefs = loadLayoutPrefs();

export const createLayoutUiSlice: WorkspaceSliceCreator<LayoutUiSlice> = (set) => ({
  activeModalCount: 0,
  leftCollapsed: initialLayoutPrefs.leftCollapsed,
  rightCollapsed: initialLayoutPrefs.rightCollapsed,
  bottomCollapsed: initialLayoutPrefs.bottomCollapsed,
  bottomTab: initialLayoutPrefs.bottomTab,
  zenMode: computeZenMode(
    initialLayoutPrefs.leftCollapsed,
    initialLayoutPrefs.rightCollapsed,
    initialLayoutPrefs.bottomCollapsed
  ),
  activeLeftSection: initialLayoutPrefs.activeLeftSection,
  explorerViewMode: initialLayoutPrefs.explorerViewMode,
  showHiddenDirs: initialLayoutPrefs.showHiddenDirs,
  workspaceFilters: loadWorkspaceFilters(null),
  selectedExplorerPath: null,
  inspectorOpen: true,
  commandPaletteOpen: false,
  toasts: [],
  pendingPanelRequest: null,

  incrementModalCount: () =>
    set((state) => ({ activeModalCount: state.activeModalCount + 1 })),

  decrementModalCount: () =>
    set((state) => ({ activeModalCount: Math.max(0, state.activeModalCount - 1) })),

  setActiveLeftSection: (section) => {
    saveLayoutPrefs({ activeLeftSection: section, leftCollapsed: false });
    set({ activeLeftSection: section, leftCollapsed: false, zenMode: false });
  },

  setExplorerViewMode: (explorerViewMode) => {
    saveLayoutPrefs({ explorerViewMode });
    set({ explorerViewMode });
  },

  setShowHiddenDirs: (showHiddenDirs) => {
    saveLayoutPrefs({ showHiddenDirs });
    set({ showHiddenDirs });
  },

  updateWorkspaceFilters: (patch) =>
    set((state) => {
      const next = saveWorkspaceFilters(state.workspace?.root_path, patch);
      return { workspaceFilters: next };
    }),

  setSelectedExplorerPath: (selectedExplorerPath) => set({ selectedExplorerPath }),

  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),

  setBottomTab: (bottomTab) => {
    saveLayoutPrefs({ bottomTab });
    set({ bottomTab });
  },

  openBottomTab: (bottomTab) =>
    set((state) => {
      saveLayoutPrefs({ bottomTab, bottomCollapsed: false });
      return {
        bottomTab,
        bottomCollapsed: false,
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, false),
      };
    }),

  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  toggleLeft: () =>
    set((state) => {
      const leftCollapsed = !state.leftCollapsed;
      saveLayoutPrefs({ leftCollapsed });
      return {
        leftCollapsed,
        zenMode: computeZenMode(leftCollapsed, state.rightCollapsed, state.bottomCollapsed),
      };
    }),

  toggleRight: () =>
    set((state) => {
      const rightCollapsed = !state.rightCollapsed;
      saveLayoutPrefs({ rightCollapsed });
      return {
        rightCollapsed,
        zenMode: computeZenMode(state.leftCollapsed, rightCollapsed, state.bottomCollapsed),
        piSetupOpen:
          !rightCollapsed && state.piSetupStatus?.needs_setup ? true : state.piSetupOpen,
      };
    }),

  toggleBottom: () =>
    set((state) => {
      const bottomCollapsed = !state.bottomCollapsed;
      saveLayoutPrefs({ bottomCollapsed });
      return {
        bottomCollapsed,
        zenMode: computeZenMode(state.leftCollapsed, state.rightCollapsed, bottomCollapsed),
      };
    }),

  toggleZenMode: () =>
    set((state) => {
      const nextZen = !state.zenMode;
      saveLayoutPrefs({
        leftCollapsed: nextZen,
        rightCollapsed: nextZen,
        bottomCollapsed: nextZen,
      });
      return {
        zenMode: nextZen,
        leftCollapsed: nextZen,
        rightCollapsed: nextZen,
        bottomCollapsed: nextZen,
      };
    }),

  pushToast: ({ kind = 'info', title, detail, actionLabel, onAction, durationMs }) => {
    const id = `toast-${Date.now()}-${++toastSeq}`;
    const effectiveDuration =
      durationMs ?? (kind === 'error' ? 5000 : kind === 'warn' ? 4500 : 3600);
    set((state) => {
      const filtered = state.toasts.filter(
        (existing) => !(existing.title === title && existing.kind === kind)
      );
      const next: ToastItem[] = [
        ...filtered,
        {
          id,
          kind,
          title,
          detail,
          actionLabel,
          onAction,
          durationMs: effectiveDuration,
        },
      ].slice(-4);
      return { toasts: next };
    });
    return id;
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((item) => item.id !== id),
    })),

  clearToasts: () => set({ toasts: [] }),

  requestOpenPanel: (panelType, title, params) =>
    set({
      pendingPanelRequest: {
        requestId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        panelType,
        title,
        params,
      },
    }),

  clearPendingPanelRequest: () => set({ pendingPanelRequest: null }),
});
