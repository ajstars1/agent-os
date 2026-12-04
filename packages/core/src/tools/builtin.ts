import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, normalize, resolve as resolvePath, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import * as diff from 'diff';
import { z } from 'zod';
import type { ToolResult, Logger, PermissionCallback } from '@agent-os-core/shared';
import type { ToolRegistry } from './registry.js';
import type { TieredStore } from '../memory/tiered-store.js';
import type { HAMCompressor } from '../memory/compressor.js';
import { stripTrailingWhitespace, findActualString, preserveQuoteStyle, applyEditToFile } from './editutils.js';
import { isSafeUrl } from './url-safety.js';
import { detectDangerousCommand, globalApproval } from './approval.js';

const execAsync = promisify(exec);

const MAX_FETCH_BYTES = 51_200;
const MAX_FILE_BYTES = 65_536;

/** Configurable tool output limits — applied to bash stdout and read_file. */
export const TOOL_OUTPUT_LIMITS = {
  maxBytes: 50_000,
  maxLines: 2_000,
  maxLineLength: 2_000,
};

const FULL_PATH = '/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/home/ubuntu/.local/bin';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.next', 'build']);

function expandPath(p: string): string {
  return p.startsWith('~') ? p.replace('~', homedir()) : p;
}

function globPatternToRegex(pattern: string): RegExp {
  let regexStr = '';
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      // ** matches any path including slashes
      regexStr += '.*';
      i += 2;
      // skip optional trailing slash
      if (pattern[i] === '/') i++;
    } else if (pattern[i] === '*') {
      // * matches within segment only
      regexStr += '[^/]*';
      i++;
    } else if (pattern[i] === '?') {
      regexStr += '[^/]';
      i++;
    } else if ('.+^${}()|[]\\'.includes(pattern[i] as string)) {
      regexStr += '\\' + pattern[i];
      i++;
    } else {
      regexStr += pattern[i];
      i++;
    }
  }
  return new RegExp('^' + regexStr + '$');
}

function isPathAllowed(resolved: string, allowedRules: string[]): boolean {
  return allowedRules.some((rule) => {
    // Exact path prefix check (backward compatibility)
    if (!rule.includes('*') && !rule.includes('?')) {
      const normalized = normalize(expandPath(rule));
      return resolved.startsWith(normalized + '/') || resolved === normalized;
    }
    // Glob pattern check
    const regex = globPatternToRegex(rule);
    const rel = relative(process.cwd(), resolved);
    return regex.test(resolved) || regex.test(rel);
  });
}

// ─── web_fetch ────────────────────────────────────────────────────────────────

const WebFetchSchema = z.object({
  url: z.string().url(),
  timeoutMs: z.number().int().min(1000).max(30_000).default(10_000),
});

async function handleWebFetch(
  raw: Record<string, unknown>,
  logger: Logger,
): Promise<ToolResult> {
  const parsed = WebFetchSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { url, timeoutMs } = parsed.data;

  const safe = await isSafeUrl(url);
  if (!safe) {
    return { toolCallId: '', content: `Blocked: URL targets a private/internal address — ${url}`, isError: true };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'agent-os/0.2.1' },
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { toolCallId: '', content: `HTTP ${res.status} ${res.statusText}`, isError: true };
    }

    const text = await res.text();
    const cleaned = text
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_FETCH_BYTES);

    logger.debug({ url, length: cleaned.length }, 'web_fetch complete');
    return { toolCallId: '', content: cleaned, isError: false };
  } catch (err: unknown) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── bash ─────────────────────────────────────────────────────────────────────

const BashSchema = z.object({
  command: z.string().min(1).max(4000),
  timeoutMs: z.number().int().min(1000).max(60_000).default(10_000),
});

async function handleBash(
  raw: Record<string, unknown>,
  logger: Logger,
  sessionId?: string,
): Promise<ToolResult> {
  const parsed = BashSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { command, timeoutMs } = parsed.data;

  const dangerous = detectDangerousCommand(command);
  if (dangerous) {
    const sid = sessionId ?? 'default';
    if (!globalApproval.isApproved(sid, dangerous)) {
      return {
        toolCallId: '',
        content:
          `⚠ Dangerous command detected (${dangerous}).\n` +
          `Command: ${command}\n` +
          `Re-run with explicit confirmation to proceed. If you meant to do this, ` +
          `acknowledge the risk in your message.`,
        isError: true,
      };
    }
  }

  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd: process.cwd(),
      timeout: timeoutMs,
      env: {
        PATH: FULL_PATH,
        HOME: process.env['HOME'] ?? homedir(),
        USER: process.env['USER'] ?? '',
        NODE_ENV: process.env['NODE_ENV'] ?? '',
        ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'] ?? '',
      },
      maxBuffer: 1024 * 1024,
    });
    let output = [stdout, stderr].filter(Boolean).join('\n').trim();
    if (output.length > TOOL_OUTPUT_LIMITS.maxBytes) {
      output = output.slice(0, TOOL_OUTPUT_LIMITS.maxBytes) + '\n... (truncated)';
    }
    logger.debug({ command }, 'bash tool executed');
    return { toolCallId: '', content: output || '(no output)', isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── read_file ────────────────────────────────────────────────────────────────

const ReadFileSchema = z.object({
  path: z.string().min(1),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(3000).optional(),
  maxBytes: z.number().int().max(512_000).default(MAX_FILE_BYTES),
});

async function handleReadFile(
  raw: Record<string, unknown>,
  logger: Logger,
  allowedDirs: string[],
): Promise<ToolResult> {
  const parsed = ReadFileSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { path: filePath, offset, limit, maxBytes } = parsed.data;
  const resolved = resolvePath(expandPath(filePath));

  if (allowedDirs.length > 0 && !isPathAllowed(resolved, allowedDirs)) {
    return { toolCallId: '', content: `Path not allowed: ${resolved}`, isError: true };
  }

  try {
    const content = await readFile(resolved, 'utf-8');
    const allLines = content.split('\n');
    const effectiveMaxLines = Math.min(limit ?? TOOL_OUTPUT_LIMITS.maxLines, TOOL_OUTPUT_LIMITS.maxLines);
    let startIdx = offset ? offset - 1 : 0;
    let endIdx = startIdx + effectiveMaxLines;

    // Bounds check
    startIdx = Math.max(0, Math.min(startIdx, allLines.length - 1));
    endIdx = Math.max(startIdx, Math.min(endIdx, allLines.length));

    const slice = allLines.slice(startIdx, endIdx).map((line) =>
      line.length > TOOL_OUTPUT_LIMITS.maxLineLength
        ? line.slice(0, TOOL_OUTPUT_LIMITS.maxLineLength) + '... [truncated]'
        : line,
    );

    // Format with line numbers (1-indexed)
    let formatted = slice.map((line, idx) => `${startIdx + idx + 1} | ${line}`).join('\n');
    
    if (formatted.length > maxBytes) {
      formatted = formatted.slice(0, maxBytes) + '\n... (truncated due to maxBytes)';
    }

    logger.debug({ path: resolved, lines: slice.length }, 'read_file complete');
    return { toolCallId: '', content: formatted, isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── write_file ───────────────────────────────────────────────────────────────

const WriteFileSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

async function handleWriteFile(
  raw: Record<string, unknown>,
  logger: Logger,
  allowedDirs: string[],
): Promise<ToolResult> {
  const parsed = WriteFileSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { path: filePath, content } = parsed.data;
  const resolved = resolvePath(expandPath(filePath));

  if (allowedDirs.length > 0 && !isPathAllowed(resolved, allowedDirs)) {
    return { toolCallId: '', content: `Path not allowed: ${resolved}`, isError: true };
  }

  try {
    mkdirSync(dirname(resolved), { recursive: true });
    await writeFile(resolved, content, 'utf-8');
    logger.debug({ path: resolved }, 'write_file complete');
    return { toolCallId: '', content: `Written ${content.length} bytes to ${resolved}`, isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── glob ─────────────────────────────────────────────────────────────────────

const GlobSchema = z.object({
  pattern: z.string().min(1),
  path: z.string().optional(),
  limit: z.number().int().min(1).max(2000).default(200),
});



interface StatEntry {
  path: string;
  mtime: number;
}

async function walkDir(root: string, base: string, regex: RegExp, results: StatEntry[]): Promise<void> {
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(base, entry.name);
    const relPath = relative(root, fullPath);

    if (entry.isDirectory()) {
      await walkDir(root, fullPath, regex, results);
    } else if (entry.isFile()) {
      if (regex.test(relPath)) {
        try {
          const s = await stat(fullPath);
          results.push({ path: relPath, mtime: s.mtimeMs });
        } catch {
          results.push({ path: relPath, mtime: 0 });
        }
      }
    }
  }
}

async function handleGlob(
  raw: Record<string, unknown>,
  logger: Logger,
): Promise<ToolResult> {
  const parsed = GlobSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { pattern, limit } = parsed.data;
  const searchRoot = resolvePath(expandPath(parsed.data.path ?? process.cwd()));
  const regex = globPatternToRegex(pattern);
  const results: StatEntry[] = [];

  try {
    await walkDir(searchRoot, searchRoot, regex, results);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }

  results.sort((a, b) => b.mtime - a.mtime);
  const paths = results.slice(0, limit).map((r) => r.path);
  logger.debug({ pattern, count: paths.length }, 'glob complete');

  if (paths.length === 0) {
    return { toolCallId: '', content: '(no matches)', isError: false };
  }
  return { toolCallId: '', content: paths.join('\n'), isError: false };
}

// ─── grep ─────────────────────────────────────────────────────────────────────

const GrepSchema = z.object({
  pattern: z.string().min(1),
  path: z.string().optional(),
  glob: z.string().optional(),
  output_mode: z.enum(['content', 'files_with_matches', 'count']).default('files_with_matches'),
  context: z.number().int().min(0).max(10).default(0),
  case_insensitive: z.boolean().default(false),
  limit: z.number().int().min(1).max(5000).default(250),
});

async function collectFiles(base: string, globFilter?: string): Promise<string[]> {
  const globRegex = globFilter ? globPatternToRegex(globFilter) : null;
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        if (!globRegex || globRegex.test(entry.name)) {
          files.push(fullPath);
        }
      }
    }
  }

  await walk(base);
  return files;
}

async function handleGrep(
  raw: Record<string, unknown>,
  logger: Logger,
): Promise<ToolResult> {
  const parsed = GrepSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { pattern, output_mode, context: ctxLines, case_insensitive, limit } = parsed.data;
  const searchRoot = resolvePath(expandPath(parsed.data.path ?? process.cwd()));

  let regex: RegExp;
  try {
    regex = new RegExp(pattern, case_insensitive ? 'i' : '');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: `Invalid regex: ${msg}`, isError: true };
  }

  const files = await collectFiles(searchRoot, parsed.data.glob);
  const outputLines: string[] = [];
  let totalCount = 0;
  let resultCount = 0;

  for (const filePath of files) {
    if (resultCount >= limit) break;

    let content: string;
    try {
      content = await readFile(filePath, 'utf-8');
    } catch {
      continue;
    }

    const lines = content.split('\n');
    const matchingLineNums: number[] = [];

    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i] as string)) {
        matchingLineNums.push(i);
      }
    }

    if (matchingLineNums.length === 0) continue;

    const relPath = relative(searchRoot, filePath);
    totalCount += matchingLineNums.length;

    if (output_mode === 'files_with_matches') {
      outputLines.push(relPath);
      resultCount++;
    } else if (output_mode === 'count') {
      outputLines.push(`${relPath}: ${matchingLineNums.length}`);
      resultCount++;
    } else {
      // content mode
      const shown = new Set<number>();
      for (const lineNum of matchingLineNums) {
        const start = Math.max(0, lineNum - ctxLines);
        const end = Math.min(lines.length - 1, lineNum + ctxLines);
        for (let j = start; j <= end; j++) shown.add(j);
      }

      const sortedShown = Array.from(shown).sort((a, b) => a - b);
      let prevLine = -1;
      for (const lineIdx of sortedShown) {
        if (prevLine !== -1 && lineIdx > prevLine + 1) {
          outputLines.push('--');
        }
        const marker = matchingLineNums.includes(lineIdx) ? ':' : '-';
        outputLines.push(`${relPath}:${lineIdx + 1}${marker}${lines[lineIdx]}`);
        prevLine = lineIdx;
        resultCount++;
        if (resultCount >= limit) break;
      }
    }
  }

  logger.debug({ pattern, count: totalCount }, 'grep complete');

  if (outputLines.length === 0) {
    return { toolCallId: '', content: '(no matches)', isError: false };
  }
  return { toolCallId: '', content: outputLines.join('\n'), isError: false };
}

// ─── edit ─────────────────────────────────────────────────────────────────────

const EditSchema = z.object({
  file_path: z.string().min(1),
  old_string: z.string(),
  new_string: z.string(),
  replace_all: z.boolean().default(false),
});

async function handleEdit(
  raw: Record<string, unknown>,
  logger: Logger,
  allowedDirs: string[],
): Promise<ToolResult> {
  const parsed = EditSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  let { file_path, old_string, new_string, replace_all } = parsed.data;
  const resolved = resolvePath(expandPath(file_path));

  if (allowedDirs.length > 0 && !isPathAllowed(resolved, allowedDirs)) {
    return { toolCallId: '', content: `Path not allowed: ${resolved}`, isError: true };
  }

  let content: string;
  try {
    content = await readFile(resolved, 'utf-8');
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }

  // Pre-process old and new strings via Claude Code logic
  old_string = stripTrailingWhitespace(old_string);
  new_string = stripTrailingWhitespace(new_string);

  const actualOldString = findActualString(content, old_string);
  
  if (!actualOldString) {
    return { toolCallId: '', content: `old_string not found in ${resolved}. Ensure you are submitting the exact code block currently present in the file.`, isError: true };
  }

  // Normalize quotes just in case the LLM used straight quotes but the file has curly quotes
  new_string = preserveQuoteStyle(old_string, actualOldString, new_string);

  // Re-check count on the *actual* old string safely
  let count = 0;
  let idx = content.indexOf(actualOldString);
  while (idx !== -1) {
    count++;
    idx = content.indexOf(actualOldString, idx + 1);
  }

  if (count === 0) {
    return { toolCallId: '', content: `old_string not found in ${resolved} (after normalization)`, isError: true };
  }

  if (!replace_all && count > 1) {
    return {
      toolCallId: '',
      content: `old_string appears ${count} times in ${resolved} — use replace_all: true or provide more context lines to make it unique`,
      isError: true,
    };
  }

  // Apply edit using actual found string
  const updated = applyEditToFile(content, actualOldString, new_string, replace_all);

  if (content === updated) {
    return { toolCallId: '', content: `Edit applied but the file content did not change.`, isError: true };
  }

  try {
    await writeFile(resolved, updated, 'utf-8');
    logger.debug({ path: resolved, count }, 'edit complete');
    return { toolCallId: '', content: `Replaced ${count} occurrence${count === 1 ? '' : 's'} in ${resolved}`, isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── ls ───────────────────────────────────────────────────────────────────────

const LsSchema = z.object({
  path: z.string().optional(),
  show_hidden: z.boolean().default(false),
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

async function handleLs(
  raw: Record<string, unknown>,
  logger: Logger,
): Promise<ToolResult> {
  const parsed = LsSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { show_hidden } = parsed.data;
  const dirPath = resolvePath(expandPath(parsed.data.path ?? process.cwd()));

  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }

  const filtered = entries.filter((e) => show_hidden || !e.name.startsWith('.'));

  const dirs: string[] = [];
  const files: string[] = [];

  for (const entry of filtered) {
    const fullPath = join(dirPath, entry.name);
    let size = 0;
    let mtime = new Date(0);
    try {
      const s = await stat(fullPath);
      size = s.size;
      mtime = s.mtime;
    } catch {
      // ignore
    }

    const dateStr = formatDate(mtime);
    const sizeStr = formatBytes(size).padStart(8);

    if (entry.isDirectory()) {
      dirs.push(`d  ${sizeStr}  ${dateStr}  ${entry.name}/`);
    } else {
      files.push(`f  ${sizeStr}  ${dateStr}  ${entry.name}`);
    }
  }

  dirs.sort();
  files.sort();

  const lines = [...dirs, ...files];
  logger.debug({ path: dirPath, count: lines.length }, 'ls complete');

  if (lines.length === 0) {
    return { toolCallId: '', content: '(empty directory)', isError: false };
  }
  return { toolCallId: '', content: lines.join('\n'), isError: false };
}

// ─── web_search ───────────────────────────────────────────────────────────────

const WebSearchSchema = z.object({
  query: z.string().min(1).max(500),
  /** Number of results (max 10). */
  count: z.number().int().min(1).max(10).default(5),
  /** Optional Brave Search API key — falls back to DuckDuckGo HTML scrape. */
  braveApiKey: z.string().optional(),
});

async function handleWebSearch(
  raw: Record<string, unknown>,
  logger: Logger,
): Promise<ToolResult> {
  const parsed = WebSearchSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { query, count } = parsed.data;
  const braveKey = parsed.data.braveApiKey ?? process.env['BRAVE_SEARCH_API_KEY'];

  if (braveKey) {
    try {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
      const res = await fetch(url, {
        headers: { 'Accept': 'application/json', 'X-Subscription-Token': braveKey },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Brave API ${res.status}`);
      const json = await res.json() as { web?: { results?: Array<{ title: string; url: string; description: string }> } };
      const results = json.web?.results ?? [];
      if (results.length === 0) return { toolCallId: '', content: '(no results)', isError: false };
      const formatted = results
        .slice(0, count)
        .map((r, i) => `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.description}`)
        .join('\n\n');
      logger.debug({ query, count: results.length }, 'web_search (Brave) complete');
      return { toolCallId: '', content: formatted, isError: false };
    } catch (err: unknown) {
      logger.warn({ err }, 'Brave Search failed — falling back to DuckDuckGo');
    }
  }

  // DuckDuckGo HTML scrape (free, no API key)
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(ddgUrl, {
      headers: { 'User-Agent': 'agent-os/0.3.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`DuckDuckGo ${res.status}`);
    const html = await res.text();

    // Extract results from DuckDuckGo HTML
    const results: Array<{ title: string; url: string; snippet: string }> = [];
    const resultRegex = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>[\s\S]*?<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = resultRegex.exec(html)) !== null && results.length < count) {
      const url = match[1]?.replace(/\//g, '/') ?? '';
      const title = (match[2] ?? '').trim();
      const snippet = (match[3] ?? '').replace(/<[^>]+>/g, '').trim();
      if (title && url) results.push({ title, url, snippet });
    }

    if (results.length === 0) {
      // Simpler fallback extraction
      const titleMatches = [...html.matchAll(/class="result__a"[^>]*>([^<]+)<\/a>/gi)];
      const urlMatches = [...html.matchAll(/result__url[^>]*>([^<]+)<\/a>/gi)];
      for (let i = 0; i < Math.min(count, titleMatches.length); i++) {
        results.push({
          title: (titleMatches[i]?.[1] ?? '').trim(),
          url: (urlMatches[i]?.[1] ?? '').trim(),
          snippet: '',
        });
      }
    }

    if (results.length === 0) return { toolCallId: '', content: '(no results found)', isError: false };
    const formatted = results
      .map((r, i) => `${i + 1}. **${r.title}**\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ''}`)
      .join('\n\n');
    logger.debug({ query, count: results.length }, 'web_search (DuckDuckGo) complete');
    return { toolCallId: '', content: formatted, isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: `Search failed: ${msg}`, isError: true };
  }
}

// ─── remember ────────────────────────────────────────────────────────────────

const RememberSchema = z.object({
  topic: z.string().min(1),
  content: z.string().min(1),
});

async function handleRemember(
  raw: Record<string, unknown>,
  logger: Logger,
  hamStore?: TieredStore,
  hamCompressor?: HAMCompressor,
): Promise<ToolResult> {
  if (!hamStore || !hamCompressor) {
    return { toolCallId: '', content: 'HAM memory not configured', isError: true };
  }

  const parsed = RememberSchema.safeParse(raw);
  if (!parsed.success) {
    return { toolCallId: '', content: parsed.error.toString(), isError: true };
  }
  const { topic, content } = parsed.data;

  try {
    const compressed = await hamCompressor.compressChunk(content, topic);
    hamStore.addChunk({ ...compressed, lastAccessed: Date.now(), accessCount: 0 });
    logger.debug({ topic }, 'remember stored');
    return { toolCallId: '', content: `Stored: ${topic} — ${compressed.L0}`, isError: false };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { toolCallId: '', content: msg, isError: true };
  }
}

// ─── Diff preview helper ──────────────────────────────────────────────────────

function buildEditPreview(filePath: string, oldString: string, newString: string): string {
  try {
    const patch = diff.createTwoFilesPatch(
      filePath,
      filePath,
      oldString,
      newString,
      'Original',
      'Proposed',
      { context: 3 }
    );
    // Remove "No newline at end of file" warnings and redundant header boilerplate
    let lines = patch.split('\n').filter(l => !l.startsWith('\\ No newline'));
    // Optionally clean up the top two lines if they are just the file names we already know
    if (lines[0]?.startsWith('Index:') || lines[0]?.startsWith('===')) {
      lines = lines.slice(2);
    }
    return lines.join('\n');
  } catch (e) {
    // Fallback if diff fails
    const lines: string[] = [`Edit: ${filePath}`, ''];
    const removed = oldString.split('\n').slice(0, 6);
    const added = newString.split('\n').slice(0, 6);
    for (const line of removed) lines.push(`- ${line}`);
    for (const line of added) lines.push(`+ ${line}`);
    if (oldString.split('\n').length > 6 || newString.split('\n').length > 6) {
      lines.push('  … (truncated)');
    }
    return lines.join('\n');
  }
}

// ─── Session-level permission state ──────────────────────────────────────────

const SESSION_ALWAYS_ALLOW_TOOLS = new Set<string>();
const SESSION_ALWAYS_ALLOW_EXACT = new Set<string>();

function hashPermissionValue(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function stablePermissionStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stablePermissionStringify).join(',')}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== '_preview')
    .sort(([a], [b]) => a.localeCompare(b));

  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${stablePermissionStringify(entryValue)}`).join(',')}}`;
}

export function buildPermissionMemoryKey(
  toolName: string,
  input: Record<string, unknown>,
  preview: string,
): string {
  if (toolName === 'bash') {
    const command = typeof input['command'] === 'string' ? input['command'] : preview;
    return `bash:${hashPermissionValue(command)}`;
  }

  if (toolName === 'write_file') {
    const path = typeof input['path'] === 'string' ? input['path'] : '';
    const content = typeof input['content'] === 'string' ? input['content'] : '';
    return `write_file:${path}:${hashPermissionValue(content)}`;
  }

  if (toolName === 'edit') {
    const filePath = typeof input['file_path'] === 'string' ? input['file_path'] : '';
    const oldString = typeof input['old_string'] === 'string' ? input['old_string'] : '';
    const newString = typeof input['new_string'] === 'string' ? input['new_string'] : '';
    const replaceAll = input['replace_all'] === true ? 'all' : 'one';
    return `edit:${filePath}:${replaceAll}:${hashPermissionValue(oldString)}:${hashPermissionValue(newString)}`;
  }

  return `${toolName}:${hashPermissionValue(stablePermissionStringify(input) || preview)}`;
}

/**
 * Mutable permission callback — set at runtime by the CLI app after it has a
 * UI context. Defaults to undefined (auto-allow when no UI is attached).
 */
let _permissionCallback: PermissionCallback | undefined;

/** Set or clear the active permission callback (call from CLI App on mount). */
export function setPermissionCallback(cb: PermissionCallback | undefined): void {
  _permissionCallback = cb;
  SESSION_ALWAYS_ALLOW_TOOLS.clear();
  SESSION_ALWAYS_ALLOW_EXACT.clear();
}

async function checkPermission(
  toolName: string,
  input: Record<string, unknown>,
  preview: string,
): Promise<boolean> {
  if (!_permissionCallback) return true;
  if (SESSION_ALWAYS_ALLOW_TOOLS.has(toolName)) return true;

  const memoryKey = buildPermissionMemoryKey(toolName, input, preview);
  if (SESSION_ALWAYS_ALLOW_EXACT.has(memoryKey)) return true;

  const decision = await _permissionCallback(toolName, { ...input, _preview: preview });
  if (decision === 'remember') {
    SESSION_ALWAYS_ALLOW_EXACT.add(memoryKey);
    return true;
  }
  if (decision === 'always') {
    SESSION_ALWAYS_ALLOW_TOOLS.add(toolName);
    return true;
  }
  return decision === 'allow';
}

// ─── Registration ─────────────────────────────────────────────────────────────

export function registerBuiltinTools(
  registry: ToolRegistry,
  logger: Logger,
  allowedDirs: string[] = [],
  hamStore?: TieredStore,
  hamCompressor?: HAMCompressor,
): void {
  registry.register(
    {
      name: 'web_fetch',
      description:
        'Fetch the text content of a URL. Returns plain text with HTML stripped. Max 50KB.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The URL to fetch' },
          timeoutMs: { type: 'number', description: 'Request timeout in milliseconds', default: 10000 },
        },
        required: ['url'],
      },
    },
    (input) => handleWebFetch(input, logger),
  );

  registry.register(
    {
      name: 'bash',
      description:
        `Run a shell command. Returns stdout and stderr combined. The working directory is ${process.cwd()}.

Usage:
- Prefer dedicated tools (read_file, edit, glob, grep) over bash when they fit — bash is for shell-only operations like running builds, git commands, or installing packages.
- Do not run interactive commands (those that require user input).
- For file reading/editing always use read_file and edit instead of cat/sed/awk.`,
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          timeoutMs: { type: 'number', description: 'Execution timeout in milliseconds', default: 10000 },
        },
        required: ['command'],
      },
    },
    async (input) => {
      const command = typeof input['command'] === 'string' ? input['command'] : '';
      const allowed = await checkPermission('bash', input, `$ ${command}`);
      if (!allowed) return { toolCallId: '', content: 'Permission denied by user.', isError: true };
      return handleBash(input, logger, 'default');
    },
  );

  registry.register(
    {
      name: 'read_file',
      description: `Read a file from the local filesystem. You can access any file directly by using this tool. Assume this tool is able to read all files on the machine.

Usage:
- The path parameter must be an absolute path, not a relative path
- By default, it reads up to 2000 lines starting from the beginning of the file
- When you already know which part of the file you need, only read that part using offset and limit
- Results are returned using cat -n format, with line numbers starting at 1
- You MUST read a file with this tool before using the edit tool on it`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path to the file (must not be relative)' },
          offset: { type: 'number', description: 'Line number to start reading from (1-indexed)' },
          limit: { type: 'number', description: 'Maximum number of lines to read (up to 2000)' },
          maxBytes: { type: 'number', description: 'Max bytes to read (default 65536)', default: 65536 },
        },
        required: ['path'],
      },
    },
    (input) => handleReadFile(input, logger, allowedDirs),
  );

  registry.register(
    {
      name: 'write_file',
      description: `Write a file to the local filesystem.

Usage:
- This tool will overwrite the existing file if there is one at the provided path
- If this is an existing file, you MUST use the read_file tool first to read the file's contents. This tool will fail if you did not read the file first.
- Prefer the edit tool for modifying existing files — it only sends the diff. Only use this tool to create new files or for complete rewrites.
- NEVER create documentation files (*.md) or README files unless explicitly requested by the user.
- The path must be absolute.`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path to write to' },
          content: { type: 'string', description: 'Text content to write' },
        },
        required: ['path', 'content'],
      },
    },
    async (input) => {
      const path = typeof input['path'] === 'string' ? input['path'] : '';
      const content = typeof input['content'] === 'string' ? input['content'] : '';
      const preview = `Write ${content.split('\n').length} lines to ${path}`;
      const allowed = await checkPermission('write_file', input, preview);
      if (!allowed) return { toolCallId: '', content: 'Permission denied by user.', isError: true };
      return handleWriteFile(input, logger, allowedDirs);
    },
  );

  registry.register(
    {
      name: 'glob',
      description:
        'Find files matching a glob pattern. Skips node_modules, .git, dist, .next, build. Returns paths sorted by mtime.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Glob pattern like "**/*.ts" or "src/**/*.tsx"' },
          path: { type: 'string', description: 'Root directory to search (defaults to cwd)' },
          limit: { type: 'number', description: 'Max results (default 200)', default: 200 },
        },
        required: ['pattern'],
      },
    },
    (input) => handleGlob(input, logger),
  );

  registry.register(
    {
      name: 'grep',
      description:
        'Search file contents with a regex pattern. Skips node_modules, .git, dist, .next, build.',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Regex pattern to search for' },
          path: { type: 'string', description: 'Root directory to search (defaults to cwd)' },
          glob: { type: 'string', description: 'File glob filter e.g. "*.ts"' },
          output_mode: {
            type: 'string',
            enum: ['content', 'files_with_matches', 'count'],
            description: 'Output format (default: files_with_matches)',
            default: 'files_with_matches',
          },
          context: { type: 'number', description: 'Lines of context around matches', default: 0 },
          case_insensitive: { type: 'boolean', description: 'Case-insensitive search', default: false },
          limit: { type: 'number', description: 'Max results (default 250)', default: 250 },
        },
        required: ['pattern'],
      },
    },
    (input) => handleGrep(input, logger),
  );

  registry.register(
    {
      name: 'edit',
      description: `Performs exact string replacements in files.

Usage:
- You MUST use read_file at least once in the conversation before editing a file. This tool will error if you attempt an edit without reading the file.
- When editing text from read_file output, ensure you preserve the exact indentation (tabs/spaces) as it appears AFTER the line number prefix. The line number prefix format is: line number + tab. Everything after that is the actual file content to match. Never include any part of the line number prefix in the old_string or new_string.
- ALWAYS prefer editing existing files in the codebase. NEVER write new files unless explicitly required.
- The edit will FAIL if old_string is not unique in the file. Either provide a larger string with more surrounding context to make it unique or use replace_all to change every instance of old_string.
- Use replace_all for replacing and renaming strings across the file.
- file_path must be an absolute path.`,
      inputSchema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Absolute path to the file' },
          old_string: { type: 'string', description: 'Exact string to find and replace (must be unique in file unless replace_all is set)' },
          new_string: { type: 'string', description: 'Replacement string' },
          replace_all: { type: 'boolean', description: 'Replace all occurrences (default false)', default: false },
        },
        required: ['file_path', 'old_string', 'new_string'],
      },
    },
    async (input) => {
      const filePath = typeof input['file_path'] === 'string' ? input['file_path'] : '';
      const oldStr = typeof input['old_string'] === 'string' ? input['old_string'] : '';
      const newStr = typeof input['new_string'] === 'string' ? input['new_string'] : '';
      const preview = buildEditPreview(filePath, oldStr, newStr);
      const allowed = await checkPermission('edit', input, preview);
      if (!allowed) return { toolCallId: '', content: 'Permission denied by user.', isError: true };
      return handleEdit(input, logger, allowedDirs);
    },
  );

  registry.register(
    {
      name: 'ls',
      description: 'List directory contents with sizes and modification times. Dirs shown first.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory to list (defaults to cwd)' },
          show_hidden: { type: 'boolean', description: 'Include hidden files (default false)', default: false },
        },
        required: [],
      },
    },
    (input) => handleLs(input, logger),
  );

  registry.register(
    {
      name: 'web_search',
      description:
        `Search the web for current information. Returns titles, URLs and snippets.

Uses Brave Search API if BRAVE_SEARCH_API_KEY is set, otherwise falls back to DuckDuckGo (free, no key needed).
Use this when you need real-time information, recent events, or anything not in your training data.`,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' },
          count: { type: 'number', description: 'Number of results (1-10, default 5)', default: 5 },
        },
        required: ['query'],
      },
    },
    (input) => handleWebSearch(input, logger),
  );

  registry.register(
    {
      name: 'remember',
      description:
        'Store knowledge directly to HAM memory with hierarchical compression. Use for facts, decisions, or context worth remembering long-term.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic/key for this knowledge' },
          content: { type: 'string', description: 'The knowledge content to compress and store' },
        },
        required: ['topic', 'content'],
      },
    },
    (input) => handleRemember(input, logger, hamStore, hamCompressor),
  );
}
