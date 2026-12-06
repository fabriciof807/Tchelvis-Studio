import React, { useEffect, useState } from 'react';
import { resolveAssetPreviewUrl, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { getFileKind, getLanguageLabel } from '../panels/mediaUtils';
import {
  CloseIcon,
  CopyIcon,
  FileKindIcon,
  PaperclipIcon,
  TrashIcon,
} from './Icons';

export interface AssetInspectorCardProps {
  file: FileTreeNode;
  variant: 'compact' | 'full';
  onClose?: () => void;
  onOpenFile?: (file: FileTreeNode) => void;
  onDeleted?: (relPath: string) => void;
}

export const AssetInspectorCard: React.FC<AssetInspectorCardProps> = ({
  file,
  variant,
  onClose,
  onOpenFile,
  onDeleted,
}) => {
  const { t } = useI18n();
  const assetTags = useWorkspaceStore((s) => s.assetTags);
  const updateAssetTags = useWorkspaceStore((s) => s.updateAssetTags);
  const deleteWorkspaceFile = useWorkspaceStore((s) => s.deleteWorkspaceFile);
  const openWorkspaceFile = useWorkspaceStore((s) => s.openWorkspaceFile);
  const openChatWithDraft = useWorkspaceStore((s) => s.openChatWithDraft);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);

  const [newTagInput, setNewTagInput] = useState('');
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDeletePath(null);
    setNewTagInput('');
  }, [file.rel_path]);

  const meta = assetTags[file.rel_path];
  const previewUrl = resolveAssetPreviewUrl(file.rel_path);
  const kind = getFileKind(file.rel_path);
  const isFull = variant === 'full';

  const handleOpen = () => {
    if (onOpenFile) {
      onOpenFile(file);
    } else {
      openWorkspaceFile(file.rel_path, { title: file.name });
    }
  };

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTagInput.trim();
    if (!trimmed) return;
    const current = meta?.tags ?? [];
    void updateAssetTags(file.rel_path, [...current, trimmed]);
    setNewTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    const current = meta?.tags ?? [];
    void updateAssetTags(
      file.rel_path,
      current.filter((tag) => tag !== tagToRemove)
    );
  };

  const handleCopyWikilink = () => {
    const wikilink = isFull ? `![[${file.rel_path}]]` : `[[${file.rel_path}]]`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(wikilink);
    }
    setCopiedPath(file.rel_path);
    appendConsoleLog(
      'info',
      'workspace',
      isFull
        ? t('assets.logCopied', { link: wikilink })
        : t('explorer.copiedRef', { ref: wikilink })
    );
    window.setTimeout(() => setCopiedPath(null), 1500);
  };

  const handleAttachToChat = () => {
    openChatWithDraft({
      attachments: [
        {
          type: 'file_image',
          image_path: file.rel_path,
          user_note: file.name,
        },
      ],
      focus: true,
    });
    pushToast({
      kind: 'success',
      title: t('toast.attachedToChat', { label: file.name }),
    });
    appendConsoleLog('info', 'workspace', t('assets.logAttached', { path: file.rel_path }));
  };

  const handleConfirmDelete = () => {
    setConfirmDeletePath(null);
    onDeleted?.(file.rel_path);
    void deleteWorkspaceFile(file.rel_path);
  };

  return (
    <div
      className={isFull ? 'asset-inspector-full' : 'slim-inspector'}
      data-testid="asset-inspector-card"
      data-variant={variant}
    >
      <div className="slim-inspector-head">
        <span className="slim-inspector-title" title={file.rel_path}>
          {file.name}
        </span>
        {onClose && (
          <button
            type="button"
            className="btn-icon-xs"
            onClick={onClose}
            title={t('explorer.closeInspector')}
            aria-label={t('explorer.closeInspector')}
          >
            <CloseIcon size={12} />
          </button>
        )}
      </div>

      {(isFull || previewUrl) && (
        <div
          className={`slim-inspector-preview ${isFull ? 'slim-inspector-preview-lg' : ''}`}
        >
          {previewUrl ? (
            <img src={previewUrl} alt={file.name} referrerPolicy="no-referrer" />
          ) : (
            <FileKindIcon relPath={file.rel_path} size={32} />
          )}
        </div>
      )}

      <div className="slim-inspector-kv">
        <span>{getLanguageLabel(file.rel_path)}</span>
        {meta?.dimensions && <span>· {meta.dimensions}</span>}
        {isFull && <span className="slim-inspector-path">{file.rel_path}</span>}
      </div>

      {isFull ? (
        <div className="slim-inspector-section">
          <span className="slim-inspector-section-label">{t('assets.tagsTitle')}</span>
          <div className="slim-tags-list">
            {(meta?.tags ?? []).length === 0 ? (
              <span className="muted-text" style={{ fontSize: 11.5 }}>
                {t('assets.noTags')}
              </span>
            ) : (
              (meta?.tags ?? []).map((tag) => (
                <span key={tag} className="slim-tag-item">
                  #{tag}
                  <button
                    type="button"
                    className="slim-tag-remove"
                    onClick={() => handleRemoveTag(tag)}
                    title={t('assets.removeTagTooltip', { tag })}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
          <form className="slim-tag-form" onSubmit={handleAddTag}>
            <input
              type="text"
              className="explorer-search-input"
              value={newTagInput}
              onChange={(e) => setNewTagInput(e.target.value)}
              placeholder={t('assets.addTagPlaceholder')}
            />
            <button type="submit" className="btn-ghost-sm">
              +
            </button>
          </form>
        </div>
      ) : (
        <>
          <div className="slim-tags-list">
            {(meta?.tags ?? []).map((tag) => (
              <span key={tag} className="slim-tag-item">
                #{tag}
                <button
                  type="button"
                  className="slim-tag-remove"
                  onClick={() => handleRemoveTag(tag)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <form className="slim-tag-form" onSubmit={handleAddTag}>
            <input
              type="text"
              className="explorer-search-input"
              value={newTagInput}
              onChange={(e) => setNewTagInput(e.target.value)}
              placeholder={t('explorer.addTagPlaceholder')}
            />
          </form>
        </>
      )}

      {isFull && (
        <div className="slim-inspector-section">
          <span className="slim-inspector-section-label">{t('assets.notesTitle')}</span>
          <textarea
            className="loop-textarea slim-inspector-notes"
            value={meta?.notes ?? ''}
            onChange={(e) =>
              void updateAssetTags(file.rel_path, meta?.tags ?? [], e.target.value)
            }
            placeholder={t('assets.notesPlaceholder')}
          />
        </div>
      )}

      <div className="slim-inspector-actions">
        <button
          type="button"
          className="btn-primary-sm"
          style={{ flex: 1 }}
          onClick={handleOpen}
        >
          {isFull ? t('assets.open') : t('explorer.open')}
        </button>
        <button
          type="button"
          className="btn-ghost-sm inline-icon-btn"
          onClick={handleCopyWikilink}
          title={isFull ? t('assets.copyLinkTooltip') : t('explorer.copyWikilink')}
        >
          <CopyIcon size={12} />
          {isFull && (
            <span>{copiedPath === file.rel_path ? t('assets.copied') : t('assets.link')}</span>
          )}
        </button>
        {isFull && (kind === 'image' || kind === 'model3d') && (
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={handleAttachToChat}
            title={t('assets.attachTooltip')}
          >
            <PaperclipIcon size={12} />
            <span>{t('assets.attach')}</span>
          </button>
        )}
        {confirmDeletePath === file.rel_path ? (
          <div className="inline-delete-confirm">
            <button
              type="button"
              className="btn-danger-sm"
              data-testid={
                isFull ? 'assets-confirm-delete-btn' : 'explorer-confirm-delete-btn'
              }
              onClick={handleConfirmDelete}
            >
              {t('explorer.confirmDeleteBtn')}
            </button>
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => setConfirmDeletePath(null)}
            >
              {t('kanban.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn-ghost-sm inline-icon-btn"
            onClick={() => setConfirmDeletePath(file.rel_path)}
            title={isFull ? t('assets.deleteTooltip') : t('explorer.deleteFile')}
            aria-label={isFull ? t('assets.deleteTooltip') : t('explorer.deleteFile')}
          >
            <TrashIcon size={12} />
          </button>
        )}
      </div>
    </div>
  );
};
