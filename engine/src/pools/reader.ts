// NeutronTrader engine - reads any Solana DEX pool from chain: Raydium (AMM v4, CPMM, CLMM), Orca Whirlpool,
// Meteora (DLMM, DAMM v1, DAMM v2) and PumpSwap. The account owner picks the decoder; every read the pools need is
// batched into getMultipleAccounts calls, so a lookup of a dozen pools costs a handful of RPC calls.

import { WSOL, depthToMove, flip, type Reserves } from './amm.ts';
import { isStableMint } from '../data/stableMints.ts';
import { RAYDIUM_AMM_V4_PROGRAM, RAYDIUM_CLMM_PROGRAM, AMM_V4_FEE_PCT, ammV4State, clmmFeePct, concentratedState, decodeAmmV4, decodeClmm } from './venues/raydium.ts';
import { CPMM_PROGRAM, cpmmFeePct, cpmmState, decodeCpmmPool } from './venues/cpmm.ts';
import { WHIRLPOOL_PROGRAM, decodeWhirlpool } from './venues/whirlpool.ts';
import { DLMM_PROGRAM, decodeDlmmPair, dlmmBaseFeePct, dlmmRawPrice } from './venues/dlmm.ts';
import { DAMMV1_PROGRAM, dammV1FeePct, dammV1Reserve, dammV1State, decodeDammV1Pool, decodeDynamicVault, vaultWithdrawable } from './venues/dammv1.ts';
import { DAMMV2_PROGRAM, dammV2FeePct, dammV2State, decodeDammV2Pool } from './venues/dammv2.ts';
import { PUMPSWAP_FEE_CONFIG, PUMPSWAP_PROGRAM, decodePumpFeeConfig, decodePumpSwapPool, mintSupply, pumpFeePctAt, pumpSwapState, tokenAccountAmount } from './venues/pumpswap.ts';

export type VenueId = 'raydium-amm' | 'raydium-cpmm' | 'raydium-clmm' | 'orca-whirlpool' | 'meteora-dlmm' | 'meteora-damm' | 'meteora-damm-v2' | 'pumpswap';
export type PoolModel = 'constant-product' | 'concentrated' | 'bins';

export const VENUE_LABEL: Readonly<Record<VenueId, string>> = {
  'raydium-amm': 'Raydium AMM',
  'raydium-cpmm': 'Raydium CPMM',
  'raydium-clmm': 'Raydium CLMM',
  'orca-whirlpool': 'Orca Whirlpool',
  'meteora-dlmm': 'Meteora DLMM',
  'meteora-damm': 'Meteora DAMM v1',
  'meteora-damm-v2': 'Meteora DAMM v2',
  pumpswap: 'PumpSwap',
};

export const DEPTH_MOVE_PCT = 2;

export interface PoolSnapshot {
  address: string;
  venue: VenueId;
  model: PoolModel;
  baseMint: string;
  quoteMint: string;
  price: number; // whole quote per whole base
  feePct: number | null; // per leg
  baseReserve: number | null; // whole tokens; concentrated pools: virtual reserves of the active range
  quoteReserve: number | null;
  depthQuote: number | null; // whole quote a buy needs to move the price up DEPTH_MOVE_PCT (null: bins, not modelled)
  readAtMs: number;
}

export interface Account {
  owner: string;
  data: Uint8Array;
}

export type RpcCall = <T>(method: string, params: unknown[]) => Promise<T>;

const QUOTE_LIKE = new Set([WSOL, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const BATCH = 100; // getMultipleAccounts limit

// The side to price: the wanted mint, else the side that is not SOL or a stablecoin.
function pickBase(a: string, b: string, wanted?: string): string | null {
  if (wanted) return wanted === a || wanted === b ? wanted : null;
  return QUOTE_LIKE.has(a) && !QUOTE_LIKE.has(b) ? b : a;
}

// Batches every account read requested in the same turn of the event loop into getMultipleAccounts calls.
export class AccountLoader {
  private pending = new Map<string, Array<(a: Account | null) => void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly cache = new Map<string, { at: number; acc: Account | null }>();
  lastError: string | null = null; // the last failed RPC call, cleared by the next good one

  constructor(
    private readonly rpc: RpcCall,
    private readonly ttlMs = 2_000,
    private readonly now: () => number = Date.now,
  ) {}

  load(keys: readonly string[], ttlMs = this.ttlMs): Promise<Map<string, Account | null>> {
    return Promise.all(keys.map((k) => this.one(k, ttlMs))).then((accs) => new Map(keys.map((k, i) => [k, accs[i]!])));
  }

  private one(key: string, ttlMs: number): Promise<Account | null> {
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < ttlMs) return Promise.resolve(hit.acc);
    return new Promise((resolve) => {
      const waiters = this.pending.get(key);
      if (waiters) waiters.push(resolve);
      else this.pending.set(key, [resolve]);
      this.timer ??= setTimeout(() => void this.flush(), 0);
    });
  }

  private async flush(): Promise<void> {
    this.timer = null;
    const batch = this.pending;
    this.pending = new Map();
    const keys = [...batch.keys()];
    for (let i = 0; i < keys.length; i += BATCH) {
      const chunk = keys.slice(i, i + BATCH);
      let values: Array<{ owner: string; data: [string, string] } | null>;
      try {
        values = (await this.rpc<{ value: Array<{ owner: string; data: [string, string] } | null> }>('getMultipleAccounts', [chunk, { encoding: 'base64' }])).value;
        this.lastError = null;
      } catch (err) {
        values = chunk.map(() => null); // a failed read reads as missing; the pool comes back as unreadable, never wrong
        this.lastError = err instanceof Error ? err.message : String(err);
      }
      chunk.forEach((k, j) => {
        const v = values[j];
        const acc = v ? { owner: v.owner, data: Uint8Array.from(Buffer.from(v.data[0], 'base64')) } : null;
        if (v) this.cache.set(k, { at: this.now(), acc });
        for (const w of batch.get(k) ?? []) w(acc);
      });
    }
  }
}

const MINT_TTL = 6 * 3_600_000; // decimals and fee configs barely change

export class PoolReader {
  readonly loader: AccountLoader;

  constructor(rpc: RpcCall, private readonly now: () => number = Date.now) {
    this.loader = new AccountLoader(rpc, 2_000, now);
  }

  private async decimals(mints: readonly string[]): Promise<Map<string, number | null>> {
    const accs = await this.loader.load(mints, MINT_TTL);
    return new Map(mints.map((m) => {
      const d = accs.get(m)?.data;
      return [m, d && d.length >= 45 ? d[44]! : null];
    }));
  }

  private snapshot(address: string, venue: VenueId, model: PoolModel, r: Reserves, baseMint: string, baseDec: number, quoteDec: number, feePct: number | null, depth = true): PoolSnapshot | null {
    const price = (r.quote / r.base) * 10 ** (baseDec - quoteDec);
    if (!Number.isFinite(price) || !(price > 0)) return null;
    return {
      address,
      venue,
      model,
      baseMint,
      quoteMint: r.quoteMint,
      price,
      feePct,
      baseReserve: r.base / 10 ** baseDec,
      quoteReserve: r.quote / 10 ** quoteDec,
      depthQuote: depth ? depthToMove(r, DEPTH_MOVE_PCT, feePct ?? 0) / 10 ** quoteDec : null,
      readAtMs: this.now(),
    };
  }

  // One pool by address, priced in its other token. `baseMint` picks the side; null when the account is not a pool
  // this reader knows, the mint is not in it, or a read failed.
  async read(address: string, baseMint?: string): Promise<PoolSnapshot | null> {
    const acc = (await this.loader.load([address])).get(address);
    if (!acc) return null;
    try {
      return await this.decode(address, acc, baseMint);
    } catch {
      return null;
    }
  }

  async readMany(pools: ReadonlyArray<{ address: string; baseMint?: string }>): Promise<Array<PoolSnapshot | null>> {
    return Promise.all(pools.map((p) => this.read(p.address, p.baseMint)));
  }

  private async decode(address: string, acc: Account, wanted?: string): Promise<PoolSnapshot | null> {
    const d = acc.data;
    switch (acc.owner) {
      case RAYDIUM_AMM_V4_PROGRAM: {
        const p = decodeAmmV4(d);
        const base = p && pickBase(p.coinMint, p.pcMint, wanted);
        if (!p || !base) return null;
        const v = await this.loader.load([p.coinVault, p.pcVault]);
        const r = ammV4State(p, amount(v.get(p.coinVault)), amount(v.get(p.pcVault)), base);
        if (!r) return null;
        const [bd, qd] = base === p.coinMint ? [p.coinDecimals, p.pcDecimals] : [p.pcDecimals, p.coinDecimals];
        return this.snapshot(address, 'raydium-amm', 'constant-product', r, base, bd, qd, AMM_V4_FEE_PCT);
      }
      case CPMM_PROGRAM: {
        const p = decodeCpmmPool(d);
        const base = p && pickBase(p.mint0, p.mint1, wanted);
        if (!p || !base) return null;
        const v = await this.loader.load([p.vault0, p.vault1]);
        const cfg = (await this.loader.load([p.config], MINT_TTL)).get(p.config);
        const r = cpmmState(p, amount(v.get(p.vault0)), amount(v.get(p.vault1)), base);
        if (!r) return null;
        const [bd, qd] = base === p.mint0 ? [p.decimals0, p.decimals1] : [p.decimals1, p.decimals0];
        return this.snapshot(address, 'raydium-cpmm', 'constant-product', r, base, bd, qd, cfg ? cpmmFeePct(cfg.data, p.creatorFee) : null);
      }
      case RAYDIUM_CLMM_PROGRAM: {
        const p = decodeClmm(d);
        const base = p && pickBase(p.mint0, p.mint1, wanted);
        if (!p || !base) return null;
        const cfg = (await this.loader.load([p.config], MINT_TTL)).get(p.config);
        const r = concentratedState(p.liquidity, p.sqrtPrice, p.mint0, p.mint1, base);
        if (!r) return null;
        const [bd, qd] = base === p.mint0 ? [p.decimals0, p.decimals1] : [p.decimals1, p.decimals0];
        return this.snapshot(address, 'raydium-clmm', 'concentrated', r, base, bd, qd, cfg ? clmmFeePct(cfg.data) : null);
      }
      case WHIRLPOOL_PROGRAM: {
        const p = decodeWhirlpool(d);
        const base = p && pickBase(p.mintA, p.mintB, wanted);
        if (!p || !base) return null;
        const r = concentratedState(p.liquidity, p.sqrtPrice, p.mintA, p.mintB, base);
        return r ? this.withDecimals(address, 'orca-whirlpool', 'concentrated', r, base, p.feePct) : null;
      }
      case DLMM_PROGRAM: {
        const p = decodeDlmmPair(d);
        const base = p && pickBase(p.mintX, p.mintY, wanted);
        if (!p || !base) return null;
        const v = await this.loader.load([p.reserveX, p.reserveY]);
        const raw = dlmmRawPrice(p); // raw Y per raw X
        const x = amount(v.get(p.reserveX));
        // Price comes from the active bin; reserves are every bin's total, so the pair is shown as bins with no depth.
        const r: Reserves = { base: Math.max(x, 1), quote: Math.max(x, 1) * raw, quoteMint: p.mintY };
        const oriented = base === p.mintX ? r : flip(r, p.mintX);
        const snap = await this.withDecimals(address, 'meteora-dlmm', 'bins', oriented, base, dlmmBaseFeePct(p), false);
        if (!snap) return null;
        const dec = await this.decimals([p.mintX, p.mintY]);
        const tx = x / 10 ** (dec.get(p.mintX) ?? 0);
        const ty = amount(v.get(p.reserveY)) / 10 ** (dec.get(p.mintY) ?? 0);
        return { ...snap, baseReserve: base === p.mintX ? tx : ty, quoteReserve: base === p.mintX ? ty : tx };
      }
      case DAMMV1_PROGRAM: {
        const p = decodeDammV1Pool(d);
        const base = p && pickBase(p.tokenAMint, p.tokenBMint, wanted);
        if (!p || !base) return null;
        const a = await this.loader.load([p.aVault, p.bVault, p.aVaultLp, p.bVaultLp]);
        const va = a.get(p.aVault) ? decodeDynamicVault(a.get(p.aVault)!.data) : null;
        const vb = a.get(p.bVault) ? decodeDynamicVault(a.get(p.bVault)!.data) : null;
        if (!va || !vb) return null;
        const lp = await this.loader.load([va.lpMint, vb.lpMint]);
        const supply = (k: string): number => mintSupply(lp.get(k)?.data ?? new Uint8Array()) ?? 0;
        const nowSec = Math.floor(this.now() / 1000);
        const ra = dammV1Reserve(amount(a.get(p.aVaultLp)), vaultWithdrawable(va, nowSec), supply(va.lpMint));
        const rb = dammV1Reserve(amount(a.get(p.bVaultLp)), vaultWithdrawable(vb, nowSec), supply(vb.lpMint));
        const r = dammV1State(p, ra, rb, base);
        return r ? this.withDecimals(address, 'meteora-damm', 'constant-product', r, base, dammV1FeePct(p)) : null;
      }
      case DAMMV2_PROGRAM: {
        const p = decodeDammV2Pool(d);
        const base = p && pickBase(p.tokenAMint, p.tokenBMint, wanted);
        if (!p || !base) return null;
        const r = dammV2State(p, base);
        return r ? this.withDecimals(address, 'meteora-damm-v2', 'concentrated', r, base, dammV2FeePct(p)) : null;
      }
      case PUMPSWAP_PROGRAM: {
        const p = decodePumpSwapPool(d);
        const quoteMint = p?.quoteMint ?? WSOL;
        const base = p && pickBase(p.baseMint, quoteMint, wanted);
        if (!p || !base) return null;
        const v = await this.loader.load([p.baseVault, p.quoteVault]);
        const meta = await this.loader.load([PUMPSWAP_FEE_CONFIG, p.baseMint], MINT_TTL);
        const r0 = pumpSwapState(p, amount(v.get(p.baseVault)), amount(v.get(p.quoteVault)));
        if (!(r0.base > 0) || !(r0.quote > 0)) return null;
        const cfg = meta.get(PUMPSWAP_FEE_CONFIG) ? decodePumpFeeConfig(meta.get(PUMPSWAP_FEE_CONFIG)!.data) : null;
        const supply = mintSupply(meta.get(p.baseMint)?.data ?? new Uint8Array());
        // Fee tiers are set by market cap in lamports, so they only apply to SOL-quoted pools.
        const fee = cfg ? (quoteMint === WSOL && supply ? pumpFeePctAt(cfg, (r0.quote / r0.base) * supply) : cfg.flatPct) : null;
        const r = base === p.baseMint ? r0 : flip(r0, p.baseMint);
        return this.withDecimals(address, 'pumpswap', 'constant-product', r, base, fee);
      }
      default:
        return null;
    }
  }

  private async withDecimals(address: string, venue: VenueId, model: PoolModel, r: Reserves, base: string, feePct: number | null, depth = true): Promise<PoolSnapshot | null> {
    const dec = await this.decimals([base, r.quoteMint]);
    const bd = dec.get(base);
    const qd = dec.get(r.quoteMint);
    if (bd == null || qd == null) return null;
    return this.snapshot(address, venue, model, r, base, bd, qd, feePct, depth);
  }
}

function amount(acc: Account | null | undefined): number {
  return acc ? (tokenAccountAmount(acc.data) ?? 0) : 0;
}

// USD value of one whole quote token: stablecoins at 1, SOL at the caller's price, anything else unknown.
export function quoteUsd(quoteMint: string, solUsd: number | null): number | null {
  if (isStableMint(quoteMint)) return 1;
  if (quoteMint === WSOL) return solUsd;
  return null;
}
