import { describe, expect, test } from 'bun:test';
import { PaperBroker } from '../paper/broker.ts';
import { PaperLedger } from '../paper/ledger.ts';
import type { Scored } from '../signals/momentum.ts';
import { PaperExecutor, driveAsync, driveSync, type AsyncExecutor, type Fill, type OrderIntent, type SyncExecutor } from './executor.ts';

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

const TIERS = [
  { pct: 10, frac: 0.5 },
  { pct: 20, frac: 1 },
];

// Wraps an executor, records every intent, and can refuse chosen ones.
function recording(inner: SyncExecutor, refuse: (i: OrderIntent) => boolean = () => false) {
  const intents: OrderIntent[] = [];
  const executor: SyncExecutor = {
    mode: inner.mode,
    execute(intent) {
      intents.push(intent);
      if (refuse(intent)) return { intentId: intent.id, ok: false, price: intent.refPrice, error: 'refused by test' };
      return inner.execute(intent);
    },
  };
  return { intents, executor };
}

// open, take the first tier, then a stop-loss close: exercises buy, partial sell and exit sell
function script(broker: PaperBroker, ledger: PaperLedger, executor?: SyncExecutor) {
  return [
    broker.step(ledger, scored(), 1.0, 't0', TIERS, 0, { nowMs: 0 }, executor),
    broker.step(ledger, scored({ signal: 'HOLD' }), 1.1, 't1', TIERS, 0, { nowMs: 1000 }, executor),
    broker.step(ledger, scored({ signal: 'HOLD' }), 0.7, 't2', TIERS, 0, { nowMs: 2000 }, executor),
  ];
}

describe('PaperExecutor', () => {
  test('a buy opens the position and a sell closes it, exactly like the ledger would', () => {
    const direct = new PaperLedger({ size: 0.1 });
    direct.openPosition('p', null, null, 1, TIERS, 't0', 0, { size: 0.1, nowMs: 5 });
    const tradeDirect = direct.closePartial('p', 1.2, 0.5, 'take-profit', 't1')!;

    const ledger = new PaperLedger({ size: 0.1 });
    const ex = new PaperExecutor(ledger);
    const buy = ex.execute({ id: 'a', pool: 'p', side: 'buy', refPrice: 1, maxSlippageBps: 10_000, reason: 'entry', nowMs: 5, nowIso: 't0', size: 0.1, open: { tiers: TIERS, transferTaxPct: 0, options: {} } });
    expect(buy.ok).toBe(true);
    expect(buy.opened?.size).toBe(0.1);
    const sell = ex.execute({ id: 'b', pool: 'p', side: 'sell', refPrice: 1.2, maxSlippageBps: 10_000, reason: 'take-profit', nowMs: 6, nowIso: 't1', frac: 0.5 });
    expect(sell.ok).toBe(true);
    expect(sell.closed?.pnl).toBeCloseTo(tradeDirect.pnl, 12);
    expect(ledger.balance).toBeCloseTo(direct.balance, 12);
  });

  test('slippage makes buys pay more and sells receive less', () => {
    const ledger = new PaperLedger({ size: 0.1 });
    const ex = new PaperExecutor(ledger, { slippageBps: 100 });
    const buy = ex.execute({ id: 'a', pool: 'p', side: 'buy', refPrice: 2, maxSlippageBps: 500, reason: 'entry', nowMs: 0, nowIso: 't', size: 0.1, open: { tiers: [], transferTaxPct: 0, options: {} } });
    expect(buy.price).toBeCloseTo(2.02, 10);
    expect(ledger.open.get('p')?.entryPrice).toBeCloseTo(2.02, 10);
    const sell = ex.execute({ id: 'b', pool: 'p', side: 'sell', refPrice: 2, maxSlippageBps: 500, reason: 'manual', nowMs: 1, nowIso: 't' });
    expect(sell.price).toBeCloseTo(1.98, 10);
  });

  test('refuses a fill whose slippage exceeds the intent limit and changes nothing', () => {
    const ledger = new PaperLedger({ size: 0.1 });
    const ex = new PaperExecutor(ledger, { slippageBps: 300 });
    const fill = ex.execute({ id: 'a', pool: 'p', side: 'buy', refPrice: 1, maxSlippageBps: 100, reason: 'entry', nowMs: 0, nowIso: 't', size: 0.1, open: { tiers: [], transferTaxPct: 0, options: {} } });
    expect(fill.ok).toBe(false);
    expect(ledger.open.size).toBe(0);
    expect(ledger.balance).toBe(ledger.cfg.startingBalance);
  });

  test('refuses malformed intents instead of guessing', () => {
    const ledger = new PaperLedger({ size: 0.1 });
    const ex = new PaperExecutor(ledger);
    expect(ex.execute({ id: 'a', pool: 'p', side: 'buy', refPrice: 1, maxSlippageBps: 100, reason: 'entry', nowMs: 0, nowIso: 't' }).ok).toBe(false);
    expect(ex.execute({ id: 'b', pool: 'p', side: 'sell', refPrice: 1, maxSlippageBps: 100, reason: 'entry', nowMs: 0, nowIso: 't' }).ok).toBe(false);
    expect(ex.execute({ id: 'c', pool: 'nothing-open', side: 'sell', refPrice: 1, maxSlippageBps: 100, reason: 'manual', nowMs: 0, nowIso: 't' }).ok).toBe(false);
  });

  test('is the paper executor', () => {
    expect(new PaperExecutor(new PaperLedger()).mode).toBe('paper');
  });
});

describe('PaperBroker decision core', () => {
  test('driving decide() by hand matches step() exactly', () => {
    const a = new PaperBroker({ perTrade: 0.1 });
    const la = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    const viaStep = script(a, la);

    const b = new PaperBroker({ perTrade: 0.1 });
    const lb = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    const ex = new PaperExecutor(lb);
    const viaDecide = [
      driveSync(b.decide(lb, scored(), 1.0, 't0', TIERS, 0, { nowMs: 0 }), ex),
      driveSync(b.decide(lb, scored({ signal: 'HOLD' }), 1.1, 't1', TIERS, 0, { nowMs: 1000 }), ex),
      driveSync(b.decide(lb, scored({ signal: 'HOLD' }), 0.7, 't2', TIERS, 0, { nowMs: 2000 }), ex),
    ];
    expect(viaDecide).toEqual(viaStep);
    expect(lb.closed.map((c) => [c.reason, c.pnl])).toEqual(la.closed.map((c) => [c.reason, c.pnl]));
    expect(lb.balance).toBeCloseTo(la.balance, 12);
  });

  test('emits one intent per order with unique ids and the right reasons', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    const { intents, executor } = recording(new PaperExecutor(ledger));
    script(broker, ledger, executor);
    // the price ran to 1.1 before it fell to 0.7, so the exit rule that fires is the trailing stop
    expect(intents.map((i) => `${i.side}:${i.reason}`)).toEqual(['buy:entry', 'sell:take-profit', 'sell:trailing-stop']);
    expect(new Set(intents.map((i) => i.id)).size).toBe(intents.length);
    expect(intents[0]).toMatchObject({ pool: 'pool1', size: 0.1, refPrice: 1.0, nowMs: 0 });
    expect(intents[1]).toMatchObject({ frac: 0.5 });
    expect(intents[2]!.frac).toBeUndefined();
  });

  test('a failed entry fill opens nothing and is not counted by the risk manager', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    const { executor } = recording(new PaperExecutor(ledger), (i) => i.side === 'buy');
    const events = broker.step(ledger, scored(), 1.0, 't0', TIERS, 0, { nowMs: 0 }, executor);
    expect(events).toEqual([{ type: 'risk-rejected', pool: 'pool1', reason: 'entry order failed: refused by test' }]);
    expect(ledger.open.size).toBe(0);
    expect(broker.risk.getStatus().openPositions).toBe(0);
  });

  test('a failed exit fill keeps the position open and the next step retries it', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    broker.step(ledger, scored(), 1.0, 't0', [], 0, { nowMs: 0 });
    const failing = recording(new PaperExecutor(ledger), (i) => i.side === 'sell');
    const first = broker.step(ledger, scored({ signal: 'HOLD' }), 0.7, 't1', [], 0, { nowMs: 1000 }, failing.executor);
    expect(first).toEqual([]);
    expect(ledger.open.has('pool1')).toBe(true);
    expect(broker.risk.getStatus().openPositions).toBe(1);
    const second = broker.step(ledger, scored({ signal: 'HOLD' }), 0.7, 't2', [], 0, { nowMs: 2000 });
    expect(second[0]).toMatchObject({ type: 'close', reason: 'stop-loss' });
    expect(broker.risk.getStatus().openPositions).toBe(0);
  });

  test('the kill switch stops decide() before it emits anything', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.kill();
    const decision = broker.decide(ledger, scored(), 1.0, 't0', TIERS);
    expect(decision.next()).toMatchObject({ done: true, value: [] });
  });

  test('exitNow goes through the executor and a refused fill leaves the position alone', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    const ledger = new PaperLedger({ size: 0.1 });
    broker.step(ledger, scored(), 1.0, 't0', []);
    const refusing = recording(new PaperExecutor(ledger), () => true);
    expect(broker.exitNow(ledger, 'pool1', 1.0, 't1', 'forced-exit', refusing.executor)).toBeNull();
    expect(ledger.open.has('pool1')).toBe(true);
    expect(refusing.intents[0]).toMatchObject({ side: 'sell', reason: 'forced-exit' });
    expect(broker.exitNow(ledger, 'pool1', 1.0, 't2', 'forced-exit')).toMatchObject({ type: 'close', reason: 'forced-exit' });
    expect(broker.exitNow(ledger, 'pool1', 1.0, 't3', 'forced-exit')).toBeNull();
  });

  test('the intent carries the broker slippage bound', () => {
    const broker = new PaperBroker({ perTrade: 0.1 });
    broker.maxSlippageBps = 250;
    const ledger = new PaperLedger({ size: 0.1 });
    const { intents, executor } = recording(new PaperExecutor(ledger));
    broker.step(ledger, scored(), 1.0, 't0', [], 0, { nowMs: 0 }, executor);
    expect(intents[0]!.maxSlippageBps).toBe(250);
  });
});

describe('drivers', () => {
  test('driveAsync runs the same decision against an executor that answers later', async () => {
    const a = new PaperBroker({ perTrade: 0.1 });
    const la = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    const viaStep = script(a, la);

    const b = new PaperBroker({ perTrade: 0.1 });
    const lb = new PaperLedger({ size: 0.1, stopLossPct: -20 });
    const inner = new PaperExecutor(lb);
    const later: AsyncExecutor = {
      mode: 'paper',
      async execute(intent): Promise<Fill> {
        await Promise.resolve();
        return inner.execute(intent);
      },
    };
    const viaAsync = [
      await driveAsync(b.decide(lb, scored(), 1.0, 't0', TIERS, 0, { nowMs: 0 }), later),
      await driveAsync(b.decide(lb, scored({ signal: 'HOLD' }), 1.1, 't1', TIERS, 0, { nowMs: 1000 }), later),
      await driveAsync(b.decide(lb, scored({ signal: 'HOLD' }), 0.7, 't2', TIERS, 0, { nowMs: 2000 }), later),
    ];
    expect(viaAsync).toEqual(viaStep);
  });
});

