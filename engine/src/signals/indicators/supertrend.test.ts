import { describe, it, expect } from 'bun:test';
import { supertrend } from './supertrend.ts';
import type { OhlcvBar } from './types.ts';

describe('supertrend', () => {
  it('returns arrays same length', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 102 + i * 0.05, low: 98 - i * 0.05,
      close: 100 + i * 0.05, volume: 1000, trades: 10,
    }));
    const r = supertrend(bars, 10, 3);
    expect(r.line.length).toBe(30);
    expect(r.direction.length).toBe(30);
  });

  it('direction is 1, -1, or NaN', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 102 + Math.sin(i * 0.2) * 3,
      low: 98 - Math.sin(i * 0.2) * 3, close: 100 + Math.sin(i * 0.2) * 2,
      volume: 1000, trades: 10,
    }));
    const r = supertrend(bars, 5, 2);
    for (const d of r.direction) {
      expect(Number.isNaN(d) || d === 1 || d === -1).toBe(true);
    }
  });

  it('uptrend on rising', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      ts: i * 1000, open: 100 + i * 0.3, high: 102 + i * 0.3, low: 99 + i * 0.3,
      close: 101 + i * 0.3, volume: 1000, trades: 10,
    }));
    const r = supertrend(bars, 5, 2);
    const nn = r.direction.filter(d => !Number.isNaN(d));
    expect(nn[nn.length - 1]).toBe(1);
  });

  it('downtrend on falling', () => {
    const bars = Array.from({ length: 30 }, (_, i) => ({
      ts: i * 1000, open: 100 - i * 0.3, high: 101 - i * 0.3, low: 98 - i * 0.3,
      close: 99 - i * 0.3, volume: 1000, trades: 10,
    }));
    const r = supertrend(bars, 5, 2);
    const nn = r.direction.filter(d => !Number.isNaN(d));
    expect(nn[nn.length - 1]).toBe(-1);
  });

  it('handles insufficient data', () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({
      ts: i * 1000, open: 100, high: 101, low: 99,
      close: 100, volume: 1000, trades: 10,
    }));
    expect(supertrend(bars, 14, 3).direction.every(d => Number.isNaN(d))).toBe(true);
  });
});
