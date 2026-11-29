import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatMarkdown } from '../components/ChatMarkdown';
import { ChatPanel } from '../panels/ChatPanel';
import { useWorkspaceStore } from '../store/workspaceStore';
import { ipc } from '../types/ipc';

describe('ChatMarkdown', () => {
  beforeEach(() => {
    cleanup();
  });

  it('renders headings, bold, inline code, fenced code blocks, and lists', () => {
    const md = [
      '# Title One',
      '## Subtitle Two',
      '',
      'Here is **bold text**, *italic*, ~~old~~, and `const x = 1`.',
      '',
      '```ts',
      'function greet() { return "hi"; }',
      '```',
      '',
      '- First bullet',
      '- Second bullet',
      '',
      '1. First step',
      '2. Second step',
    ].join('\n');

    const { container } = render(React.createElement(ChatMarkdown, { content: md }));

    expect(container.querySelector('h1')?.textContent).toBe('Title One');
    expect(container.querySelector('h2')?.textContent).toBe('Subtitle Two');
    expect(container.querySelector('strong')?.textContent).toBe('bold text');
    expect(container.querySelector('em')?.textContent).toBe('italic');
    expect(container.querySelector('del')?.textContent).toBe('old');

    const inlineCodes = Array.from(container.querySelectorAll('p code')).map((el) => el.textContent);
    expect(inlineCodes).toContain('const x = 1');

    expect(container.querySelector('.chat-md-code-lang')?.textContent).toBe('ts');
    expect(container.querySelector('.chat-md-codeblock pre code')?.textContent).toContain(
      'function greet()'
    );

    const ulItems = Array.from(container.querySelectorAll('ul li')).map((el) => el.textContent);
    expect(ulItems).toEqual(['First bullet', 'Second bullet']);

    const olItems = Array.from(container.querySelectorAll('ol li')).map((el) => el.textContent);
    expect(olItems).toEqual(['First step', 'Second step']);
  });

  it('renders GFM tables, blockquotes, and horizontal rules', () => {
    const md = [
      '> Important note',
      '',
      '---',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| HP | 100 |',
    ].join('\n');

    const { container } = render(React.createElement(ChatMarkdown, { content: md }));

    expect(container.querySelector('blockquote')?.textContent).toContain('Important note');
    expect(container.querySelector('hr')).not.toBeNull();
    expect(container.querySelectorAll('table th').length).toBe(2);
    expect(container.querySelector('table td')?.textContent).toBe('HP');
  });

  it('allows https links and sanitizes javascript:/data: links as plain text', () => {
    const md = [
      'Safe: [Docs](https://example.com/docs)',
      'Unsafe JS: [Click](javascript:alert(1))',
      'Unsafe Data: [Img](data:text/html,<script>alert(1)</script>)',
    ].join('\n');

    const { container } = render(React.createElement(ChatMarkdown, { content: md }));

    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://example.com/docs');
    expect(links[0].getAttribute('target')).toBe('_blank');
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.textContent).toContain('Click (javascript:alert(1))');
    expect(container.textContent).toContain('Img (data:text/html,<script>alert(1)</script>)');
  });
});

describe('ChatPanel tool grouping and markdown', () => {
  beforeEach(() => {
    cleanup();
    useWorkspaceStore.setState({
      locale: 'en',
      chatMessages: [
        {
          id: 'msg-user-1',
          role: 'user',
          text: '**not markdown**',
          timestamp: '2026-11-29T00:00:00Z',
        },
        {
          id: 'msg-assistant-1',
          role: 'assistant',
          text: 'Here is **the answer**.',
          timestamp: '2026-11-29T00:00:01Z',
          tool_calls: [
            {
              id: 'tc-1',
              name: 'read_file',
              arguments_json: '{"path":"src/main.ts"}',
              result_json: '{"ok":true}',
              status: 'completed',
            },
            {
              id: 'tc-2',
              name: 'run_cmd',
              arguments_json: '{"command":"npm test"}',
              result_json: 'exit 1',
              status: 'error',
            },
          ],
        },
      ],
      subagentStatuses: {},
      compactionNotice: null,
      dirtyFiles: [],
      oneShotAttachments: [],
      isSendingChat: false,
      capturesQuotaExceeded: false,
      piSetupStatus: null,
      piSetupOpen: false,
    });
  });

  it('renders tool calls in a collapsed summary group before the assistant markdown body and expands on click', () => {
    const { container } = render(React.createElement(ChatPanel));

    // User message stays plain text
    const userMsg = container.querySelector('.chat-msg.role-user .chat-msg-text');
    expect(userMsg?.textContent).toBe('**not markdown**');

    // Assistant message has tool-calls-group BEFORE chat-markdown
    const assistantMsg = container.querySelector('.chat-msg.role-assistant');
    expect(assistantMsg).not.toBeNull();
    const children = Array.from(assistantMsg!.children);
    const groupIdx = children.findIndex((el) => el.classList.contains('tool-calls-group'));
    const mdIdx = children.findIndex((el) => el.classList.contains('chat-markdown'));
    expect(groupIdx).toBeGreaterThan(-1);
    expect(mdIdx).toBeGreaterThan(groupIdx);

    // Summary is collapsed by default
    const summaryBtn = assistantMsg!.querySelector('.tool-calls-summary') as HTMLButtonElement;
    expect(summaryBtn).not.toBeNull();
    expect(summaryBtn.getAttribute('aria-expanded')).toBe('false');
    expect(summaryBtn.textContent).toContain('2 tool call(s)');
    expect(summaryBtn.textContent).toContain('1 completed');
    expect(summaryBtn.textContent).toContain('1 error(s)');
    expect(assistantMsg!.querySelector('.tool-calls-items')).toBeNull();

    // Expand group
    fireEvent.click(summaryBtn);
    expect(summaryBtn.getAttribute('aria-expanded')).toBe('true');
    const items = assistantMsg!.querySelectorAll('.tool-call-block');
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain('read_file');
    expect(items[0].textContent).toContain('src/main.ts');
    expect(items[1].textContent).toContain('run_cmd');
    expect(items[1].textContent).toContain('npm test');

    // Expand first tool item
    const firstToggle = items[0].querySelector('.tool-call-toggle') as HTMLButtonElement;
    fireEvent.click(firstToggle);
    expect(items[0].querySelector('.tool-call-body')?.textContent).toContain('"ok": true');
  });
});

describe('workspaceStore startPreview error handling', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({
      locale: 'en',
      previewStatus: null,
      previewLightboxOpen: false,
      chatMessages: [],
    });
  });

  it('handles IPC rejection gracefully and appends a system error message to chatMessages', async () => {
    const spy = vi
      .spyOn(ipc, 'previewStart')
      .mockRejectedValueOnce(new Error('Godot binary not found'));

    await expect(useWorkspaceStore.getState().startPreview('main')).resolves.toBeUndefined();

    const state = useWorkspaceStore.getState();
    expect(state.previewStatus).toBeNull();
    expect(state.previewLightboxOpen).toBe(false);
    expect(state.chatMessages).toHaveLength(1);
    expect(state.chatMessages[0].role).toBe('system');
    expect(state.chatMessages[0].text).toContain('Godot binary not found');
    expect(screen.queryByRole('dialog')).toBeNull();

    spy.mockRestore();
  });
});
