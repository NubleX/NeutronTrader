import { describe, expect, test } from 'bun:test';
import { arbFromPairs, buildAggregate } from './aggregator.ts';
import type { Snapshot } from '../signals/momentum.ts';

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    pool: 'p', tokenMint: 'M', symbol: 'T', priceNow: 1, price1m: 1, price5m: 1,
    volumeNow: 1, volumeBaseline: 1, liquidityUsd: 10_000, top10HolderPct: 0, freshWalletRatio: 0,
    ...over,
  };
}

describe('buildAggregate', () => {
  test('null when no sources', () => {
    expect(buildAggregate('M', [], null)).toBeNull();
  });
  test('dex-only: best is the dex pair, dexPool is its address, no spread', () => {
    const a = buildAggregate('M', [snap({ pool: 'dexPool', source: 'dex' })], null)!;
    expect(a.best.pool).toBe('dexPool');
    expect(a.dexPool).toBe('dexPool');
    expect(a.priceSpreadPct).toBeNull();
  });
  test('two sources: spread is measured, best is the higher-liquidity one', () => {
    const a = buildAggregate(
      'M',
      [snap({ pool: 'dexPool', priceNow: 1.0, liquidityUsd: 5_000 })],
      snap({ pool: 'M', source: 'birdeye', priceNow: 1.1, liquidityUsd: 9_000 }),
    )!;
    expect(a.best.source).toBe('birdeye');
    expect(a.dexPool).toBe('dexPool');
    expect(a.priceSpreadPct).toBeCloseTo(10, 5);
  });
});

describe('buildAggregate extraPrices', () => {
  const dex = [snap({ pool: 'dexPool', priceNow: 1.0, liquidityUsd: 5_000 })];
  test('extra peers widen the spread and shift the median but never become best', () => {
    const a = buildAggregate('M', dex, null, [1.2, 1.1])!;
    expect(a.consensusPrice).toBeCloseTo(1.1, 9);
    expect(a.priceSpreadPct).toBeCloseTo(20, 5);
    expect(a.best.pool).toBe('dexPool');
    expect(a.sources).toHaveLength(1);
    expect(a.dexPool).toBe('dexPool');
    expect(a.extraPriceCount).toBe(2);
  });
  test('invalid extras are ignored; no snapshot source and extras only still yields null', () => {
    const a = buildAggregate('M', dex, null, [0, -1, NaN])!;
    expect(a.extraPriceCount).toBe(0);
    expect(a.priceSpreadPct).toBeNull();
    expect(buildAggregate('M', [], null, [1.5])).toBeNull();
  });
});

describe('arbFromPairs', () => {
  test('null when fewer than two liquid pairs', () => {
    expect(arbFromPairs('M', [snap()])).toBeNull();
    expect(arbFromPairs('M', [snap({ pool: 'a' }), snap({ pool: 'b', liquidityUsd: 10 })])).toBeNull();
  });
  test('null below the 2% threshold', () => {
    expect(arbFromPairs('M', [snap({ pool: 'a', priceNow: 1 }), snap({ pool: 'b', priceNow: 1.01 })])).toBeNull();
  });
  test('reports cheapest, priciest and spread', () => {
    const arb = arbFromPairs('M', [snap({ pool: 'a', priceNow: 1 }), snap({ pool: 'b', priceNow: 1.1 })])!;
    expect(arb.cheapest.pool).toBe('a');
    expect(arb.priciest.pool).toBe('b');
    expect(arb.spreadPct).toBeCloseTo(10, 5);
  });
});
