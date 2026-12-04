import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SQLiteMemoryStore } from '../memory/sqlite.js';

describe('SQLiteMemoryStore migrations', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds title column to existing conversation tables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-os-sqlite-'));
    dirs.push(dir);
    const dbPath = join(dir, 'memory.db');

    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE conversations (
        id         TEXT PRIMARY KEY,
        channel    TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE messages (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role            TEXT NOT NULL,
        content         TEXT NOT NULL,
        model           TEXT,
        tokens          INTEGER,
        created_at      TEXT NOT NULL
      );
    `);
    db.close();

    const store = new SQLiteMemoryStore(dbPath);
    const conv = store.getOrCreateConversation('cli', 'migration-test');
    expect(store.getTitle(conv.id)).toBeNull();

    store.setTitle(conv.id, 'Migrated Title');
    expect(store.getTitle(conv.id)).toBe('Migrated Title');
    store.close();
  });
});
