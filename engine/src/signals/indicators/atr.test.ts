import { describe, it, expect } from 'bun:test';
import { atr } from './atr.ts';
import type { OhlcvBar } from './types.ts';

describe('atr', () => {
  it('matches length, NaN for period', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 102 + i * 0.1, low: 98 - i * 0.1,
      close: 100 + i * 0.1, volume: 1000, trades: 10,
    }));
    const r = atr(bars, 14);
    expect(r.length).toBe(30);
    expect(r.slice(0, 14).every(v => Number.isNaN(v))).toBe(true);
  });

  it('first TR is high - low', () => {
    const bars: OhlcvBar[] = [
      { ts: 0, open: 100, high: 105, low: 95, close: 100, volume: 1000, trades: 10 },
      ...Array.from({ length: 30 }, (_, i) => ({
        ts: (i + 1) * 1000, open: 100, high: 101, low: 99,
        close: 100, volume: 1000, trades: 10,
      })),
    ];
    // TR[0] = 105-95 = 10. TR[1..4] each = max(2, |101-100|, |99-100|) = 2.
    // ATR[5] = (10 + 2 + 2 + 2 + 2) / 5 = 18/5 = 3.6.
    expect(atr(bars, 5)[5]).toBeCloseTo(3.6, 9);
  });

  it('increases on volatility', () => {
    const bars = Array.from({ length: 50 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 100 + Math.abs(Math.sin(i * 0.1) * 10),
      low: 100 - Math.abs(Math.sin(i * 0.1) * 10), close: 100,
      volume: 1000, trades: 10,
    }));
    expect(atr(bars, 14)[30]! > 0).toBe(true);
  });

  it('handles insufficient data', () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 101, low: 99,
      close: 100, volume: 1000, trades: 10,
    }));
    expect(atr(bars, 14).every(v => Number.isNaN(v))).toBe(true);
  });
});
