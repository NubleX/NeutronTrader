// NeutronTrader engine - the durable trade ledger: one table, an insert, a most-recent read.
// Aggregates live in neutron/performance.ts.
//
// `PaperLedger.closed` (ledger.ts) is in-memory only and capped at 2000
// entries - this is the record that survives a restart.

import { Database } from 'bun:sqlite';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
// Per-trade randomized parameters a strategy plugin may record (stored as JSON).
export type TradeJitter = Readonly<Record<string, number>>;

export interface TradebookEntry {
  pool: string;
  symbol: string | null;
  dex: string | null;
  entryPrice: number;
  exitPrice: number;
  size: number;
  pnl: number;
  fees: number;
  reason: string;
  openedAt: string;
  closedAt: string;
  arm?: string | null; // label to group by (NeutronTrader: "<strategy>/<exit variant>")
  sellAttempts?: number | null; // sell attempts the close took under the paper failed-sell model (null: not modelled)
  jitter?: TradeJitter | null; // per-trade randomized parameters a plugin may record, stored as JSON
}

export interface DexTotals {
  trades: number;
  wins: number;
  pnl: number;
  fees: number;
}

export class Tradebook {
  private readonly db: Database;

  constructor(dbPath = 'data/tradebook.sqlite') {
    const dir = dirname(dbPath);
    if (dir && dir !== '.' && dir !== ':memory:' && !existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.db = new Database(dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS trades (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pool TEXT NOT NULL,
        symbol TEXT,
        dex TEXT,
        entryPrice REAL NOT NULL,
        exitPrice REAL NOT NULL,
        size REAL NOT NULL,
        pnl REAL NOT NULL,
        fees REAL NOT NULL,
        reason TEXT NOT NULL,
        openedAt TEXT NOT NULL,
        closedAt TEXT NOT NULL
      )
    `);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_trades_id ON trades(id)`);
    const cols = this.db.query(`PRAGMA table_info(trades)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'arm')) this.db.run(`ALTER TABLE trades ADD COLUMN arm TEXT`);
    if (!cols.some((c) => c.name === 'sellAttempts')) this.db.run(`ALTER TABLE trades ADD COLUMN sellAttempts INTEGER`);
    if (!cols.some((c) => c.name === 'jitter')) this.db.run(`ALTER TABLE trades ADD COLUMN jitter TEXT`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_trades_arm ON trades(arm, closedAt)`);
  }

  record(entry: TradebookEntry): void {
    this.db
      .query(
        `INSERT INTO trades (pool, symbol, dex, entryPrice, exitPrice, size, pnl, fees, reason, openedAt, closedAt, arm, sellAttempts, jitter)
         VALUES ($pool, $symbol, $dex, $entryPrice, $exitPrice, $size, $pnl, $fees, $reason, $openedAt, $closedAt, $arm, $sellAttempts, $jitter)`,
      )
      .run({
        $pool: entry.pool,
        $symbol: entry.symbol,
        $dex: entry.dex,
        $entryPrice: entry.entryPrice,
        $exitPrice: entry.exitPrice,
        $size: entry.size,
        $pnl: entry.pnl,
        $fees: entry.fees,
        $reason: entry.reason,
        $openedAt: entry.openedAt,
        $closedAt: entry.closedAt,
        $arm: entry.arm ?? null,
        $sellAttempts: entry.sellAttempts ?? null,
        $jitter: entry.jitter ? JSON.stringify(entry.jitter) : null,
      });
  }

  // Most-recently-closed first - the page you'd turn to first in a real
  // ledger book.
  recent(limit = 50): TradebookEntry[] {
    const rows = this.db
      .query(
        `SELECT pool, symbol, dex, entryPrice, exitPrice, size, pnl, fees, reason, openedAt, closedAt, sellAttempts, jitter
         FROM trades ORDER BY id DESC LIMIT $limit`,
      )
      .all({ $limit: limit }) as Array<Omit<TradebookEntry, 'jitter'> & { jitter: string | null }>;
    return rows.map((r) => ({ ...r, jitter: r.jitter ? (JSON.parse(r.jitter) as TradeJitter) : null }));
  }

  // NeutronTrader: every trade closed since `sinceIso` (arm included), oldest first, for the performance report.
  since(sinceIso: string, limit = 50_000): TradebookEntry[] {
    const rows = this.db
      .query(
        `SELECT pool, symbol, dex, entryPrice, exitPrice, size, pnl, fees, reason, openedAt, closedAt, arm, sellAttempts
         FROM trades WHERE closedAt >= $since ORDER BY closedAt, id LIMIT $limit`,
      )
      .all({ $since: sinceIso, $limit: limit }) as TradebookEntry[];
    return rows;
  }

  // Lifetime totals, optionally for one dex (venue) or a list of them.
  totals(dex?: string | readonly string[]): DexTotals {
    const list = dex === undefined ? [] : typeof dex === 'string' ? [dex] : [...dex];
    const where = dex === undefined ? '' : `WHERE dex IN (${list.map(() => '?').join(',') || 'NULL'})`;
    return this.db
      .query(
        `SELECT COUNT(*) AS trades, COALESCE(SUM(pnl > 0), 0) AS wins, COALESCE(SUM(pnl), 0) AS pnl, COALESCE(SUM(fees), 0) AS fees
         FROM trades ${where}`,
      )
      .get(...list) as DexTotals;
  }

  count(): number {
    const row = this.db.query(`SELECT COUNT(*) as n FROM trades`).get() as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}
