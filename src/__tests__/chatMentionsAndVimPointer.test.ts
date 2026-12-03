import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChatPanel, findActiveAtMention } from '../panels/ChatPanel';
import { CodeEditorPanel } from '../panels/CodeEditorPanel';
import { SettingsModal } from '../components/SettingsModal';
import { useWorkspaceStore } from '../store/workspaceStore';

describe('Chat @ project file mention linking', () => {
  beforeEach(() => {
    cleanup();
    useWorkspaceStore.setState({
      locale: 'pt-BR',
      fileTree: [
        {
          name: 'data',
          rel_path: 'data',
          is_dir: true,
          children: [
            { name: 'entities.json', rel_path: 'data/entities.json', is_dir: false },
          ],
        },
        {
          name: 'game',
          rel_path: 'game',
          is_dir: true,
          children: [
            { name: 'heatSystem.ts', rel_path: 'game/src/heatSystem.ts', is_dir: false },
          ],
        },
        { name: 'main.lua', rel_path: 'main.lua', is_dir: false },
      ],
      chatMessages: [],
      oneShotAttachments: [],
      isSendingChat: false,
      chatThinkingStage: null,
      chatThinkingStartedAt: null,
      piSetupStatus: null,
      piSetupOpen: false,
      pendingPanelRequest: null,
    });
  });

  it('detects active @ mentions at cursor and ignores mid-word emails', () => {
    expect(findActiveAtMention('@', 1)).toEqual({ start: 0, end: 1, query: '' });
    expect(findActiveAtMention('analise @ent', 12)).toEqual({
      start: 8,
      end: 12,
      query: 'ent',
    });
    expect(findActiveAtMention('contato user@domain.com', 23)).toBeNull();
  });

  it('shows @ file autocomplete, links selected file, sends referenced_files, and opens file on chip click', async () => {
    const { container, getByTestId, queryByTestId } = render(React.createElement(ChatPanel));
    const textarea = container.querySelector('.chat-input') as HTMLTextAreaElement;
    expect(textarea).not.toBeNull();

    fireEvent.change(textarea, {
      target: { value: 'Revise @ent', selectionStart: 11 },
    });

    const popover = getByTestId('chat-mention-popover');
    expect(popover.textContent).toContain('entities.json');
    expect(popover.textContent).not.toContain('main.lua');

    // Select via Enter key
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(queryByTestId('chat-mention-popover')).toBeNull();
    expect(textarea.value).toContain('@data/entities.json ');
    expect(useWorkspaceStore.getState().oneShotAttachments).toEqual([
      expect.objectContaining({
        type: 'project_file',
        image_path: 'data/entities.json',
      }),
    ]);

    // Submit message
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => {
      const msgs = useWorkspaceStore.getState().chatMessages;
      expect(msgs.length).toBeGreaterThanOrEqual(2);
    });

    const msgs = useWorkspaceStore.getState().chatMessages;
    const assistantReply = msgs.find((m) => m.role === 'assistant');
    expect(assistantReply?.text).toContain('@data/entities.json');

    // Clicking the linked file chip in the sent user message requests opening the file
    const fileLinkBtn = container.querySelector('.attachment-file-link') as HTMLButtonElement;
    expect(fileLinkBtn).not.toBeNull();
    fireEvent.click(fileLinkBtn);

    expect(useWorkspaceStore.getState().pendingPanelRequest).toEqual(
      expect.objectContaining({
        panelType: 'gamedata',
        params: { relPath: 'data/entities.json' },
      })
    );
  });
});

describe('CodeEditorPanel Vim non-INSERT pointer indicator', () => {
  beforeEach(() => {
    cleanup();
    useWorkspaceStore.setState({
      editorVimMode: true,
      editorRelativeLineNumbers: true,
      editorVimPointerIndicator: true,
    });
  });

  it('shows pointer mode indicator when Vim mode is ON (NORMAL) and hides it when Vim mode is OFF or mouse leaves', async () => {
    const { container, getByTestId, queryByTestId } = render(
      React.createElement(CodeEditorPanel, {
        params: { relPath: 'game/src/heatSystem.ts' },
      } as never)
    );

    const stage = container.querySelector('.code-editor-stage') as HTMLDivElement;
    const editorHost = container.querySelector('.code-editor-container') as HTMLDivElement;
    expect(stage).not.toBeNull();
    expect(editorHost.getAttribute('data-vim-non-insert')).toBe('true');

    // Hovering inside editor displays the NORMAL pointer indicator
    fireEvent.mouseMove(stage, { clientX: 80, clientY: 60 });
    const badge = getByTestId('vim-pointer-indicator');
    expect(badge.textContent).toContain('NORMAL');

    // Leaving editor hides the pointer indicator
    fireEvent.mouseLeave(stage);
    expect(queryByTestId('vim-pointer-indicator')).toBeNull();

    // Hovering again shows it, then turning Vim OFF hides it and clears non-insert flag
    fireEvent.mouseMove(stage, { clientX: 100, clientY: 70 });
    expect(getByTestId('vim-pointer-indicator')).not.toBeNull();

    useWorkspaceStore.getState().setEditorVimMode(false);
    await waitFor(() => {
      expect(queryByTestId('vim-pointer-indicator')).toBeNull();
      expect(editorHost.getAttribute('data-vim-non-insert')).toBe('false');
    });
  });

  it('can disable and re-enable the floating pointer indicator from SettingsModal (enabled by default)', async () => {
    const { container, getByTestId, queryByTestId } = render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(CodeEditorPanel, {
          params: { relPath: 'game/src/heatSystem.ts' },
        } as never),
        React.createElement(SettingsModal, { open: true, onClose: () => {} })
      )
    );

    const stage = container.querySelector('.code-editor-stage') as HTMLDivElement;
    const toggleBtn = getByTestId('toggle-vim-pointer-indicator');

    expect(toggleBtn.getAttribute('role')).toBe('switch');
    expect(toggleBtn.classList.contains('toggle-switch')).toBe(true);
    expect(toggleBtn.classList.contains('checked')).toBe(true);
    expect(toggleBtn.getAttribute('aria-checked')).toBe('true');
    fireEvent.mouseMove(stage, { clientX: 90, clientY: 50 });
    expect(getByTestId('vim-pointer-indicator')).not.toBeNull();

    // Disable in SettingsModal
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
      expect(toggleBtn.classList.contains('checked')).toBe(false);
      expect(queryByTestId('vim-pointer-indicator')).toBeNull();
    });

    // Re-enable in SettingsModal
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(toggleBtn.getAttribute('aria-checked')).toBe('true');
      expect(toggleBtn.classList.contains('checked')).toBe(true);
      expect(getByTestId('vim-pointer-indicator')).not.toBeNull();
    });
  });
});
