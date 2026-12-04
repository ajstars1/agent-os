import pino from 'pino';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Logger = pino.Logger;

/**
 * Create a pino logger.
 *
 * Destination priority:
 *   1. LOG_FILE env var → write to that file (CLI mode — never pollute the terminal UI)
 *   2. process.stderr is a TTY → silent (Ink owns the terminal, no logs allowed to leak)
 *   3. NODE_ENV=production → stdout
 *   4. otherwise → stderr (fd 2)
 */
export function createLogger(name: string, level = 'info'): Logger {
  const logFile = process.env['LOG_FILE'];

  if (logFile) {
    try { mkdirSync(dirname(logFile), { recursive: true }); } catch { /* ignore */ }
    try {
      return pino({
        name,
        level,
        transport: {
          target: 'pino/file',
          options: { destination: logFile, mkdir: true, append: true },
        },
      });
    } catch { /* fall through */ }
  }

  // Stdin/Stderr are TTYs (interactive shell) → never write logs to them.
  // Ink uses stdout/stderr to render; pino lines would corrupt the UI.
  if (process.stderr.isTTY) {
    return pino({ name, level: 'silent' });
  }

  if (process.env['NODE_ENV'] === 'production') {
    return pino({ name, level });
  }

  return pino({
    name,
    level,
    transport: { target: 'pino/file', options: { destination: 2 } },
  });
}
