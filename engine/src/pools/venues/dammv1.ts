// NeutronTrader engine - Meteora DAMM v1 pool decode.

import { encodeBase58 } from '../base58.ts';
import type { Reserves } from '../amm.ts';

export const DAMMV1_PROGRAM = 'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB';
export const DYNAMIC_VAULT_PROGRAM = '24Uqj9JCLxUeoC3hGfh5W3s9FM9uCHDS2SG3LYwBpyTi';
const DEN = 1e12; // locked-profit degradation denominator

export interface DammV1Pool {
  tokenAMint: string;
  tokenBMint: string;
  aVault: string;
  bVault: string;
  aVaultLp: string;
  bVaultLp: string;
  curveType: number; // 0 ConstantProduct, 1 Stable
  feePct: number; // trade fee per leg, percent
}

export interface DynamicVault {
  totalAmount: number;
  lpMint: string;
  lockedProfit: { lastUpdated: number; lastReport: number; degradation: number };
}

export function decodeDammV1Pool(data: Uint8Array): DammV1Pool | null {
  if (data.length < 875) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  const num = Number(view.getBigUint64(330, true));
  const den = Number(view.getBigUint64(338, true));
  return {
    tokenAMint: pk(40),
    tokenBMint: pk(72),
    aVault: pk(104),
    bVault: pk(136),
    aVaultLp: pk(168),
    bVaultLp: pk(200),
    curveType: data[874]!,
    feePct: den > 0 ? (num / den) * 100 : 0,
  };
}

export function decodeDynamicVault(data: Uint8Array): DynamicVault | null {
  if (data.length < 1227) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (o: number): number => Number(view.getBigUint64(o, true));
  return {
    totalAmount: u64(11),
    lpMint: encodeBase58(data.subarray(115, 147)),
    lockedProfit: { lastUpdated: u64(1203), lastReport: u64(1211), degradation: u64(1219) },
  };
}

// What the vault can pay out now: total_amount less the profit still locked (it decays linearly after last_report).
export function vaultWithdrawable(v: DynamicVault, nowSec: number): number {
  const { lastUpdated, lastReport, degradation } = v.lockedProfit;
  const ratio = Math.max(0, nowSec - lastReport) * degradation;
  const locked = ratio > DEN ? 0 : (lastUpdated * (DEN - ratio)) / DEN;
  return v.totalAmount - locked;
}

// The pool's reserve of one token (raw units) from its vault-LP holding.
export function dammV1Reserve(poolVaultLpAmount: number, withdrawable: number, vaultLpSupply: number): number {
  return vaultLpSupply > 0 ? (poolVaultLpAmount * withdrawable) / vaultLpSupply : 0;
}

// The pool's reserves with `baseMint` as the base. Null for a stable-curve pool, a mint not in the pool, or a
// non-positive reserve.
export function dammV1State(pool: DammV1Pool, reserveA: number, reserveB: number, baseMint: string): Reserves | null {
  if (pool.curveType !== 0 || !(reserveA > 0) || !(reserveB > 0)) return null;
  if (pool.tokenAMint === baseMint) return { base: reserveA, quote: reserveB, quoteMint: pool.tokenBMint };
  if (pool.tokenBMint === baseMint) return { base: reserveB, quote: reserveA, quoteMint: pool.tokenAMint };
  return null;
}

export function dammV1FeePct(pool: DammV1Pool): number {
  return pool.feePct;
}
