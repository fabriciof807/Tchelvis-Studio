import React, { memo, useMemo } from 'react';

export interface ChatMarkdownProps {
  content: string;
}

const UNSAFE_URL_RE = /[\s\x00-\x1f\x7f]/;
const WORD_CHAR_RE = /[a-zA-Z0-9_]/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_OPEN_RE = /^\s*```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const BLOCKQUOTE_RE = /^\s*>\s?/;
const UL_RE = /^\s*[-*]\s+/;
const OL_RE = /^\s*\d+\.\s+/;

function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_URL_RE.test(trimmed)) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://');
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

/**
 * Parses inline markdown tokens (code, links, bold, strikethrough, italic)
 * without dangerouslySetInnerHTML.
 */
function parseInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let lastFlushedIdx = 0;
  let tokenIdx = 0;

  const flushUntil = (endIdx: number) => {
    if (endIdx > lastFlushedIdx) {
      nodes.push(text.slice(lastFlushedIdx, endIdx));
      lastFlushedIdx = endIdx;
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Fast skip for plain characters that cannot start an inline token
    if (
      ch !== '\n' &&
      ch !== '`' &&
      ch !== '[' &&
      ch !== '*' &&
      ch !== '_' &&
      ch !== '~'
    ) {
      i += 1;
      continue;
    }

    // Line break inside paragraph
    if (ch === '\n') {
      flushUntil(i);
      nodes.push(<br key={`${keyPrefix}-br-${tokenIdx++}`} />);
      i += 1;
      lastFlushedIdx = i;
      continue;
    }

    // Inline code: `...`
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        flushUntil(i);
        nodes.push(
          <code key={`${keyPrefix}-code-${tokenIdx++}`}>
            {text.slice(i + 1, end)}
          </code>
        );
        i = end + 1;
        lastFlushedIdx = i;
        continue;
      }
    }

    // Link: [label](url)
    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen).trim();
          flushUntil(i);
          if (isSafeHttpUrl(url)) {
            nodes.push(
              <a
                key={`${keyPrefix}-a-${tokenIdx++}`}
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {parseInline(label, `${keyPrefix}-a-${tokenIdx}`)}
              </a>
            );
          } else {
            // Unsafe URL scheme (e.g. javascript:, data:): render as plain text
            nodes.push(`${label} (${url})`);
          }
          i = closeParen + 1;
          lastFlushedIdx = i;
          continue;
        }
      }
    }

    // Bold: **...** or __...__
    if (
      (ch === '*' && text[i + 1] === '*') ||
      (ch === '_' && text[i + 1] === '_' && !isWordChar(text[i - 1]))
    ) {
      const marker = text.slice(i, i + 2);
      const end = text.indexOf(marker, i + 2);
      if (end !== -1 && end > i + 2) {
        if (marker === '**' || !isWordChar(text[end + 2])) {
          flushUntil(i);
          const inner = text.slice(i + 2, end);
          nodes.push(
            <strong key={`${keyPrefix}-b-${tokenIdx++}`}>
              {parseInline(inner, `${keyPrefix}-b-${tokenIdx}`)}
            </strong>
          );
          i = end + 2;
          lastFlushedIdx = i;
          continue;
        }
      }
    }

    // Strikethrough: ~~...~~
    if (ch === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushUntil(i);
        const inner = text.slice(i + 2, end);
        nodes.push(
          <del key={`${keyPrefix}-del-${tokenIdx++}`}>
            {parseInline(inner, `${keyPrefix}-del-${tokenIdx}`)}
          </del>
        );
        i = end + 2;
        lastFlushedIdx = i;
        continue;
      }
    }

    // Italic: *...* or _..._
    if (ch === '*' || (ch === '_' && !isWordChar(text[i - 1]))) {
      const marker = ch;
      if (text[i + 1] !== marker && text[i + 1] !== ' ') {
        const end = text.indexOf(marker, i + 1);
        if (end !== -1 && end > i + 1 && text[end - 1] !== ' ') {
          if (marker === '*' || !isWordChar(text[end + 1])) {
            flushUntil(i);
            const inner = text.slice(i + 1, end);
            nodes.push(
              <em key={`${keyPrefix}-em-${tokenIdx++}`}>
                {parseInline(inner, `${keyPrefix}-em-${tokenIdx}`)}
              </em>
            );
            i = end + 1;
            lastFlushedIdx = i;
            continue;
          }
        }
      }
    }

    i += 1;
  }

  flushUntil(text.length);
  return nodes;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => TABLE_SEP_CELL_RE.test(c));
}

function isHorizontalRule(line: string): boolean {
  if (line.length < 3) return false;
  return HR_RE.test(line);
}

function firstNonSpaceCharCode(line: string): number {
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code !== 32 && code !== 9) return code;
  }
  return -1;
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const firstCode = firstNonSpaceCharCode(line);
  if (firstCode === -1) return true; // blank line
  // 96 = '`', 35 = '#', 62 = '>', 45 = '-', 42 = '*', 95 = '_', 48..57 = '0'..'9'
  if (firstCode === 96 && FENCE_OPEN_RE.test(line)) return true;
  if (firstCode === 35 && line.charCodeAt(0) === 35 && HEADING_RE.test(line)) return true;
  if (firstCode === 62 && BLOCKQUOTE_RE.test(line)) return true;
  if (
    (firstCode === 45 || firstCode === 42 || firstCode === 95) &&
    isHorizontalRule(line)
  ) {
    return true;
  }
  if ((firstCode === 45 || firstCode === 42) && UL_RE.test(line)) return true;
  if (firstCode >= 48 && firstCode <= 57 && OL_RE.test(line)) return true;
  if (
    line.includes('|') &&
    idx + 1 < lines.length &&
    isTableSeparatorLine(lines[idx + 1])
  ) {
    return true;
  }
  return false;
}

function renderHeading(level: number, text: string, key: string): React.ReactNode {
  const children = parseInline(text, key);
  switch (level) {
    case 1:
      return <h1 key={key}>{children}</h1>;
    case 2:
      return <h2 key={key}>{children}</h2>;
    case 3:
      return <h3 key={key}>{children}</h3>;
    case 4:
      return <h4 key={key}>{children}</h4>;
    case 5:
      return <h5 key={key}>{children}</h5>;
    default:
      return <h6 key={key}>{children}</h6>;
  }
}

function parseBlocks(content: string, keyPrefix = 'b'): React.ReactNode[] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i];
    const firstCode = firstNonSpaceCharCode(line);

    // Blank line
    if (firstCode === -1) {
      i += 1;
      continue;
    }

    // Fenced code block: ```lang
    if (firstCode === 96) {
      const fenceMatch = line.match(FENCE_OPEN_RE);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) {
          i += 1; // consume closing fence
        }
        const key = `${keyPrefix}-code-${blockIdx++}`;
        blocks.push(
          <div key={key} className="chat-md-codeblock">
            {lang && <div className="chat-md-code-lang">{lang}</div>}
            <pre>
              <code>{codeLines.join('\n')}</code>
            </pre>
          </div>
        );
        continue;
      }
    }

    // Horizontal rule
    if (
      (firstCode === 45 || firstCode === 42 || firstCode === 95) &&
      isHorizontalRule(line)
    ) {
      blocks.push(<hr key={`${keyPrefix}-hr-${blockIdx++}`} />);
      i += 1;
      continue;
    }

    // Heading (# .. ######)
    if (line.charCodeAt(0) === 35) {
      const headingMatch = line.match(HEADING_RE);
      if (headingMatch) {
        const level = headingMatch[1].length;
        blocks.push(
          renderHeading(level, headingMatch[2], `${keyPrefix}-h-${blockIdx++}`)
        );
        i += 1;
        continue;
      }
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const key = `${keyPrefix}-tbl-${blockIdx++}`;
      blocks.push(
        <div key={key} className="chat-md-table-wrap">
          <table>
            <thead>
              <tr>
                {headers.map((h, colIdx) => (
                  <th key={`${key}-th-${colIdx}`}>
                    {parseInline(h, `${key}-th-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 && (
              <tbody>
                {rows.map((row, rowIdx) => (
                  <tr key={`${key}-tr-${rowIdx}`}>
                    {headers.map((_, colIdx) => (
                      <td key={`${key}-td-${rowIdx}-${colIdx}`}>
                        {parseInline(row[colIdx] ?? '', `${key}-td-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      );
      continue;
    }

    // Blockquote (> ...)
    if (firstCode === 62 && BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(BLOCKQUOTE_RE, ''));
        i += 1;
      }
      const key = `${keyPrefix}-bq-${blockIdx++}`;
      blocks.push(
        <blockquote key={key}>
          {parseBlocks(quoteLines.join('\n'), key)}
        </blockquote>
      );
      continue;
    }

    // Unordered list (- or *)
    if ((firstCode === 45 || firstCode === 42) && UL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_RE.test(lines[i])) {
        items.push(lines[i].replace(UL_RE, ''));
        i += 1;
      }
      const key = `${keyPrefix}-ul-${blockIdx++}`;
      blocks.push(
        <ul key={key}>
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {parseInline(item, `${key}-li-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list (1. ...)
    if (firstCode >= 48 && firstCode <= 57 && OL_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_RE.test(lines[i])) {
        items.push(lines[i].replace(OL_RE, ''));
        i += 1;
      }
      const key = `${keyPrefix}-ol-${blockIdx++}`;
      blocks.push(
        <ol key={key}>
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>
              {parseInline(item, `${key}-li-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const key = `${keyPrefix}-p-${blockIdx++}`;
    blocks.push(<p key={key}>{parseInline(paraLines.join('\n'), key)}</p>);
  }

  return blocks;
}

const MAX_MARKDOWN_CACHE_ENTRIES = 128;
const markdownBlockCache = new Map<string, React.ReactNode[]>();

function parseBlocksCached(content: string): React.ReactNode[] {
  const cached = markdownBlockCache.get(content);
  if (cached !== undefined) {
    markdownBlockCache.delete(content);
    markdownBlockCache.set(content, cached);
    return cached;
  }
  const parsed = parseBlocks(content);
  if (markdownBlockCache.size >= MAX_MARKDOWN_CACHE_ENTRIES) {
    const oldestKey = markdownBlockCache.keys().next().value;
    if (oldestKey !== undefined) {
      markdownBlockCache.delete(oldestKey);
    }
  }
  markdownBlockCache.set(content, parsed);
  return parsed;
}

export const ChatMarkdown: React.FC<ChatMarkdownProps> = memo(({ content }) => {
  const rendered = useMemo(
    () => (content ? parseBlocksCached(content) : null),
    [content]
  );
  if (!rendered) return null;
  return <div className="chat-markdown">{rendered}</div>;
});

ChatMarkdown.displayName = 'ChatMarkdown';
