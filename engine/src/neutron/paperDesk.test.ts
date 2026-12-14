import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Tradebook } from '../paper/tradebook.ts';
import { PaperDesk } from './paperDesk.ts';

const dirs: string[] = [];
const desk = (): { desk: PaperDesk; book: Tradebook; events: Array<[string, unknown]> } => {
  const dir = mkdtempSync(join(tmpdir(), 'nt-desk-'));
  dirs.push(dir);
  const book = new Tradebook(join(dir, 'tradebook.sqlite'));
  const events: Array<[string, unknown]> = [];
  return { desk: new PaperDesk(book, (e, d) => events.push([e, d])), book, events };
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 0, 1);

describe('PaperDesk', () => {
  test('validates the session config', () => {
    const { desk: d } = desk();
    expect(() => d.start({ exchange: 'binance', symbol: 'BTCUSDT', strategy: 's', sizeQuote: 0 })).toThrow();
    expect(() => d.start({ exchange: 'binance', symbol: 'BTC USDT;', strategy: 's', sizeQuote: 100 })).toThrow();
    expect(() => d.start({ exchange: 'binance', symbol: 'BTCUSDT', strategy: 's', sizeQuote: 100, variants: ['nope'] })).toThrow();
  });

  test('a buy then a signal sell books one trade per variant, net of fees', () => {
    const { desk: d, book, events } = desk();
    const s = d.start({ exchange: 'binance', symbol: 'BTCUSDT', strategy: 'composer', sizeQuote: 100, variants: ['signal'], feePct: 0.001, slippageBps: 0 });
    const buy = d.step({ id: s.id, price: 100, signal: 'BUY', reason: 'test buy', nowMs: T0 });
    expect(buy.events.map((e) => e.type)).toEqual(['open']);
    d.step({ id: s.id, price: 102, signal: 'HOLD', nowMs: T0 + 60_000 });
    const sell = d.step({ id: s.id, price: 103, signal: 'SELL', nowMs: T0 + 120_000 });
    expect(sell.events[0]).toMatchObject({ type: 'close', reason: 'signal-sell', variant: 'signal' });
    const rows = book.since('2000-01-01');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.arm).toBe('composer/signal');
    expect(rows[0]!.dex).toBe('binance');
    expect(rows[0]!.pnl).toBeGreaterThan(2.5);
    expect(rows[0]!.pnl).toBeLessThan(3);
    expect(events.some(([e]) => e === 'paper:events')).toBe(true);
  });

  test('the stop closes a loser and variants book the same entry differently', () => {
    const { desk: d, book } = desk();
    const s = d.start({ exchange: 'okx', symbol: 'ETH-USDT', strategy: 'x', sizeQuote: 50, variants: ['signal', 'trail'], slippageBps: 0 });
    d.step({ id: s.id, price: 100, signal: 'BUY', nowMs: T0 });
    d.step({ id: s.id, price: 103.5, signal: 'HOLD', nowMs: T0 + 60_000 });
    d.step({ id: s.id, price: 94, signal: 'HOLD', nowMs: T0 + 120_000 });
    const rows = book.since('2000-01-01');
    const arms = rows.map((r) => `${r.arm}:${r.reason}`).sort();
    expect(arms).toContain('x/signal:stop-loss');
    expect(arms).toContain('x/trail:take-profit');
    const view = d.list()[0]!;
    expect(view.variants.map((v) => v.variant)).toEqual(['signal', 'trail']);
    expect(view.lastPrice).toBe(94);
  });

  test('unknown session and stop', () => {
    const { desk: d } = desk();
    expect(() => d.step({ id: 'nope', price: 1, signal: 'BUY' })).toThrow();
    const s = d.start({ exchange: 'kraken', symbol: 'XBTUSD', strategy: 'y', sizeQuote: 10 });
    expect(d.stop({ id: s.id }).stopped).toBe(true);
    expect(d.list()).toHaveLength(0);
  });

  test('replay books per-bar signals through each variant without touching the tradebook', () => {
    const { desk: d, book, events } = desk();
    const steps = [
      { ts: T0, price: 100, signal: 'BUY' },
      { ts: T0 + 3_600_000, price: 104, signal: 'HOLD' },
      { ts: T0 + 7_200_000, price: 106, signal: 'SELL' },
    ];
    const r = d.replay({ steps, initialCapital: 1000, variants: ['signal', 'time'] });
    const sig = r.variants.find((v) => v.variant === 'signal')!;
    const time = r.variants.find((v) => v.variant === 'time')!;
    expect(sig.trades.map((t) => t.reason)).toEqual(['signal-sell']);
    expect(time.trades.map((t) => t.reason)).toEqual(['take-profit']);
    expect(sig.equity).toHaveLength(3);
    expect(sig.stats.realized).toBeGreaterThan(50);
    expect(book.since('2000-01-01')).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(() => d.replay({ steps: [{ ts: 1, price: 1, signal: 'MOON' }], initialCapital: 1 })).toThrow();
  });

  test('replay keeps trading after a loss (entries size from the cash left)', () => {
    const { desk: d } = desk();
    const steps = [
      { ts: T0, price: 100, signal: 'BUY' },
      { ts: T0 + 60_000, price: 90, signal: 'SELL' },
      { ts: T0 + 120_000, price: 90, signal: 'BUY' },
      { ts: T0 + 180_000, price: 95, signal: 'SELL' },
    ];
    const r = d.replay({ steps, initialCapital: 1000, variants: ['signal'] });
    const trades = r.variants[0]!.trades;
    expect(trades).toHaveLength(2);
    expect(trades[1]!.size).toBeLessThan(trades[0]!.size);
    expect(trades[1]!.pnl).toBeGreaterThan(0);
  });
});
