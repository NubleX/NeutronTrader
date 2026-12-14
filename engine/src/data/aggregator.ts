// NeutronTrader engine - merges Birdeye + GeckoTerminal + DexScreener as PEER
// streams, with no single "primary" source.
// Each source can fail independently; when two or more agree closely on
// price, confidence is higher. Disagreement is surfaced, not hidden.

import type { Snapshot } from '../signals/momentum.ts';
import * as marketSources from './marketSources.ts';
import type { CurateOpts } from './marketSources.ts';
import * as birdeye from './birdeye.ts';
import { jupiterConfigured, jupiterPrices } from './jupiter.ts';

export interface AggregatedSnapshot {
  tokenMint: string;
  symbol: string | null;
  sources: Snapshot[];
  consensusPrice: number | null;
  priceSpreadPct: number | null; // disagreement between sources, as % of lowest
  best: Snapshot; // highest-liquidity source, used for scoring
  // Real on-chain pool/pair address (DexScreener-sourced), for anything
  // that needs an actual account to watch - e.g. WS log subscriptions.
  // Birdeye's snapshot has no pool-level address (toSnapshot() stands in
  // the mint address for `pool`), so `best.pool` is NOT safe to use for
  // that purpose when Birdeye wins the liquidity comparison.
  dexPool: string | null;
  // Count of price-only peers (Jupiter, Birdeye /defi/price) in consensus/spread.
  extraPriceCount: number;
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

// extraPrices are price-only peers: they join consensus/spread but are never
// candidates for `best` and never become a Snapshot (no pool address).
export function buildAggregate(
  mint: string,
  dexPairs: Snapshot[],
  birdeyeSnap: Snapshot | null,
  extraPrices: readonly number[] = [],
): AggregatedSnapshot | null {
  const results = [dexPairs[0] ?? null, birdeyeSnap].filter((s): s is Snapshot => s !== null);
  if (!results.length) return null;

  const extras = extraPrices.filter((p) => isFinite(p) && p > 0);
  const prices = [...results.map((s) => s.priceNow).filter((p) => p > 0), ...extras];
  const consensusPrice = prices.length ? median(prices) : null;
  const priceSpreadPct =
    prices.length > 1 ? ((Math.max(...prices) - Math.min(...prices)) / Math.min(...prices)) * 100 : null;

  // Prefer the source reporting the most liquidity.
  const best = results.reduce((a, b) => (b.liquidityUsd > a.liquidityUsd ? b : a));

  return {
    tokenMint: mint,
    symbol: best.symbol ?? null,
    sources: results,
    consensusPrice,
    priceSpreadPct,
    best,
    dexPool: dexPairs[0]?.pool ?? null,
    extraPriceCount: extras.length,
  };
}

export async function fetchMint(mint: string, opts: { useBirdeye?: boolean; timeoutMs?: number } = {}): Promise<AggregatedSnapshot | null> {
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const useBirdeye = opts.useBirdeye ?? true;
  const [dexPairs, birdeyeSnap] = await Promise.all([
    marketSources.dexPairs(mint, timeoutMs).catch(() => [] as Snapshot[]),
    useBirdeye
      ? birdeye.tokenOverview(mint, timeoutMs).then((o) => birdeye.toSnapshot(mint, o)).catch(() => null)
      : Promise.resolve(null),
  ]);
  return buildAggregate(mint, dexPairs, birdeyeSnap);
}

// Same data as fetchMint for many mints with ONE DexScreener call per 30
// mints; Birdeye overview stays per-mint (governed, so over-budget mints
// simply get no Birdeye peer this cycle). Also returns the cross-venue
// arbitrage check computed from the same pairs (no extra call).
export async function fetchMintsBatch(
  mints: string[],
  opts: { useBirdeye?: boolean; timeoutMs?: number } = {},
): Promise<Map<string, { agg: AggregatedSnapshot | null; arb: ArbOpportunity | null }>> {
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const useBirdeye = opts.useBirdeye ?? true;
  const [pairsByMint, jup] = await Promise.all([
    marketSources.dexTokensBatch(mints, timeoutMs).catch(() => new Map<string, Snapshot[]>()),
    jupiterConfigured() ? jupiterPrices(mints, timeoutMs).catch(() => new Map<string, { usdPrice: number }>()) : Promise.resolve(new Map<string, { usdPrice: number }>()),
  ]);
  const out = new Map<string, { agg: AggregatedSnapshot | null; arb: ArbOpportunity | null }>();
  await Promise.all(
    mints.map(async (mint) => {
      const pairs = pairsByMint.get(mint) ?? [];
      const bsnap = useBirdeye
        ? await birdeye.tokenOverview(mint, timeoutMs).then((o) => birdeye.toSnapshot(mint, o)).catch(() => null)
        : null;
      const extras: number[] = [];
      const jp = jup.get(mint)?.usdPrice;
      if (jp !== undefined) extras.push(jp);
      if (useBirdeye && bsnap === null) {
        const bp = await birdeye.tokenPrice(mint, timeoutMs).catch(() => null);
        if (bp !== null) extras.push(bp);
      }
      out.set(mint, { agg: buildAggregate(mint, pairs, bsnap, extras), arb: arbFromPairs(mint, pairs) });
    }),
  );
  return out;
}

// Discovery pass: GeckoTerminal trending, optionally curated down to
// "old, liquid, methodical" per marketSources.curate(). No Birdeye call
// here - trending discovery doesn't need a paid-tier key to get started.
export async function discoverTrending(opts: { curated?: boolean; curate?: CurateOpts; timeoutMs?: number } = {}): Promise<Snapshot[]> {
  const snaps = await marketSources.trending(opts.timeoutMs ?? 12_000);
  return opts.curated === false ? snaps : marketSources.curate(snaps, opts.curate);
}

export interface ArbVenue {
  pool: string;
  dex: string | null;
  price: number;
  liquidityUsd: number;
}

export interface ArbOpportunity {
  tokenMint: string;
  symbol: string | null;
  cheapest: ArbVenue;
  priciest: ArbVenue;
  spreadPct: number;
}

// Below this spread, swap fees on both legs + any slippage eat the whole
// thing - not a real opportunity, just noise.
const ARB_MIN_SPREAD_PCT = 2;
// Ignore dust pools - a 50% spread on a $500 pool isn't tradeable at any
// size that matters, and is usually just a stale/abandoned pair.
const ARB_MIN_LIQUIDITY_USD = 1000;

// Real cross-venue comparison: DexScreener's /tokens/{mint} endpoint
// returns every pair this mint trades on across every DEX, not just one.
// Alert-only: this bot has no execution path, paper or otherwise, for
// actually buying on one venue and selling on another.
export function arbFromPairs(mint: string, pairs: Snapshot[]): ArbOpportunity | null {
  const liquid = pairs.filter((p) => p.priceNow > 0 && p.liquidityUsd >= ARB_MIN_LIQUIDITY_USD);
  if (liquid.length < 2) return null;

  let cheapest = liquid[0]!;
  let priciest = liquid[0]!;
  for (const p of liquid) {
    if (p.priceNow < cheapest.priceNow) cheapest = p;
    if (p.priceNow > priciest.priceNow) priciest = p;
  }
  if (cheapest.pool === priciest.pool) return null;

  const spreadPct = ((priciest.priceNow - cheapest.priceNow) / cheapest.priceNow) * 100;
  if (spreadPct < ARB_MIN_SPREAD_PCT) return null;

  const toVenue = (s: Snapshot): ArbVenue => ({ pool: s.pool, dex: s.dex ?? null, price: s.priceNow, liquidityUsd: s.liquidityUsd });
  return {
    tokenMint: mint,
    symbol: cheapest.symbol ?? priciest.symbol ?? null,
    cheapest: toVenue(cheapest),
    priciest: toVenue(priciest),
    spreadPct,
  };
}

export async function crossVenueArbitrage(mint: string, timeoutMs = 12_000): Promise<ArbOpportunity | null> {
  return arbFromPairs(mint, await marketSources.dexPairs(mint, timeoutMs));
}
