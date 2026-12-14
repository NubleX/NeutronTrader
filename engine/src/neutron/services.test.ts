import { describe, expect, test } from 'bun:test';
import { createGovernor } from '../data/governor.ts';
import type { PerpCtx } from '../carry/hyperliquid.ts';
import { carryRows } from './carryService.ts';
import { RoutesService } from './routesService.ts';
import lifiFixture from '../routes/fixtures/lifi.json';

const perp = (coin: string, vol: number, rate: number): PerpCtx => ({ coin, maxLeverage: 20, fundingPerHour: rate, premium: 0, markPx: 10, oraclePx: 10, openInterest: 5, dayNtlVlm: vol });

describe('carryRows', () => {
  test('top by volume with APR from the hourly rate', () => {
    const rows = carryRows([perp('A', 5, 0.0000125), perp('B', 50, -0.00001), perp('C', 1, 0.0001)], 2);
    expect(rows.map((r) => r.coin)).toEqual(['B', 'A']);
    expect(rows[1]!.aprPct).toBeCloseTo(10.95);
    expect(rows[0]!.openInterestUsd).toBe(50);
  });
});

describe('RoutesService', () => {
  const gov = createGovernor({ usagePath: null });
  test('validates chains and size', async () => {
    const svc = new RoutesService(gov, async () => new Response('{}'));
    await expect(svc.quote({ from: 'base', to: 'base', sizeUsd: 100 })).rejects.toThrow();
    await expect(svc.quote({ from: 'mars', to: 'base', sizeUsd: 100 })).rejects.toThrow();
    await expect(svc.quote({ from: 'ethereum', to: 'base', sizeUsd: 0 })).rejects.toThrow();
  });
  test('scores parsed quotes and reports misses without network', async () => {
    const svc = new RoutesService(gov, async (url) => (url.startsWith('https://li.quest') ? new Response(JSON.stringify(lifiFixture)) : new Response('nope', { status: 503 })));
    (svc as unknown as { hacks: unknown[]; hacksAt: number }).hacks = [{ name: 'x', date: 0, amountUsd: 0, classification: '', technique: '', bridgeHack: false }];
    (svc as unknown as { hacksAt: number }).hacksAt = Date.now();
    const a = await svc.quote({ from: 'ethereum', to: 'base', sizeUsd: 100, sources: ['lifi', 'relay', 'across'] });
    expect(a.misses.map((m) => m.source).sort()).toEqual(['across', 'relay']);
    expect(a.quotes).toHaveLength(1);
    expect(typeof a.quotes[0]!.risk.score).toBe('number');
    expect(a.best?.source).toBe('lifi');
    expect(a.safe?.source).toBe('lifi');
  });
});
