// NeutronTrader engine - PumpSwap pool decode.

import { PublicKey } from '@solana/web3.js';
import { encodeBase58 } from '../base58.ts';
import { WSOL, type Reserves } from '../amm.ts';

export const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
const POOL_DISC = 'f19a6d0411b16dbc';
const FEE_CONFIG_DISC = '8f3492bbdb7b4c9b';
export const PUMPSWAP_FEE_CONFIG = '5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx';

export interface PumpSwapPool {
  creator: string;
  baseMint: string;
  quoteMint: string | null; // null = SOL
  baseVault: string;
  quoteVault: string;
  coinCreator: string;
  virtualQuote: number; // added to the quote vault balance for pricing
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

export function decodePumpSwapPool(data: Uint8Array): PumpSwapPool | null {
  if (data.length < 261 || hex(data.subarray(0, 8)) !== POOL_DISC) return null;
  const pk = (o: number): string => encodeBase58(data.subarray(o, o + 32));
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // i128 little-endian: low u64 + high i64 * 2^64; virtual reserves are far below 2^53 in practice.
  const virtualQuote = Number(view.getBigUint64(245, true)) + Number(view.getBigInt64(253, true)) * 2 ** 64;
  const quote = pk(75);
  return {
    creator: pk(11),
    baseMint: pk(43),
    quoteMint: quote === WSOL ? null : quote,
    baseVault: pk(139),
    quoteVault: pk(171),
    coinCreator: pk(211),
    virtualQuote,
  };
}

export interface FeeTier {
  thresholdLamports: number; // market cap, in lamports, from which this tier applies
  feePct: number; // lp + protocol + creator, percent per leg
}

export interface PumpFeeConfig {
  flatPct: number;
  tiers: FeeTier[]; // ascending threshold
}

export function decodePumpFeeConfig(data: Uint8Array): PumpFeeConfig | null {
  if (data.length < 69 || hex(data.subarray(0, 8)) !== FEE_CONFIG_DISC) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (o: number): number => Number(view.getBigUint64(o, true));
  const pct = (o: number): number => (u64(o) + u64(o + 8) + u64(o + 16)) / 100;
  const n = view.getUint32(65, true);
  if (69 + n * 40 > data.length) return null;
  const tiers: FeeTier[] = [];
  for (let i = 0, o = 69; i < n; i++, o += 40) tiers.push({ thresholdLamports: u64(o) + u64(o + 8) * 2 ** 64, feePct: pct(o + 16) });
  tiers.sort((a, b) => a.thresholdLamports - b.thresholdLamports);
  return { flatPct: pct(41), tiers };
}

// The fee per leg at a market cap (lamports): the highest tier the cap reaches, else the flat fee.
export function pumpFeePctAt(cfg: PumpFeeConfig, mcapLamports: number): number {
  let fee = cfg.tiers.length ? cfg.tiers[0]!.feePct : cfg.flatPct;
  for (const t of cfg.tiers) if (mcapLamports >= t.thresholdLamports) fee = t.feePct;
  return fee;
}

export function mintSupply(data: Uint8Array): number | null {
  if (data.length < 44) return null;
  return Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(36, true));
}

export function tokenAccountAmount(data: Uint8Array): number | null {
  if (data.length < 72) return null;
  return Number(new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(64, true));
}

// The pool's reserves (the virtual quote counts toward pricing), base = the pool's base mint.
export function pumpSwapState(pool: PumpSwapPool, baseReserve: number, quoteReserve: number): Reserves {
  return { base: baseReserve, quote: quoteReserve + pool.virtualQuote, quoteMint: pool.quoteMint ?? WSOL };
}

const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
// The canonical PumpSwap pool of a pump.fun token (where its curve migrates): a PDA of the token's mint.
export function pumpCanonicalPool(mint: string): string {
  const m = new PublicKey(mint);
  const [authority] = PublicKey.findProgramAddressSync([Buffer.from('pool-authority'), m.toBuffer()], new PublicKey(PUMP_PROGRAM));
  const index = Buffer.alloc(2); // u16 LE 0: the canonical pool
  const [pool] = PublicKey.findProgramAddressSync([Buffer.from('pool'), index, authority.toBuffer(), m.toBuffer(), new PublicKey(WSOL).toBuffer()], new PublicKey(PUMPSWAP_PROGRAM));
  return pool.toBase58();
}
