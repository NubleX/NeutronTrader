import { describe, expect, test } from 'bun:test';
import { DEFAULT_EXIT_POLICY, atrStopPct, evaluateExit, trailFor, type ExitPolicy } from './exitPolicy.ts';
import { PaperLedger, type Position } from './ledger.ts';
import { PaperBroker } from './broker.ts';
import type { Scored } from '../signals/momentum.ts';

const T0 = Date.parse('2026-10-09T00:00:00.000Z');
const MIN = 60_000;

function pos(overrides: Partial<Position> = {}): Position {
  return {
    pool: 'p',
    tokenMint: null,
    symbol: null,
    entryPrice: 1,
    size: 0.1,
    effectiveSize: 0.0997,
    transferTaxPct: 0,
    remainingFrac: 1,
    tiers: [],
    tiersHit: [],
    highWaterPrice: 1,
    openedAt: new Date(T0).toISOString(),
    openedAtMs: T0,
    stopPct: -6,
    entryLiquidityUsd: 50_000,
    atrPct: null,
    sellStreak: 0,
    ...overrides,
  };
}

const policy = (o: Partial<ExitPolicy> = {}): ExitPolicy => ({ ...DEFAULT_EXIT_POLICY, ...o });

// A policy with a minimum hold, two-step sell confirmation and a free-rolling remainder (mechanics under test).
const HOLD_CONFIRM_POLICY: Partial<ExitPolicy> = { trailActivatePct: 10, trailGivebackPct: 8, trailAtrK: 3, minHoldMin: 10, sellConfirmSteps: 2, freeRoll: true, };

describe('evaluateExit', () => {
  test('holds inside the stop with no other rule active', () => {
    expect(evaluateExit(pos(), { priceNow: 0.97, nowMs: T0 + MIN })).toBeNull();
  });

  test('fixed stop uses the per-position stop', () => {
    expect(evaluateExit(pos({ stopPct: -4 }), { priceNow: 0.955, nowMs: T0 })?.reason).toBe('stop-loss');
    expect(evaluateExit(pos({ stopPct: -8 }), { priceNow: 0.955, nowMs: T0 })).toBeNull();
  });

  test('after the first tier the rest cannot close below breakeven', () => {
    const p = pos({ tiersHit: [10], highWaterPrice: 1.05 });
    const d = evaluateExit(p, { priceNow: 1.004, nowMs: T0 }, policy({ trailActivatePct: 0 }), 0.6);
    expect(d?.reason).toBe('breakeven-stop');
    expect(evaluateExit(p, { priceNow: 1.01, nowMs: T0 }, policy({ trailActivatePct: 0 }), 0.6)).toBeNull();
  });

  test('trailing stop arms at the activation gain and gives back a fixed share', () => {
    const p = pos({ highWaterPrice: 1.08 });
    // floor = 1.08 * 0.95 = 1.026
    expect(evaluateExit(p, { priceNow: 1.03, nowMs: T0 })).toBeNull();
    expect(evaluateExit(p, { priceNow: 1.02, nowMs: T0 })?.reason).toBe('trailing-stop');
    // below activation: a dip from +5% is only judged by the fixed stop
    expect(evaluateExit(pos({ highWaterPrice: 1.05 }), { priceNow: 0.99, nowMs: T0 })).toBeNull();
  });

  test('time stop closes a position that never moved', () => {
    expect(evaluateExit(pos(), { priceNow: 1.01, nowMs: T0 + 90 * MIN })?.reason).toBe('time-stop');
    expect(evaluateExit(pos(), { priceNow: 1.01, nowMs: T0 + 89 * MIN })).toBeNull();
    expect(evaluateExit(pos(), { priceNow: 1.03, nowMs: T0 + 120 * MIN })).toBeNull();
    expect(evaluateExit(pos({ tiersHit: [10], highWaterPrice: 1.1 }), { priceNow: 1.06, nowMs: T0 + 120 * MIN })).toBeNull();
  });

  test('liquidity drain and caller hazards exit as hazard', () => {
    expect(evaluateExit(pos(), { priceNow: 1, nowMs: T0, liquidityUsd: 34_000 })?.reason).toBe('hazard');
    expect(evaluateExit(pos(), { priceNow: 1, nowMs: T0, liquidityUsd: 40_000 })).toBeNull();
    expect(evaluateExit(pos({ entryLiquidityUsd: null }), { priceNow: 1, nowMs: T0, liquidityUsd: 1 })).toBeNull();
    expect(evaluateExit(pos(), { priceNow: 1, nowMs: T0, liquidityUsd: 0 })).toBeNull();
    expect(evaluateExit(pos(), { priceNow: 1, nowMs: T0, hazard: 'banned wallet active' })).toEqual({
      reason: 'hazard',
      detail: 'banned wallet active',
    });
  });

  test('disabled rules fall back to the fixed stop only', () => {
    const off = policy({ breakevenAfterFirstTier: false, trailActivatePct: 0, timeStopMin: 0, liqDrainPct: 0 });
    const p = pos({ tiersHit: [10], highWaterPrice: 1.2 });
    expect(evaluateExit(p, { priceNow: 0.95, nowMs: T0 + 999 * MIN, liquidityUsd: 0 }, off, 0.6)).toBeNull();
    expect(evaluateExit(p, { priceNow: 0.93, nowMs: T0 }, off, 0.6)?.reason).toBe('stop-loss');
  });
});

describe('atrStopPct', () => {
  test('scales with volatility inside the clamp', () => {
    expect(atrStopPct(2)).toBe(-5);
    expect(atrStopPct(0.5)).toBe(-4);
    expect(atrStopPct(9)).toBe(-10);
  });
  test('falls back without a usable ATR', () => {
    expect(atrStopPct(null)).toBe(-6);
    expect(atrStopPct(NaN)).toBe(-6);
    expect(atrStopPct(0)).toBe(-6);
  });
});

describe('PaperBroker with the exit policy', () => {
  const scored = (signal: Scored['signal']): Scored => ({
    pool: 'p',
    score: signal === 'BUY' ? 80 : 50,
    factors: { mom1m: 0, mom5m: 0, volume: 0, liquidity: 0, holders: 0, fresh: 0, buyers: 0.5 },
    fires: [],
    signal,
    profile: 'standard',
  });

  test('records stop and entry liquidity from the step context', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored('BUY'), 1, 't0', [], 0, { nowMs: T0, stopPct: -9, liquidityUsd: 20_000 });
    const p = ledger.open.get('p')!;
    expect(p.stopPct).toBe(-9);
    expect(p.entryLiquidityUsd).toBe(20_000);
    expect(p.openedAtMs).toBe(T0);
  });

  test('half taken at the first tier, the rest exits at breakeven instead of the stop', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, { trailActivatePct: 0 });
    const ledger = new PaperLedger({ size: 0.1 });
    const tiers = [
      { pct: 10, frac: 0.5 },
      { pct: 20, frac: 1 },
    ];
    broker.step(ledger, scored('BUY'), 1, 't0', tiers, 0, { nowMs: T0 });
    broker.step(ledger, scored('HOLD'), 1.1, 't1', tiers, 0, { nowMs: T0 + MIN });
    const events = broker.step(ledger, scored('HOLD'), 1.0, 't2', tiers, 0, { nowMs: T0 + 2 * MIN });
    expect(events[0]).toMatchObject({ type: 'close', reason: 'breakeven-stop' });
    expect(ledger.open.has('p')).toBe(false);
    expect(ledger.closed.reduce((s, t) => s + t.pnl, 0)).toBeGreaterThan(0);
  });

  test('time stop uses the simulated clock', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored('BUY'), 1, 't0', [], 0, { nowMs: T0 });
    expect(broker.step(ledger, scored('HOLD'), 1, 't1', [], 0, { nowMs: T0 + 30 * MIN })).toEqual([]);
    const events = broker.step(ledger, scored('HOLD'), 1, 't2', [], 0, { nowMs: T0 + 91 * MIN });
    expect(events[0]).toMatchObject({ type: 'close', reason: 'time-stop' });
  });
});

describe('hold, confirmation and ATR exit rules', () => {
  const scored = (signal: Scored['signal']): Scored => ({
    pool: 'p',
    score: signal === 'BUY' ? 80 : signal === 'SELL' ? 20 : 50,
    factors: { mom1m: 0, mom5m: 0, volume: 0, liquidity: 0, holders: 0, fresh: 0, buyers: 0.5 },
    fires: [],
    signal,
    profile: 'standard',
  });

  test('chandelier trail scales arm and giveback with entry ATR', () => {
    const p = policy(HOLD_CONFIRM_POLICY);
    // ATR 5%: arms at max(10, 15) = 15%, gives back 15% from the high.
    expect(trailFor(pos({ atrPct: 5 }), T0, p)).toEqual({ activatePct: 15, givebackPct: 15 });
    // Quiet coin: the fixed floors win.
    expect(trailFor(pos({ atrPct: 1 }), T0, p)).toEqual({ activatePct: 10, givebackPct: 8 });
    // No ATR known: fixed values.
    expect(trailFor(pos(), T0, p)).toEqual({ activatePct: 10, givebackPct: 8 });
    // High-water +40%, ATR 5: floor = 1.4 * 0.85 = 1.19 -> exit at +18%, hold at +20%.
    expect(evaluateExit(pos({ atrPct: 5, highWaterPrice: 1.4 }), { priceNow: 1.2, nowMs: T0 }, p)).toBeNull();
    expect(evaluateExit(pos({ atrPct: 5, highWaterPrice: 1.4 }), { priceNow: 1.18, nowMs: T0 }, p)?.reason).toBe('trailing-stop');
  });

  test('signal-sell waits for the minimum hold and consecutive SELLs', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, HOLD_CONFIRM_POLICY);
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored('BUY'), 1, 't0', [], 0, { nowMs: T0, stopPct: -15 });
    expect(broker.step(ledger, scored('SELL'), 1, 't1', [], 0, { nowMs: T0 + 2 * MIN })).toEqual([]);
    expect(broker.step(ledger, scored('SELL'), 1, 't2', [], 0, { nowMs: T0 + 3 * MIN })).toEqual([]);
    // Held 11 min; streak was broken by a HOLD, so one SELL is not enough.
    broker.step(ledger, scored('HOLD'), 1, 't3', [], 0, { nowMs: T0 + 10 * MIN });
    expect(broker.step(ledger, scored('SELL'), 1, 't4', [], 0, { nowMs: T0 + 11 * MIN })).toEqual([]);
    const events = broker.step(ledger, scored('SELL'), 1, 't6', [], 0, { nowMs: T0 + 12 * MIN });
    expect(events[0]).toMatchObject({ type: 'close', reason: 'signal-sell' });
  });

  test('the price stop still fires inside the minimum hold', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, HOLD_CONFIRM_POLICY);
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored('BUY'), 1, 't0', [], 0, { nowMs: T0, stopPct: -12 });
    expect(broker.step(ledger, scored('SELL'), 0.87, 't1', [], 0, { nowMs: T0 + MIN })[0]).toMatchObject({ reason: 'stop-loss' });
  });

  test('after the first tier the remainder free-rolls past SELL signals', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, HOLD_CONFIRM_POLICY);
    const ledger = new PaperLedger({ size: 0.1 });
    const tiers = [{ pct: 15, frac: 0.5 }];
    broker.step(ledger, scored('BUY'), 1, 't0', tiers, 0, { nowMs: T0, stopPct: -12 });
    broker.step(ledger, scored('HOLD'), 1.16, 't1', tiers, 0, { nowMs: T0 + 5 * MIN });
    for (let i = 0; i < 4; i++) broker.step(ledger, scored('SELL'), 1.12, `t${i + 2}`, tiers, 0, { nowMs: T0 + (20 + i) * MIN });
    expect(ledger.open.get('p')?.remainingFrac).toBeCloseTo(0.5);
  });

  test('exitNow closes the whole position with the given reason', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored('BUY'), 1, 't0', [], 0, { nowMs: T0, atrPct: 3 });
    expect(ledger.open.get('p')?.atrPct).toBe(3);
    expect(broker.exitNow(ledger, 'p', 1.05, 't1', 'forced-exit')).toMatchObject({ type: 'close', reason: 'forced-exit' });
    expect(ledger.open.has('p')).toBe(false);
    expect(broker.exitNow(ledger, 'p', 1.05, 't2', 'forced-exit')).toBeNull();
  });
});
