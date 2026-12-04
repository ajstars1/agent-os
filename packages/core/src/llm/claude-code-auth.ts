import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const CLAUDE_CODE_BETAS = ['claude-code-20250219', 'oauth-2025-04-20'];
const CLAUDE_CODE_VERSION_FALLBACK = '2.1.74';
const CLAUDE_OAUTH_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const OAUTH_REFRESH_ENDPOINTS = [
  'https://platform.claude.com/v1/oauth/token',
  'https://console.anthropic.com/v1/oauth/token',
];

let claudeCodeVersionCache: string | null = null;

export type ClaudeAuth =
  | { type: 'apiKey'; value: string; source: 'ANTHROPIC_API_KEY' }
  | {
      type: 'oauth';
      value: string;
      source: 'ANTHROPIC_TOKEN' | 'ANTHROPIC_AUTH_TOKEN' | 'CLAUDE_CODE_OAUTH_TOKEN' | 'claude-code-credentials';
      expiresAt?: number;
      refreshable: boolean;
    };

type ClaudeOAuthSource = Extract<ClaudeAuth, { type: 'oauth' }>['source'];

interface ClaudeCodeCredentials {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes?: string[];
}

interface CredentialFile {
  claudeAiOauth?: {
    accessToken?: unknown;
    refreshToken?: unknown;
    expiresAt?: unknown;
    scopes?: unknown;
  };
}

function claudeConfigDir(): string {
  return process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude');
}

function credentialsPath(): string {
  return join(claudeConfigDir(), '.credentials.json');
}

export function isClaudeOAuthToken(token: string | undefined | null): boolean {
  if (!token) return false;
  if (token.startsWith('sk-ant-api')) return false;
  return token.startsWith('sk-ant-') || token.startsWith('eyJ') || token.startsWith('cc-');
}

export function getClaudeCodeVersion(): string {
  if (claudeCodeVersionCache) return claudeCodeVersionCache;

  for (const command of ['claude', 'claude-code']) {
    try {
      const output = execFileSync(command, ['--version'], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
      }).trim();
      const version = output.split(/\s+/)[0];
      if (version && /^\d/.test(version)) {
        claudeCodeVersionCache = version;
        return version;
      }
    } catch {
      // Claude Code is optional; fall back to a known compatible UA version.
    }
  }

  claudeCodeVersionCache = CLAUDE_CODE_VERSION_FALLBACK;
  return claudeCodeVersionCache;
}

export function claudeOAuthHeaders(): Record<string, string> {
  return {
    'anthropic-beta': CLAUDE_CODE_BETAS.join(','),
    'user-agent': `claude-cli/${getClaudeCodeVersion()} (external, cli)`,
    'x-app': 'cli',
  };
}

function readCredentialFile(): CredentialFile | null {
  const path = credentialsPath();
  if (!existsSync(path)) return null;

  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as CredentialFile;
  } catch {
    return null;
  }
}

export function readClaudeCodeCredentials(): ClaudeCodeCredentials | null {
  const oauth = readCredentialFile()?.claudeAiOauth;
  if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken.trim()) {
    return null;
  }

  return {
    accessToken: oauth.accessToken.trim(),
    ...(typeof oauth.refreshToken === 'string' && oauth.refreshToken.trim()
      ? { refreshToken: oauth.refreshToken.trim() }
      : {}),
    ...(typeof oauth.expiresAt === 'number' ? { expiresAt: oauth.expiresAt } : {}),
    ...(Array.isArray(oauth.scopes)
      ? { scopes: oauth.scopes.filter((scope): scope is string => typeof scope === 'string') }
      : {}),
  };
}

function isCredentialValid(credentials: ClaudeCodeCredentials): boolean {
  if (!credentials.expiresAt) return true;
  return Date.now() < credentials.expiresAt - 60_000;
}

function writeClaudeCodeCredentials(credentials: ClaudeCodeCredentials): void {
  const path = credentialsPath();
  const existing = readCredentialFile() ?? {};
  const existingScopes = Array.isArray(existing.claudeAiOauth?.scopes)
    ? existing.claudeAiOauth.scopes.filter((scope): scope is string => typeof scope === 'string')
    : undefined;

  existing.claudeAiOauth = {
    accessToken: credentials.accessToken,
    refreshToken: credentials.refreshToken,
    expiresAt: credentials.expiresAt,
    scopes: credentials.scopes ?? existingScopes,
  };

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(existing, null, 2), 'utf-8');
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best effort on filesystems that do not support POSIX permissions.
  }
}

async function refreshClaudeOAuthToken(refreshToken: string): Promise<ClaudeCodeCredentials | null> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: CLAUDE_OAUTH_CLIENT_ID,
  });

  for (const endpoint of OAUTH_REFRESH_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': `claude-cli/${getClaudeCodeVersion()} (external, cli)`,
        },
        body,
      });
      if (!response.ok) continue;

      const data = await response.json() as {
        access_token?: unknown;
        refresh_token?: unknown;
        expires_in?: unknown;
        scope?: unknown;
      };
      if (typeof data.access_token !== 'string' || !data.access_token.trim()) {
        continue;
      }

      const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
      const scopes = typeof data.scope === 'string'
        ? data.scope.split(/\s+/).filter(Boolean)
        : undefined;

      return {
        accessToken: data.access_token.trim(),
        refreshToken: typeof data.refresh_token === 'string' && data.refresh_token.trim()
          ? data.refresh_token.trim()
          : refreshToken,
        expiresAt: Date.now() + expiresIn * 1000,
        ...(scopes ? { scopes } : {}),
      };
    } catch {
      // Try the next endpoint. If all fail, caller falls back to API-key auth.
    }
  }

  return null;
}

async function resolveClaudeCodeCredentialToken(): Promise<ClaudeAuth | null> {
  const credentials = readClaudeCodeCredentials();
  if (!credentials) return null;

  if (isCredentialValid(credentials)) {
    return {
      type: 'oauth',
      value: credentials.accessToken,
      source: 'claude-code-credentials',
      ...(credentials.expiresAt ? { expiresAt: credentials.expiresAt } : {}),
      refreshable: Boolean(credentials.refreshToken),
    };
  }

  if (!credentials.refreshToken) return null;

  const refreshed = await refreshClaudeOAuthToken(credentials.refreshToken);
  if (!refreshed) return null;

  writeClaudeCodeCredentials({ ...refreshed, scopes: refreshed.scopes ?? credentials.scopes });
  return {
    type: 'oauth',
    value: refreshed.accessToken,
    source: 'claude-code-credentials',
    ...(refreshed.expiresAt ? { expiresAt: refreshed.expiresAt } : {}),
    refreshable: true,
  };
}

function oauthEnvAuth(name: ClaudeOAuthSource, token: string | undefined): ClaudeAuth | null {
  const trimmed = token?.trim();
  if (!trimmed) return null;
  return {
    type: 'oauth',
    value: trimmed,
    source: name,
    refreshable: false,
  };
}

export async function resolveClaudeAuth(apiKey?: string): Promise<ClaudeAuth | null> {
  const credentials = readClaudeCodeCredentials();

  const envOauth = oauthEnvAuth('ANTHROPIC_TOKEN', process.env['ANTHROPIC_TOKEN'])
    ?? oauthEnvAuth('CLAUDE_CODE_OAUTH_TOKEN', process.env['CLAUDE_CODE_OAUTH_TOKEN'])
    ?? oauthEnvAuth('ANTHROPIC_AUTH_TOKEN', process.env['ANTHROPIC_AUTH_TOKEN']);
  if (envOauth) {
    if (isClaudeOAuthToken(envOauth.value) && credentials?.refreshToken) {
      const refreshable = await resolveClaudeCodeCredentialToken();
      if (refreshable) return refreshable;
    }
    return envOauth;
  }

  const credentialAuth = await resolveClaudeCodeCredentialToken();
  if (credentialAuth) return credentialAuth;

  const key = apiKey?.trim() || process.env['ANTHROPIC_API_KEY']?.trim();
  if (!key) return null;
  if (isClaudeOAuthToken(key)) {
    return {
      type: 'oauth',
      value: key,
      source: 'ANTHROPIC_AUTH_TOKEN',
      refreshable: false,
    };
  }

  return {
    type: 'apiKey',
    value: key,
    source: 'ANTHROPIC_API_KEY',
  };
}

export function hasClaudeAuthSync(apiKey?: string): boolean {
  return Boolean(
    apiKey?.trim()
      || process.env['ANTHROPIC_API_KEY']?.trim()
      || process.env['ANTHROPIC_TOKEN']?.trim()
      || process.env['ANTHROPIC_AUTH_TOKEN']?.trim()
      || process.env['CLAUDE_CODE_OAUTH_TOKEN']?.trim()
      || readClaudeCodeCredentials(),
  );
}
