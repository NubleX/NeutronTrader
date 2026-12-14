import { describe, expect, test } from 'bun:test';
import { SourceCoolingError } from '../data/governor.ts';
import { HyperliquidInfo, parseBook, patientPost, parsePerpCtxs, parseSpotMarkets } from './hyperliquid.ts';

describe('hyperliquid parsers', () => {
  test('perp contexts pair universe and ctx by index and drop delisted coins', () => {
    const raw = [
      { universe: [{ name: 'BTC', maxLeverage: 40 }, { name: 'OLD', maxLeverage: 3, isDelisted: true }, { name: 'SOL', maxLeverage: 20 }] },
      [
        { funding: '0.0000125', premium: '0.0001', markPx: '100000', oraclePx: '99990', openInterest: '41573.5', dayNtlVlm: '527864477.1' },
        { funding: '0.01', markPx: '1' },
        { funding: '-0.0000067', markPx: '150.5', openInterest: '10', dayNtlVlm: '5' },
      ],
    ];
    const p = parsePerpCtxs(raw);
    expect(p.map((x) => x.coin)).toEqual(['BTC', 'SOL']);
    expect(p[0]!.fundingPerHour).toBe(0.0000125);
    expect(p[1]!.fundingPerHour).toBe(-0.0000067);
    expect(p[1]!.markPx).toBe(150.5);
  });

  test('spot markets resolve token indexes to names', () => {
    const raw = [
      { tokens: [{ index: 0, name: 'USDC' }, { index: 197, name: 'UBTC' }], universe: [{ name: '@142', tokens: [197, 0], index: 142 }] },
      [{ coin: '@142', markPx: '100100', dayNtlVlm: '1234' }],
    ];
    expect(parseSpotMarkets(raw)).toEqual([{ name: '@142', base: 'UBTC', quote: 'USDC', markPx: 100100, dayNtlVlm: 1234 }]);
  });

  test('book levels parse and empty levels are dropped', () => {
    const b = parseBook({ coin: 'BTC', levels: [[{ px: '99', sz: '2', n: 1 }, { px: '0', sz: '1', n: 1 }], [{ px: '101', sz: '1', n: 1 }]] });
    expect(b).toEqual({ bids: [{ px: 99, sz: 2 }], asks: [{ px: 101, sz: 1 }] });
    expect(parseBook({})).toBeNull();
  });

  test('fundingSince pages from the last point until a short page', async () => {
    const calls: number[] = [];
    const info = new HyperliquidInfo(async (body) => {
      const start = body.startTime as number;
      calls.push(start);
      const n = calls.length === 1 ? 500 : 3;
      return Array.from({ length: n }, (_, i) => ({ coin: 'BTC', fundingRate: '0.00001', premium: '0', time: start + i * 3_600_000 }));
    });
    const pts = await info.fundingSince('BTC', 0, Number.MAX_SAFE_INTEGER);
    expect(pts).toHaveLength(503);
    expect(calls).toEqual([0, 499 * 3_600_000 + 1]);
  });
});

describe('patientPost', () => {
  test('waits out a budget refusal and retries; other errors pass through', async () => {
    let n = 0;
    const waits: number[] = [];
    const post = patientPost(async () => {
      n++;
      if (n < 3) throw new SourceCoolingError('hyperliquid', 'budget', 1500);
      return 'ok';
    }, 5, async (ms) => void waits.push(ms));
    expect(await post({})).toBe('ok');
    expect(waits).toEqual([1500, 1500]);
    const bad = patientPost(async () => {
      throw new Error('boom');
    }, 5, async () => undefined);
    await expect(bad({})).rejects.toThrow('boom');
  });
});
