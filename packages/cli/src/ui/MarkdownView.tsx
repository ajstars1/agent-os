import React from 'react';
import { Box, Text } from 'ink';

type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string };

type MarkdownBlock =
  | { type: 'blank' }
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'listItem'; ordered: boolean; marker: string; indent: number; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'code'; lang: string; lines: string[] }
  | { type: 'hr' }
  | { type: 'table'; rows: string[][] };

function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\[[^\]]+\]\([^)]+\)|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;
  let cursor = 0;

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push({ type: 'text', text: text.slice(cursor, index) });

    const raw = match[0];
    const link = raw.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (raw.startsWith('`')) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**') || raw.startsWith('__')) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (link) {
      tokens.push({ type: 'link', text: link[1] ?? '', href: link[2] ?? '' });
    } else {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) });
    }

    cursor = index + raw.length;
  }

  if (cursor < text.length) tokens.push({ type: 'text', text: text.slice(cursor) });
  return tokens;
}

function InlineText({ text, dimColor = false }: { text: string; dimColor?: boolean }): React.ReactElement {
  return (
    <Text>
      {parseInline(text).map((token, index) => {
        if (token.type === 'bold') return <Text key={index} bold dimColor={dimColor}>{token.text}</Text>;
        if (token.type === 'italic') return <Text key={index} italic dimColor={dimColor}>{token.text}</Text>;
        if (token.type === 'code') return <Text key={index} color="cyan">{token.text}</Text>;
        if (token.type === 'link') {
          const suffix = token.href && token.href !== token.text ? ` (${token.href})` : '';
          return (
            <Text key={index}>
              <Text color="cyan" underline>{token.text}</Text>
              {suffix ? <Text dimColor>{suffix}</Text> : null}
            </Text>
          );
        }
        return <Text key={index} dimColor={dimColor}>{token.text}</Text>;
      })}
    </Text>
  );
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return [];
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function isSpecialBlockStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  const next = lines[index + 1] ?? '';
  return Boolean(
    line.startsWith('```')
      || /^#{1,6}\s+/.test(line)
      || /^[-*_]{3,}$/.test(line.trim())
      || /^(\s*)([-*+]|\d+\.)\s+/.test(line)
      || /^>\s?/.test(line)
      || (line.includes('|') && isTableSeparator(next)),
  );
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      blocks.push({ type: 'blank' });
      index++;
      continue;
    }

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        codeLines.push(lines[index] ?? '');
        index++;
      }
      if (index < lines.length) index++;
      blocks.push({ type: 'code', lang, lines: codeLines });
      continue;
    }

    if (line.includes('|') && isTableSeparator(lines[index + 1] ?? '')) {
      const rows = [splitTableRow(line)];
      index += 2;
      while (index < lines.length && (lines[index] ?? '').includes('|') && (lines[index] ?? '').trim()) {
        rows.push(splitTableRow(lines[index] ?? ''));
        index++;
      }
      blocks.push({ type: 'table', rows });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      index++;
      continue;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      index++;
      continue;
    }

    const listItem = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listItem) {
      const marker = listItem[2] ?? '-';
      blocks.push({
        type: 'listItem',
        ordered: /\d+\./.test(marker),
        marker: marker.replace(/[+*-]/, '•'),
        indent: Math.min(Math.floor((listItem[1]?.length ?? 0) / 2), 4),
        text: listItem[3] ?? '',
      });
      index++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^>\s?/.test(lines[index] ?? '')) {
        quoteLines.push((lines[index] ?? '').replace(/^>\s?/, ''));
        index++;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    const paragraphLines = [line.trim()];
    index++;
    while (index < lines.length && (lines[index] ?? '').trim() && !isSpecialBlockStart(lines, index)) {
      paragraphLines.push((lines[index] ?? '').trim());
      index++;
    }
    blocks.push({ type: 'paragraph', text: paragraphLines.join(' ') });
  }

  while (blocks[0]?.type === 'blank') blocks.shift();
  while (blocks[blocks.length - 1]?.type === 'blank') blocks.pop();
  return blocks;
}

function plainCell(cell: string): string {
  return cell
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

function tableLines(rows: string[][]): string[] {
  const widthCount = Math.max(...rows.map((row) => row.length));
  const widths = Array.from({ length: widthCount }, (_, column) =>
    Math.max(...rows.map((row) => plainCell(row[column] ?? '').length), 3),
  );

  return rows.map((row) =>
    row
      .map((cell, column) => plainCell(cell).padEnd(widths[column] ?? 3))
      .join('  │  '),
  );
}

export function MarkdownView({ markdown }: { markdown: string }): React.ReactElement {
  const blocks = parseMarkdownBlocks(markdown);

  return (
    <Box flexDirection="column">
      {blocks.map((block, index) => {
        if (block.type === 'blank') return <Box key={index} height={1} />;

        if (block.type === 'heading') {
          const color = block.level <= 2 ? 'cyan' : 'white';
          return (
            <Box key={index} marginTop={index === 0 ? 0 : 1}>
              <Text bold color={color}><InlineText text={block.text} /></Text>
            </Box>
          );
        }

        if (block.type === 'listItem') {
          return (
            <Box key={index} paddingLeft={block.indent * 2}>
              <Text color="cyan">{block.marker}</Text>
              <Text>{' '}</Text>
              <InlineText text={block.text} />
            </Box>
          );
        }

        if (block.type === 'quote') {
          return (
            <Box key={index} flexDirection="column" marginY={1} paddingLeft={1} borderStyle="single" borderColor="gray" borderTop={false} borderBottom={false} borderRight={false}>
              {block.lines.map((quoteLine, lineIndex) => (
                <InlineText key={lineIndex} text={quoteLine} dimColor />
              ))}
            </Box>
          );
        }

        if (block.type === 'code') {
          // Single left bar — no nested boxes inside the assistant card
          return (
            <Box
              key={index}
              flexDirection="column"
              marginY={1}
              paddingLeft={1}
              borderStyle="single"
              borderColor="gray"
              borderTop={false}
              borderRight={false}
              borderBottom={false}
            >
              {block.lang ? (
                <Text dimColor italic>{block.lang}</Text>
              ) : null}
              {block.lines.length > 0
                ? block.lines.map((codeLine, lineIndex) => (
                    <Text key={lineIndex} color="cyan">{codeLine || ' '}</Text>
                  ))
                : <Text> </Text>}
            </Box>
          );
        }

        if (block.type === 'hr') {
          return <Text key={index} dimColor>{'─'.repeat(56)}</Text>;
        }

        if (block.type === 'table') {
          const lines = tableLines(block.rows);
          const separator = lines[0]?.replace(/[^\s│]/g, '─') ?? '';
          return (
            <Box key={index} flexDirection="column" marginY={1}>
              {lines[0] ? <Text bold color="cyan">{lines[0]}</Text> : null}
              {separator ? <Text dimColor>{separator}</Text> : null}
              {lines.slice(1).map((tableLine, lineIndex) => (
                <Text key={lineIndex}>{tableLine}</Text>
              ))}
            </Box>
          );
        }

        return (
          <Box key={index}>
            <InlineText text={block.text} />
          </Box>
        );
      })}
    </Box>
  );
}
