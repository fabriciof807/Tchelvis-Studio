import React, { memo } from 'react';

export interface ChatMarkdownProps {
  content: string;
}

function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  return lower.startsWith('http://') || lower.startsWith('https://');
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z0-9_]/.test(ch);
}

/**
 * Parses inline markdown tokens (code, links, bold, strikethrough, italic)
 * without dangerouslySetInnerHTML.
 */
function parseInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let i = 0;
  let buffer = '';
  let tokenIdx = 0;

  const flushBuffer = () => {
    if (buffer.length > 0) {
      nodes.push(buffer);
      buffer = '';
    }
  };

  while (i < text.length) {
    // Line break inside paragraph
    if (text[i] === '\n') {
      flushBuffer();
      nodes.push(<br key={`${keyPrefix}-br-${tokenIdx++}`} />);
      i += 1;
      continue;
    }

    // Inline code: `...`
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        flushBuffer();
        nodes.push(
          <code key={`${keyPrefix}-code-${tokenIdx++}`}>
            {text.slice(i + 1, end)}
          </code>
        );
        i = end + 1;
        continue;
      }
    }

    // Link: [label](url)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen).trim();
          flushBuffer();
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
          continue;
        }
      }
    }

    // Bold: **...** or __...__
    if (
      (text[i] === '*' && text[i + 1] === '*') ||
      (text[i] === '_' && text[i + 1] === '_' && !isWordChar(text[i - 1]))
    ) {
      const marker = text.slice(i, i + 2);
      const end = text.indexOf(marker, i + 2);
      if (end !== -1 && end > i + 2) {
        if (marker === '**' || !isWordChar(text[end + 2])) {
          flushBuffer();
          const inner = text.slice(i + 2, end);
          nodes.push(
            <strong key={`${keyPrefix}-b-${tokenIdx++}`}>
              {parseInline(inner, `${keyPrefix}-b-${tokenIdx}`)}
            </strong>
          );
          i = end + 2;
          continue;
        }
      }
    }

    // Strikethrough: ~~...~~
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushBuffer();
        const inner = text.slice(i + 2, end);
        nodes.push(
          <del key={`${keyPrefix}-del-${tokenIdx++}`}>
            {parseInline(inner, `${keyPrefix}-del-${tokenIdx}`)}
          </del>
        );
        i = end + 2;
        continue;
      }
    }

    // Italic: *...* or _..._
    if (
      text[i] === '*' ||
      (text[i] === '_' && !isWordChar(text[i - 1]))
    ) {
      const marker = text[i];
      if (text[i + 1] !== marker && text[i + 1] !== ' ') {
        const end = text.indexOf(marker, i + 1);
        if (end !== -1 && end > i + 1 && text[end - 1] !== ' ') {
          if (marker === '*' || !isWordChar(text[end + 1])) {
            flushBuffer();
            const inner = text.slice(i + 1, end);
            nodes.push(
              <em key={`${keyPrefix}-em-${tokenIdx++}`}>
                {parseInline(inner, `${keyPrefix}-em-${tokenIdx}`)}
              </em>
            );
            i = end + 1;
            continue;
          }
        }
      }
    }

    buffer += text[i];
    i += 1;
  }

  flushBuffer();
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
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line.trim() === '') return true;
  if (/^\s*```/.test(line)) return true;
  if (/^#{1,6}\s+/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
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

    // Blank line
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block: ```lang
    const fenceMatch = line.match(/^\s*```([^\s`]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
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

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push(<hr key={`${keyPrefix}-hr-${blockIdx++}`} />);
      i += 1;
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(
        renderHeading(level, headingMatch[2], `${keyPrefix}-h-${blockIdx++}`)
      );
      i += 1;
      continue;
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
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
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
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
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
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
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

export const ChatMarkdown: React.FC<ChatMarkdownProps> = memo(({ content }) => {
  if (!content) return null;
  return <div className="chat-markdown">{parseBlocks(content)}</div>;
});

ChatMarkdown.displayName = 'ChatMarkdown';
