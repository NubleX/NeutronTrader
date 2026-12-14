// NeutronTrader engine - Raydium AMM v4 and CLMM pool decode.

import { encodeBase58 } from '../base58.ts';
import type { Reserves } from '../amm.ts';

export const RAYDIUM_AMM_V4_PROGRAM = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
export const RAYDIUM_CLMM_PROGRAM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
export const AMM_V4_FEE_PCT = 0.25; // the AMM v4 program's swap fee
const AMM_V4_SIZE = 752;
const CLMM_SIZE = 1544;
const CLMM_CONFIG_SIZE = 117;

const pk = (d: Uint8Array, o: number): string => encodeBase58(d.subarray(o, o + 32));
const view = (d: Uint8Array): DataView => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u128 = (d: Uint8Array, o: number): number => {
  const v = view(d);
  return Number(v.getBigUint64(o, true) + (v.getBigUint64(o + 8, true) << 64n));
};

export interface AmmV4Pool {
  coinMint: string;
  pcMint: string;
  coinDecimals: number;
  pcDecimals: number;
  coinVault: string;
  pcVault: string;
}

export function decodeAmmV4(data: Uint8Array): AmmV4Pool | null {
  if (data.length < AMM_V4_SIZE) return null;
  const v = view(data);
  return {
    coinDecimals: Number(v.getBigUint64(32, true)),
    pcDecimals: Number(v.getBigUint64(40, true)),
    coinVault: pk(data, 336),
    pcVault: pk(data, 368),
    coinMint: pk(data, 400),
    pcMint: pk(data, 432),
  };
}

export function ammV4State(pool: AmmV4Pool, coinAmount: number, pcAmount: number, baseMint: string): Reserves | null {
  if (!(coinAmount > 0) || !(pcAmount > 0)) return null;
  if (pool.coinMint === baseMint) return { base: coinAmount, quote: pcAmount, quoteMint: pool.pcMint };
  if (pool.pcMint === baseMint) return { base: pcAmount, quote: coinAmount, quoteMint: pool.coinMint };
  return null;
}

export interface ClmmPool {
  config: string;
  mint0: string;
  mint1: string;
  vault0: string;
  vault1: string;
  decimals0: number;
  decimals1: number;
  liquidity: number; // active liquidity
  sqrtPrice: number; // Q64.64: price (mint1 raw per mint0 raw) = (sqrtPrice / 2^64)^2
}

export function decodeClmm(data: Uint8Array): ClmmPool | null {
  if (data.length < CLMM_SIZE) return null;
  const decimals0 = data[233]!;
  const decimals1 = data[234]!;
  if (decimals0 > 18 || decimals1 > 18) return null;
  return {
    config: pk(data, 9),
    mint0: pk(data, 73),
    mint1: pk(data, 105),
    vault0: pk(data, 137),
    vault1: pk(data, 169),
    decimals0,
    decimals1,
    liquidity: u128(data, 237),
    sqrtPrice: u128(data, 253),
  };
}

// Trade fee per leg in percent, from the pool's AmmConfig (trade_fee_rate in millionths).
export function clmmFeePct(config: Uint8Array): number | null {
  if (config.length < CLMM_CONFIG_SIZE) return null;
  return view(config).getUint32(47, true) / 1e4;
}

// Virtual reserves inside the active range: x = L / sqrtP, y = L * sqrtP.
export function concentratedState(
  liquidity: number,
  sqrtPriceQ64: number,
  mintA: string,
  mintB: string,
  baseMint: string,
): Reserves | null {
  const sp = sqrtPriceQ64 / 2 ** 64;
  if (!(liquidity > 0) || !(sp > 0)) return null;
  const a = liquidity / sp;
  const b = liquidity * sp;
  if (mintA === baseMint) return { base: a, quote: b, quoteMint: mintB };
  if (mintB === baseMint) return { base: b, quote: a, quoteMint: mintA };
  return null;
}
