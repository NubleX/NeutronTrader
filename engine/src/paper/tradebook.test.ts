import { describe, expect, test, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import { Tradebook, type TradebookEntry } from './tradebook.ts';

let book: Tradebook | null = null;

afterEach(() => {
  book?.close();
  book = null;
});

function entry(overrides: Partial<TradebookEntry> = {}): TradebookEntry {
  return {
    pool: 'pool1',
    symbol: 'SYM',
    dex: 'raydium',
    entryPrice: 1,
    exitPrice: 1.08,
    size: 0.1,
    pnl: 0.0074,
    fees: 0.0006,
    reason: 'take-profit',
    openedAt: '2026-01-01T00:00:00.000Z',
    closedAt: '2026-01-01T01:00:00.000Z',
    ...overrides,
  };
}

describe('Tradebook', () => {
  test('starts empty', () => {
    book = new Tradebook(':memory:');
    expect(book.count()).toBe(0);
    expect(book.recent()).toEqual([]);
  });

  test('record then recent round-trips the full entry', () => {
    book = new Tradebook(':memory:');
    book.record(entry());
    expect(book.count()).toBe(1);
    expect(book.recent()[0]).toMatchObject(entry());
  });

  test('recent returns most-recently-recorded first', () => {
    book = new Tradebook(':memory:');
    book.record(entry({ pool: 'older' }));
    book.record(entry({ pool: 'newer' }));
    expect(book.recent().map((t) => t.pool)).toEqual(['newer', 'older']);
  });

  test('recent respects the limit', () => {
    book = new Tradebook(':memory:');
    for (let i = 0; i < 10; i++) book.record(entry({ pool: `p${i}` }));
    expect(book.recent(3)).toHaveLength(3);
  });
});

describe('Tradebook.totals', () => {
  test('sums all trades or one venue', () => {
    book = new Tradebook(':memory:');
    book.record(entry({ dex: 'pump-fun', pnl: 0.01, fees: 0.002 }));
    book.record(entry({ dex: 'pump-fun', pnl: -0.004, fees: 0.002 }));
    book.record(entry({ dex: 'raydium', pnl: 0.5 }));
    expect(book.totals('pump-fun')).toEqual({ trades: 2, wins: 1, pnl: 0.006, fees: 0.004 });
    expect(book.totals().trades).toBe(3);
    expect(book.totals('none')).toEqual({ trades: 0, wins: 0, pnl: 0, fees: 0 });
  });
});

describe('Tradebook sell attempts', () => {
  test('keeps how many sell attempts a close took', () => {
    const tb = new Tradebook(':memory:');
    tb.record({ pool: 'p', symbol: null, dex: 'grad-pump', entryPrice: 1, exitPrice: 0.5, size: 0.05, pnl: -0.025, fees: 0.001, reason: 'hazard', openedAt: 'a', closedAt: 'b', sellAttempts: 3 });
    tb.record({ pool: 'q', symbol: null, dex: 'pump-fun', entryPrice: 1, exitPrice: 1, size: 0.05, pnl: 0, fees: 0.001, reason: 'time-stop', openedAt: 'a', closedAt: 'c' });
    expect(tb.recent().map((r) => r.sellAttempts ?? null)).toEqual([null, 3]);
  });
});

describe('Tradebook jitter', () => {
  test('stores and reads the jitter column', () => {
    const tb = new Tradebook(':memory:');
    const jitter = { holdMs: 61_000, progressMark: 0.88, splitHold: 0.5, splitTrail: 0.25, liveSize: 0.02 };
    tb.record({ pool: 'p', symbol: null, dex: 'meteora-dbc', entryPrice: 1, exitPrice: 1.2, size: 0.05, pnl: 0.01, fees: 0.001, reason: 'time-stop', openedAt: 'a', closedAt: 'b', jitter });
    tb.record({ pool: 'q', symbol: null, dex: 'meteora-dbc', entryPrice: 1, exitPrice: 1, size: 0.05, pnl: 0, fees: 0.001, reason: 'time-stop', openedAt: 'a', closedAt: 'c' });
    expect(tb.recent().map((r) => r.jitter ?? null)).toEqual([null, jitter]);
    tb.close();
  });

  test('opens an old database without the column', () => {
    const path = `/tmp/claude-1000/tradebook-old-${process.pid}.sqlite`;
    rmSync(path, { force: true });
    const old = new Database(path);
    old.run(`CREATE TABLE trades (id INTEGER PRIMARY KEY AUTOINCREMENT, pool TEXT NOT NULL, symbol TEXT, dex TEXT NOT NULL, entryPrice REAL NOT NULL, exitPrice REAL NOT NULL, size REAL NOT NULL, pnl REAL NOT NULL, fees REAL NOT NULL, reason TEXT NOT NULL, openedAt TEXT NOT NULL, closedAt TEXT NOT NULL)`);
    old.run(`INSERT INTO trades (pool, symbol, dex, entryPrice, exitPrice, size, pnl, fees, reason, openedAt, closedAt) VALUES ('p', NULL, 'meteora-dbc', 1, 1, 0.05, 0, 0, 'time-stop', 'a', 'b')`);
    old.close();
    const tb = new Tradebook(path);
    expect(tb.recent()[0]?.jitter ?? null).toBeNull();
    tb.close();
    rmSync(path, { force: true });
  });
});
