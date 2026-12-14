// NeutronTrader engine - Meteora DLMM (liquidity book) pair decode.
//
// Liquidity sits in discrete bins; the active bin sets the price: (1 + binStep / 10000) ^ activeId, raw Y per raw X.
// Depth needs the bin arrays around the active bin, which this decode does not read.

import { encodeBase58 } from '../base58.ts';

export const DLMM_PROGRAM = 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo';
const LB_PAIR_SIZE = 216;

export interface DlmmPair {
  baseFactor: number;
  baseFeePowerFactor: number;
  activeId: number;
  binStep: number;
  mintX: string;
  mintY: string;
  reserveX: string; // token accounts holding every bin's X and Y
  reserveY: string;
}

export function decodeDlmmPair(data: Uint8Array): DlmmPair | null {
  if (data.length < LB_PAIR_SIZE) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  const binStep = v.getUint16(80, true);
  if (binStep === 0) return null;
  return {
    baseFactor: v.getUint16(8, true),
    baseFeePowerFactor: data[34]!,
    activeId: v.getInt32(76, true),
    binStep,
    mintX: pk(88),
    mintY: pk(120),
    reserveX: pk(152),
    reserveY: pk(184),
  };
}

// Raw Y per raw X at the active bin.
export function dlmmRawPrice(p: DlmmPair): number {
  return (1 + p.binStep / 1e4) ** p.activeId;
}

// Base fee per leg in percent (the variable fee on top of it moves with volatility and is not modelled).
export function dlmmBaseFeePct(p: DlmmPair): number {
  return (p.baseFactor * p.binStep * 10 ** p.baseFeePowerFactor) / 1e6;
}
