import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  hasClaudeAuthSync,
  isClaudeOAuthToken,
  resolveClaudeAuth,
} from '../llm/claude-code-auth.js';

describe('Claude Code auth resolver', () => {
  let dir: string;
  const oldEnv = { ...process.env };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agent-os-claude-auth-'));
    process.env = { ...oldEnv, CLAUDE_CONFIG_DIR: dir };
    delete process.env['ANTHROPIC_TOKEN'];
    delete process.env['ANTHROPIC_AUTH_TOKEN'];
    delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    delete process.env['ANTHROPIC_API_KEY'];
  });

  afterEach(() => {
    process.env = oldEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  it('identifies Claude OAuth/setup tokens without misclassifying API keys', () => {
    expect(isClaudeOAuthToken('sk-ant-oat01-example')).toBe(true);
    expect(isClaudeOAuthToken('cc-example')).toBe(true);
    expect(isClaudeOAuthToken('eyJhbGciOi')).toBe(true);
    expect(isClaudeOAuthToken('sk-ant-api03-example')).toBe(false);
  });

  it('prefers refreshable Claude Code credentials over an Anthropic API key', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({
      claudeAiOauth: {
        accessToken: 'cc-valid',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60 * 60 * 1000,
        scopes: ['user:inference'],
      },
    }), 'utf-8');

    expect(hasClaudeAuthSync('sk-ant-api03-low-credit')).toBe(true);
    await expect(resolveClaudeAuth('sk-ant-api03-low-credit')).resolves.toMatchObject({
      type: 'oauth',
      value: 'cc-valid',
      source: 'claude-code-credentials',
      refreshable: true,
    });
  });

  it('falls back to API key auth when no Claude Code credential exists', async () => {
    await expect(resolveClaudeAuth('sk-ant-api03-valid')).resolves.toEqual({
      type: 'apiKey',
      value: 'sk-ant-api03-valid',
      source: 'ANTHROPIC_API_KEY',
    });
  });
});
