import { describe, expect, test } from 'bun:test';
import { DEFAULT_FILTERS, DexLedgerFeed, isUsableSnapshot, ledgerRows, ledgerVenues, parsePairs, type LedgerPair, type LedgerSnapshot } from './dexLedger.ts';

const pair = (dex: string, priceUsd: number, over: Partial<LedgerPair> = {}): LedgerPair => ({
  dex,
  pair: `${dex}-pair`,
  quote: 'SOL',
  quoteMint: 'So11111111111111111111111111111111111111112',
  priceUsd,
  liquidityUsd: 50_000,
  baseLiquidityUsd: 25_000,
  quoteLiquidityUsd: 25_000,
  volume24hUsd: 5_000,
  ...over,
});

const snapshot: LedgerSnapshot = {
  updatedAt: 1,
  tokens: [
    { mint: 'A', symbol: 'AAA', name: '', verified: true, pairs: [pair('orca', 1.0), pair('meteora', 1.03), pair('raydium', 1.01)] },
    { mint: 'B', symbol: 'BBB', name: '', verified: false, pairs: [pair('orca', 2.0), pair('raydium', 2.2, { quote: 'USDC' })] },
    { mint: 'C', symbol: 'CCC', name: '', verified: true, pairs: [pair('orca', 5.0)] },
    { mint: 'D', symbol: 'DDD', name: '', verified: true, pairs: [pair('orca', 1.0), pair('meteora', 9.0, { liquidityUsd: 50, baseLiquidityUsd: 25, quoteLiquidityUsd: 25 })] },
  ],
};

describe('ledgerRows', () => {
  test('ranks by gap between the cheapest and dearest venue', () => {
    const rows = ledgerRows(snapshot, DEFAULT_FILTERS);
    expect(rows.map((r) => r.symbol)).toEqual(['BBB', 'AAA']);
    expect(rows[0]!.gapPct).toBeCloseTo(10);
    expect(rows[1]!).toMatchObject({ buy: { dex: 'orca' }, sell: { dex: 'meteora' }, pools: 3, venues: 3, liquidityUsd: 150_000 });
  });

  test('drops single-venue tokens and thin pools below the liquidity floor', () => {
    const symbols = ledgerRows(snapshot, DEFAULT_FILTERS).map((r) => r.symbol);
    expect(symbols).not.toContain('CCC');
    expect(symbols).not.toContain('DDD'); // its 9.0 price is a $50 pool
    expect(ledgerRows(snapshot, { ...DEFAULT_FILTERS, minLiquidityUsd: 10 }).map((r) => r.symbol)[0]).toBe('DDD');
  });

  test('judges a pool by its thinner side and drops pools nobody trades (the TRUMP case)', () => {
    const trump: LedgerSnapshot = {
      updatedAt: 1,
      tokens: [
        {
          mint: 'T', symbol: 'TRUMP', name: '', verified: true,
          pairs: [
            pair('meteora', 1.6, { liquidityUsd: 5_867_560, baseLiquidityUsd: 3_630_000, quoteLiquidityUsd: 2_237_000, volume24hUsd: 2_826_925 }),
            pair('orca', 1.59, { liquidityUsd: 205_486, baseLiquidityUsd: 161_500, quoteLiquidityUsd: 43_900, volume24hUsd: 439_223 }),
            // $18.6k pool, but only ~$7k of SOL and $113 traded today: its $2.24 is not executable
            pair('meteora', 2.24, { liquidityUsd: 18_596, baseLiquidityUsd: 11_400, quoteLiquidityUsd: 7_196, volume24hUsd: 113 }),
          ],
        },
      ],
    };
    const [row] = ledgerRows(trump, DEFAULT_FILTERS);
    expect(row!.sell.priceUsd).toBe(1.6);
    expect(row!.gapPct).toBeLessThan(1);
    // With the volume filter off, depth alone already drops it.
    expect(ledgerRows(trump, { ...DEFAULT_FILTERS, minVolumeUsd: 0 })[0]!.sell.priceUsd).toBe(1.6);
  });

  test('applies quote, venue, gap and verified filters', () => {
    expect(ledgerRows(snapshot, { ...DEFAULT_FILTERS, quote: 'SOL' }).map((r) => r.symbol)).toEqual(['AAA']);
    expect(ledgerRows(snapshot, { ...DEFAULT_FILTERS, venue: 'raydium' }).map((r) => r.symbol)).toEqual(['BBB']);
    expect(ledgerRows(snapshot, { ...DEFAULT_FILTERS, minGapPct: 5 }).map((r) => r.symbol)).toEqual(['BBB']);
    expect(ledgerRows(snapshot, { ...DEFAULT_FILTERS, verifiedOnly: true }).map((r) => r.symbol)).toEqual(['AAA']);
  });

  test('limits to ten rows and handles no snapshot', () => {
    const many: LedgerSnapshot = {
      updatedAt: 1,
      tokens: Array.from({ length: 15 }, (_, i) => ({ mint: `M${i}`, symbol: `T${i}`, name: '', verified: true, pairs: [pair('orca', 1), pair('meteora', 1 + i / 100)] })),
    };
    expect(ledgerRows(many, DEFAULT_FILTERS)).toHaveLength(10);
    expect(ledgerRows(null, DEFAULT_FILTERS)).toEqual([]);
  });
});

describe('parsing and venues', () => {
  test('parsePairs keeps priced pairs where the token is the base', () => {
    const mint = 'So11111111111111111111111111111111111111112';
    const raw = [
      { baseToken: { address: mint }, pairAddress: '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj', dexId: 'raydium', priceUsd: '150.5', quoteToken: { symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }, liquidity: { usd: 1000, base: 4 }, volume: { h24: 9 }, txns: { h24: { buys: 2, sells: 3 } } },
      { baseToken: { address: 'other' }, pairAddress: '8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj', priceUsd: '1' },
      { baseToken: { address: mint }, pairAddress: 'bad', priceUsd: '1' },
    ];
    const pairs = parsePairs(mint, raw);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ dex: 'raydium', quote: 'USDC', priceUsd: 150.5, baseLiquidityUsd: 602, quoteLiquidityUsd: 398, txns24h: 5 });
    expect(ledgerVenues(snapshot)).toEqual(['meteora', 'orca', 'raydium']);
    expect(isUsableSnapshot(snapshot)).toBe(true);
    expect(isUsableSnapshot({ updatedAt: 1, tokens: snapshot.tokens.slice(2) })).toBe(false);
  });
});

describe('DexLedgerFeed', () => {
  test('takes the shared feed when it has venues, falls back to a local build when it has none', async () => {
    const usable: LedgerSnapshot = { updatedAt: 5, tokens: ['A', 'B', 'C'].map((m) => ({ mint: m, symbol: m, name: '', verified: true, pairs: [pair('orca', 1), pair('meteora', 1.1)] })) };
    const sockets: Array<{ onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: (() => void) | null; close(): void }> = [];
    const openSocket = () => {
      const s = { onmessage: null, onclose: null, onerror: null, close: () => undefined };
      sockets.push(s);
      return s;
    };
    const feed = new DexLedgerFeed({ openSocket, fetchJson: async () => [] });
    feed.touch();
    sockets[0]!.onmessage?.({ data: JSON.stringify(usable) });
    expect(feed.current().status.via).toBe('live feed');
    expect(feed.current().snapshot?.updatedAt).toBe(5);
    feed.stop();

    const feed2 = new DexLedgerFeed({ openSocket, fetchJson: async () => [] });
    feed2.touch();
    sockets[1]!.onmessage?.({ data: JSON.stringify({ updatedAt: 1, tokens: [], lastError: 'HTTP 429' }) });
    await Bun.sleep(5);
    expect(feed2.current().status.via).toBe('local');
    feed2.stop();
  });

  test('reconnects after the shared feed drops and stops the local build once it is back', async () => {
    const usable: LedgerSnapshot = { updatedAt: 9, tokens: ['A', 'B', 'C'].map((m) => ({ mint: m, symbol: m, name: '', verified: true, pairs: [pair('orca', 1), pair('meteora', 1.1)] })) };
    const sockets: Array<{ onmessage: ((e: { data: unknown }) => void) | null; onclose: (() => void) | null; onerror: (() => void) | null; close(): void }> = [];
    const openSocket = () => {
      const s = { onmessage: null, onclose: null, onerror: null, close: () => undefined };
      sockets.push(s);
      return s;
    };
    let localBuilds = 0;
    const feed = new DexLedgerFeed({ openSocket, fetchJson: async () => { localBuilds++; return []; }, retryMinMs: 10 });
    feed.touch();
    sockets[0]!.onmessage?.({ data: JSON.stringify(usable) });
    sockets[0]!.onclose?.(); // the shared feed drops
    await Bun.sleep(30);
    expect(localBuilds).toBeGreaterThan(0); // local build covers the gap
    expect(sockets.length).toBe(2); // and the feed tried the socket again
    sockets[1]!.onmessage?.({ data: JSON.stringify(usable) });
    expect(feed.current().status.via).toBe('live feed');
    expect((feed as unknown as { localTimer: unknown }).localTimer).toBeNull();
    feed.stop();
  });
});
