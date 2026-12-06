import { useCallback, useEffect, useRef, useState } from 'react';
import { listenEvent, type FsChangedPayload } from '../types/ipc';

export interface UseExternalFileSyncOptions {
  relPath: string;
  enabled?: boolean;
  isDirty: boolean;
  savedSha256Ref: React.MutableRefObject<string>;
  onReloadFromDisk: () => void | Promise<void>;
}

export interface UseExternalFileSyncResult {
  externalConflict: boolean;
  clearConflict: () => void;
  setExternalConflict: React.Dispatch<React.SetStateAction<boolean>>;
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Shared bidirectional external file synchronization hook (Bloco B1).
 *
 * Subscribes to `fs://changed` events for `relPath`:
 * - Suppresses self-save echoes by comparing `payload.sha256` against `savedSha256Ref`.
 * - Auto-reloads silently when the editor buffer is clean (`!isDirty`).
 * - Flags `externalConflict = true` when the buffer has unsaved edits so the
 *   editor can present an inline "Reload from disk / Keep buffer" banner.
 */
export function useExternalFileSync({
  relPath,
  enabled = true,
  isDirty,
  savedSha256Ref,
  onReloadFromDisk,
}: UseExternalFileSyncOptions): UseExternalFileSyncResult {
  const [externalConflict, setExternalConflict] = useState(false);

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  const onReloadRef = useRef(onReloadFromDisk);
  onReloadRef.current = onReloadFromDisk;

  // Clear stale conflict notice whenever the active file path changes or hook is disabled
  useEffect(() => {
    setExternalConflict(false);
  }, [relPath, enabled]);

  useEffect(() => {
    if (!enabled || !relPath) return;

    const normalizedTarget = normalizeRelPath(relPath);
    let active = true;
    let unlisten: (() => void) | undefined;

    void listenEvent<FsChangedPayload>('fs://changed', (payload) => {
      if (!active) return;
      if (normalizeRelPath(payload.rel_path) !== normalizedTarget) return;

      // Ignore self-triggered write echoes when SHA-256 matches our last saved hash
      if (payload.sha256 && savedSha256Ref.current && payload.sha256 === savedSha256Ref.current) {
        return;
      }

      if (!isDirtyRef.current) {
        setExternalConflict(false);
        void onReloadRef.current();
      } else {
        setExternalConflict(true);
      }
    }).then((fn) => {
      if (!active) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [relPath, enabled, savedSha256Ref]);

  const clearConflict = useCallback(() => {
    setExternalConflict(false);
  }, []);

  return {
    externalConflict,
    clearConflict,
    setExternalConflict,
  };
}
