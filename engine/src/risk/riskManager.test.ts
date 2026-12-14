import { describe, expect, test } from 'bun:test';
import { RiskManager } from './riskManager.ts';

describe('RiskManager', () => {
  test('approves a reasonable opportunity', () => {
    const rm = new RiskManager();
    const v = rm.validate({ netProfitPct: 1, positionSize: 0.1 });
    expect(v.approved).toBe(true);
  });

  test('rejects below minimum profit threshold', () => {
    const rm = new RiskManager({ minProfitPct: 1 });
    const v = rm.validate({ netProfitPct: 0.1 });
    expect(v.approved).toBe(false);
  });

  test('rejects position size above the cap', () => {
    const rm = new RiskManager({ maxPosition: 0.5 });
    const v = rm.validate({ positionSize: 1 });
    expect(v.approved).toBe(false);
  });

  test('rejects once max open positions reached', () => {
    const rm = new RiskManager({ maxOpenPositions: 1 });
    rm.recordOpen('pos1');
    const v = rm.validate({});
    expect(v.approved).toBe(false);
  });

  test('circuit breaker trips after consecutive losses and blocks new trades', () => {
    const rm = new RiskManager({ maxConsecutiveLosses: 2 });
    rm.recordOpen('a');
    rm.recordClose('a', -0.1);
    rm.recordOpen('b');
    rm.recordClose('b', -0.1);
    expect(rm.getStatus().circuitBreakerTripped).toBe(true);
    expect(rm.validate({}).approved).toBe(false);
  });

  test('a win resets the consecutive-loss counter', () => {
    const rm = new RiskManager({ maxConsecutiveLosses: 2 });
    rm.recordOpen('a');
    rm.recordClose('a', -0.1);
    rm.recordOpen('b');
    rm.recordClose('b', 0.1);
    expect(rm.getStatus().consecutiveLosses).toBe(0);
  });

  test('daily loss limit trips the circuit breaker', () => {
    const rm = new RiskManager({ dailyLossLimit: 0.1, maxConsecutiveLosses: 999 });
    rm.recordOpen('a');
    rm.recordClose('a', -0.15);
    expect(rm.validate({}).approved).toBe(false);
  });

  test('resetCircuitBreaker manually clears the trip', () => {
    const rm = new RiskManager({ maxConsecutiveLosses: 1 });
    rm.recordOpen('a');
    rm.recordClose('a', -0.1);
    expect(rm.getStatus().circuitBreakerTripped).toBe(true);
    rm.resetCircuitBreaker();
    expect(rm.getStatus().circuitBreakerTripped).toBe(false);
  });

  test('recordClose removes the position from open tracking', () => {
    const rm = new RiskManager();
    rm.recordOpen('a');
    rm.recordClose('a', 0.1);
    expect(rm.getStatus().openPositions).toBe(0);
  });

  test('a loss-streak trip releases after the cooldown and the streak restarts', () => {
    let t = Date.UTC(2026, 9, 10, 12, 0, 0);
    const rm = new RiskManager({ maxConsecutiveLosses: 2, breakerCooldownMs: 60_000 }, () => t);
    rm.recordClose('a', -0.1);
    rm.recordClose('b', -0.1);
    expect(rm.validate({}).approved).toBe(false);
    t += 59_000;
    expect(rm.validate({}).approved).toBe(false);
    t += 2_000;
    expect(rm.validate({}).approved).toBe(true);
    expect(rm.getStatus().consecutiveLosses).toBe(0);
  });

  test('a daily-limit trip is not released by the cooldown', () => {
    let t = Date.UTC(2026, 9, 10, 12, 0, 0);
    const rm = new RiskManager({ dailyLossLimit: 0.1, breakerCooldownMs: 60_000 }, () => t);
    rm.recordClose('a', -0.15);
    expect(rm.validate({}).approved).toBe(false);
    t += 120_000;
    expect(rm.validate({}).approved).toBe(false);
  });

  test('partial exits are netted into one result per position', () => {
    const rm = new RiskManager({ maxConsecutiveLosses: 2 });
    rm.recordPartial('a', 0.003);
    rm.recordClose('a', -0.0002); // net +0.0028: a win
    expect(rm.getStatus().consecutiveLosses).toBe(0);
    rm.recordPartial('b', 0.001);
    rm.recordClose('b', -0.01); // net loss
    expect(rm.getStatus().consecutiveLosses).toBe(1);
  });
});
