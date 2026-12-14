import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { Tradebook } from '../paper/tradebook.ts';
import { PaperLedger } from '../paper/ledger.ts';
import { PaperDesk } from './paperDesk.ts';
import { SessionStore } from './sessionStore.ts';

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'nt-sessions-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 0, 1);
const noop = (): void => {};

describe('PaperLedger snapshot', () => {
  test('restores cash, open positions and closes', () => {
    const a = new PaperLedger({ size: 100, startingBalance: 1000, swapFeePct: 0.001 }, 0);
    a.openPosition('x', null, 'X', 10, [{ pct: 5, frac: 0.5 }], 't0');
    a.openPosition('y', null, 'Y', 20, [], 't0');
    a.closeAll('y', 22, 'manual', 't1');
    const b = new PaperLedger({ size: 100, startingBalance: 1000, swapFeePct: 0.001 }, 0);
    b.restore(JSON.parse(JSON.stringify(a.snapshot())));
    expect(b.balance).toBeCloseTo(a.balance, 10);
    expect([...b.open.keys()]).toEqual(['x']);
    expect(b.open.get('x')!.tiers).toEqual([{ pct: 5, frac: 0.5 }]);
    expect(b.closed).toHaveLength(1);
  });
});

describe('durable paper sessions', () => {
  test('a session and its open position survive a new desk on the same store', () => {
    const dir = tmp();
    const book = new Tradebook(join(dir, 'tradebook.sqlite'));
    const store = new SessionStore(join(dir, 'paper.sqlite'));
    const desk = new PaperDesk(book, noop, store);
    const s = desk.start({ exchange: 'binance', symbol: 'BTCUSDT', strategy: 'composer', sizeQuote: 100, variants: ['signal'], slippageBps: 0 });
    desk.step({ id: s.id, price: 100, signal: 'BUY', nowMs: T0 });
    store.close();

    const store2 = new SessionStore(join(dir, 'paper.sqlite'));
    const desk2 = new PaperDesk(book, noop, store2);
    const restored = desk2.list();
    expect(restored.map((x) => x.id)).toEqual([s.id]);
    expect(restored[0]!.steps).toBe(1);
    expect(restored[0]!.lastSignal).toBe('BUY');
    expect(restored[0]!.variants[0]!.open).toHaveLength(1);

    // The restored position closes normally and books to the tradebook.
    const sell = desk2.step({ id: s.id, price: 103, signal: 'SELL', nowMs: T0 + 60_000 });
    expect(sell.events[0]).toMatchObject({ type: 'close', reason: 'signal-sell' });
    expect(book.since('2000-01-01')).toHaveLength(1);
    store2.close();
  });

  test('the risk state carries over: a full book stays full', () => {
    const dir = tmp();
    const book = new Tradebook(join(dir, 'tradebook.sqlite'));
    const store = new SessionStore(join(dir, 'paper.sqlite'));
    const desk = new PaperDesk(book, noop, store);
    const s = desk.start({ exchange: 'okx', symbol: 'ETH-USDT', strategy: 'x', sizeQuote: 50, variants: ['signal'], slippageBps: 0 });
    desk.step({ id: s.id, price: 100, signal: 'BUY', nowMs: T0 });
    const desk2 = new PaperDesk(book, noop, store);
    // maxOpen is 1 per session: a second BUY while the restored position is open opens nothing.
    expect(desk2.step({ id: s.id, price: 101, signal: 'BUY', nowMs: T0 + 60_000 }).events).toEqual([]);
    expect(desk2.list()[0]!.variants[0]!.open).toHaveLength(1);
    store.close();
  });

  test('stop removes the stored session; corrupt rows are skipped', () => {
    const dir = tmp();
    const book = new Tradebook(join(dir, 'tradebook.sqlite'));
    const path = join(dir, 'paper.sqlite');
    const store = new SessionStore(path);
    const desk = new PaperDesk(book, noop, store);
    const s = desk.start({ exchange: 'kraken', symbol: 'XBTUSD', strategy: 'y', sizeQuote: 10 });
    desk.stop({ id: s.id });
    expect(store.all()).toHaveLength(0);
    const raw = new Database(path);
    raw.run(`INSERT INTO paper_sessions VALUES ('bad', '{oops', '{}', 't', 0)`);
    raw.close();
    expect(new PaperDesk(book, noop, store).list()).toHaveLength(0);
    store.close();
  });
});
