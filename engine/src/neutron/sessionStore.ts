// NeutronTrader engine - durable paper sessions. Each session's config and the full state of every exit
// variant (ledger with open positions, risk manager) is written after every change, so paper bots carry on
// with their open positions after an engine or app restart.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface StoredSession {
  id: string;
  config: unknown;
  state: unknown;
  startedAt: string;
  updatedAt: number;
}

export class SessionStore {
  private readonly db: Database;

  constructor(dbPath = 'data/paper.sqlite') {
    const dir = dirname(dbPath);
    if (dbPath !== ':memory:' && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.db = new Database(dbPath);
    this.db.run('PRAGMA journal_mode = WAL');
    this.db.run(`CREATE TABLE IF NOT EXISTS paper_sessions (
      id TEXT PRIMARY KEY,
      config TEXT NOT NULL,
      state TEXT NOT NULL,
      startedAt TEXT NOT NULL,
      updatedAt INTEGER NOT NULL
    )`);
  }

  save(id: string, config: unknown, state: unknown, startedAt: string, now = Date.now()): void {
    this.db
      .query(
        `INSERT INTO paper_sessions (id, config, state, startedAt, updatedAt) VALUES ($id, $config, $state, $startedAt, $now)
         ON CONFLICT(id) DO UPDATE SET config = excluded.config, state = excluded.state, updatedAt = excluded.updatedAt`,
      )
      .run({ $id: id, $config: JSON.stringify(config), $state: JSON.stringify(state), $startedAt: startedAt, $now: now });
  }

  remove(id: string): void {
    this.db.query('DELETE FROM paper_sessions WHERE id = ?').run(id);
  }

  all(): StoredSession[] {
    const rows = this.db.query('SELECT id, config, state, startedAt, updatedAt FROM paper_sessions ORDER BY startedAt').all() as Array<{
      id: string;
      config: string;
      state: string;
      startedAt: string;
      updatedAt: number;
    }>;
    const out: StoredSession[] = [];
    for (const r of rows) {
      try {
        out.push({ id: r.id, config: JSON.parse(r.config) as unknown, state: JSON.parse(r.state) as unknown, startedAt: r.startedAt, updatedAt: r.updatedAt });
      } catch {
        // a corrupt row is skipped, not fatal
      }
    }
    return out;
  }

  close(): void {
    this.db.close();
  }
}
