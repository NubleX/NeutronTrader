import { describe, expect, test } from 'bun:test';
import { normalizeGecko, normalizeDex, curate, chunk, geckoPoolsMulti, dexTokensBatch } from './marketSources.ts';
import { createGovernor, SOURCE_LIMITS } from './governor.ts';

function geckoItem(overrides: Record<string, unknown> = {}): Parameters<typeof normalizeGecko>[0] {
  return {
    attributes: {
      address: 'poolAddr1',
      name: 'OLD / SOL',
      fdv_usd: '10000000',
      pool_created_at: new Date(Date.now() - 100 * 86_400_000).toISOString(),
      base_token_price_usd: '1.5',
      reserve_in_usd: '500000',
      price_change_percentage: { m5: '1', h1: '2', h6: '3', h24: '4' },
      volume_usd: { m5: '1000', h1: '5000', h6: '10000', h24: '50000' },
      transactions: { m5: { buys: 10, sells: 5, buyers: 8, sellers: 4 } },
      ...((overrides.attributes as object) ?? {}),
    },
    relationships: (overrides.relationships as object) ?? {
      base_token: { data: { id: 'solana_mint1' } },
      dex: { data: { id: 'raydium' } },
    },
  } as Parameters<typeof normalizeGecko>[0];
}

describe('normalizeGecko', () => {
  test('extracts the dex id from relationships.dex - previously always null/-', () => {
    const snap = normalizeGecko(geckoItem());
    expect(snap.dex).toBe('raydium');
  });

  test('missing dex relationship falls back to null, not a crash', () => {
    const snap = normalizeGecko(geckoItem({ relationships: { base_token: { data: { id: 'solana_mint1' } } } }));
    expect(snap.dex).toBeNull();
  });

  test('strips the solana_ prefix from the token mint', () => {
    const snap = normalizeGecko(geckoItem());
    expect(snap.tokenMint).toBe('mint1');
  });

  test('throws on a zero/missing price so the caller can skip it, not silently fabricate a row', () => {
    expect(() => normalizeGecko(geckoItem({ attributes: { base_token_price_usd: '0' } }))).toThrow();
  });

  test('rejects an item whose base token is not the tracked one (AAVE / GHOSTCAT priced GHOSTCAT at $155)', () => {
    expect(normalizeGecko(geckoItem(), 'mint1').tokenMint).toBe('mint1');
    expect(() => normalizeGecko(geckoItem(), 'GHOSTCAT')).toThrow(/tracked token/);
  });

  test('without an expected mint, a SOL or stablecoin base is rejected', () => {
    const base = (id: string) => geckoItem({ relationships: { base_token: { data: { id: `solana_${id}` } } } });
    expect(() => normalizeGecko(base('So11111111111111111111111111111111111111112'))).toThrow(/tracked token/);
    expect(() => normalizeGecko(base('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'))).toThrow(/tracked token/);
    expect(normalizeGecko(base('mint2')).tokenMint).toBe('mint2');
  });
});

describe('normalizeDex', () => {
  test('reads dexId directly (DexScreener always provides it)', () => {
    const snap = normalizeDex({ pairAddress: 'p1', priceUsd: '1', dexId: 'meteora', baseToken: { address: 'm1', symbol: 'X' } });
    expect(snap.dex).toBe('meteora');
  });
});

describe('curate (regression guard around the normalizeGecko fix)', () => {
  test('a dex-tagged snapshot is still properly gated by volume - dex presence does not bypass curate()', () => {
    const snap = normalizeGecko(geckoItem());
    expect(curate([snap])).toHaveLength(0); // vol24 here is 50000, below the 200k default minVol24
  });

  test('curate is permissive on dex (never excludes solely for a missing dex id)', () => {
    const snap = normalizeGecko(geckoItem({ attributes: { volume_usd: { h24: '500000' } }, relationships: { base_token: { data: { id: 'solana_mint1' } } } }));
    expect(curate([snap])).toHaveLength(1);
  });
});

function fakeGov(respond: (url: string) => Response, limits = SOURCE_LIMITS) {
  const urls: string[] = [];
  const gov = createGovernor({
    limits,
    fetchImpl: async (url) => {
      urls.push(url);
      return respond(url);
    },
  });
  return { gov, urls };
}

describe('chunk', () => {
  test('splits into groups of at most size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 30)).toEqual([]);
  });
});

describe('geckoPoolsMulti', () => {
  const body = (n: number) =>
    JSON.stringify({ data: Array.from({ length: n }, (_, i) => geckoItem({ attributes: { address: `pool${i}` } })) });

  test('31 pools -> two calls, results concatenated', async () => {
    const pools = Array.from({ length: 31 }, (_, i) => `p${i}`);
    const { gov, urls } = fakeGov(() => new Response(body(2)));
    const snaps = await geckoPoolsMulti(pools, 5000, gov);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('/pools/multi/p0,p1,');
    expect(urls[0]!.split('/multi/')[1]!.split(',')).toHaveLength(30);
    expect(snaps).toHaveLength(4);
  });

  test('empty or missing data is "no data this cycle", not an error', async () => {
    const { gov } = fakeGov(() => new Response(JSON.stringify({})));
    expect(await geckoPoolsMulti(['a'], 5000, gov)).toEqual([]);
    const { gov: gov2 } = fakeGov(() => new Response(JSON.stringify({ data: [] })));
    expect(await geckoPoolsMulti(['a'], 5000, gov2)).toEqual([]);
  });

  test('an item whose base token is not the pool\'s tracked mint is skipped', async () => {
    const { gov } = fakeGov(() => new Response(JSON.stringify({ data: [geckoItem({ attributes: { address: 'a' } }), geckoItem({ attributes: { address: 'b' } })] })));
    const snaps = await geckoPoolsMulti(['a', 'b'], 5000, gov, new Map([['a', 'mint1'], ['b', 'otherMint']]));
    expect(snaps.map((s) => s.pool)).toEqual(['a']);
  });

  test('a malformed item is skipped, the rest are kept', async () => {
    const bad = { attributes: { address: 'x', base_token_price_usd: '0' } };
    const { gov } = fakeGov(() => new Response(JSON.stringify({ data: [bad, geckoItem()] })));
    expect(await geckoPoolsMulti(['a', 'b'], 5000, gov)).toHaveLength(1);
  });

  test('cooling mid-way returns the partial result instead of throwing', async () => {
    const saved = process.env.COINGECKO_API_KEY;
    delete process.env.COINGECKO_API_KEY;
    try {
      const pools = Array.from({ length: 31 }, (_, i) => `p${i}`);
      const { gov, urls } = fakeGov(() => new Response(body(1)), { ...SOURCE_LIMITS, gecko: { perMin: 1, burst: 1 } });
      const snaps = await geckoPoolsMulti(pools, 5000, gov);
      expect(urls).toHaveLength(1);
      expect(snaps).toHaveLength(1);
    } finally {
      if (saved !== undefined) process.env.COINGECKO_API_KEY = saved;
    }
  });

  test('falls over to CoinGecko when GeckoTerminal is cooling', async () => {
    const saved = process.env.COINGECKO_API_KEY;
    process.env.COINGECKO_API_KEY = 'test-key';
    try {
      const pools = Array.from({ length: 31 }, (_, i) => `p${i}`);
      const { gov, urls } = fakeGov(() => new Response(body(1)), { ...SOURCE_LIMITS, gecko: { perMin: 1, burst: 1 } });
      const snaps = await geckoPoolsMulti(pools, 5000, gov);
      expect(urls).toHaveLength(2);
      expect(urls[0]).toContain('api.geckoterminal.com');
      expect(urls[1]).toContain('coingecko.com/api/v3/onchain');
      expect(snaps).toHaveLength(2);
    } finally {
      if (saved === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = saved;
    }
  });

  test('no pools -> no network call', async () => {
    const { gov, urls } = fakeGov(() => new Response('{}'));
    expect(await geckoPoolsMulti([], 5000, gov)).toEqual([]);
    expect(urls).toHaveLength(0);
  });
});

describe('dexTokensBatch', () => {
  const pair = (mint: string, addr: string) => ({
    pairAddress: addr, priceUsd: '1', baseToken: { address: mint, symbol: 'T' }, dexId: 'raydium',
    liquidity: { usd: 1000 }, volume: {}, priceChange: {}, txns: {},
  });

  test('groups pairs by base token mint, keeps response order', async () => {
    const { gov, urls } = fakeGov(() => new Response(JSON.stringify([pair('A', 'a1'), pair('B', 'b1'), pair('A', 'a2')])));
    const m = await dexTokensBatch(['A', 'B'], 5000, gov);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/tokens/v1/solana/A,B');
    expect(m.get('A')!.map((s) => s.pool)).toEqual(['a1', 'a2']);
    expect(m.get('B')!.map((s) => s.pool)).toEqual(['b1']);
  });

  test('non-array body gives an empty map', async () => {
    const { gov } = fakeGov(() => new Response(JSON.stringify({ oops: true })));
    expect((await dexTokensBatch(['A'], 5000, gov)).size).toBe(0);
  });
});
