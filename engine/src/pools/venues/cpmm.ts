// NeutronTrader engine - Raydium CPMM pool decode.

import { encodeBase58 } from '../base58.ts';
import type { Reserves } from '../amm.ts';

export const CPMM_PROGRAM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const POOL_DISC = 'f7ede3f5d7c3de46';
const CONFIG_DISC = 'daf42168cbcb2b6f';

export interface CpmmPool {
  config: string;
  creator: string;
  vault0: string;
  vault1: string;
  mint0: string;
  mint1: string;
  decimals0: number;
  decimals1: number;
  heldFees0: number; // raw units held in the vault that are not liquidity
  heldFees1: number;
  openTime: number;
  creatorFee: boolean;
}

const hex = (b: Uint8Array): string => Buffer.from(b.subarray(0, 8)).toString('hex');

export function decodeCpmmPool(data: Uint8Array): CpmmPool | null {
  if (data.length < 413 || hex(data) !== POOL_DISC) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  const u64 = (o: number): number => Number(view.getBigUint64(o, true));
  return {
    config: pk(8),
    creator: pk(40),
    vault0: pk(72),
    vault1: pk(104),
    mint0: pk(168),
    mint1: pk(200),
    decimals0: data[331]!,
    decimals1: data[332]!,
    heldFees0: u64(341) + u64(357) + u64(397),
    heldFees1: u64(349) + u64(365) + u64(405),
    openTime: u64(373),
    creatorFee: data[389] === 1 && data[390] === 1,
  };
}

// Fee per leg in percent: the trade fee, plus the creator fee when the pool charges one.
export function cpmmFeePct(config: Uint8Array, creatorFee: boolean): number | null {
  if (config.length < 116 || hex(config) !== CONFIG_DISC) return null;
  const view = new DataView(config.buffer, config.byteOffset, config.byteLength);
  const trade = Number(view.getBigUint64(12, true));
  const creator = creatorFee ? Number(view.getBigUint64(108, true)) : 0;
  return (trade + creator) / 1e4;
}

// The tradable reserves (raw units): vault balances less the fees the pool holds.
export function cpmmReserves(pool: CpmmPool, vault0Amount: number, vault1Amount: number): [number, number] | null {
  const r0 = vault0Amount - pool.heldFees0;
  const r1 = vault1Amount - pool.heldFees1;
  return r0 > 0 && r1 > 0 ? [r0, r1] : null;
}

// The pool's tradable reserves with `baseMint` as the base. Null when the mint is not in the pool.
export function cpmmState(pool: CpmmPool, vault0Amount: number, vault1Amount: number, baseMint: string): Reserves | null {
  const r = cpmmReserves(pool, vault0Amount, vault1Amount);
  if (!r) return null;
  if (pool.mint0 === baseMint) return { base: r[0], quote: r[1], quoteMint: pool.mint1 };
  if (pool.mint1 === baseMint) return { base: r[1], quote: r[0], quoteMint: pool.mint0 };
  return null;
}
