// NeutronTrader engine - Meteora DAMM v2 pool decode.

import { encodeBase58 } from '../base58.ts';
import type { Reserves } from '../amm.ts';

export const DAMMV2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
export const DAMMV2_POOL_DISC = 'f19a6d0411b16dbc';

export interface DammV2Pool {
  tokenAMint: string;
  tokenBMint: string;
  tokenAVault: string;
  tokenBVault: string;
  liquidity: number;
  sqrtPrice: number; // Q64.64: price (b per a) = (sqrtPrice / 2^64)^2
  sqrtMinPrice: number;
  sqrtMaxPrice: number;
  tokenAFlag: number;
  tokenBFlag: number;
  collectFeeMode: number; // 0 = BothToken, 1 = OnlyB
  poolType: number;
  baseFeePct: number;
}

const hex = (b: Uint8Array): string => Buffer.from(b.subarray(0, 8)).toString('hex');

export function decodeDammV2Pool(data: Uint8Array): DammV2Pool | null {
  if (data.length < 486 || hex(data) !== DAMMV2_POOL_DISC) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  const u128 = (o: number): number => Number(view.getBigUint64(o, true) + view.getBigUint64(o + 8, true) * 2n ** 64n);
  return {
    tokenAMint: pk(168),
    tokenBMint: pk(200),
    tokenAVault: pk(232),
    tokenBVault: pk(264),
    liquidity: u128(360),
    sqrtPrice: u128(456),
    sqrtMinPrice: u128(424),
    sqrtMaxPrice: u128(440),
    tokenAFlag: data[482]!,
    tokenBFlag: data[483]!,
    collectFeeMode: data[484]!,
    poolType: data[485]!,
    baseFeePct: (Number(view.getBigUint64(8, true)) / 1e9) * 100,
  };
}

// Fee per leg in percent. The base (cliff) fee for now; dynamic and scheduler fees are not modelled yet.
export function dammV2FeePct(pool: DammV2Pool): number {
  return pool.baseFeePct;
}

// Virtual reserves inside the active range, with `baseMint` as the base: reserveA = L / sqrtPrice,
// reserveB = L * sqrtPrice (sqrtPrice as Q64.64). Null when the mint is not in the pool or the pool is empty.
export function dammV2State(pool: DammV2Pool, baseMint: string): Reserves | null {
  if (pool.sqrtPrice <= 0 || pool.liquidity <= 0) return null;
  const sp = pool.sqrtPrice / 2 ** 64;
  const a = pool.liquidity / sp / 2 ** 64;
  const b = (pool.liquidity * sp) / 2 ** 64;
  if (!(a > 0) || !(b > 0)) return null;
  if (pool.tokenAMint === baseMint) return { base: a, quote: b, quoteMint: pool.tokenBMint };
  if (pool.tokenBMint === baseMint) return { base: b, quote: a, quoteMint: pool.tokenAMint };
  return null;
}
