import { describe, expect, it } from 'bun:test';
import {
  DAMMV1_A_LP_MINT, DAMMV1_A_VAULT, DAMMV1_A_VAULT_LP, DAMMV1_B_LP_MINT, DAMMV1_B_VAULT, DAMMV1_B_VAULT_LP, DAMMV1_NOW_SEC, DAMMV1_POOL,
} from './fixtures.test-data.ts';
import { dammV1FeePct, dammV1Reserve, dammV1State, decodeDammV1Pool, decodeDynamicVault, vaultWithdrawable } from './dammv1.ts';
import { cpBuy, cpSell, rawPrice } from '../amm.ts';

const b = (s: string): Uint8Array => Uint8Array.from(Buffer.from(s, 'base64'));
const u64 = (d: Uint8Array, o: number): number => Number(new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true));
const VIRTUAL = '3iQL8BFS2vE7mww4ehAqQHAsbmRNCrPxizWAT2Zfyr9y';
const WSOL = 'So11111111111111111111111111111111111111112';

const pool = decodeDammV1Pool(b(DAMMV1_POOL))!;
const aVault = decodeDynamicVault(b(DAMMV1_A_VAULT))!;
const bVault = decodeDynamicVault(b(DAMMV1_B_VAULT))!;
// SPL token account amount @64, mint supply @36.
const lpA = u64(b(DAMMV1_A_VAULT_LP), 64);
const lpB = u64(b(DAMMV1_B_VAULT_LP), 64);
const supA = u64(b(DAMMV1_A_LP_MINT), 36);
const supB = u64(b(DAMMV1_B_LP_MINT), 36);
const resA = dammV1Reserve(lpA, vaultWithdrawable(aVault, DAMMV1_NOW_SEC), supA);
const resB = dammV1Reserve(lpB, vaultWithdrawable(bVault, DAMMV1_NOW_SEC), supB);

describe('Meteora DAMM v1', () => {
  it('decodes the live pool', () => {
    expect(pool.tokenAMint).toBe(VIRTUAL);
    expect(pool.tokenBMint).toBe(WSOL);
    expect(pool.aVault).toBe('64K4zQJMzoVvVMVMChfPuUuohHJroMDQt7ZdEWF3AUbe');
    expect(pool.bVault).toBe('FERjPVNEa7Udq8CEv68h6tPL46Tq7ieE49HrE2wea3XT');
    expect(pool.aVaultLp).toBe('H7ecqNb5xvuHBuu27t6EJqFDSxomw1G6sMo4hizD3wZb');
    expect(pool.bVaultLp).toBe('DdW4Xzo3192gkSS5Yrvf1uhqFaHgEfA1L54XH1qUXpQZ');
    expect(pool.curveType).toBe(0);
    expect(dammV1FeePct(pool)).toBeCloseTo(0.3, 9);
  });

  it('decodes both vaults and ties them to the pool-held lp mints', () => {
    expect(aVault.lpMint).toBe('7eiuDUFPSKo7Ua1DczNHcCbAh9uq1QmNKVR7jw7AbEo4');
    expect(bVault.lpMint).toBe('FZN7QZ8ZUUAxMPfxYEYkH3cXUASzH8EqA6B4tyCL8f1j');
    expect(aVault.totalAmount).toBeGreaterThan(0);
    expect(vaultWithdrawable(aVault, DAMMV1_NOW_SEC)).toBeLessThanOrEqual(aVault.totalAmount);
  });

  it('locked profit decays to nothing past the degradation window', () => {
    const v = { totalAmount: 1000, lpMint: 'x', lockedProfit: { lastUpdated: 100, lastReport: 0, degradation: 1e9 } };
    expect(vaultWithdrawable(v, 0)).toBe(900);
    expect(vaultWithdrawable(v, 500)).toBe(950);
    expect(vaultWithdrawable(v, 1e6)).toBe(1000);
  });

  it('prices VIRTUAL in SOL from the vault-LP reserves (0.0062859 at capture)', () => {
    const s = dammV1State(pool, resA, resB, VIRTUAL)!;
    expect(Math.abs(rawPrice(s) / 0.0062859 - 1)).toBeLessThan(5e-3); // both sides have 9 decimals
    expect(s.quoteMint).toBe(WSOL);
  });

  it('a small buy then sell round-trips to a small net loss', () => {
    const s = dammV1State(pool, resA, resB, VIRTUAL)!;
    const fee = dammV1FeePct(pool);
    const tokens = cpBuy(s, 0.1e9, fee);
    const back = cpSell({ ...s, base: s.base - tokens, quote: s.quote + 0.1e9 * (1 - fee / 100) }, tokens, fee) / 1e9;
    expect(back).toBeLessThan(0.1);
    expect(back).toBeGreaterThan(0.1 * 0.97);
  });

  it('returns null when the pool cannot be modelled', () => {
    expect(dammV1State(pool, resA, resB, 'SomeOtherMint1111111111111111111111111111111')).toBeNull();
    expect(dammV1State({ ...pool, curveType: 1 }, resA, resB, VIRTUAL)).toBeNull();
    expect(dammV1State(pool, 0, resB, VIRTUAL)).toBeNull();
    expect(dammV1State(pool, resA, -1, VIRTUAL)).toBeNull();
  });
});
