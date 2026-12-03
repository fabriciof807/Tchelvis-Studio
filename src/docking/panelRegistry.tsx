import React from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { MarkdownPanel, type MarkdownPanelParams } from '../panels/MarkdownPanel';
import { CodeEditorPanel, type CodeEditorPanelParams } from '../panels/CodeEditorPanel';
import { GameDataPanel, type GameDataPanelParams } from '../panels/GameDataPanel';
import { AssetGalleryPanel } from '../panels/AssetGalleryPanel';
import { PlaytestPreviewPanel } from '../panels/PlaytestPreviewPanel';
import { LoopsPanel, type LoopsPanelParams } from '../panels/LoopsPanel';
import { TerminalPanel } from '../panels/TerminalPanel';
import { CustomLensPanel, type CustomLensPanelParams } from '../panels/CustomLensPanel';
import { MediaViewerPanel, type MediaViewerPanelParams } from '../panels/MediaViewerPanel';
import { BrowserPanel, type BrowserPanelParams } from '../panels/BrowserPanel';
import { KanbanPanel } from '../panels/KanbanPanel';
import { McpBridgesPanel } from '../panels/McpBridgesPanel';

export const PANEL_COMPONENTS: Record<string, React.FC<IDockviewPanelProps<any>>> = {
  markdown: MarkdownPanel as React.FC<IDockviewPanelProps<MarkdownPanelParams>>,
  code: CodeEditorPanel as React.FC<IDockviewPanelProps<CodeEditorPanelParams>>,
  gamedata: GameDataPanel as React.FC<IDockviewPanelProps<GameDataPanelParams>>,
  assets: AssetGalleryPanel as React.FC<IDockviewPanelProps>,
  preview: PlaytestPreviewPanel as React.FC<IDockviewPanelProps>,
  loops: LoopsPanel as React.FC<IDockviewPanelProps<LoopsPanelParams>>,
  terminal: TerminalPanel as React.FC<IDockviewPanelProps>,
  lens: CustomLensPanel as React.FC<IDockviewPanelProps<CustomLensPanelParams>>,
  media: MediaViewerPanel as React.FC<IDockviewPanelProps<MediaViewerPanelParams>>,
  browser: BrowserPanel as React.FC<IDockviewPanelProps<BrowserPanelParams>>,
  kanban: KanbanPanel as React.FC<IDockviewPanelProps>,
  mcp: McpBridgesPanel as React.FC<IDockviewPanelProps>,
};
