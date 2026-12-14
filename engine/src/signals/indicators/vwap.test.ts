import { describe, it, expect } from 'bun:test';
import { vwap } from './vwap.ts';
import type { OhlcvBar } from './types.ts';

describe('vwap', () => {
  it('returns array same length', () => {
    const bars = Array.from({ length: 20 }, (_, i) => ({
      ts: Date.UTC(2025, 0, 1) + i * 1000, open: 100, high: 101, low: 99,
      close: 100, volume: 1000, trades: 10,
    }));
    expect(vwap(bars).length).toBe(20);
  });

  it('first value is typical price', () => {
    const bars: any[] = [{
      ts: Date.UTC(2025, 0, 1), open: 100, high: 102, low: 98,
      close: 101, volume: 1000, trades: 10,
    }];
    const tp = (102 + 98 + 101) / 3;
    expect(vwap(bars)[0]).toBe(tp);
  });

  it('stays between high and low', () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({
      ts: Date.UTC(2025, 0, 1) + i * 1000, open: 100, high: 102 + i * 0.5,
      low: 98 - i * 0.5, close: 100 + i * 0.3, volume: 1000 + i * 100, trades: 10,
    }));
    const r = vwap(bars);
    for (let i = 0; i < r.length; i++) {
      expect(r[i]! >= bars[i]!.low && r[i]! <= bars[i]!.high).toBe(true);
    }
  });

  it('resets on UTC date change', () => {
    const mid = Date.UTC(2025, 0, 1);
    const bars: any[] = [
      { ts: mid, open: 100, high: 110, low: 90, close: 105, volume: 1000, trades: 10 },
      { ts: mid + 23 * 3600 * 1000, open: 105, high: 115, low: 95, close: 110, volume: 1000, trades: 10 },
      { ts: mid + 24 * 3600 * 1000, open: 110, high: 120, low: 100, close: 115, volume: 1000, trades: 10 },
    ];
    const r = vwap(bars);
    const tp3 = (120 + 100 + 115) / 3;
    expect(r[2]).toBe(tp3);
    expect(r[2] !== r[1]).toBe(true);
  });

  it('handles zero volume', () => {
    const bars: any[] = [{
      ts: Date.UTC(2025, 0, 1), open: 100, high: 101, low: 99,
      close: 100, volume: 0, trades: 0,
    }];
    expect(Number.isNaN(vwap(bars)[0])).toBe(true);
  });
});
