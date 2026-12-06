import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react';
import {
  findActiveAtMention,
  partitionMentionMatches,
  type ActiveAtMention,
  type MentionFileCandidate,
  type MentionPartition,
} from '../utils/workspaceMentions';

export interface UseFileMentionOptions {
  value: string;
  onChange: (nextValue: string) => void;
  candidates: MentionFileCandidate[];
  inputRef: RefObject<HTMLTextAreaElement | HTMLInputElement | null>;
  enabled?: boolean;
  maxTickets?: number;
  maxOthers?: number;
  onSelectFile?: (file: MentionFileCandidate) => void;
}

export interface UseFileMentionResult {
  activeMention: ActiveAtMention | null;
  partition: MentionPartition;
  matches: MentionFileCandidate[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  updateCursor: (pos: number, resetDismissed?: boolean) => void;
  resetMention: () => void;
  selectFile: (file: MentionFileCandidate) => void;
  triggerAtMention: () => void;
  handleKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => boolean;
}

export function useFileMention({
  value,
  onChange,
  candidates,
  inputRef,
  enabled = true,
  maxTickets = 8,
  maxOthers = 8,
  onSelectFile,
}: UseFileMentionOptions): UseFileMentionResult {
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const activeMention = useMemo(() => {
    if (!enabled) return null;
    const found = findActiveAtMention(value, cursorPos);
    if (!found) return null;
    if (mentionDismissedAt === found.start) return null;
    return found;
  }, [enabled, value, cursorPos, mentionDismissedAt]);

  const partition = useMemo<MentionPartition>(() => {
    if (!activeMention) return { tickets: [], otherFiles: [], flat: [] };
    return partitionMentionMatches(candidates, activeMention.query, {
      maxTickets,
      maxOthers,
    });
  }, [activeMention, candidates, maxTickets, maxOthers]);

  const matches = partition.flat;

  useEffect(() => {
    setActiveIndex(0);
  }, [activeMention?.query, activeMention?.start]);

  const updateCursor = useCallback((pos: number, resetDismissed = false) => {
    setCursorPos(pos);
    if (resetDismissed) {
      setMentionDismissedAt(null);
    }
  }, []);

  const resetMention = useCallback(() => {
    setCursorPos(0);
    setMentionDismissedAt(null);
    setActiveIndex(0);
  }, []);

  const selectFile = useCallback(
    (file: MentionFileCandidate) => {
      const inserted = `@${file.rel_path} `;
      let nextValue = value;
      let nextCaret = value.length;
      if (activeMention) {
        nextValue =
          value.slice(0, activeMention.start) + inserted + value.slice(activeMention.end);
        nextCaret = activeMention.start + inserted.length;
      } else {
        const needsSpace = value.length > 0 && !/\s$/.test(value);
        nextValue = `${value}${needsSpace ? ' ' : ''}${inserted}`;
        nextCaret = nextValue.length;
      }

      onChange(nextValue);
      setCursorPos(nextCaret);
      setMentionDismissedAt(null);
      onSelectFile?.(file);

      window.setTimeout(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCaret, nextCaret);
        }
      }, 0);
    },
    [activeMention, value, onChange, onSelectFile, inputRef]
  );

  const triggerAtMention = useCallback(() => {
    const el = inputRef.current;
    const pos = el?.selectionStart ?? value.length;
    const before = value.slice(0, pos);
    const after = value.slice(pos);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const prefix = needsSpace ? ' @' : '@';
    const nextValue = `${before}${prefix}${after}`;
    const nextCaret = pos + prefix.length;
    onChange(nextValue);
    setCursorPos(nextCaret);
    setMentionDismissedAt(null);
    window.setTimeout(() => {
      const target = inputRef.current;
      if (target) {
        target.focus();
        target.setSelectionRange(nextCaret, nextCaret);
      }
    }, 0);
  }, [inputRef, value, onChange]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): boolean => {
      if (activeMention && matches.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActiveIndex((idx) => (idx + 1) % matches.length);
          return true;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActiveIndex((idx) => (idx - 1 + matches.length) % matches.length);
          return true;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const chosen = matches[activeIndex] ?? matches[0];
          if (chosen) selectFile(chosen);
          return true;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setMentionDismissedAt(activeMention.start);
          return true;
        }
      } else if (activeMention && e.key === 'Escape') {
        e.preventDefault();
        setMentionDismissedAt(activeMention.start);
        return true;
      }
      return false;
    },
    [activeMention, matches, activeIndex, selectFile]
  );

  return {
    activeMention,
    partition,
    matches,
    activeIndex,
    setActiveIndex,
    updateCursor,
    resetMention,
    selectFile,
    triggerAtMention,
    handleKeyDown,
  };
}
