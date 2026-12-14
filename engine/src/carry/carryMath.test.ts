import { describe, expect, test } from 'bun:test';
import { capitalUsd, impactPct, replayCarry, roundTripCostUsd, tStat, type CarryCosts, type RatePoint } from './carryMath.ts';

const H = 3_600_000;
const series = (rates: number[]): RatePoint[] => rates.map((rate, i) => ({ timeMs: i * H, rate }));
const free: CarryCosts = { notionalUsd: 1000, perpFeePct: 0, spotFeePct: 0, slippagePct: 0, fixedUsd: 0, leverage: 1 };

describe('replayCarry', () => {
  test('collects rate x notional every hour in a position, deciding on past rates only', () => {
    // lookback 1: hour i is judged on hour i-1. Rates 1e-4 x 5: open at hour 1, collect hours 1-4.
    const r = replayCarry(series([1e-4, 1e-4, 1e-4, 1e-4, 1e-4]), { lookbackH: 1, enterAbove: 0, exitBelow: 0 }, free);
    expect(r.hoursIn).toBe(4);
    expect(r.trades).toBe(1);
    expect(r.fundingUsd).toBeCloseTo(4 * 1e-4 * 1000, 10);
    expect(r.netUsd).toBeCloseTo(0.4, 10);
  });

  test('charges both legs at open and close, plus the fixed cost once per round trip', () => {
    const costs: CarryCosts = { notionalUsd: 1000, perpFeePct: 0.045, spotFeePct: 0.07, slippagePct: 0.05, fixedUsd: 1, leverage: 1 };
    // per leg 0.045 + 0.07 + 2 x 0.05 = 0.215% of 1000 = 2.15 USD; open 2.15 + 1, close 2.15
    expect(roundTripCostUsd(costs)).toBeCloseTo(5.3, 10);
    const r = replayCarry(series([1e-4, 1e-4, 1e-4]), { lookbackH: 1, enterAbove: 0, exitBelow: 0 }, costs);
    expect(r.costsUsd).toBeCloseTo(5.3, 10);
    expect(r.netUsd).toBeCloseTo(0.2 - 5.3, 10);
  });

  test('exits when the trailing average falls below exitBelow and stops collecting that hour', () => {
    // judged on the previous hour: open at 1, rate at hour 2 is negative, so hour 3 closes. Collected: hours 1 and 2.
    const r = replayCarry(series([1e-4, 1e-4, -2e-4, 1e-4]), { lookbackH: 1, enterAbove: 0, exitBelow: 0 }, free);
    expect(r.hoursIn).toBe(2);
    expect(r.fundingUsd).toBeCloseTo((1e-4 - 2e-4) * 1000, 10);
    expect(r.negShare).toBe(0.5);
  });

  test('a negative rate is paid by the short', () => {
    const r = replayCarry(series([-1e-4, -1e-4, -1e-4]), { lookbackH: 1, enterAbove: -1, exitBelow: -1 }, free);
    expect(r.fundingUsd).toBeLessThan(0);
  });

  test('annualizes over capital: N plus the margin N / leverage', () => {
    const costs = { ...free, leverage: 2 };
    expect(capitalUsd(costs)).toBe(1500);
    // 8761 hours at 1e-4 with lookback 1: 8760 hours in, funding 876 USD on 1500 capital = 58.4%
    const r = replayCarry(series(new Array<number>(8761).fill(1e-4)), { lookbackH: 1, enterAbove: 0, exitBelow: 0 }, costs);
    expect(r.netAprPct).toBeCloseTo(58.4, 6);
  });

  test('break-even hours: one round trip over the average in-position payment', () => {
    const costs: CarryCosts = { ...free, perpFeePct: 0.05, spotFeePct: 0.05 };
    // round trip 2 x 0.1% x 1000 = 2 USD; payment 1e-4 x 1000 = 0.1 USD per hour -> 20 hours
    const r = replayCarry(series([1e-4, 1e-4, 1e-4]), { lookbackH: 1, enterAbove: 0, exitBelow: 0 }, costs);
    expect(r.breakEvenHours).toBeCloseTo(20, 10);
  });

  test('stays flat when the average never clears enterAbove', () => {
    const r = replayCarry(series([1e-5, 1e-5, 1e-5]), { lookbackH: 2, enterAbove: 2e-5, exitBelow: 0 }, free);
    expect(r.trades).toBe(0);
    expect(r.netUsd).toBe(0);
    expect(r.breakEvenHours).toBeNull();
  });
});

describe('tStat and impactPct', () => {
  test('tStat of a constant positive series is infinite, of one point null', () => {
    expect(tStat([1, 1, 1])).toBe(Infinity);
    expect(tStat([1])).toBeNull();
    expect(tStat([1, 3])).toBeCloseTo(2, 10); // mean 2, sd 1.414, n 2 -> 2 / 1
  });

  test('impactPct walks the book', () => {
    const asks = [{ px: 101, sz: 1 }, { px: 102, sz: 10 }];
    // 101 USD fills at 101 (1%); 305 USD fills 1 coin at 101 and 2 at 102: 3 coins, average 101.667
    expect(impactPct(asks, 100, 101)).toBeCloseTo(1, 10);
    expect(impactPct(asks, 100, 305)).toBeCloseTo(1.6667, 3);
    expect(impactPct(asks, 100, 1e9)).toBeNull();
  });
});
