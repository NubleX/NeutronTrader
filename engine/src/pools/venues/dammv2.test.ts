import { describe, expect, test } from 'bun:test';
import { cpBuy, cpSell, rawPrice } from '../amm.ts';
import { dammV2FeePct, dammV2State, decodeDammV2Pool } from './dammv2.ts';
import { DAMMV2_POOL } from './fixtures.test-data.ts';

const bytes = new Uint8Array(Buffer.from(DAMMV2_POOL, 'base64'));

describe('decodeDammV2Pool', () => {
  test('decodes a captured DAMM v2 pool', () => {
    const pool = decodeDammV2Pool(bytes)!;
    expect(pool.tokenAMint).toBe('AoPZi6gXYKArxUdAk5aGtYsq4XjRGpotq5xVkvkZr3dK');
    expect(pool.tokenBMint).toBe('So11111111111111111111111111111111111111112');
    expect(pool.tokenAVault).toBe('JADvjpPcamyuWQnWYwUvopoB4ahtxE8R6wtP7fNeuS3R');
    expect(pool.tokenBVault).toBe('79HEVWuCUddzsdibd2kkBCwfpbjegEbuKDUrFnMeW88Z');
    expect(Math.abs(pool.sqrtPrice - 2297711376859483)).toBeLessThan(1);
    expect(Math.abs((pool.sqrtPrice / 2 ** 64) ** 2 - 1.551499e-8) / 1.551499e-8).toBeLessThan(1e-4);
    expect(Math.abs(pool.liquidity - 3.042318406626033e31) / pool.liquidity).toBeLessThan(1e-6);
    expect([pool.tokenAFlag, pool.tokenBFlag, pool.collectFeeMode, pool.poolType]).toEqual([0, 0, 0, 1]);
    expect(Math.abs(dammV2FeePct(pool) - 0.25)).toBeLessThan(1e-9);
  });
  test('rejects short data and a wrong discriminator', () => {
    expect(decodeDammV2Pool(new Uint8Array(8))).toBeNull();
    expect(decodeDammV2Pool(new Uint8Array(486))).toBeNull();
  });
});

describe('dammV2State', () => {
  const pool = decodeDammV2Pool(bytes)!;
  const rel = (a: number, b: number): number => Math.abs(a - b) / b;
  test('the token side matches the captured reserves', () => {
    const st = dammV2State(pool, pool.tokenAMint)!;
    expect(rel(st.base / 1e9, 13240646)).toBeLessThan(1e-4);
    expect(rel(st.quote / 1e9, 0.2054285)).toBeLessThan(1e-4);
    expect(rel(rawPrice(st), 1.551499e-8)).toBeLessThan(1e-4);
    expect(st.quoteMint).toBe('So11111111111111111111111111111111111111112');
  });
  test('the other side is the inverse, WSOL is tokenB', () => {
    const st = dammV2State(pool, pool.tokenBMint)!;
    expect(st.quoteMint).toBe(pool.tokenAMint);
    const a = dammV2State(pool, pool.tokenAMint)!;
    expect(rel(st.base / st.quote, a.quote / a.base)).toBeLessThan(1e-9);
    expect(dammV2State(pool, 'So11111111111111111111111111111111111111112')).toEqual(st);
  });
  test('a mint outside the pool and degenerate pools give null', () => {
    expect(dammV2State(pool, '1111111111111111111111111111111111111111111')).toBeNull();
    expect(dammV2State({ ...pool, sqrtPrice: 0 }, pool.tokenAMint)).toBeNull();
    expect(dammV2State({ ...pool, liquidity: 0 }, pool.tokenAMint)).toBeNull();
  });
  test('a fill round-trips at a small fee loss', () => {
    const fee = dammV2FeePct(pool);
    const st = dammV2State(pool, pool.tokenAMint)!;
    const tokens = cpBuy(st, 0.001e9, fee);
    expect(tokens).toBeGreaterThan(0);
    const back = cpSell({ ...st, base: st.base - tokens, quote: st.quote + 0.001e9 * (1 - fee / 100) }, tokens, fee) / 1e9;
    const net = back - 0.001;
    expect(net).toBeLessThan(0);
    expect(net).toBeGreaterThan(-0.001 * 0.02);
  });
});
