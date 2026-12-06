import React, { useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { resolveAssetPreviewUrl, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { getFileKind, getLanguageLabel, getMediaKind } from './mediaUtils';
import {
  CodeIcon,
  CopyIcon,
  FileTextIcon,
  ImageIcon,
  PaperclipIcon,
  SearchIcon,
  SlidersIcon,
  TagIcon,
  TrashIcon,
} from '../components/Icons';

type FormatFilter = 'all' | 'media' | 'code' | 'gamedata' | 'markdown';

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.is_dir) {
      out.push(...flattenFiles(node.children ?? []));
    } else {
      out.push(node);
    }
  }
  return out;
}

export const AssetGalleryPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const assetTags = useWorkspaceStore((s) => s.assetTags);
  const updateAssetTags = useWorkspaceStore((s) => s.updateAssetTags);
  const deleteWorkspaceFile = useWorkspaceStore((s) => s.deleteWorkspaceFile);
  const requestOpenPanel = useWorkspaceStore((s) => s.requestOpenPanel);
  const openChatWithDraft = useWorkspaceStore((s) => s.openChatWithDraft);
  const pushToast = useWorkspaceStore((s) => s.pushToast);
  const workspaceFilters = useWorkspaceStore((s) => s.workspaceFilters);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);
  const appendConsoleLog = useWorkspaceStore((s) => s.appendConsoleLog);

  const [query, setQuery] = useState('');
  const formatFilter: FormatFilter = workspaceFilters.assetFormat;
  const tagFilter = workspaceFilters.assetTag;
  const setFormatFilter = (next: FormatFilter) => updateWorkspaceFilters({ assetFormat: next });
  const setTagFilter = (next: string | null) => updateWorkspaceFilters({ assetTag: next });
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [newTagInput, setNewTagInput] = useState('');
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const allFiles = useMemo(() => flattenFiles(fileTree), [fileTree]);

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const meta of Object.values(assetTags)) {
      for (const t of meta.tags) tagSet.add(t);
    }
    return Array.from(tagSet).sort();
  }, [assetTags]);

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allFiles.filter((file) => {
      const kind = getFileKind(file.rel_path);
      const matchesFormat =
        formatFilter === 'all' ||
        (formatFilter === 'media' && (kind === 'image' || kind === 'model3d')) ||
        (formatFilter === 'gamedata' && kind === 'data') ||
        (formatFilter === 'code' && kind === 'code') ||
        (formatFilter === 'markdown' && kind === 'markdown');
      if (!matchesFormat) return false;
      const meta = assetTags[file.rel_path];
      if (tagFilter && !(meta?.tags ?? []).includes(tagFilter)) return false;
      if (!q) return true;
      const hay = `${file.name} ${file.rel_path} ${(meta?.tags ?? []).join(' ')} ${meta?.notes ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allFiles, formatFilter, tagFilter, query, assetTags]);

  const selectedFile = useMemo(
    () =>
      filteredFiles.find((f) => f.rel_path === selectedPath) ??
      allFiles.find((f) => f.rel_path === selectedPath) ??
      filteredFiles[0] ??
      null,
    [filteredFiles, allFiles, selectedPath]
  );

  const selectedMeta = selectedFile ? assetTags[selectedFile.rel_path] : undefined;

  const openFile = (file: FileTreeNode) => {
    const kind = getFileKind(file.rel_path);
    if (kind === 'image' || kind === 'model3d') {
      const mediaKind = getMediaKind(file.rel_path) ?? 'image';
      requestOpenPanel('media', file.name, { relPath: file.rel_path, mediaKind });
    } else if (kind === 'data') {
      requestOpenPanel('gamedata', file.name, { relPath: file.rel_path });
    } else if (kind === 'code') {
      requestOpenPanel('code', file.name, { relPath: file.rel_path });
    } else {
      requestOpenPanel('markdown', file.name, { relPath: file.rel_path });
    }
  };

  const handleAddTag = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !newTagInput.trim()) return;
    const current = selectedMeta?.tags ?? [];
    void updateAssetTags(selectedFile.rel_path, [...current, newTagInput.trim()]);
    setNewTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    if (!selectedFile) return;
    const current = selectedMeta?.tags ?? [];
    void updateAssetTags(
      selectedFile.rel_path,
      current.filter((t) => t !== tagToRemove)
    );
  };

  const handleCopyWikilink = (relPath: string) => {
    const wikilink = `![[${relPath}]]`;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(wikilink);
    }
    setCopiedPath(relPath);
    appendConsoleLog('info', 'workspace', t('assets.logCopied', { link: wikilink }));
    window.setTimeout(() => setCopiedPath(null), 1500);
  };

  const handleAttachToChat = (file: FileTreeNode) => {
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

  const renderTypeIcon = (relPath: string, size = 24) => {
    const kind = getFileKind(relPath);
    if (kind === 'image' || kind === 'model3d') return <ImageIcon size={size} />;
    if (kind === 'code') return <CodeIcon size={size} />;
    if (kind === 'data') return <SlidersIcon size={size} />;
    return <FileTextIcon size={size} />;
  };

  return (
    <div className="panel-shell">
      <div className="panel-toolbar">
        <div className="panel-toolbar-left">
          <ImageIcon size={14} />
          <span className="file-path-label">{t('assets.tabTitle')}</span>
          <span className="muted-text tabular-num" style={{ fontSize: 11.5 }}>
            {t('assets.itemsCount', { count: filteredFiles.length })}
          </span>
        </div>
        <div className="panel-toolbar-right">
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <SearchIcon size={13} />
            <input
              type="text"
              className="explorer-search-input"
              style={{ width: 200, marginLeft: 6 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('assets.searchPlaceholder')}
            />
          </div>
          <div className="explorer-mode-tabs" role="group" aria-label={t('assets.formatAria')}>
            {(
              [
                ['all', t('explorer.filterAll')],
                ['media', t('explorer.filterArt')],
                ['gamedata', t('explorer.filterData')],
                ['code', t('explorer.filterCode')],
                ['markdown', t('explorer.filterDocs')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`filter-seg-btn ${formatFilter === id ? 'active' : ''}`}
                onClick={() => setFormatFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="assets-panel-body">
        <div className="assets-gallery-main">
          {allTags.length > 0 && (
            <div className="assets-filter-strip">
              <div className="slim-tags-list">
                <TagIcon size={13} />
                <button
                  type="button"
                  className={`filter-seg-btn ${tagFilter === null ? 'active' : ''}`}
                  onClick={() => setTagFilter(null)}
                >
                  {t('assets.allTags')}
                </button>
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    className={`filter-seg-btn ${tagFilter === tag ? 'active' : ''}`}
                    onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredFiles.length === 0 ? (
            <div className="empty-tree-msg">{t('assets.empty')}</div>
          ) : (
            <div className="assets-grid-large">
              {filteredFiles.map((file) => {
                const previewUrl = resolveAssetPreviewUrl(file.rel_path);
                const meta = assetTags[file.rel_path];
                const isSelected = selectedFile?.rel_path === file.rel_path;
                return (
                  <button
                    key={file.rel_path}
                    type="button"
                    className={`asset-card-lg ${isSelected ? 'selected' : ''}`}
                    onClick={() => setSelectedPath(file.rel_path)}
                    onDoubleClick={() => openFile(file)}
                  >
                    <div className="asset-card-lg-media">
                      {previewUrl ? (
                        <img
                          src={previewUrl}
                          alt={file.name}
                          referrerPolicy="no-referrer"
                          loading="lazy"
                        />
                      ) : (
                        renderTypeIcon(file.rel_path, 26)
                      )}
                    </div>
                    <div className="asset-card-lg-info">
                      <div className="asset-card-lg-title">{file.name}</div>
                      <div className="asset-card-lg-meta">
                        {getLanguageLabel(file.rel_path)}
                        {meta?.dimensions ? ` · ${meta.dimensions}` : ''}
                      </div>
                      {meta && meta.tags.length > 0 && (
                        <div className="asset-card-lg-meta">
                          {meta.tags.slice(0, 3).map((t) => `#${t}`).join('  ')}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <aside className="assets-side-inspector" aria-label={t('assets.inspectorAria')}>
          {selectedFile ? (
            <>
              <div className="slim-inspector-head">
                <span className="slim-inspector-title" title={selectedFile.rel_path}>
                  {selectedFile.name}
                </span>
              </div>

              <div className="slim-inspector-preview" style={{ height: 148 }}>
                {resolveAssetPreviewUrl(selectedFile.rel_path) ? (
                  <img
                    src={resolveAssetPreviewUrl(selectedFile.rel_path)!}
                    alt={selectedFile.name}
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  renderTypeIcon(selectedFile.rel_path, 32)
                )}
              </div>

              <div className="slim-inspector-kv">
                <span>{getLanguageLabel(selectedFile.rel_path)}</span>
                {selectedMeta?.dimensions && <span>· {selectedMeta.dimensions}</span>}
                <span style={{ width: '100%', wordBreak: 'break-all' }}>
                  {selectedFile.rel_path}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="muted-text" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {t('assets.tagsTitle')}
                </span>
                <div className="slim-tags-list">
                  {(selectedMeta?.tags ?? []).length === 0 ? (
                    <span className="muted-text" style={{ fontSize: 11.5 }}>
                      {t('assets.noTags')}
                    </span>
                  ) : (
                    (selectedMeta?.tags ?? []).map((tag) => (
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

              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <span className="muted-text" style={{ fontSize: 11.5, fontWeight: 600 }}>
                  {t('assets.notesTitle')}
                </span>
                <textarea
                  className="loop-textarea"
                  style={{ minHeight: 64, fontSize: 12 }}
                  value={selectedMeta?.notes ?? ''}
                  onChange={(e) =>
                    void updateAssetTags(
                      selectedFile.rel_path,
                      selectedMeta?.tags ?? [],
                      e.target.value
                    )
                  }
                  placeholder={t('assets.notesPlaceholder')}
                />
              </div>

              <div className="slim-inspector-actions">
                <button
                  type="button"
                  className="btn-primary-sm"
                  style={{ flex: 1 }}
                  onClick={() => openFile(selectedFile)}
                >
                  {t('assets.open')}
                </button>
                <button
                  type="button"
                  className="btn-ghost-sm inline-icon-btn"
                  onClick={() => handleCopyWikilink(selectedFile.rel_path)}
                  title={t('assets.copyLinkTooltip')}
                >
                  <CopyIcon size={12} />
                  <span>{copiedPath === selectedFile.rel_path ? t('assets.copied') : t('assets.link')}</span>
                </button>
                {(getFileKind(selectedFile.rel_path) === 'image' ||
                  getFileKind(selectedFile.rel_path) === 'model3d') && (
                  <button
                    type="button"
                    className="btn-ghost-sm inline-icon-btn"
                    onClick={() => handleAttachToChat(selectedFile)}
                    title={t('assets.attachTooltip')}
                  >
                    <PaperclipIcon size={12} />
                    <span>{t('assets.attach')}</span>
                  </button>
                )}
                {confirmDeletePath === selectedFile.rel_path ? (
                  <div className="inline-delete-confirm">
                    <button
                      type="button"
                      className="btn-danger-sm"
                      data-testid="assets-confirm-delete-btn"
                      onClick={() => {
                        setConfirmDeletePath(null);
                        setSelectedPath(null);
                        void deleteWorkspaceFile(selectedFile.rel_path);
                      }}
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
                    onClick={() => setConfirmDeletePath(selectedFile.rel_path)}
                    title={t('assets.deleteTooltip')}
                    aria-label={t('assets.deleteTooltip')}
                  >
                    <TrashIcon size={12} />
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="empty-tree-msg">{t('assets.selectToInspect')}</div>
          )}
        </aside>
      </div>
    </div>
  );
};
