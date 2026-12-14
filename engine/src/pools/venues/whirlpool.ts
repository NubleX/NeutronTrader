// NeutronTrader engine - Orca Whirlpool pool decode.

import { encodeBase58 } from '../base58.ts';

export const WHIRLPOOL_PROGRAM = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const WHIRLPOOL_SIZE = 653;

export interface Whirlpool {
  feePct: number;
  liquidity: number; // active liquidity
  sqrtPrice: number; // Q64.64: price (b raw per a raw) = (sqrtPrice / 2^64)^2
  mintA: string;
  vaultA: string;
  mintB: string;
  vaultB: string;
}

export function decodeWhirlpool(data: Uint8Array): Whirlpool | null {
  if (data.length < WHIRLPOOL_SIZE) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u128 = (o: number): number => Number(v.getBigUint64(o, true) + (v.getBigUint64(o + 8, true) << 64n));
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  return {
    feePct: v.getUint16(45, true) / 1e4, // fee_rate in hundredths of a basis point
    liquidity: u128(49),
    sqrtPrice: u128(65),
    mintA: pk(101),
    vaultA: pk(133),
    mintB: pk(181),
    vaultB: pk(213),
  };
}
