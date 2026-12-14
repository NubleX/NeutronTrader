import { describe, expect, test } from 'bun:test';
import { PaperLedger } from './ledger.ts';

// Structural lifecycle tests use swapFeePct: 0 so the arithmetic stays
// exact and the test reads as "testing position lifecycle," not fee math.
// Fee math itself gets its own dedicated describe block below with the
// real default (0.3%).
describe('PaperLedger (zero-fee, lifecycle only)', () => {
  test('opens and fully closes a position with correct PnL', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 });
    ledger.openPosition('pool1', 'mint1', 'SYM', 1.0, [{ pct: 10, frac: 1 }], 't0');
    const trade = ledger.closeAll('pool1', 1.1, 'take-profit', 't1');
    expect(trade?.pnl).toBeCloseTo(0.1, 5);
    expect(trade?.fees).toBeCloseTo(0, 10);
    expect(ledger.open.has('pool1')).toBe(false);
    expect(ledger.closed.length).toBe(1);
  });

  test('tiered partial close leaves the position open with reduced size', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 });
    ledger.openPosition('pool1', null, null, 1.0, [{ pct: 10, frac: 0.5 }, { pct: 13, frac: 1 }], 't0');
    const trade = ledger.closePartial('pool1', 1.1, 0.5, 'take-profit', 't1');
    expect(trade?.size).toBeCloseTo(0.5, 5);
    expect(ledger.open.get('pool1')?.remainingFrac).toBeCloseTo(0.5, 5);
  });

  test('a loss triggers cooldown on that pool', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 }, 60_000);
    ledger.openPosition('pool1', null, null, 1.0, [], 't0');
    ledger.closeAll('pool1', 0.9, 'stop-loss', 't1');
    expect(ledger.isInCooldown('pool1')).toBe(true);
  });

  test('repeated losses on the same pool double the cooldown, and a win resets it', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 }, 60_000);
    const t0 = Date.now();
    const lose = (): void => {
      ledger.openPosition('pool1', null, null, 1.0, [], 't0');
      ledger.closeAll('pool1', 0.9, 'stop-loss', 't1');
    };
    lose();
    expect(ledger.isInCooldown('pool1', t0 + 61_000)).toBe(false);
    lose();
    expect(ledger.isInCooldown('pool1', t0 + 100_000)).toBe(true); // 2 min after the second loss
    expect(ledger.isInCooldown('pool1', t0 + 125_000)).toBe(false);
    ledger.openPosition('pool1', null, null, 1.0, [], 't2');
    ledger.closeAll('pool1', 1.1, 'take-profit', 't3');
    lose();
    expect(ledger.isInCooldown('pool1', t0 + 70_000)).toBe(false); // streak reset: back to 1 min
  });

  test('a win does not trigger cooldown', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 }, 60_000);
    ledger.openPosition('pool1', null, null, 1.0, [], 't0');
    ledger.closeAll('pool1', 1.1, 'take-profit', 't1');
    expect(ledger.isInCooldown('pool1')).toBe(false);
  });

  test('closing a pool with no open position is a no-op', () => {
    const ledger = new PaperLedger();
    expect(ledger.closeAll('ghost', 1, 'manual', 't0')).toBeNull();
  });

  test('stats computes win rate, realized/unrealized PnL, and drawdown', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 });
    ledger.openPosition('p1', null, null, 1.0, [], 't0');
    ledger.closeAll('p1', 1.2, 'take-profit', 't1'); // +0.2
    ledger.openPosition('p2', null, null, 1.0, [], 't1');
    ledger.closeAll('p2', 0.8, 'stop-loss', 't2'); // -0.2
    ledger.openPosition('p3', null, null, 1.0, [], 't2');

    const stats = ledger.stats({ p3: 1.05 });
    expect(stats.closedCount).toBe(2);
    expect(stats.winRate).toBeCloseTo(0.5, 5);
    expect(stats.realized).toBeCloseTo(0, 5);
    expect(stats.unrealized).toBeCloseTo(0.05, 5);
    expect(stats.maxDrawdown).toBeCloseTo(0.2, 5);
    expect(stats.feesPaid).toBeCloseTo(0, 10);
  });

  test('toCsv emits a header and one row per closed trade', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 });
    ledger.openPosition('p1', null, 'SYM', 1.0, [], 't0');
    ledger.closeAll('p1', 1.1, 'take-profit', 't1');
    const lines = ledger.toCsv().split('\n');
    expect(lines[0]).toContain('pool,symbol');
    expect(lines[0]).toContain('fees');
    expect(lines.length).toBe(2);
  });
});

describe('PaperLedger fee/tax accounting (the actual fix)', () => {
  test('default swap fee (0.3%) drags PnL below the raw price delta', () => {
    const ledger = new PaperLedger({ size: 1 }); // default swapFeePct: 0.003
    ledger.openPosition('pool1', null, null, 1.0, [], 't0');
    const trade = ledger.closeAll('pool1', 1.1, 'take-profit', 't1');
    // Raw delta would be +0.1; fee on both legs eats into it.
    expect(trade!.pnl).toBeLessThan(0.1);
    expect(trade!.pnl).toBeGreaterThan(0.09);
    expect(trade!.fees).toBeGreaterThan(0);
  });

  test('a flat price still loses money to fees alone (round-trip cost)', () => {
    const ledger = new PaperLedger({ size: 1 });
    ledger.openPosition('pool1', null, null, 1.0, [], 't0');
    const trade = ledger.closeAll('pool1', 1.0, 'manual', 't1');
    expect(trade!.pnl).toBeLessThan(0);
    expect(trade!.fees).toBeGreaterThan(0);
  });

  test('transfer tax on a Token-2022 position adds to the fee drag beyond the swap fee alone', () => {
    const noTax = new PaperLedger({ size: 1, swapFeePct: 0.003 });
    noTax.openPosition('p', null, null, 1.0, [], 't0', 0);
    const noTaxTrade = noTax.closeAll('p', 1.0, 'manual', 't1');

    const withTax = new PaperLedger({ size: 1, swapFeePct: 0.003 });
    withTax.openPosition('p', null, null, 1.0, [], 't0', 0.02); // 2% transfer tax
    const taxedTrade = withTax.closeAll('p', 1.0, 'manual', 't1');

    expect(taxedTrade!.pnl).toBeLessThan(noTaxTrade!.pnl);
  });

  test('unrealized PnL also reflects the exit fee that would be paid on close', () => {
    const ledger = new PaperLedger({ size: 1 });
    ledger.openPosition('p', null, null, 1.0, [], 't0');
    const stats = ledger.stats({ p: 1.0 }); // flat price, still open
    expect(stats.unrealized).toBeLessThan(0); // fee drag even with no price movement
  });
});

describe('PaperLedger paper bankroll', () => {
  test('defaults to a 1000 starting balance', () => {
    const ledger = new PaperLedger();
    expect(ledger.balance).toBe(1000);
  });

  test('startingBalance is configurable', () => {
    const ledger = new PaperLedger({ startingBalance: 5 });
    expect(ledger.balance).toBe(5);
  });

  test('opening a position deducts the gross size from the balance', () => {
    const ledger = new PaperLedger({ size: 1, startingBalance: 10 });
    ledger.openPosition('p1', null, null, 1.0, [], 't0');
    expect(ledger.balance).toBe(9);
  });

  test('closing a position credits back the net exit value', () => {
    const ledger = new PaperLedger({ size: 1, startingBalance: 10, swapFeePct: 0 });
    ledger.openPosition('p1', null, null, 1.0, [], 't0');
    const trade = ledger.closeAll('p1', 1.1, 'take-profit', 't1');
    expect(ledger.balance).toBeCloseTo(10 + trade!.pnl, 10);
  });

  test('canAfford reflects the current balance against the configured trade size', () => {
    const ledger = new PaperLedger({ size: 1, startingBalance: 0.5 });
    expect(ledger.canAfford()).toBe(false);
    ledger.balance = 1;
    expect(ledger.canAfford()).toBe(true);
  });

  test('stats reports cash balance and mark-to-market equity', () => {
    const ledger = new PaperLedger({ size: 1, startingBalance: 10, swapFeePct: 0 });
    ledger.openPosition('p1', null, null, 1.0, [], 't0');
    const stats = ledger.stats({ p1: 1.1 });
    expect(stats.balance).toBe(9);
    // 9 cash + (1 size + 0.1 unrealized gain) open value = 10.1
    expect(stats.equity).toBeCloseTo(10.1, 10);
  });

  test('equity with no open positions equals the cash balance', () => {
    const ledger = new PaperLedger({ startingBalance: 7 });
    expect(ledger.stats({}).equity).toBe(7);
  });
});

describe('PaperLedger peak on close', () => {
  test('a close carries the high over entry, counting the exit price', () => {
    const ledger = new PaperLedger({ size: 1, swapFeePct: 0 });
    ledger.openPosition('pool1', 'mint1', 'SYM', 1.0, [], 't0');
    ledger.open.get('pool1')!.highWaterPrice = 1.3;
    expect(ledger.closeAll('pool1', 1.1, 'manual', 't1')?.peakPct).toBeCloseTo(30, 9);
    ledger.openPosition('pool2', 'mint2', 'SYM', 1.0, [], 't0');
    expect(ledger.closeAll('pool2', 1.4, 'manual', 't1')?.peakPct).toBeCloseTo(40, 9);
  });
});
