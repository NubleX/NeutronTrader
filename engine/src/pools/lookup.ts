// NeutronTrader engine - every pool of a token across the Solana DEXs, read from chain.
//
// DexScreener lists the token's pairs (address, DEX, USD figures); each pair this engine can decode is then read from
// chain for its exact price, fee, reserves and depth. Pairs on programs it cannot decode are returned as listed.

import { WSOL } from './amm.ts';
import { DEPTH_MOVE_PCT, PoolReader, VENUE_LABEL, quoteUsd, type PoolSnapshot } from './reader.ts';

export const SOL_USDC_POOL = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'; // Orca Whirlpool SOL/USDC, the SOL price anchor
const MAX_PAIRS = 15;

export interface ListedPair {
  address: string;
  dex: string;
  labels: string[];
  baseSymbol: string;
  quoteSymbol: string;
  symbols: Record<string, string>; // mint -> symbol for both sides
  priceUsd: number | null;
  liquidityUsd: number | null;
  volume24hUsd: number | null;
}

export interface PoolRow extends PoolSnapshot {
  venueLabel: string;
  quoteSymbol: string;
  priceUsd: number | null;
  depthUsd: number | null; // USD a buy needs to move the price up DEPTH_MOVE_PCT
  volume24hUsd: number | null;
  gapPct: number | null; // this pool's USD price against the median of the token's pools
}

export interface PoolLookup {
  mint: string;
  symbol: string | null;
  solUsd: number | null;
  depthMovePct: number;
  rows: PoolRow[]; // read from chain, deepest first
  listed: ListedPair[]; // pairs on programs this engine does not decode
  spreadPct: number | null; // highest over lowest USD price across the rows
}

export type FetchJson = (url: string) => Promise<unknown>;

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : null;
};

// DexScreener token-pairs rows, deepest first.
export function parsePairs(json: unknown): ListedPair[] {
  if (!Array.isArray(json)) return [];
  const out: ListedPair[] = [];
  for (const p of json as Array<Record<string, unknown>>) {
    if (p.chainId !== 'solana' || typeof p.pairAddress !== 'string') continue;
    const base = (p.baseToken ?? {}) as Record<string, unknown>;
    const quote = (p.quoteToken ?? {}) as Record<string, unknown>;
    out.push({
      address: p.pairAddress,
      dex: typeof p.dexId === 'string' ? p.dexId : '?',
      labels: Array.isArray(p.labels) ? p.labels.filter((l): l is string => typeof l === 'string') : [],
      baseSymbol: typeof base.symbol === 'string' ? base.symbol : '?',
      quoteSymbol: typeof quote.symbol === 'string' ? quote.symbol : '?',
      symbols: Object.fromEntries([base, quote].flatMap((t) => (typeof t.address === 'string' && typeof t.symbol === 'string' ? [[t.address, t.symbol]] : []))),
      priceUsd: num(p.priceUsd),
      liquidityUsd: num((p.liquidity as Record<string, unknown> | undefined)?.usd),
      volume24hUsd: num((p.volume as Record<string, unknown> | undefined)?.h24),
    });
  }
  return out.sort((a, b) => (b.liquidityUsd ?? 0) - (a.liquidityUsd ?? 0));
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export class PoolService {
  constructor(
    private readonly reader: PoolReader,
    private readonly fetchJson: FetchJson,
  ) {}

  async solUsd(): Promise<number | null> {
    const s = await this.reader.read(SOL_USDC_POOL, WSOL);
    return s?.price ?? null;
  }

  async lookup(mint: string): Promise<PoolLookup> {
    const pairs = parsePairs(await this.fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`));
    const top = pairs.slice(0, MAX_PAIRS);
    // The SOL anchor is read in the same batch as the pools.
    const [snaps, solUsd] = await Promise.all([this.reader.readMany(top.map((p) => ({ address: p.address, baseMint: mint }))), this.solUsd()]);
    const rows: PoolRow[] = [];
    const listed: ListedPair[] = [];
    top.forEach((pair, i) => {
      const s = snaps[i];
      if (!s) {
        listed.push(pair);
        return;
      }
      const usd = quoteUsd(s.quoteMint, solUsd);
      rows.push({
        ...s,
        venueLabel: VENUE_LABEL[s.venue],
        quoteSymbol: s.quoteMint === WSOL ? 'SOL' : (pair.symbols[s.quoteMint] ?? s.quoteMint.slice(0, 6)),
        priceUsd: usd !== null ? s.price * usd : pair.priceUsd,
        depthUsd: usd !== null && s.depthQuote !== null ? s.depthQuote * usd : null,
        volume24hUsd: pair.volume24hUsd,
        gapPct: null,
      });
    });
    // Every read failed: say why instead of showing the pairs as merely "not decoded".
    if (rows.length === 0 && top.length > 0 && this.reader.loader.lastError) throw new Error(`Solana RPC: ${this.reader.loader.lastError}`);
    const mid = median(rows.flatMap((r) => (r.priceUsd !== null ? [r.priceUsd] : [])));
    for (const r of rows) r.gapPct = mid && r.priceUsd !== null ? (r.priceUsd / mid - 1) * 100 : null;
    rows.sort((a, b) => (b.depthUsd ?? -1) - (a.depthUsd ?? -1));
    const prices = rows.flatMap((r) => (r.priceUsd !== null ? [r.priceUsd] : []));
    const spreadPct = prices.length > 1 ? (Math.max(...prices) / Math.min(...prices) - 1) * 100 : null;
    return { mint, symbol: pairs.find((p) => p.symbols[mint])?.symbols[mint] ?? null, solUsd, depthMovePct: DEPTH_MOVE_PCT, rows, listed, spreadPct };
  }
}
