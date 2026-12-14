import { describe, expect, test } from 'bun:test';
import type { OhlcvBar } from '../signals/indicators/types.ts';
import { atrBreakout, emaCross, supertrendFlip, taSignal, toBars, vwapReversion } from './ta.ts';

const bar = (i: number, close: number, spread = 0.5, volume = 10): OhlcvBar => ({
  ts: Date.UTC(2026, 0, 1) + i * 60_000,
  open: close,
  high: close + spread,
  low: close - spread,
  close,
  volume,
  trades: 1,
});
const series = (closes: number[]): OhlcvBar[] => closes.map((c, i) => bar(i, c));

describe('toBars', () => {
  test('parses adapter candles with numeric strings and sorts by time', () => {
    const bars = toBars([
      { openTime: 2000, open: '2', high: '3', low: '1', close: '2.5', volume: '7' },
      { openTime: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 3 },
      { openTime: 3000, open: 'x', high: 1, low: 1, close: 1 },
      null,
    ]);
    expect(bars.map((b) => b.ts)).toEqual([1000, 2000]);
    expect(bars[1]!.close).toBe(2.5);
  });
});

describe('emaCross', () => {
  test('bullish cross on the last bar after a downtrend', () => {
    const closes = [...Array.from({ length: 40 }, (_, i) => 100 - i * 0.5), 140];
    expect(emaCross(series(closes), 3, 10).action).toBe('BUY');
  });
  test('bearish cross after an uptrend', () => {
    const closes = [...Array.from({ length: 40 }, (_, i) => 100 + i * 0.5), 60];
    expect(emaCross(series(closes), 3, 10).action).toBe('SELL');
  });
  test('holds without enough bars or with reversed periods', () => {
    expect(emaCross(series([1, 2, 3]), 3, 10).action).toBe('HOLD');
    expect(emaCross(series(Array(50).fill(1)), 10, 3).reason).toContain('fast period');
  });
});

describe('supertrendFlip', () => {
  test('flips up after a decline then a jump', () => {
    const closes = [...Array.from({ length: 30 }, (_, i) => 100 - i), 140];
    expect(supertrendFlip(series(closes), 5, 2).action).toBe('BUY');
  });
  test('flips down after a rise then a crash', () => {
    const closes = [...Array.from({ length: 30 }, (_, i) => 100 + i), 60];
    expect(supertrendFlip(series(closes), 5, 2).action).toBe('SELL');
  });
});

describe('vwapReversion', () => {
  test('buys a stretch below session VWAP and sells above', () => {
    expect(vwapReversion(series([100, 100, 100, 95]), 1).action).toBe('BUY');
    expect(vwapReversion(series([100, 100, 100, 105]), 1).action).toBe('SELL');
    expect(vwapReversion(series([100, 100, 100, 100.2]), 1).action).toBe('HOLD');
  });
});

describe('atrBreakout', () => {
  test('fires on a close far beyond the previous ATR', () => {
    const flat = Array.from({ length: 20 }, () => 100);
    expect(atrBreakout(series([...flat, 105]), 14, 1.5).action).toBe('BUY');
    expect(atrBreakout(series([...flat, 95]), 14, 1.5).action).toBe('SELL');
    expect(atrBreakout(series([...flat, 100.1]), 14, 1.5).action).toBe('HOLD');
  });
});

describe('taSignal', () => {
  test('rejects unknown rules and bad params', () => {
    expect(() => taSignal({ rule: 'magic', candles: [] })).toThrow();
    expect(() => taSignal({ rule: 'emaCross', candles: [], params: { fastPeriod: 1 } })).toThrow();
  });
  test('runs a rule on adapter candles', () => {
    const candles = series([...Array.from({ length: 40 }, (_, i) => 100 - i * 0.5), 140]).map((b) => ({ ...b, openTime: b.ts }));
    expect(taSignal({ rule: 'emaCross', params: { fastPeriod: 3, slowPeriod: 10 }, candles }).action).toBe('BUY');
  });
});
