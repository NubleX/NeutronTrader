import { describe, expect, test } from 'bun:test';
import { jupiterPrices, parseJupiterPrices } from './jupiter.ts';
import { createGovernor, SOURCE_LIMITS } from './governor.ts';

describe('parseJupiterPrices', () => {
  test('keeps valid entries, drops garbage', () => {
    const m = parseJupiterPrices({
      A: { usdPrice: 1.5, liquidity: 1000 },
      B: { usdPrice: 2 },
      C: { usdPrice: -1 },
      D: null,
      E: { usdPrice: 'x' },
    });
    expect([...m.keys()]).toEqual(['A', 'B']);
    expect(m.get('B')).toEqual({ usdPrice: 2, liquidity: null });
  });
  test('non-object input gives an empty map', () => {
    expect(parseJupiterPrices(null).size).toBe(0);
    expect(parseJupiterPrices('x').size).toBe(0);
  });
});

describe('jupiterPrices', () => {
  test('chunks by 50 ids and merges', async () => {
    const saved = process.env.JUPITER_API_KEY;
    process.env.JUPITER_API_KEY = 'k';
    try {
      const urls: string[] = [];
      const gov = createGovernor({
        limits: { ...SOURCE_LIMITS, jupiter: { perMin: 60, burst: 5 } },
        fetchImpl: async (url) => {
          urls.push(url);
          const ids = new URL(url).searchParams.get('ids')!.split(',');
          return new Response(JSON.stringify(Object.fromEntries(ids.map((id) => [id, { usdPrice: 1, liquidity: 5 }]))));
        },
      });
      const mints = Array.from({ length: 120 }, (_, i) => `m${i}`);
      const out = await jupiterPrices(mints, 5000, gov);
      expect(urls).toHaveLength(3);
      expect(out.size).toBe(120);
    } finally {
      if (saved !== undefined) process.env.JUPITER_API_KEY = saved;
      else delete process.env.JUPITER_API_KEY;
    }
  });
  test('cooling source returns what it has without throwing', async () => {
    const saved = process.env.JUPITER_API_KEY;
    process.env.JUPITER_API_KEY = 'k';
    try {
      const gov = createGovernor({ fetchImpl: async () => new Response('{}') });
      gov.cool('jupiter', 60_000);
      expect((await jupiterPrices(['a'], 5000, gov)).size).toBe(0);
    } finally {
      if (saved !== undefined) process.env.JUPITER_API_KEY = saved;
      else delete process.env.JUPITER_API_KEY;
    }
  });
});
