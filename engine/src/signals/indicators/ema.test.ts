import { describe, it, expect } from 'bun:test';
import { ema, emaFromBars } from './ema.ts';
import type { OhlcvBar } from './types.ts';

describe('ema', () => {
  it('returns array same length as input', () => {
    const values = Array.from({ length: 20 }, (_, i) => 100 + i);
    const result = ema(values, 5);
    expect(result.length).toBe(20);
  });

  it('returns NaN for first period-1 values', () => {
    const values = Array.from({ length: 20 }, (_, i) => 100 + i);
    const result = ema(values, 5);
    for (let i = 0; i < 4; i++) {
      expect(Number.isNaN(result[i])).toBe(true);
    }
    expect(!Number.isNaN(result[4])).toBe(true);
  });

  it('uses SMA seed at period-1', () => {
    const values = [100, 102, 104, 106, 108];
    const result = ema(values, 5);
    const expected = (100 + 102 + 104 + 106 + 108) / 5;
    expect(result[4]).toBe(expected);
  });

  it('lags uptrending values', () => {
    const values = Array.from({ length: 20 }, (_, i) => 100 + i);
    const result = ema(values, 5);
    for (let i = 5; i < result.length; i++) {
      expect(result[i]! <= values[i]!).toBe(true);
    }
  });

  it('handles insufficient data', () => {
    const values = [100, 101, 102];
    const result = ema(values, 5);
    expect(result.every(v => Number.isNaN(v))).toBe(true);
  });

  it('emaFromBars extracts closes and computes EMA', () => {
    const bars: OhlcvBar[] = Array.from({ length: 10 }, (_, i) => ({
      ts: i * 1000,
      open: 100,
      high: 101,
      low: 99,
      close: 100 + i,
      volume: 1000,
      trades: 10,
    }));
    const result = emaFromBars(bars, 5);
    expect(result.length).toBe(10);
    expect(!Number.isNaN(result[4])).toBe(true);
  });
});
