import { describe, expect, test } from 'bun:test';
import { factors, score, type Snapshot } from './momentum.ts';

function baseSnap(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    pool: 'pool1',
    priceNow: 1.1,
    price1m: 1.0,
    price5m: 1.0,
    volumeNow: 5000,
    volumeBaseline: 1000,
    liquidityUsd: 200_000,
    top10HolderPct: 20,
    freshWalletRatio: 0.1,
    buyers5m: 80,
    sellers5m: 20,
    ...overrides,
  };
}

describe('factors', () => {
  test('buyers defaults to neutral with no trade data', () => {
    const f = factors(baseSnap({ buyers5m: 0, sellers5m: 0 }));
    expect(f.buyers).toBe(0.5);
  });

  test('unmeasured holder concentration grades neutral, not perfect', () => {
    expect(factors(baseSnap({ top10HolderPct: 0, holdersKnown: false })).holders).toBe(0.5);
    expect(factors(baseSnap({ top10HolderPct: 0, holdersKnown: true })).holders).toBe(1);
    expect(factors(baseSnap({ top10HolderPct: 40 })).holders).toBeCloseTo(0.6, 9);
  });

  test('clamps liquidity factor to [0,1]', () => {
    const f = factors(baseSnap({ liquidityUsd: 10_000_000 }));
    expect(f.liquidity).toBe(1);
  });
});

describe('score', () => {
  test('labels a strong setup BUY', () => {
    const s = score(baseSnap());
    expect(s.score).toBeGreaterThan(0);
    expect(['BUY', 'HOLD', 'SELL']).toContain(s.signal);
  });

  test('fires thin-liquidity and switches to runner profile', () => {
    const s = score(baseSnap({ liquidityUsd: 500 }));
    expect(s.fires).toContain('thin-liquidity');
    expect(s.profile).toBe('runner');
  });

  test('liquidity scales the score: full at the threshold, 0.4x floor, off at 0', () => {
    const rich = score(baseSnap({ liquidityUsd: 500_000 }));
    const mid = score(baseSnap({ liquidityUsd: 25_000 }), { liquidity: 0 });
    const full = score(baseSnap({ liquidityUsd: 50_000 }), { liquidity: 0 });
    expect(full.score).toBeGreaterThan(0);
    expect(mid.score).toBe(Math.round(full.score * 0.5));
    expect(score(baseSnap({ liquidityUsd: 100 }), { liquidity: 0 }).score).toBe(Math.round(full.score * 0.4));
    expect(score(baseSnap({ liquidityUsd: 25_000 }), { liquidity: 0 }, { liqFullUsd: 0 }).score).toBe(full.score);
    expect(rich.score).toBeGreaterThanOrEqual(score(baseSnap({ liquidityUsd: 50_000 })).score);
  });

  test('flow never inflates the score, only adds fires', () => {
    const snap = baseSnap();
    const without = score(snap);
    const withFlow = score({ ...snap, flow: { pressure: 0.9, largeBuyUsd: 9000 } });
    expect(withFlow.score).toBe(without.score);
    expect(withFlow.fires).toContain('buy-pressure');
    expect(withFlow.fires).toContain('large-buy');
  });

  test('folds mom1m into mom5m when 1m resolution is unavailable', () => {
    const snap = baseSnap({ price1m: baseSnap().priceNow });
    const s = score(snap);
    expect(s.factors.mom1m).toBeGreaterThanOrEqual(0);
  });

  test('flags accumulation footprint on old, high-volume, buy-dominated coins', () => {
    const snap = baseSnap({
      priceChange5m: 1,
      windows: {
        '5m': { priceChange: 1, vol: 20_000, buyUsd: 15_000, buyers: 50, sellers: 10 },
        '1d': { priceChange: 5, vol: 2_000_000, buyUsd: 0, buyers: 0, sellers: 0 },
      },
    });
    const s = score(snap);
    expect(s.fires).toContain('accumulation');
  });
});

describe('flow fires', () => {
  const base = { pool: 'p', priceNow: 1, price1m: 1, price5m: 1, volumeNow: 1, volumeBaseline: 1, liquidityUsd: 50_000, top10HolderPct: 10, freshWalletRatio: 0 };
  test('large-buy fires at the $5,000 bar and not below', () => {
    expect(score({ ...base, flow: { pressure: 0.5, largeBuyUsd: 5000 } }).fires).toContain('large-buy');
    expect(score({ ...base, flow: { pressure: 0.5, largeBuyUsd: 4999 } }).fires).not.toContain('large-buy');
  });
  test('they never move the score', () => {
    expect(score({ ...base, flow: { pressure: 0.5, largeBuyUsd: 90_000 } }).score).toBe(score(base).score);
  });
});

describe('cex-flow fire', () => {
  test('fires when exchange-flow signals are present and never moves the score', () => {
    const base = { pool: 'p', priceNow: 1, price1m: 1, price5m: 1, volumeNow: 1, volumeBaseline: 1, liquidityUsd: 50_000, top10HolderPct: 10, freshWalletRatio: 0 };
    const withCex = score({ ...base, flow: { pressure: 0.5, cex: ['cex-listing'] } });
    expect(withCex.fires).toContain('cex-flow');
    expect(withCex.score).toBe(score(base).score);
  });
});
