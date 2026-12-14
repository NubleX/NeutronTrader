import { describe, expect, test } from 'bun:test';
import { PaperBroker } from './broker.ts';
import { DEFAULT_EXIT_POLICY, type ExitPolicy } from './exitPolicy.ts';
import { PaperLedger } from './ledger.ts';
import type { Scored } from '../signals/momentum.ts';

function scored(overrides: Partial<Scored> = {}): Scored {
  return {
    pool: 'pool1',
    score: 80,
    factors: { mom1m: 0, mom5m: 0, volume: 0, liquidity: 0, holders: 0, fresh: 0, buyers: 0.5 },
    fires: [],
    signal: 'BUY',
    profile: 'standard',
    ...overrides,
  };
}

describe('PaperBroker', () => {
  test('opens a position on a BUY signal within risk limits', () => {
    const broker = new PaperBroker({ perTrade: 0.1, maxOpen: 5 });
    const ledger = new PaperLedger({ size: 0.1 });
    const events = broker.step(ledger, scored(), 1.0, 't0', [{ pct: 8, frac: 1 }]);
    expect(events).toEqual([{ type: 'open', pool: 'pool1', price: 1.0, score: 80 }]);
    expect(ledger.open.has('pool1')).toBe(true);
  });

  test('does not open twice for the same pool while already open', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    const events = broker.step(ledger, scored(), 1.0, 't1', []);
    expect(events.find((e) => e.type === 'open')).toBeUndefined();
  });

  test('closes on stop-loss breach', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -6 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    const events = broker.step(ledger, scored({ signal: 'HOLD' }), 0.9, 't1', []);
    expect(events[0]).toMatchObject({ type: 'close', reason: 'stop-loss' });
    expect(ledger.open.has('pool1')).toBe(false);
  });

  test('closes on a SELL signal', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    const events = broker.step(ledger, scored({ signal: 'SELL' }), 1.0, 't1', []);
    expect(events[0]).toMatchObject({ type: 'close', reason: 'signal-sell' });
  });

  test('takes tiered partial profit without fully closing', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', [
      { pct: 10, frac: 0.5 },
      { pct: 20, frac: 1 },
    ]);
    const events = broker.step(ledger, scored({ signal: 'HOLD' }), 1.1, 't1', [
      { pct: 10, frac: 0.5 },
      { pct: 20, frac: 1 },
    ]);
    expect(events[0]).toMatchObject({ type: 'close', reason: 'take-profit', frac: 0.5 });
    expect(ledger.open.has('pool1')).toBe(true);
  });

  test('respects cooldown after a loss and does not reopen immediately', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -6 }, 60_000);
    broker.step(ledger, scored(), 1.0, 't0', []);
    broker.step(ledger, scored({ signal: 'HOLD' }), 0.9, 't1', []); // stop-loss closes it
    const events = broker.step(ledger, scored(), 0.9, 't2', []);
    expect(events).toEqual([{ type: 'cooldown', pool: 'pool1' }]);
  });

  test('kill switch halts all further decisions', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.kill();
    const events = broker.step(ledger, scored(), 1.0, 't0', []);
    expect(events).toEqual([]);
    expect(ledger.open.size).toBe(0);
  });

  test('risk manager rejects opening beyond maxOpen', () => {
    const broker = new PaperBroker({ perTrade: 0.1, maxOpen: 1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored({ pool: 'a' }), 1.0, 't0', []);
    const events = broker.step(ledger, scored({ pool: 'b' }), 1.0, 't0', []);
    expect(events[0]?.type).toBe('risk-rejected');
  });

  test('rejects opening when the paper bankroll cannot afford the trade size', () => {
    const broker = new PaperBroker({ perTrade: 1 });
    const ledger = new PaperLedger({ size: 1, startingBalance: 0.5 });
    const events = broker.step(ledger, scored(), 1.0, 't0', []);
    expect(events).toEqual([{ type: 'risk-rejected', pool: 'pool1', reason: 'insufficient paper balance' }]);
    expect(ledger.open.size).toBe(0);
  });

  test('a sufficient bankroll still opens normally', () => {
    const broker = new PaperBroker({ perTrade: 1 });
    const ledger = new PaperLedger({ size: 1, startingBalance: 1000 });
    const events = broker.step(ledger, scored(), 1.0, 't0', []);
    expect(events[0]?.type).toBe('open');
    expect(ledger.balance).toBe(999);
  });
});

describe('PaperBroker.exitPartial', () => {
  test('exitPartial closes a share and keeps the rest open', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored(), 1.0, '2026-01-01T00:00:00.000Z', []);
    const first = broker.exitPartial(ledger, 'pool1', 1.2, '2026-01-01T00:01:00.000Z', 'time-stop', 0.5);
    expect(first).toMatchObject({ type: 'close', reason: 'time-stop', frac: 0.5 });
    expect(ledger.open.get('pool1')?.remainingFrac).toBeCloseTo(0.5, 9);
    expect(broker.risk.getStatus().openPositions).toBe(1);
    const last = broker.exitPartial(ledger, 'pool1', 1.2, '2026-01-01T00:02:00.000Z', 'take-profit', 0.5);
    expect(last).toMatchObject({ type: 'close', frac: 0.5 });
    expect(ledger.open.has('pool1')).toBe(false);
    expect(broker.risk.getStatus().openPositions).toBe(0);
  });
});

describe('PaperBroker market-event exits', () => {
  const policy = (p: Partial<ExitPolicy>): ExitPolicy => ({ ...DEFAULT_EXIT_POLICY, trailActivatePct: 0, timeStopMin: 0, liqDrainPct: 0, ...p });
  const hold = scored({ signal: 'HOLD' });

  test('closes the whole position at the progress mark', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, policy({ progressMark: 0.9 }));
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', [], 0, { progress: 0.2 });
    expect(broker.step(ledger, hold, 1.2, 't1', [], 0, { progress: 0.5 })).toEqual([]);
    expect(broker.step(ledger, hold, 1.3, 't2', [], 0, { progress: 0.92 })[0]).toMatchObject({ type: 'close', reason: 'progress-mark' });
    expect(ledger.open.has('pool1')).toBe(false);
  });

  test('a split at the mark closes part once, then the rest rides the trail', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, policy({ progressMark: 0.9, markSplitFrac: 0.5, trailActivatePct: 10, trailGivebackPct: 10 }));
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    const split = broker.step(ledger, hold, 1.3, 't1', [], 0, { progress: 0.95 });
    expect(split).toEqual([expect.objectContaining({ type: 'close', reason: 'progress-mark', frac: 0.5 })]);
    expect(ledger.open.get('pool1')!.remainingFrac).toBeCloseTo(0.5, 9);
    expect(broker.step(ledger, hold, 1.4, 't2', [], 0, { progress: 0.99 })).toEqual([]); // the mark fires once
    expect(broker.step(ledger, hold, 1.2, 't3', [], 0, {})[0]).toMatchObject({ type: 'close', reason: 'trailing-stop' });
  });

  test('a SELL signal does not close the free-rolling rest after a split', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, policy({ progressMark: 0.5, markSplitFrac: 0.5, freeRoll: true }));
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    broker.step(ledger, hold, 1.1, 't1', [], 0, { progress: 0.6 });
    expect(broker.step(ledger, scored({ signal: 'SELL' }), 1.1, 't2', [])).toEqual([]);
  });

  test('holds through a venue change and re-arms the trail from the new venue', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, policy({ trailActivatePct: 10, trailGivebackPct: 10 }));
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', [], 0, { venue: 'curve' });
    broker.step(ledger, hold, 2.0, 't1', [], 0, { venue: 'curve' });
    // The new venue opens lower than the curve's high: without a re-arm the trail from 2.0 would sell at once.
    const moved = broker.step(ledger, hold, 1.6, 't2', [], 0, { venue: 'pool' });
    expect(moved).toEqual([{ type: 'venue', pool: 'pool1', from: 'curve', to: 'pool', price: 1.6 }]);
    expect(ledger.open.get('pool1')!.venue).toBe('pool');
    expect(broker.step(ledger, hold, 1.42, 't3', [], 0, { venue: 'pool' })[0]).toMatchObject({ reason: 'trailing-stop' });
  });

  test('sells on the new venue when the policy says exit', () => {
    const broker = new PaperBroker({ perTrade: 0.1 }, undefined, policy({ onVenueChange: 'exit' }));
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -50 });
    broker.step(ledger, scored(), 1.0, 't0', [], 0, { venue: 'binance' });
    expect(broker.step(ledger, hold, 1.1, 't1', [], 0, { venue: 'binance' })).toEqual([]);
    expect(broker.step(ledger, hold, 1.2, 't2', [], 0, { venue: 'okx' })[0]).toMatchObject({ type: 'close', reason: 'venue-change', price: 1.2 });
  });
});
