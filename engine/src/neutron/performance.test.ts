import { describe, expect, test } from 'bun:test';
import { performanceOf, performanceReport, type TradeRow } from './performance.ts';

const row = (pnl: number, i: number, group = 'a'): TradeRow => ({ pnl, size: 100, fees: 0.2, closedAt: `2026-01-01T00:0${i}:00Z`, group });

describe('performanceOf', () => {
  test('win rate, net, drawdown and profit factor', () => {
    const s = performanceOf('a', [row(10, 1), row(-5, 2), row(-10, 3), row(20, 4)]);
    expect(s.trades).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.netPnl).toBe(15);
    expect(s.maxDrawdown).toBe(15);
    expect(s.profitFactor).toBe(2);
    expect(s.avgReturnPct).toBeCloseTo(3.75);
    expect(s.fees).toBeCloseTo(0.8);
  });
  test('orders by close time before the drawdown walk', () => {
    const s = performanceOf('a', [row(20, 4), row(-10, 3), row(10, 1), row(-5, 2)]);
    expect(s.maxDrawdown).toBe(15);
    expect(s.firstAt).toBe('2026-01-01T00:01:00Z');
  });
  test('no Sharpe under two trades or with zero dispersion; no profit factor without losses', () => {
    expect(performanceOf('a', [row(5, 1)]).sharpePerTrade).toBeNull();
    const flat = performanceOf('a', [row(5, 1), row(5, 2)]);
    expect(flat.sharpePerTrade).toBeNull();
    expect(flat.profitFactor).toBeNull();
  });
  test('Sharpe and t-stat agree', () => {
    const s = performanceOf('a', [row(10, 1), row(-5, 2), row(8, 3)]);
    expect(s.tStat!).toBeCloseTo(s.sharpePerTrade! * Math.sqrt(3));
  });
});

describe('performanceReport', () => {
  test('an all row then groups by net P&L', () => {
    const r = performanceReport([row(1, 1, 'x'), row(5, 2, 'y'), row(-2, 3, 'x')]);
    expect(r.map((s) => s.group)).toEqual(['all', 'y', 'x']);
    expect(r[0]!.trades).toBe(3);
  });
  test('empty in, empty out', () => {
    expect(performanceReport([])).toEqual([]);
  });
});
