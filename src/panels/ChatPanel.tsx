import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ipc, type PiToolCall } from '../types/ipc';
import { useWorkspaceStore, type ChatMessage } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  BookOpenIcon,
  BoxIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  CopyIcon,
  FileTextIcon,
  ImageIcon,
  KanbanIcon,
  PaperclipIcon,
  PlugIcon,
  PlusIcon,
  RepeatIcon,
  SlidersIcon,
  SquareIcon,
} from '../components/Icons';
import { PiSetupWizard } from '../components/PiSetupWizard';
import { StudioManualModal } from '../components/StudioManualModal';
import { ChatMarkdown } from '../components/ChatMarkdown';
import { getFileKind, getLanguageLabel, getMediaKind } from './mediaUtils';
import { collectWorkspaceFilePaths } from '../lib/workspaceFileRouter';
import {
  collectMentionCandidates,
  findActiveAtMention,
  flattenProjectFiles,
  partitionMentionMatches,
  type ActiveAtMention,
  type MentionFileCandidate,
} from '../utils/workspaceMentions';

export { findActiveAtMention, flattenProjectFiles, type ActiveAtMention };

function renderProjectFileIcon(relPath: string, size = 12): React.ReactNode {
  const kind = getFileKind(relPath);
  if (kind === 'image') return <ImageIcon size={size} />;
  if (kind === 'model3d') return <BoxIcon size={size} />;
  if (kind === 'data') return <SlidersIcon size={size} />;
  if (kind === 'code') return <CodeIcon size={size} />;
  return <FileTextIcon size={size} />;
}

function fileToBase64(file: File, fallbackError = 'Failed to read image'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error(fallbackError));
    reader.readAsDataURL(file);
  });
}

function extractToolArgPreview(argumentsJson: string): string {
  if (!argumentsJson) return '';
  try {
    const parsed = JSON.parse(argumentsJson) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const preferredKeys = ['command', 'path', 'file_path', 'rel_path', 'query', 'pattern', 'url', 'prompt'];
      for (const key of preferredKeys) {
        const val = parsed[key];
        if (typeof val === 'string' && val.trim()) {
          const singleLine = val.replace(/\s+/g, ' ').trim();
          return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
        }
      }
      for (const val of Object.values(parsed)) {
        if (typeof val === 'string' && val.trim()) {
          const singleLine = val.replace(/\s+/g, ' ').trim();
          return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
        }
      }
    }
  } catch {
    // Fallback to raw preview
  }
  const singleLine = argumentsJson.replace(/\s+/g, ' ').trim();
  return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
}

function formatJsonForDisplay(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

type TranslateFn = ReturnType<typeof useI18n>['t'];

interface ToolCallBlockProps {
  tc: PiToolCall;
}

const ToolCallBlock: React.FC<ToolCallBlockProps> = memo(({ tc }) => {
  const [isOpen, setIsOpen] = useState(false);
  const argPreview = useMemo(
    () => extractToolArgPreview(tc.arguments_json),
    [tc.arguments_json]
  );
  const formattedArgs = useMemo(
    () => (isOpen ? formatJsonForDisplay(tc.arguments_json) : ''),
    [isOpen, tc.arguments_json]
  );
  const formattedResult = useMemo(
    () => (isOpen && tc.result_json ? formatJsonForDisplay(tc.result_json) : ''),
    [isOpen, tc.result_json]
  );

  return (
    <div className="tool-call-block">
      <button
        type="button"
        className="tool-call-toggle"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
      >
        <span className="inline-icon-text tool-call-title">
          {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          <span className="tool-call-name">{tc.name}</span>
          {argPreview && (
            <span className="tool-arg-preview" title={argPreview}>
              {argPreview}
            </span>
          )}
        </span>
        <span className={`tool-status status-${tc.status}`}>{tc.status}</span>
      </button>
      {isOpen && (
        <div className="tool-call-body">
          <pre>{formattedArgs}</pre>
          {tc.result_json && <pre className="tool-result">{formattedResult}</pre>}
        </div>
      )}
    </div>
  );
});

ToolCallBlock.displayName = 'ToolCallBlock';

function buildToolsSummaryLabel(toolCalls: PiToolCall[], t: TranslateFn): string {
  let completed = 0;
  let errors = 0;
  let running = 0;
  for (const tc of toolCalls) {
    if (tc.status === 'completed') completed += 1;
    else if (tc.status === 'error' || tc.status === 'failed') errors += 1;
    else if (tc.status === 'running') running += 1;
  }
  const parts: string[] = [];
  if (completed > 0) parts.push(t('chat.toolsCompleted', { count: completed }));
  if (errors > 0) parts.push(t('chat.toolsErrors', { count: errors }));
  if (running > 0) parts.push(t('chat.toolsRunning', { count: running }));
  const base = t('chat.toolsSummary', { count: toolCalls.length });
  return parts.length > 0 ? `${base} (${parts.join(', ')})` : base;
}

interface ChatMessageItemProps {
  msg: ChatMessage;
  t: TranslateFn;
  validFilePaths: ReadonlySet<string>;
  onOpenProjectFile: (relPath: string) => void;
  onCopyMessage: (text: string) => void;
  onCreateCardFromMessage: (msg: ChatMessage) => void;
  onSendMessageToLoop: (msg: ChatMessage) => void;
}

const ChatMessageItem: React.FC<ChatMessageItemProps> = memo(
  ({
    msg,
    t,
    validFilePaths,
    onOpenProjectFile,
    onCopyMessage,
    onCreateCardFromMessage,
    onSendMessageToLoop,
  }) => {
    const toolCalls = msg.tool_calls ?? [];
    const hasRunningToolCall = toolCalls.some((tc) => tc.status === 'running');
    const [manualOpenState, setManualOpenState] = useState<boolean | null>(null);
    const isGroupOpen = manualOpenState !== null ? manualOpenState : hasRunningToolCall;

    const summaryLabel = useMemo(
      () => (toolCalls.length > 0 ? buildToolsSummaryLabel(toolCalls, t) : ''),
      [toolCalls, t]
    );

    const openFileTooltip = useCallback(
      (path: string) => t('chat.openFileTooltip', { path }),
      [t]
    );

    const showAssistantActions = msg.role === 'assistant' && msg.text.trim().length > 0;

    return (
      <div className={`chat-msg role-${msg.role}`}>
        <div className="chat-msg-meta">
          <span className="chat-msg-author">
            {msg.role === 'user'
              ? t('chat.roleUser')
              : msg.role === 'assistant'
                ? t('chat.roleAssistant')
                : t('chat.roleSystem')}
          </span>
          {msg.mode === 'offline_fallback' && (
            <span className="mode-pill">{t('chat.offlineMode')}</span>
          )}
          {msg.mode === 'manual' && (
            <span className="mode-pill">{t('manual.badge')}</span>
          )}
          {msg.mode?.startsWith('local:') && (
            <span className="mode-pill">{msg.mode}</span>
          )}
          {showAssistantActions && (
            <div className="chat-msg-actions" data-testid="chat-msg-actions">
              <button
                type="button"
                className="chat-msg-action-btn"
                data-testid="chat-msg-copy-btn"
                title={t('chat.copyMessage')}
                onClick={() => onCopyMessage(msg.text)}
              >
                <CopyIcon size={11} />
                <span>{t('chat.copyMessage')}</span>
              </button>
              <button
                type="button"
                className="chat-msg-action-btn"
                data-testid="chat-msg-create-card-btn"
                title={t('chat.createCardFromMsg')}
                onClick={() => onCreateCardFromMessage(msg)}
              >
                <KanbanIcon size={11} />
                <span>{t('chat.createCardFromMsg')}</span>
              </button>
              <button
                type="button"
                className="chat-msg-action-btn"
                data-testid="chat-msg-send-loop-btn"
                title={t('chat.sendMsgToLoop')}
                onClick={() => onSendMessageToLoop(msg)}
              >
                <RepeatIcon size={11} />
                <span>{t('chat.sendMsgToLoop')}</span>
              </button>
            </div>
          )}
        </div>
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="msg-attachments">
            {msg.attachments.map((att, i) =>
              att.type === 'project_file' ? (
                <button
                  key={`${att.image_path}-${i}`}
                  type="button"
                  className="attachment-chip-sent attachment-file-link"
                  onClick={() => onOpenProjectFile(att.image_path)}
                  title={t('chat.openFileTooltip', { path: att.image_path })}
                >
                  {renderProjectFileIcon(att.image_path, 12)}
                  <span>@{att.image_path}</span>
                </button>
              ) : (
                <span key={`${att.image_path}-${i}`} className="attachment-chip-sent">
                  <PaperclipIcon size={12} />
                  <span>{att.image_path}</span>
                </span>
              )
            )}
          </div>
        )}
        {toolCalls.length > 0 && (
          <div className="tool-calls-group">
            <button
              type="button"
              className="tool-calls-summary"
              onClick={() => setManualOpenState(!isGroupOpen)}
              aria-expanded={isGroupOpen}
            >
              <span className="inline-icon-text">
                {isGroupOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                <span>{summaryLabel}</span>
              </span>
            </button>
            {isGroupOpen && (
              <div className="tool-calls-items">
                {toolCalls.map((tc, tcIdx) => (
                  <ToolCallBlock key={`${msg.id}-${tc.id}-${tcIdx}`} tc={tc} />
                ))}
              </div>
            )}
          </div>
        )}
        {msg.role === 'user' ? (
          <div className="chat-msg-text">{msg.text}</div>
        ) : (
          msg.text && (
            <ChatMarkdown
              content={msg.text}
              validFilePaths={validFilePaths}
              onOpenFile={onOpenProjectFile}
              copyLabel={t('chat.copyCode')}
              copiedLabel={t('chat.copiedCode')}
              openFileTooltip={openFileTooltip}
            />
          )
        )}
        {msg.cancelled && (
          <div className="chat-msg-cancelled" data-testid="chat-msg-cancelled">
            {t('chat.turnCancelled')}
          </div>
        )}
      </div>
    );
  }
);

ChatMessageItem.displayName = 'ChatMessageItem';

const ChatThinkingIndicator: React.FC<{
  stage: string | null;
  startedAt: number | null;
  modelLabel?: string | null;
  fallbackLabel: string;
}> = ({ stage, startedAt, modelLabel, fallbackLabel }) => {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const base = startedAt ?? Date.now();
    setElapsedMs(Math.max(0, Date.now() - base));
    const id = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - base));
    }, 100);
    return () => window.clearInterval(id);
  }, [startedAt]);

  const secs = (elapsedMs / 1000).toFixed(1);

  return (
    <div
      className="chat-thinking-card"
      role="status"
      aria-live="polite"
      data-testid="chat-thinking-indicator"
    >
      <span className="chat-thinking-bars" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="chat-thinking-label">{stage ?? fallbackLabel}</span>
      {modelLabel && <span className="chat-thinking-model">{modelLabel}</span>}
      <span className="chat-thinking-timer tabular-num">{secs}s</span>
    </div>
  );
};

export const ChatPanel: React.FC = memo(() => {
  const { t } = useI18n();
  const chatMessages = useWorkspaceStore((s) => s.chatMessages);
  const subagentStatuses = useWorkspaceStore((s) => s.subagentStatuses);
  const compactionNotice = useWorkspaceStore((s) => s.compactionNotice);
  const dirtyFiles = useWorkspaceStore((s) => s.dirtyFiles);
  const openTabs = useWorkspaceStore((s) => s.openTabs);
  const focusedPanel = useWorkspaceStore((s) => s.focusedPanel);
  const gitBranches = useWorkspaceStore((s) => s.gitBranches);
  const kanbanBoard = useWorkspaceStore((s) => s.kanbanBoard);
  const oneShotAttachments = useWorkspaceStore((s) => s.oneShotAttachments);
  const isSendingChat = useWorkspaceStore((s) => s.isSendingChat);
  const isCancellingChat = useWorkspaceStore((s) => s.isCancellingChat);
  const chatThinkingStage = useWorkspaceStore((s) => s.chatThinkingStage);
  const chatThinkingStartedAt = useWorkspaceStore((s) => s.chatThinkingStartedAt);
  const pendingChatDraft = useWorkspaceStore((s) => s.pendingChatDraft);
  const capturesQuotaExceeded = useWorkspaceStore((s) => s.capturesQuotaExceeded);
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const piSetupOpen = useWorkspaceStore((s) => s.piSetupOpen);
  const studioManualOpen = useWorkspaceStore((s) => s.studioManualOpen);
  const chatBackendMode = useWorkspaceStore((s) => s.chatBackendMode);
  const localLlmConfig = useWorkspaceStore((s) => s.localLlmConfig);
  const mcpServers = useWorkspaceStore((s) => s.mcpServers);
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const workspace = useWorkspaceStore((s) => s.workspace);

  const sendChatMessage = useWorkspaceStore((s) => s.sendChatMessage);
  const cancelActiveChatTurn = useWorkspaceStore((s) => s.cancelActiveChatTurn);
  const startNewChatSession = useWorkspaceStore((s) => s.startNewChatSession);
  const clearPendingChatDraft = useWorkspaceStore((s) => s.clearPendingChatDraft);
  const addOneShotAttachment = useWorkspaceStore((s) => s.addOneShotAttachment);
  const removeOneShotAttachment = useWorkspaceStore((s) => s.removeOneShotAttachment);
  const setCaptureQuotaStatus = useWorkspaceStore((s) => s.setCaptureQuotaStatus);
  const setPiSetupOpen = useWorkspaceStore((s) => s.setPiSetupOpen);
  const setStudioManualOpen = useWorkspaceStore((s) => s.setStudioManualOpen);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const refreshKanbanBoard = useWorkspaceStore((s) => s.refreshKanbanBoard);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);

  const [draft, setDraft] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [activeMentionIdx, setActiveMentionIdx] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const mentionCandidates = useMemo(() => collectMentionCandidates(fileTree), [fileTree]);
  const validFilePaths = useMemo(() => collectWorkspaceFilePaths(fileTree), [fileTree]);

  // Consume external draft intents (Kanban -> Chat, MCP -> Chat, Asset/Playtest -> Chat)
  useEffect(() => {
    if (!pendingChatDraft) return;
    if (pendingChatDraft.text !== undefined) {
      setDraft((prev) => {
        if (pendingChatDraft.mode === 'replace' || !prev.trim()) {
          return pendingChatDraft.text ?? '';
        }
        return `${prev.trimEnd()}\n${pendingChatDraft.text ?? ''}`;
      });
    }
    const shouldFocus = pendingChatDraft.focus;
    clearPendingChatDraft();
    if (shouldFocus) {
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      }, 0);
    }
  }, [pendingChatDraft, clearPendingChatDraft]);

  const activeMention = useMemo(() => {
    const found = findActiveAtMention(draft, cursorPos);
    if (!found) return null;
    if (mentionDismissedAt === found.start) return null;
    return found;
  }, [draft, cursorPos, mentionDismissedAt]);

  const mentionPartition = useMemo(() => {
    if (!activeMention) return { tickets: [], otherFiles: [], flat: [] };
    return partitionMentionMatches(mentionCandidates, activeMention.query, {
      maxTickets: 8,
      maxOthers: 8,
    });
  }, [activeMention, mentionCandidates]);

  const mentionMatches = mentionPartition.flat;

  useEffect(() => {
    setActiveMentionIdx(0);
  }, [activeMention?.query, activeMention?.start]);

  const handleOpenProjectFile = useCallback(
    (relPath: string) => {
      const name = relPath.split('/').pop() ?? relPath;
      setSelectedExplorerPath(relPath);
      const kind = getFileKind(relPath);
      if (kind === 'image' || kind === 'model3d') {
        const mediaKind = getMediaKind(relPath) ?? 'image';
        requestOpenPanel('media', name, { relPath, mediaKind });
      } else if (kind === 'data') {
        requestOpenPanel('gamedata', name, { relPath });
      } else if (kind === 'code') {
        requestOpenPanel('code', name, { relPath });
      } else {
        requestOpenPanel('markdown', name, { relPath });
      }
    },
    [requestOpenPanel, setSelectedExplorerPath]
  );

  const handleSelectMentionFile = useCallback(
    (file: Pick<MentionFileCandidate, 'name' | 'rel_path'>) => {
      const mention = activeMention;
      const insertedToken = `@${file.rel_path} `;
      let nextDraft = draft;
      let nextCaret = draft.length;
      if (mention) {
        nextDraft = draft.slice(0, mention.start) + insertedToken + draft.slice(mention.end);
        nextCaret = mention.start + insertedToken.length;
      } else {
        const needsSpace = draft.length > 0 && !/\s$/.test(draft);
        nextDraft = `${draft}${needsSpace ? ' ' : ''}${insertedToken}`;
        nextCaret = nextDraft.length;
      }

      setDraft(nextDraft);
      setCursorPos(nextCaret);
      setMentionDismissedAt(null);

      const alreadyLinked = oneShotAttachments.some(
        (att) => att.type === 'project_file' && att.image_path === file.rel_path
      );
      if (!alreadyLinked) {
        addOneShotAttachment({
          type: 'project_file',
          image_path: file.rel_path,
          user_note: file.name,
        });
      }

      window.setTimeout(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(nextCaret, nextCaret);
        }
      }, 0);
    },
    [activeMention, draft, oneShotAttachments, addOneShotAttachment]
  );

  const handleTriggerAtMention = useCallback(() => {
    const ta = textareaRef.current;
    const pos = ta?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(pos);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const prefix = needsSpace ? ' @' : '@';
    const nextDraft = `${before}${prefix}${after}`;
    const nextCaret = pos + prefix.length;
    setDraft(nextDraft);
    setCursorPos(nextCaret);
    setMentionDismissedAt(null);
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    }, 0);
  }, [draft]);

  useEffect(() => {
    if (scrollRafRef.current !== null) return;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const el = messagesContainerRef.current;
        if (el) {
          el.scrollTop = el.scrollHeight;
        }
      });
    } else {
      const el = messagesContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [chatMessages, isSendingChat]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  const handleAttachImageFile = async (file: File, type: 'clipboard_image' | 'file_image') => {
    setUploadError(null);
    try {
      const b64 = await fileToBase64(file, t('chat.imageReadError'));
      const ext = file.name.split('.').pop() || 'png';
      const filename = `capture-${Date.now()}.${ext}`;
      const saved = await ipc.saveCapture(filename, b64);
      setCaptureQuotaStatus(saved.total_captures_bytes, saved.quota_exceeded);
      addOneShotAttachment({
        type,
        image_path: saved.rel_path,
        user_note: file.name || t('chat.pastedCapture'),
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void handleAttachImageFile(file, 'clipboard_image');
          return;
        }
      }
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      void handleAttachImageFile(file, 'file_image');
    }
    e.target.value = '';
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if ((!draft.trim() && oneShotAttachments.length === 0) || isSendingChat) return;
    const text = draft;
    setDraft('');
    setCursorPos(0);
    setMentionDismissedAt(null);
    void sendChatMessage(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (activeMention && mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveMentionIdx((idx) => (idx + 1) % mentionMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveMentionIdx((idx) => (idx - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = mentionMatches[activeMentionIdx] ?? mentionMatches[0];
        if (chosen) handleSelectMentionFile(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionDismissedAt(activeMention.start);
        return;
      }
    } else if (activeMention && e.key === 'Escape') {
      e.preventDefault();
      setMentionDismissedAt(activeMention.start);
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const subagentEntries = Object.entries(subagentStatuses);
  const isLocalMode = chatBackendMode === 'local';
  const localModelReady = isLocalMode && localLlmConfig.model.trim().length > 0;
  const providerReady = isLocalMode ? localModelReady : piSetupStatus?.provider_ready === true;
  const pillLabel = isLocalMode
    ? localModelReady
      ? `local:${localLlmConfig.provider} · ${localLlmConfig.model}`
      : t('localLlm.pillConfigure')
    : providerReady
      ? `${piSetupStatus?.active_provider ?? 'pi'}${
          piSetupStatus?.active_model ? ` · ${piSetupStatus.active_model}` : ''
        }`
      : piSetupStatus?.first_run_completed
        ? t('piSetup.pillOffline')
        : t('piSetup.pillConnect');

  const activeModelLabel = isLocalMode
    ? localModelReady
      ? localLlmConfig.model
      : null
    : providerReady
      ? piSetupStatus?.active_model ?? null
      : null;

  const handleInsertManualPrompt = useCallback((prompt: string) => {
    setDraft(prompt);
    setCursorPos(prompt.length);
    window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
  }, []);

  const handleCopyMessage = useCallback(
    (text: string) => {
      void navigator.clipboard?.writeText(text).catch(() => {});
      pushToast({ kind: 'success', title: t('toast.copied') });
    },
    [pushToast, t]
  );

  const handleCreateCardFromMessage = useCallback(
    async (msg: ChatMessage) => {
      const lines = msg.text
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*]\s+/, '').trim())
        .filter(Boolean);
      const rawTitle = lines[0] ?? 'Chat Note';
      const title = rawTitle.length > 88 ? `${rawTitle.slice(0, 85)}...` : rawTitle;
      const defaultCol =
        kanbanBoard?.columns.find((c) => c.id === 'todo')?.id ??
        kanbanBoard?.columns[0]?.id ??
        'todo';
      try {
        const created = await ipc.kanbanCreateCard({
          title,
          description: msg.text,
          column_id: defaultCol,
          priority: 'medium',
          labels: ['chat'],
          linked_files: [],
        });
        await refreshKanbanBoard().catch(() => {});
        pushToast({
          kind: 'success',
          title: t('chat.cardCreatedFromChat', { title: created.title }),
          actionLabel: t('chat.openKanbanAction'),
          onAction: () => requestOpenPanel('kanban', 'Kanban', { focusCardId: created.id }),
        });
      } catch (err) {
        pushToast({
          kind: 'error',
          title: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [kanbanBoard, refreshKanbanBoard, pushToast, requestOpenPanel, t]
  );

  const handleSendMessageToLoop = useCallback(
    (msg: ChatMessage) => {
      const lines = msg.text
        .split('\n')
        .map((l) => l.replace(/^#+\s*/, '').trim())
        .filter(Boolean);
      const rawTitle = lines[0] ?? 'Loop Spec';
      const draftTitle = rawTitle.length > 72 ? `${rawTitle.slice(0, 69)}...` : rawTitle;
      requestOpenPanel('loops', 'Loops', {
        draftTitle,
        draftSpec: msg.text,
      });
    },
    [requestOpenPanel]
  );

  const activeBranchName = gitBranches?.current_branch ?? null;
  const focusedLabel = focusedPanel ? focusedPanel.split('/').pop() ?? focusedPanel : null;

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <div className="chat-title-row">
          <span className="chat-title">{t('chat.title')}</span>
          <div className="chat-header-controls">
            <button
              type="button"
              className="btn-ghost-xs inline-icon-btn"
              data-testid="chat-new-session-btn"
              onClick={() => void startNewChatSession()}
              title={t('chat.newChatTooltip')}
            >
              <PlusIcon size={11} />
              <span>{t('chat.newChat')}</span>
            </button>
            <button
              type="button"
              className="btn-ghost-xs inline-icon-btn chat-manual-btn"
              data-testid="chat-manual-btn"
              onClick={() => setStudioManualOpen(true)}
              title={t('manual.openTooltip')}
            >
              <BookOpenIcon size={12} />
              <span>{t('manual.btnLabel')}</span>
            </button>
            <button
              type="button"
              className={`pi-provider-pill ${providerReady ? 'ready' : 'warning'}`}
              data-testid="chat-provider-pill"
              onClick={() => setPiSetupOpen(!piSetupOpen)}
              title={t('piSetup.settingsConfigureBtn')}
            >
              <span className={`pi-status-dot ${providerReady ? 'ready' : 'warning'}`} />
              <span className="pi-pill-text">{pillLabel}</span>
            </button>
          </div>
        </div>
        {dirtyFiles.length > 0 && (
          <div className="dirty-indicator" title={dirtyFiles.join('\n')}>
            {t('chat.dirtyFiles', { count: dirtyFiles.length })}
          </div>
        )}
      </div>

      <StudioManualModal
        open={studioManualOpen}
        onClose={() => setStudioManualOpen(false)}
        onInsertPrompt={handleInsertManualPrompt}
      />

      {piSetupOpen && <PiSetupWizard />}

      {subagentEntries.length > 0 && (
        <div className="subagent-bar">
          {subagentEntries.map(([name, info]) => (
            <span key={name} className={`subagent-badge status-${info.status}`} title={info.detail}>
              {name}: {info.status}
            </span>
          ))}
        </div>
      )}

      {compactionNotice && <div className="banner-info">{compactionNotice}</div>}
      {capturesQuotaExceeded && (
        <div className="banner-warning">
          {t('chat.quotaExceeded')}
        </div>
      )}
      {uploadError && <div className="banner-error">{uploadError}</div>}

      <div className="chat-messages" ref={messagesContainerRef}>
        {chatMessages.length === 0 && !isSendingChat && (
          <div className="chat-empty">
            <div>{t('chat.empty')}</div>
            <div className="chat-starter-list">
              {(() => {
                const projectName = workspace?.name ?? 'project';
                const engine = workspace?.project_config?.engine ?? 'web';
                const nonHiddenFiles = mentionCandidates
                  .map((c) => c.rel_path)
                  .filter((p) => !p.startsWith('.') && !p.includes('/.'));
                const hasEntitiesJson = nonHiddenFiles.includes('data/entities.json');
                const firstCodeOrDoc = nonHiddenFiles.find((p) => {
                  const k = getFileKind(p);
                  return k === 'code' || k === 'markdown' || k === 'data';
                });
                const connectedMcp = mcpServers.find((s) => s.enabled && s.status === 'connected');
                const prompts: string[] = ['/help'];

                if (hasEntitiesJson) {
                  prompts.push(t('chat.promptBalance'));
                } else if (engine === 'godot') {
                  prompts.push(t('chat.starterGodotScene', { project: projectName }));
                } else if (firstCodeOrDoc) {
                  prompts.push(t('chat.starterInspectFile', { file: firstCodeOrDoc }));
                } else {
                  prompts.push(t('chat.starterInspectProject', { project: projectName }));
                }

                if (connectedMcp && connectedMcp.tools.length > 0) {
                  prompts.push(`/mcp ${connectedMcp.id}.${connectedMcp.tools[0].name}`);
                } else if (firstCodeOrDoc && !prompts.some((p) => p.includes(`@${firstCodeOrDoc}`))) {
                  prompts.push(t('chat.starterInspectFile', { file: firstCodeOrDoc }));
                }

                prompts.push(t('chat.promptKanban'));

                return Array.from(new Set(prompts)).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="btn-ghost-sm chat-starter-btn"
                    onClick={() => setDraft(prompt)}
                  >
                    {prompt}
                  </button>
                ));
              })()}
            </div>
          </div>
        )}
        {chatMessages.map((msg) => (
          <ChatMessageItem
            key={msg.id}
            msg={msg}
            t={t}
            validFilePaths={validFilePaths}
            onOpenProjectFile={handleOpenProjectFile}
            onCopyMessage={handleCopyMessage}
            onCreateCardFromMessage={(m) => void handleCreateCardFromMessage(m)}
            onSendMessageToLoop={handleSendMessageToLoop}
          />
        ))}
        {isSendingChat && (
          <ChatThinkingIndicator
            stage={chatThinkingStage}
            startedAt={chatThinkingStartedAt}
            modelLabel={activeModelLabel}
            fallbackLabel={t('chat.thinking')}
          />
        )}
      </div>

      {mcpServers.some((s) => s.enabled) &&
        (() => {
          const enabledServers = mcpServers.filter((s) => s.enabled);
          const connectedServers = enabledServers.filter((s) => s.status === 'connected');
          const hasConnected = connectedServers.length > 0;
          const statusSummary = hasConnected
            ? t('chat.mcpStatusConnected', {
                connected: connectedServers.length,
                total: enabledServers.length,
              })
            : t('chat.mcpStatusDisconnected', { total: enabledServers.length });
          const serverNames = (hasConnected ? connectedServers : enabledServers)
            .map((s) => s.id)
            .join(', ');
          return (
            <div className="chat-mcp-strip" data-testid="chat-mcp-strip">
              <span
                className="inline-icon-text muted-text"
                style={{ fontSize: 11, minWidth: 0 }}
                title={`MCP (${statusSummary}): ${enabledServers.map((s) => `${s.id} [${s.status}]`).join(', ')}`}
              >
                <span
                  className={`chat-mcp-dot ${hasConnected ? 'connected' : 'disconnected'}`}
                  aria-hidden="true"
                />
                <PlugIcon size={12} />
                <span className="truncate-text">
                  MCP ({statusSummary}): {serverNames}
                </span>
              </span>
              <button
                type="button"
                className="btn-ghost-sm"
                style={{ padding: '2px 7px', fontSize: 11 }}
                onClick={() => requestOpenPanel('mcp', t('mcp.tabTitle'), {})}
              >
                {t('chat.mcpManage')}
              </button>
            </div>
          );
        })()}

      {/* Ambient Context Bar (Bloco B4 — clean unboxed metadata with · separators) */}
      <div
        className="chat-ambient-context tabular-num"
        data-testid="chat-ambient-context"
        title={[
          activeBranchName ? `Branch: ${activeBranchName}` : null,
          focusedPanel ? `Focused: ${focusedPanel}` : null,
          openTabs.length > 0 ? `Tabs: ${openTabs.join(', ')}` : null,
          dirtyFiles.length > 0 ? `Dirty: ${dirtyFiles.join(', ')}` : null,
        ]
          .filter(Boolean)
          .join('\n')}
      >
        {activeBranchName && (
          <>
            <span className="chat-ambient-item chat-ambient-branch">{activeBranchName}</span>
            <span className="chat-ambient-sep" aria-hidden="true">·</span>
          </>
        )}
        <span className="chat-ambient-item truncate-text">
          {focusedLabel ?? t('chat.contextNoFocus')}
        </span>
        <span className="chat-ambient-sep" aria-hidden="true">·</span>
        <span className="chat-ambient-item">
          {t('chat.contextTabs', { count: openTabs.length })}
        </span>
        {dirtyFiles.length > 0 && (
          <>
            <span className="chat-ambient-sep" aria-hidden="true">·</span>
            <span className="chat-ambient-item chat-ambient-dirty">
              {t('chat.contextDirty', { count: dirtyFiles.length })}
            </span>
          </>
        )}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        {activeMention && (
          <div
            className="chat-mention-popover"
            role="listbox"
            aria-label={t('chat.mentionAria')}
            data-testid="chat-mention-popover"
          >
            <div className="chat-mention-header">
              <span>{t('chat.mentionTitle')}</span>
              <span className="muted-text">↑↓ · Enter · Esc</span>
            </div>
            {mentionMatches.length === 0 ? (
              <div className="chat-mention-empty">
                {t('chat.mentionEmpty', { query: activeMention.query })}
              </div>
            ) : (
              <div className="chat-mention-list">
                {mentionPartition.tickets.length > 0 && (
                  <div className="mention-group-label" data-testid="chat-mention-tickets-group">
                    {t('mention.ticketsGroup')}
                  </div>
                )}
                {mentionPartition.tickets.map((file, idx) => (
                  <button
                    key={file.rel_path}
                    type="button"
                    role="option"
                    aria-selected={idx === activeMentionIdx}
                    className={`chat-mention-item ${idx === activeMentionIdx ? 'active' : ''}`}
                    onMouseEnter={() => setActiveMentionIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectMentionFile(file);
                    }}
                  >
                    <span className="chat-mention-icon">
                      {renderProjectFileIcon(file.rel_path, 13)}
                    </span>
                    <span className="chat-mention-name">{file.name}</span>
                    <span className="chat-mention-path" title={file.rel_path}>
                      {file.dirLabel}
                    </span>
                    <span className="chat-mention-lang">
                      {file.featureName ? file.featureName : 'ticket'}
                    </span>
                  </button>
                ))}
                {mentionPartition.otherFiles.length > 0 && (
                  <div className="mention-group-label" data-testid="chat-mention-others-group">
                    {t('mention.projectFilesGroup')}
                  </div>
                )}
                {mentionPartition.otherFiles.map((file, relIdx) => {
                  const idx = mentionPartition.tickets.length + relIdx;
                  return (
                    <button
                      key={file.rel_path}
                      type="button"
                      role="option"
                      aria-selected={idx === activeMentionIdx}
                      className={`chat-mention-item ${idx === activeMentionIdx ? 'active' : ''}`}
                      onMouseEnter={() => setActiveMentionIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectMentionFile(file);
                      }}
                    >
                      <span className="chat-mention-icon">
                        {renderProjectFileIcon(file.rel_path, 13)}
                      </span>
                      <span className="chat-mention-name">{file.name}</span>
                      <span className="chat-mention-path" title={file.rel_path}>
                        {file.dirLabel}
                      </span>
                      <span className="chat-mention-lang">{getLanguageLabel(file.rel_path)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {oneShotAttachments.length > 0 && (
          <div className="oneshot-chips">
            {oneShotAttachments.map((att, idx) => {
              const isProjectFile = att.type === 'project_file';
              return (
                <span
                  key={`${att.image_path}-${idx}`}
                  className={`oneshot-chip ${isProjectFile ? 'oneshot-file-chip' : ''}`}
                >
                  <span className="inline-icon-text" title={att.image_path}>
                    {isProjectFile ? (
                      renderProjectFileIcon(att.image_path, 12)
                    ) : (
                      <ImageIcon size={12} />
                    )}
                    <span>{isProjectFile ? `@${att.image_path}` : att.image_path.split('/').pop()}</span>
                  </span>
                  <button
                    type="button"
                    className="chip-remove"
                    onClick={() => removeOneShotAttachment(idx)}
                    aria-label={t('chat.removeAttachment')}
                  >
                    <CloseIcon size={11} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="chat-input"
          rows={3}
          placeholder={`${t('chat.placeholder')} ${t('chat.placeholderAtHint')}`}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setCursorPos(e.target.selectionStart ?? e.target.value.length);
            setMentionDismissedAt(null);
          }}
          onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
          onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? draft.length)}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
        />
        <div className="chat-composer-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden-file-input"
            onChange={handleFileChange}
          />
          <div className="chat-composer-left-actions">
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={handleTriggerAtMention}
              title={t('chat.atFileTooltip')}
            >
              {t('chat.atFileBtn')}
            </button>
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              {t('chat.addImage')}
            </button>
          </div>
          {isSendingChat ? (
            <button
              type="button"
              className="btn-danger-sm inline-icon-btn"
              data-testid="chat-stop-btn"
              disabled={isCancellingChat}
              onClick={() => void cancelActiveChatTurn()}
            >
              <SquareIcon size={10} />
              <span>
                {isCancellingChat ? t('chat.stoppingGeneration') : t('chat.stopGeneration')}
              </span>
            </button>
          ) : (
            <button
              type="submit"
              className="btn-primary-sm"
              disabled={!draft.trim() && oneShotAttachments.length === 0}
            >
              {t('chat.send')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
});

ChatPanel.displayName = 'ChatPanel';
