import { describe, expect, test } from 'bun:test';
import { cpBuy, cpSell, depthToMove, buyImpactPct, flip, WSOL, type Reserves } from './amm.ts';
import { decodeBase58, encodeBase58, isAddress } from './base58.ts';
import { AccountLoader, PoolReader, type RpcCall } from './reader.ts';
import { PoolService, parsePairs } from './lookup.ts';
import { decodeWhirlpool, WHIRLPOOL_PROGRAM } from './venues/whirlpool.ts';
import { decodeClmm, RAYDIUM_CLMM_PROGRAM, concentratedState } from './venues/raydium.ts';
import { decodeDlmmPair, dlmmBaseFeePct, dlmmRawPrice, DLMM_PROGRAM } from './venues/dlmm.ts';
import { CLMM_SOL_USDC, DLMM_SOL_USDC, WHIRLPOOL_SOL_USDC } from './venues/fixtures.test-data.ts';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const b = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'base64'));
// SOL/USDC was about 57.2 on every venue when the three fixtures were captured together.
const near = (x: number, want: number, tol = 0.01): boolean => Math.abs(x / want - 1) < tol;

describe('base58', () => {
  test('round-trips an address and rejects garbage', () => {
    expect(encodeBase58(Uint8Array.from(decodeBase58(WSOL)))).toBe(WSOL);
    expect(isAddress(USDC)).toBe(true);
    expect(isAddress('not-an-address-0OIl')).toBe(false);
  });
});

describe('constant-product maths', () => {
  const r: Reserves = { base: 1_000_000, quote: 1_000_000, quoteMint: USDC };
  test('a round trip loses about two fees', () => {
    const out = cpBuy(r, 1000, 0.3);
    const back = cpSell({ base: r.base - out, quote: r.quote + 1000 * 0.997, quoteMint: USDC }, out, 0.3);
    expect(back).toBeLessThan(1000);
    expect(back).toBeGreaterThan(1000 * 0.993);
  });
  test('depth to move the price 2% matches the impact of that buy', () => {
    const q = depthToMove(r, 2, 0.25);
    expect(buyImpactPct(r, q, 0.25)).toBeCloseTo(2, 6);
  });
  test('flip swaps the sides', () => {
    expect(flip(r, 'X')).toEqual({ base: 1_000_000, quote: 1_000_000, quoteMint: 'X' });
    expect(cpBuy(r, 0, 0)).toBe(0);
  });
});

describe('Orca Whirlpool', () => {
  const p = decodeWhirlpool(b(WHIRLPOOL_SOL_USDC))!;
  test('decodes mints, fee and price', () => {
    expect(p.mintA).toBe(WSOL);
    expect(p.mintB).toBe(USDC);
    expect(p.feePct).toBeCloseTo(0.04, 9);
    const price = (p.sqrtPrice / 2 ** 64) ** 2 * 10 ** (9 - 6);
    expect(near(price, 57.2)).toBe(true);
  });
});

describe('Raydium CLMM', () => {
  const p = decodeClmm(b(CLMM_SOL_USDC))!;
  test('decodes mints, decimals and an in-range virtual pool', () => {
    expect([p.mint0, p.mint1, p.decimals0, p.decimals1]).toEqual([WSOL, USDC, 9, 6]);
    const r = concentratedState(p.liquidity, p.sqrtPrice, p.mint0, p.mint1, WSOL)!;
    expect(near((r.quote / r.base) * 1e3, 57.2)).toBe(true);
    expect(concentratedState(p.liquidity, p.sqrtPrice, p.mint0, p.mint1, 'other')).toBeNull();
  });
});

describe('Meteora DLMM', () => {
  const p = decodeDlmmPair(b(DLMM_SOL_USDC))!;
  test('prices the active bin and reads the base fee', () => {
    expect([p.mintX, p.mintY]).toEqual([WSOL, USDC]);
    expect(near(dlmmRawPrice(p) * 1e3, 57.2)).toBe(true);
    expect(dlmmBaseFeePct(p)).toBeCloseTo(0.04, 9);
  });
});

// A fake RPC that serves fixture accounts and counts calls.
function fakeRpc(accounts: Record<string, { owner: string; data: Uint8Array }>): { rpc: RpcCall; calls: string[][] } {
  const calls: string[][] = [];
  const rpc = (async (method: string, params: unknown[]) => {
    expect(method).toBe('getMultipleAccounts');
    const keys = params[0] as string[];
    calls.push(keys);
    return { value: keys.map((k) => (accounts[k] ? { owner: accounts[k]!.owner, data: [Buffer.from(accounts[k]!.data).toString('base64'), 'base64'] } : null)) };
  }) as RpcCall;
  return { rpc, calls };
}

function mintAccount(decimals: number): Uint8Array {
  const d = new Uint8Array(82);
  d[44] = decimals;
  return d;
}

describe('PoolReader', () => {
  const accounts = {
    whirl: { owner: WHIRLPOOL_PROGRAM, data: b(WHIRLPOOL_SOL_USDC) },
    clmm: { owner: RAYDIUM_CLMM_PROGRAM, data: b(CLMM_SOL_USDC) },
    dlmm: { owner: DLMM_PROGRAM, data: b(DLMM_SOL_USDC) },
    [WSOL]: { owner: 'Token', data: mintAccount(9) },
    [USDC]: { owner: 'Token', data: mintAccount(6) },
  };

  test('reads three pool models to the same SOL price, priced from either side', async () => {
    const { rpc } = fakeRpc(accounts);
    const reader = new PoolReader(rpc);
    const [w, c, d] = await reader.readMany([{ address: 'whirl' }, { address: 'clmm' }, { address: 'dlmm' }]);
    expect(w!.venue).toBe('orca-whirlpool');
    expect(w!.baseMint).toBe(WSOL);
    for (const s of [w!, c!, d!]) expect(near(s.price, 57.2)).toBe(true);
    expect(c!.feePct).toBeNull(); // its AmmConfig is not on the fake chain: the fee is unknown, the price is not
    expect(w!.depthQuote).toBeGreaterThan(0);
    expect(d!.depthQuote).toBeNull();
    const inv = await reader.read('whirl', USDC);
    expect(near(inv!.price, 1 / 57.2)).toBe(true);
    expect(await reader.read('whirl', 'not-in-pool')).toBeNull();
    expect(await reader.read('missing')).toBeNull();
  });

  test('batches concurrent reads into few RPC calls', async () => {
    const { rpc, calls } = fakeRpc(accounts);
    const reader = new PoolReader(rpc);
    await reader.readMany([{ address: 'whirl' }, { address: 'dlmm' }, { address: 'whirl', baseMint: USDC }]);
    expect(calls.length).toBeLessThanOrEqual(4);
    expect(calls[0]!.sort()).toEqual(['dlmm', 'whirl']);
  });

  test('a failed RPC call reads as missing, not as a wrong price', async () => {
    const loader = new AccountLoader((async () => { throw new Error('down'); }) as RpcCall);
    expect((await loader.load(['x'])).get('x')).toBeNull();
  });
});

describe('parsePairs', () => {
  test('keeps Solana pairs, deepest first, with both symbols', () => {
    const rows = parsePairs([
      { chainId: 'solana', pairAddress: 'a', dexId: 'orca', labels: ['wp'], baseToken: { address: 'M', symbol: 'TOK' }, quoteToken: { address: WSOL, symbol: 'SOL' }, priceUsd: '1.5', liquidity: { usd: 10 } },
      { chainId: 'solana', pairAddress: 'b', dexId: 'raydium', baseToken: { address: 'M', symbol: 'TOK' }, quoteToken: { address: USDC, symbol: 'USDC' }, liquidity: { usd: 99 } },
      { chainId: 'base', pairAddress: 'c' },
    ]);
    expect(rows.map((r) => r.address)).toEqual(['b', 'a']);
    expect(rows[1]!.symbols).toEqual({ M: 'TOK', [WSOL]: 'SOL' });
    expect(rows[1]!.priceUsd).toBe(1.5);
    expect(parsePairs({})).toEqual([]);
  });
});

describe('PoolService', () => {
  test('a lookup whose reads all fail reports the RPC error', async () => {
    const reader = new PoolReader((async () => { throw new Error('HTTP 429'); }) as RpcCall);
    const svc = new PoolService(reader, async () => [{ chainId: 'solana', pairAddress: 'p1', dexId: 'orca', baseToken: { address: 'M', symbol: 'T' }, quoteToken: { address: WSOL, symbol: 'SOL' } }]);
    await expect(svc.lookup('M')).rejects.toThrow('Solana RPC: HTTP 429');
  });
});
