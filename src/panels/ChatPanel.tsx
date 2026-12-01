import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ipc, type PiToolCall } from '../types/ipc';
import { useWorkspaceStore, type ChatMessage } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  ImageIcon,
  PaperclipIcon,
} from '../components/Icons';
import { PiSetupWizard } from '../components/PiSetupWizard';
import { ChatMarkdown } from '../components/ChatMarkdown';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Falha ao ler imagem'));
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
}

const ChatMessageItem: React.FC<ChatMessageItemProps> = memo(({ msg, t }) => {
  const [isGroupOpen, setIsGroupOpen] = useState(false);
  const toolCalls = msg.tool_calls ?? [];
  const summaryLabel = useMemo(
    () => (toolCalls.length > 0 ? buildToolsSummaryLabel(toolCalls, t) : ''),
    [toolCalls, t]
  );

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
      </div>
      {msg.attachments && msg.attachments.length > 0 && (
        <div className="msg-attachments">
          {msg.attachments.map((att, i) => (
            <span key={`${att.image_path}-${i}`} className="attachment-chip-sent">
              <PaperclipIcon size={12} />
              <span>{att.image_path}</span>
            </span>
          ))}
        </div>
      )}
      {toolCalls.length > 0 && (
        <div className="tool-calls-group">
          <button
            type="button"
            className="tool-calls-summary"
            onClick={() => setIsGroupOpen((prev) => !prev)}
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
        <ChatMarkdown content={msg.text} />
      )}
    </div>
  );
});

ChatMessageItem.displayName = 'ChatMessageItem';

export const ChatPanel: React.FC = memo(() => {
  const { t } = useI18n();
  const chatMessages = useWorkspaceStore((s) => s.chatMessages);
  const subagentStatuses = useWorkspaceStore((s) => s.subagentStatuses);
  const compactionNotice = useWorkspaceStore((s) => s.compactionNotice);
  const dirtyFiles = useWorkspaceStore((s) => s.dirtyFiles);
  const oneShotAttachments = useWorkspaceStore((s) => s.oneShotAttachments);
  const isSendingChat = useWorkspaceStore((s) => s.isSendingChat);
  const capturesQuotaExceeded = useWorkspaceStore((s) => s.capturesQuotaExceeded);
  const piSetupStatus = useWorkspaceStore((s) => s.piSetupStatus);
  const piSetupOpen = useWorkspaceStore((s) => s.piSetupOpen);

  const sendChatMessage = useWorkspaceStore((s) => s.sendChatMessage);
  const addOneShotAttachment = useWorkspaceStore((s) => s.addOneShotAttachment);
  const removeOneShotAttachment = useWorkspaceStore((s) => s.removeOneShotAttachment);
  const setCaptureQuotaStatus = useWorkspaceStore((s) => s.setCaptureQuotaStatus);
  const setPiSetupOpen = useWorkspaceStore((s) => s.setPiSetupOpen);

  const [draft, setDraft] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);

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
  }, [chatMessages]);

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
      const b64 = await fileToBase64(file);
      const ext = file.name.split('.').pop() || 'png';
      const filename = `capture-${Date.now()}.${ext}`;
      const saved = await ipc.saveCapture(filename, b64);
      setCaptureQuotaStatus(saved.total_captures_bytes, saved.quota_exceeded);
      addOneShotAttachment({
        type,
        image_path: saved.rel_path,
        user_note: file.name || 'Captura colada',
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
    void sendChatMessage(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const subagentEntries = Object.entries(subagentStatuses);
  const providerReady = piSetupStatus?.provider_ready === true;
  const pillLabel = providerReady
    ? `${piSetupStatus?.active_provider ?? 'pi'}${
        piSetupStatus?.active_model ? ` · ${piSetupStatus.active_model}` : ''
      }`
    : piSetupStatus?.first_run_completed
      ? t('piSetup.pillOffline')
      : t('piSetup.pillConnect');

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <div className="chat-title-row">
          <span className="chat-title">{t('chat.title')}</span>
          <span className="chat-subtitle">{t('chat.subtitle')}</span>
          <button
            type="button"
            className={`pi-provider-pill ${providerReady ? 'ready' : 'warning'}`}
            onClick={() => setPiSetupOpen(!piSetupOpen)}
            title={t('piSetup.settingsConfigureBtn')}
          >
            <span className={`pi-status-dot ${providerReady ? 'ready' : 'warning'}`} />
            <span className="pi-pill-text">{pillLabel}</span>
          </button>
        </div>
        {dirtyFiles.length > 0 && (
          <div className="dirty-indicator" title={dirtyFiles.join('\n')}>
            {t('chat.dirtyFiles', { count: dirtyFiles.length })}
          </div>
        )}
      </div>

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
        {chatMessages.length === 0 && (
          <div className="chat-empty">{t('chat.empty')}</div>
        )}
        {chatMessages.map((msg) => (
          <ChatMessageItem key={msg.id} msg={msg} t={t} />
        ))}
      </div>

      <form className="chat-composer" onSubmit={handleSubmit}>
        {oneShotAttachments.length > 0 && (
          <div className="oneshot-chips">
            {oneShotAttachments.map((att, idx) => (
              <span key={`${att.image_path}-${idx}`} className="oneshot-chip">
                <span className="inline-icon-text" title={att.user_note ?? att.image_path}>
                  <ImageIcon size={12} />
                  <span>{att.image_path.split('/').pop()}</span>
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
            ))}
          </div>
        )}
        <textarea
          className="chat-input"
          rows={3}
          placeholder={t('chat.placeholder')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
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
          <button
            type="button"
            className="btn-ghost-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            {t('chat.addImage')}
          </button>
          <button
            type="submit"
            className="btn-primary-sm"
            disabled={isSendingChat || (!draft.trim() && oneShotAttachments.length === 0)}
          >
            {isSendingChat ? t('chat.sending') : t('chat.send')}
          </button>
        </div>
      </form>
    </div>
  );
});

ChatPanel.displayName = 'ChatPanel';
