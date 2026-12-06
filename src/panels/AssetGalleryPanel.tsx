import React, { useMemo, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { resolveAssetPreviewUrl, type FileTreeNode } from '../types/ipc';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useI18n } from '../i18n/useI18n';
import { getFileKind, getLanguageLabel } from './mediaUtils';
import { flattenProjectFiles } from '../utils/workspaceMentions';
import {
  FileKindIcon,
  ImageIcon,
  SearchIcon,
  TagIcon,
} from '../components/Icons';
import { AssetInspectorCard } from '../components/AssetInspectorCard';

type FormatFilter = 'all' | 'media' | 'code' | 'gamedata' | 'markdown';

export const AssetGalleryPanel: React.FC<IDockviewPanelProps> = () => {
  const { t } = useI18n();
  const fileTree = useWorkspaceStore((s) => s.fileTree);
  const assetTags = useWorkspaceStore((s) => s.assetTags);
  const openWorkspaceFile = useWorkspaceStore((s) => s.openWorkspaceFile);
  const selectedExplorerPath = useWorkspaceStore((s) => s.selectedExplorerPath);
  const setSelectedExplorerPath = useWorkspaceStore((s) => s.setSelectedExplorerPath);
  const workspaceFilters = useWorkspaceStore((s) => s.workspaceFilters);
  const updateWorkspaceFilters = useWorkspaceStore((s) => s.updateWorkspaceFilters);

  const [query, setQuery] = useState('');
  const formatFilter: FormatFilter = workspaceFilters.assetFormat;
  const tagFilter = workspaceFilters.assetTag;
  const setFormatFilter = (next: FormatFilter) => updateWorkspaceFilters({ assetFormat: next });
  const setTagFilter = (next: string | null) => updateWorkspaceFilters({ assetTag: next });

  const allFiles = useMemo(() => flattenProjectFiles(fileTree), [fileTree]);

  const allTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const meta of Object.values(assetTags)) {
      for (const tag of meta.tags) tagSet.add(tag);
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
      filteredFiles.find((f) => f.rel_path === selectedExplorerPath) ??
      allFiles.find((f) => f.rel_path === selectedExplorerPath) ??
      filteredFiles[0] ??
      null,
    [filteredFiles, allFiles, selectedExplorerPath]
  );

  const openFile = (file: FileTreeNode) => {
    openWorkspaceFile(file.rel_path, { title: file.name });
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
                    data-testid={`asset-card-${file.rel_path}`}
                    onClick={() => setSelectedExplorerPath(file.rel_path)}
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
                        <FileKindIcon relPath={file.rel_path} size={26} />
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
                          {meta.tags.slice(0, 3).map((tag) => `#${tag}`).join('  ')}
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
            <AssetInspectorCard
              file={selectedFile}
              variant="full"
              onOpenFile={openFile}
              onDeleted={() => setSelectedExplorerPath(null)}
            />
          ) : (
            <div className="empty-tree-msg">{t('assets.selectToInspect')}</div>
          )}
        </aside>
      </div>
    </div>
  );
};
