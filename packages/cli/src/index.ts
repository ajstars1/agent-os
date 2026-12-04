#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import * as rl from 'node:readline/promises';
import dotenv from 'dotenv';
import React from 'react';
import { render } from 'ink';

// ─── Env resolution ───────────────────────────────────────────────────────────
// Priority (non-overriding): ~/.agent-os/.env → walk up cwd for .env → script-adjacent .env
function resolveEnv(): void {
  const globalEnv = join(homedir(), '.agent-os', '.env');
  if (existsSync(globalEnv)) dotenv.config({ path: globalEnv, override: false });

  let dir = process.cwd();
  while (true) {
    const candidate = join(dir, '.env');
    if (existsSync(candidate)) { dotenv.config({ path: candidate, override: false }); break; }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const projectEnv = resolve(scriptDir, '../../../.env');
  if (existsSync(projectEnv)) dotenv.config({ path: projectEnv, override: false });
}

resolveEnv();

import { loadConfig } from '@agent-os-core/shared';
import { bootstrap, hasClaudeAuthSync } from '@agent-os-core/core';
import { App } from './ui/App.js';

// ─── Args ─────────────────────────────────────────────────────────────────────

function parseArgs(argv: string[]): { agent?: string; model?: string; update?: boolean; voice?: boolean; ui?: boolean } {
  const result: { agent?: string; model?: string; update?: boolean; voice?: boolean; ui?: boolean } = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === 'update' || argv[i] === '--update') {
      result.update = true;
    } else if (argv[i] === 'ui' || argv[i] === '--ui') {
      result.ui = true;
    } else if (argv[i] === '--voice' || argv[i] === '-v') {
      result.voice = true;
    } else if ((argv[i] === '--agent' || argv[i] === '-a') && argv[i + 1]) {
      result.agent = argv[i + 1]; i++;
    } else if ((argv[i] === '--model' || argv[i] === '-m') && argv[i + 1]) {
      result.model = argv[i + 1]; i++;
    }
  }
  return result;
}

// ─── UI launcher ──────────────────────────────────────────────────────────────

async function runUiMode(): Promise<void> {
  const { spawn } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');

  const E = '\x1b';
  const pink   = (s: string) => `${E}[38;2;255;107;157m${s}${E}[0m`;
  const lilac  = (s: string) => `${E}[38;2;167;139;250m${s}${E}[0m`;
  const dim    = (s: string) => `${E}[2m${s}${E}[0m`;
  const bold   = (s: string) => `${E}[1m${s}${E}[0m`;

  process.stdout.write('\n');
  process.stdout.write(`  ${bold(pink('agent') + lilac('os'))} ${dim('· playful glass UI')}\n\n`);

  // Find monorepo root by walking up from this file
  const here = fileURLToPath(import.meta.url);
  let root = here;
  for (let i = 0; i < 8; i++) {
    root = join(root, '..');
    if (existsSync(join(root, 'turbo.json'))) break;
  }

  const uiDir  = join(root, 'packages', 'ui');
  const webDir = join(root, 'packages', 'web');

  if (!existsSync(uiDir) || !existsSync(webDir)) {
    process.stderr.write(`  ${pink('✗')} could not find packages/ui or packages/web. Run from a monorepo checkout.\n\n`);
    process.exit(1);
  }

  const webPort = 3001;
  const uiPort  = 3002;

  process.stdout.write(`  ${dim('starting')} ${pink('api')}    ${dim('localhost:' + webPort)}\n`);

  const web = spawn('node', ['dist/index.js'], {
    cwd: webDir,
    env: { ...process.env, WEB_PORT: String(webPort), WEB_CORS_ORIGIN: `http://localhost:${uiPort}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  web.stderr.on('data', (b: Buffer) => process.stderr.write(dim(b.toString())));

  await new Promise((r) => setTimeout(r, 1500));

  process.stdout.write(`  ${dim('starting')} ${lilac('ui')}     ${dim('localhost:' + uiPort)}\n\n`);

  const next = spawn('npx', ['next', 'start', '-p', String(uiPort)], {
    cwd: uiDir,
    env: { ...process.env, NEXT_PUBLIC_API_URL: `http://localhost:${webPort}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  next.stderr.on('data', (b: Buffer) => process.stderr.write(dim(b.toString())));

  // Open browser
  await new Promise((r) => setTimeout(r, 2500));
  const url = `http://localhost:${uiPort}`;
  process.stdout.write(`  ${pink('✦')} ${bold('open')} ${url}\n\n`);
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  spawn(opener, [url], { stdio: 'ignore', detached: true }).unref();

  const shutdown = (): void => {
    web.kill();
    next.kill();
    process.exit(0);
  };
  process.on('SIGINT',  shutdown);
  process.on('SIGTERM', shutdown);

  // Wait forever
  await new Promise(() => {});
}

// ─── Update ───────────────────────────────────────────────────────────────────

async function runUpdate(): Promise<void> {
  const { execSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const E = '\x1b';
  const green  = (s: string) => `${E}[32m${s}${E}[0m`;
  const cyan   = (s: string) => `${E}[36m${s}${E}[0m`;
  const dim    = (s: string) => `${E}[2m${s}${E}[0m`;
  const yellow = (s: string) => `${E}[33m${s}${E}[0m`;
  const red    = (s: string) => `${E}[31m${s}${E}[0m`;

  process.stdout.write('\n');

  // Detect install location
  const srcDir = join(homedir(), '.agent-os-src');
  const isNpmGlobal = !existsSync(srcDir);

  const hasBun = (() => { try { execSync('bun --version', { stdio: 'pipe' }); return true; } catch { return false; } })();
  const pkgInstall = hasBun ? 'bun install --silent' : 'npm install --silent';
  const pkgBuild   = 'npm run build'; // always npm — turbo is invoked via npm scripts

  if (isNpmGlobal) {
    const upgradeCmd = hasBun ? 'bun update -g agent-os' : 'npm update -g agent-os';
    process.stdout.write(`  ${cyan(`Updating via ${hasBun ? 'bun' : 'npm'}…`)}\n\n`);
    try {
      execSync(upgradeCmd, { stdio: 'inherit' });
      process.stdout.write(`\n  ${green('✓')} agent-os updated.\n\n`);
    } catch {
      process.stdout.write(`\n  ${red('✗')} update failed. Try: ${cyan('npm install -g agent-os')}\n\n`);
      process.exit(1);
    }
    return;
  }

  process.stdout.write(`  ${dim('source')}  ${srcDir}\n\n`);

  // 1. git pull
  process.stdout.write(`  ${dim('→')} pulling latest…\n`);
  try {
    const out = execSync('git pull --ff-only', { cwd: srcDir, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    if (out.includes('Already up to date')) {
      process.stdout.write(`  ${dim('·')} already up to date\n`);
    } else {
      process.stdout.write(`  ${green('✓')} pulled\n`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stdout.write(`  ${yellow('⚠')} git pull failed — ${dim(msg.split('\n')[0] ?? '')}\n`);
    process.stdout.write(`  ${dim('continuing with existing source…')}\n`);
  }

  // 2. install deps (bun if available, else npm)
  process.stdout.write(`  ${dim('→')} installing dependencies…\n`);
  try {
    execSync(pkgInstall, { cwd: srcDir, stdio: ['pipe', 'pipe', 'pipe'] });
    process.stdout.write(`  ${green('✓')} dependencies up to date\n`);
  } catch {
    process.stdout.write(`  ${yellow('⚠')} install had warnings — proceeding\n`);
  }

  // 3. build
  process.stdout.write(`  ${dim('→')} building packages…\n`);
  try {
    execSync(pkgBuild, { cwd: srcDir, stdio: ['pipe', 'pipe', 'pipe'] });
    process.stdout.write(`  ${green('✓')} build complete\n`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stdout.write(`\n  ${red('✗')} build failed:\n${msg}\n\n`);
    process.exit(1);
  }

  process.stdout.write(`\n  ${green('Done.')} Restart ${cyan('aos')} to use the new version.\n\n`);
}

// ─── First-run setup ──────────────────────────────────────────────────────────

const ENV_PATH = join(homedir(), '.agent-os', '.env');

async function firstRunSetup(): Promise<void> {
  const iface = rl.createInterface({ input: process.stdin, output: process.stdout });
  const ESC = '\x1b';
  const cyan  = (s: string): string => `${ESC}[36m${s}${ESC}[0m`;
  const dim   = (s: string): string => `${ESC}[2m${s}${ESC}[0m`;
  const bold  = (s: string): string => `${ESC}[1m${s}${ESC}[0m`;
  const green = (s: string): string => `${ESC}[32m${s}${ESC}[0m`;

  process.stdout.write('\n');
  process.stdout.write(`  ${bold(cyan('AgentOS'))} — first run setup\n`);
  process.stdout.write(`  ${dim('─────────────────────────────────────')}\n\n`);
  process.stdout.write(`  ${dim('Config will be saved to:')} ${ENV_PATH}\n\n`);

  const apiKey = await iface.question(`  Anthropic API key ${dim('(sk-ant-...)')}  `);
  const trimmed = apiKey.trim();

  if (!trimmed || !trimmed.startsWith('sk-')) {
    process.stdout.write(`\n  ${dim('Skipped. Set ANTHROPIC_API_KEY in')} ${ENV_PATH}\n\n`);
    iface.close();
    process.exit(0);
  }

  mkdirSync(dirname(ENV_PATH), { recursive: true });

  // Update existing file or create new one
  let content = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf-8') : '';
  if (content.includes('ANTHROPIC_API_KEY=')) {
    content = content.replace(/ANTHROPIC_API_KEY=.*/, `ANTHROPIC_API_KEY=${trimmed}`);
  } else {
    content = `ANTHROPIC_API_KEY=${trimmed}\n` + content;
  }
  writeFileSync(ENV_PATH, content, 'utf-8');

  // Reload env
  dotenv.config({ path: ENV_PATH, override: true });

  process.stdout.write(`\n  ${green('✓')} saved. Starting agent-os…\n\n`);
  iface.close();
}

// ─── Bootstrap spinner ────────────────────────────────────────────────────────

const ESC = '\x1b';
const clearLine = `\r${ESC}[2K`;
const grayFn = (s: string): string => `${ESC}[90m${s}${ESC}[0m`;
const dimFn  = (s: string): string => `${ESC}[2m${s}${ESC}[0m`;
const SPIN_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
let spinFrame = 0;
let spinTimer: ReturnType<typeof setInterval> | null = null;

function startSpin(label: string): void {
  if (!process.stdout.isTTY) return;
  spinTimer = setInterval(() => {
    const f = SPIN_FRAMES[spinFrame % SPIN_FRAMES.length] ?? '⠋';
    process.stdout.write(`${clearLine}${grayFn(f)} ${dimFn(label)}`);
    spinFrame++;
  }, 80);
}

function stopSpin(): void {
  if (spinTimer) { clearInterval(spinTimer); spinTimer = null; }
  if (process.stdout.isTTY) process.stdout.write(clearLine);
}

// ─── Banner ───────────────────────────────────────────────────────────────────

const LOGO = `    ___   ____  _____   _   __ __
   / _ | / __ \\/ ___/  | | / // /
  / __ |/ /_/ (__  )   | |/ // /_
 /_/ |_|\\____/____/    |___//___/`;

function printBanner(opts: {
  projectName: string; model: string; skillCount: number; memoryCount: number; noKeys?: boolean;
}): void {
  if (!process.stdout.isTTY) return;
  const { projectName, model, skillCount, memoryCount, noKeys } = opts;
  const E = '\x1b';
  const reset   = `${E}[0m`;
  const dim     = (s: string) => `${E}[2m${s}${reset}`;
  const bold    = (s: string) => `${E}[1m${s}${reset}`;
  const cyan    = (s: string) => `${E}[36m${s}${reset}`;
  const magenta = (s: string) => `${E}[35m${s}${reset}`;
  const blue    = (s: string) => `${E}[34m${s}${reset}`;
  const white   = (s: string) => `${E}[97m${s}${reset}`;
  const green   = (s: string) => `${E}[32m${s}${reset}`;
  const yellow  = (s: string) => `${E}[33m${s}${reset}`;
  const cwdShort = process.cwd().replace(homedir(), '~');

  let gitLine = '';
  try {
    const branch = execSync('git branch --show-current 2>/dev/null', {
      encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
    if (branch) {
      const dirty = execSync('git status --porcelain 2>/dev/null', {
        encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
      }).trim().length > 0;
      gitLine = `    ${dim('git')}  ${dirty ? yellow(branch + '*') : green(branch)}`;
    }
  } catch { /* not a git repo */ }

  const setupLine = noKeys
    ? `  ${yellow('⚠  No API key set.')}  Run ${cyan('/config set ANTHROPIC_API_KEY <key>')}  or  ${cyan('/config web')}`
    : `  ${dim('type a message, or ')}${cyan('/help')}${dim(' · ')}${cyan('/skillname')}${dim(' to invoke a skill')}`;

  const out = [
    '',
    ...LOGO.split('\n').map((l) => `  ${magenta(l)}`),
    `  ${bold(white('AgentOS'))} ${cyan('v4')}  ${dim('straw-hat terminal')}`,
    `  ${dim('captain')}  ${blue('luffy')}    ${dim('crew')}  ${cyan('zoro nami usopp sanji')}`,
    '',
    `  ${dim('project')}  ${bold(white(projectName))}    ${dim('cwd')}  ${dim(cwdShort)}`,
    `  ${dim('model')}    ${cyan(model)}${gitLine}    ${dim('skills')}  ${dim(String(skillCount))}    ${dim('memory')}  ${dim(memoryCount + ' topics')}`,
    `  ${dim('─'.repeat(52))}`,
    setupLine,
    '',
  ].join('\n');

  process.stdout.write(out + '\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

// Prevent unhandled promise rejections from crashing the process
process.on('unhandledRejection', (reason: unknown) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  process.stderr.write(`\n[agent-os] Unhandled rejection: ${msg}\n`);
});

async function main(): Promise<void> {
  const args = parseArgs(process.argv);

  if (args.update) {
    await runUpdate();
    process.exit(0);
  }

  if (args.ui) {
    await runUiMode();
    return;
  }

  process.env['LOG_LEVEL'] = 'warn';

  // Route all agent/worker logs to a file so they never leak into the Ink UI.
  // This must be set BEFORE bootstrap() since the logger is created there.
  if (!process.env['LOG_FILE']) {
    const { join } = await import('node:path');
    const { homedir } = await import('node:os');
    process.env['LOG_FILE'] = join(homedir(), '.agent-os', 'logs', 'aos.log');
  }

  let config;
  try {
    config = loadConfig(process.env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`\nConfiguration error: ${msg}\n\n`);
    process.exit(1);
  }

  const noKeys = !hasClaudeAuthSync(config.ANTHROPIC_API_KEY) && !config.GOOGLE_API_KEY;

  if (args.model && ['claude', 'gemini', 'auto'].includes(args.model)) {
    config = { ...config, DEFAULT_MODEL: args.model as typeof config.DEFAULT_MODEL };
  }

  startSpin('loading agent-os…');

  let bootstrapped;
  try {
    bootstrapped = await bootstrap(config);
  } catch (err: unknown) {
    stopSpin();
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`\nBootstrap error: ${msg}\n\n`);
    process.exit(1);
  }

  stopSpin();

  const { engine, skills, memory, tools, hamStore, hamCompressor, agents, feedbackStore } = bootstrapped;
  const channelId = process.pid.toString();

  const skillCount  = skills.getSkillNames().length;
  const memoryCount = hamStore.getAllL0().length;
  const projectName = process.cwd().split('/').pop() ?? '';
  const model       = args.model ?? config.DEFAULT_MODEL;

  // Print banner to stdout BEFORE Ink takes over — this way it stays at the
  // top of the scrollback and is never overwritten by Ink's dynamic content.
  printBanner({ projectName, model, skillCount, memoryCount, noKeys });

  const shutdown = (): void => {
    memory.close();
    hamStore.close();
    tools.disconnectAll();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);

  // Voice mode — bypasses Ink, runs a terminal voice loop
  if (args.voice) {
    try {
      const { runVoiceLoop } = await import('@agent-os-core/voice');
      await runVoiceLoop({
        engine,
        conversationId: channelId,
        ttsBackend: process.env['ELEVENLABS_API_KEY'] ? 'elevenlabs'
          : process.env['OPENAI_API_KEY'] ? 'openai'
          : 'system',
        openaiKey: process.env['OPENAI_API_KEY'],
        elevenLabsKey: process.env['ELEVENLABS_API_KEY'],
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Voice mode unavailable: ${msg}\nInstall @agent-os-core/voice and its dependencies.\n\n`);
    }
    shutdown();
    return;
  }

  const { waitUntilExit } = render(
    React.createElement(App, {
      engine,
      skills,
      channelId,
      hamStore,
      hamCompressor,
      agents,
      model,
      feedbackStore,
    }),
    { exitOnCtrlC: false },
  );

  await waitUntilExit();
  shutdown();
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Fatal error: ${msg}\n`);
  process.exit(1);
});
