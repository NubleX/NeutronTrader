// NeutronTrader engine - Public market sources (no keys, no session). CORS doesn't
// apply server-side, so these just fetch directly - no tab-relay hacks.
//   GeckoTerminal trending pools (solana): price, changes, volumes, txns.
//   DexScreener pairs by mint: second opinion on the same numbers.
//   DexScreener boosts/latest: discovery ONLY (paid promotion, never scored).
// Ported from NeutronTrader src/components/enhanced/core/package/sources.js.
// Treated as a PEER of Birdeye in aggregator.ts, not a fallback - more
// independent streams beats one "fast" all-in-one terminal.

import type { Snapshot, Window } from '../signals/momentum.ts';
import { coingeckoConfigured, coingeckoHeaders, coingeckoOnchainBase } from './coingecko.ts';
import { governor, SourceCoolingError, type Governor, type SourceId } from './governor.ts';
import { SOL_MINT, isStableMint } from './stableMints.ts';

function num(v: unknown): number {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

async function get<T>(source: SourceId, url: string, timeoutMs = 12_000): Promise<T> {
  const r = await governor.governedFetch(source, url, undefined, { timeoutMs });
  return (await r.json()) as T;
}

interface GeckoPoolItem {
  attributes?: {
    address?: string;
    name?: string;
    fdv_usd?: string;
    market_cap_usd?: string;
    pool_created_at?: string;
    base_token_price_usd?: string;
    reserve_in_usd?: string;
    price_change_percentage?: Record<string, string>;
    volume_usd?: Record<string, string>;
    transactions?: Record<string, { buys?: number; sells?: number; buyers?: number; sellers?: number }>;
  };
  relationships?: { base_token?: { data?: { id?: string } }; dex?: { data?: { id?: string } } };
}

// Every GeckoTerminal price field describes the pool's BASE token. When the tracked token is the quote side
// (AAVE / GHOSTCAT, SOL / X) the snapshot would carry the other asset's price: GHOSTCAT was quoted at AAVE's
// $155 every other cycle until 2026-10-13. `expectMint` (the token we track for this pool) rejects such items;
// without it, a SOL or stablecoin base is rejected (that snapshot would describe SOL or a dollar).
export function normalizeGecko(item: GeckoPoolItem, expectMint?: string | null): Snapshot {
  const a = item.attributes || {};
  const rel = item.relationships?.base_token || {};
  const mint = (rel.data?.id || '').replace(/^solana_/, '') || null;
  if (expectMint ? mint !== expectMint : mint !== null && (mint === SOL_MINT || isStableMint(mint))) {
    throw new Error('gecko pool base is not the tracked token');
  }
  const dex = item.relationships?.dex?.data?.id || null;
  const chg = a.price_change_percentage || {};
  const vol = a.volume_usd || {};
  const tx = a.transactions || {};
  const m5 = tx.m5 || {};
  const price = num(a.base_token_price_usd);
  if (!(price > 0)) throw new Error('gecko item without price');
  const v5 = num(vol.m5);
  const v1h = num(vol.h1);
  const v24 = num(vol.h24);
  const windows: Record<string, Window> = {
    '5m': {
      priceChange: num(chg.m5),
      vol: v5,
      buyUsd: v5 * (num(m5.buys) / Math.max(1, num(m5.buys) + num(m5.sells))),
      buyers: num(m5.buyers),
      sellers: num(m5.sellers),
    },
    '1h': { priceChange: num(chg.h1), vol: v1h, buyUsd: 0, buyers: num(tx.h1?.buyers), sellers: num(tx.h1?.sellers) },
    '6h': { priceChange: num(chg.h6), vol: num(vol.h6), buyUsd: 0, buyers: 0, sellers: 0 },
    '1d': { priceChange: num(chg.h24), vol: v24, buyUsd: 0, buyers: 0, sellers: 0 },
  };
  return {
    pool: a.address!,
    tokenMint: mint,
    symbol: (a.name || '').split(' / ')[0] || null,
    quoteSymbol: (a.name || '').split(' / ')[1] || null,
    source: 'gecko',
    dex,
    fdv: num(a.fdv_usd || a.market_cap_usd),
    createdAt: a.pool_created_at || null,
    priceNow: price,
    price1m: price,
    price5m: price / (1 + num(chg.m5) / 100),
    volumeNow: v5,
    volumeBaseline: v24 > 0 ? v24 / 288 : 0,
    liquidityUsd: num(a.reserve_in_usd),
    top10HolderPct: 0,
    holdersKnown: false,
    freshWalletRatio: 0,
    priceChange5m: num(chg.m5),
    buyers5m: num(m5.buyers),
    sellers5m: num(m5.sellers),
    windows,
  };
}

interface DexPair {
  pairAddress?: string;
  priceUsd?: string;
  priceChange?: Record<string, number>;
  volume?: Record<string, number>;
  txns?: Record<string, { buys?: number; sells?: number }>;
  baseToken?: { address?: string; symbol?: string };
  quoteToken?: { address?: string; symbol?: string };
  liquidity?: { usd?: number };
  fdv?: number;
  marketCap?: number;
  pairCreatedAt?: number;
  dexId?: string;
}

export function normalizeDex(p: DexPair): Snapshot {
  const price = num(p.priceUsd);
  if (!(price > 0)) throw new Error('dex pair without price');
  const chg = p.priceChange || {};
  const vol = p.volume || {};
  const tx = p.txns || {};
  const m5 = tx.m5 || {};
  const v5 = num(vol.m5);
  const v1h = num(vol.h1);
  const v24 = num(vol.h24);
  const b5 = num(m5.buys);
  const s5 = num(m5.sells);
  const windows: Record<string, Window> = {
    '5m': { priceChange: num(chg.m5), vol: v5, buyUsd: v5 * (b5 + s5 > 0 ? b5 / (b5 + s5) : 0), buyers: b5, sellers: s5 },
    '1h': { priceChange: num(chg.h1), vol: v1h, buyUsd: 0, buyers: num(tx.h1?.buys), sellers: num(tx.h1?.sells) },
    '6h': { priceChange: num(chg.h6), vol: num(vol.h6), buyUsd: 0, buyers: 0, sellers: 0 },
    '1d': { priceChange: num(chg.h24), vol: v24, buyUsd: 0, buyers: 0, sellers: 0 },
  };
  return {
    pool: p.pairAddress!,
    tokenMint: p.baseToken?.address || null,
    symbol: p.baseToken?.symbol || null,
    quoteSymbol: p.quoteToken?.symbol || null,
    source: 'dex',
    dex: p.dexId || null,
    fdv: num(p.fdv || p.marketCap),
    createdAt: p.pairCreatedAt ? new Date(p.pairCreatedAt).toISOString() : null,
    priceNow: price,
    price1m: price,
    price5m: price / (1 + num(chg.m5) / 100),
    volumeNow: v5,
    volumeBaseline: v24 > 0 ? v24 / 288 : 0,
    liquidityUsd: num(p.liquidity?.usd),
    top10HolderPct: 0,
    holdersKnown: false,
    freshWalletRatio: 0,
    priceChange5m: num(chg.m5),
    buyers5m: b5,
    sellers5m: s5,
    windows,
  };
}

// Deliberately does NOT swallow fetch/HTTP errors (e.g. a 429 rate limit) -
// this is the sole discovery source when no tracked mints are
// configured, so a silent failure here means a silently-empty watchlist
// with zero explanation. Let it throw; the RPC layer returns the error to the UI.
export async function trending(timeoutMs = 12_000): Promise<Snapshot[]> {
  const raw = await get<{ data?: GeckoPoolItem[] }>(
    'gecko',
    'https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1',
    timeoutMs,
  );
  const out: Snapshot[] = [];
  (raw?.data || []).forEach((item) => {
    try {
      out.push(normalizeGecko(item));
    } catch {
      /* skip malformed */
    }
  });
  return out;
}

export async function dexPairs(mint: string, timeoutMs = 12_000): Promise<Snapshot[]> {
  const raw = await get<{ pairs?: DexPair[] }>(
    'dexscreener',
    `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(mint)}`,
    timeoutMs,
  );
  const out: Snapshot[] = [];
  (raw.pairs || []).forEach((p) => {
    try {
      out.push(normalizeDex(p));
    } catch {
      /* skip */
    }
  });
  return out;
}

export interface BoostedToken {
  mint: string;
  source: 'boost';
}

// Boosted (paid) tokens: discovery leads only, never scored.
export async function boosted(timeoutMs = 12_000): Promise<BoostedToken[]> {
  const raw = await get<Array<{ chainId?: string; tokenAddress?: string }>>(
    'dexscreener',
    'https://api.dexscreener.com/token-boosts/top/v1',
    timeoutMs,
  ).catch(() => [] as never[]);
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((b) => b.chainId === 'solana' && b.tokenAddress)
    .map((b) => ({ mint: b.tokenAddress!, source: 'boost' as const }));
}

// Curated large caps: old coins with real size. Excludes stablecoins,
// wrapped majors, LSTs and other utility (methodical mode, not sniping).
const EXCLUDE_SYM: Record<string, true> = {
  USDC: true,
  USDT: true,
  EURC: true,
  USD1: true,
  UXD: true,
  USDS: true,
  DAI: true,
  PYUSD: true,
  SOL: true,
  WSOL: true,
  WETH: true,
  ETH: true,
  WBTC: true,
  CBBTC: true,
  JITOSOL: true,
  MSOL: true,
  BSOL: true,
  JTO: true,
  MNDE: true,
  JUP: true,
};

export interface CurateOpts {
  minFdv?: number;
  minVol24?: number;
  minAgeDays?: number;
  minLiquidity?: number;
  // Buys + sells in the last hour: filters pairs that print volume without trading.
  minTrades1h?: number;
  // 24h volume / liquidity above this reads as wash trading or a dead book.
  maxVolLiqRatio?: number;
}

export type CurateMode = 'established' | 'active';

// established: old, liquid, methodical (the original filter, unchanged).
// active: smaller and younger coins that actually trade - the pool where a
// 70-point momentum score is reachable (see scripts/replay.ts).
export const CURATE_MODES: Record<CurateMode, Required<CurateOpts>> = {
  established: { minFdv: 5_000_000, minVol24: 200_000, minAgeDays: 30, minLiquidity: 0, minTrades1h: 0, maxVolLiqRatio: Infinity },
  active: { minFdv: 100_000, minVol24: 30_000, minAgeDays: 0, minLiquidity: 15_000, minTrades1h: 30, maxVolLiqRatio: 150 },
};

export const CURATE_DEFAULTS = CURATE_MODES.established;

export function curate(snaps: Snapshot[], opts: CurateOpts = {}): Snapshot[] {
  // Undefined values must not overwrite defaults (a spread would make a threshold NaN).
  const o: Required<CurateOpts> = { ...CURATE_DEFAULTS };
  for (const k of Object.keys(opts) as Array<keyof CurateOpts>) if (opts[k] !== undefined) o[k] = opts[k]!;
  const now = Date.now();
  return (snaps || []).filter((s) => {
    const sym = String(s.symbol || '').toUpperCase().replace(/^\$/, '');
    if (EXCLUDE_SYM[sym]) return false;
    if (!(s.fdv !== undefined && s.fdv >= o.minFdv)) return false;
    const v24 = s.windows?.['1d']?.vol || 0;
    if (!(v24 >= o.minVol24)) return false;
    if (!(s.liquidityUsd >= o.minLiquidity)) return false;
    if (s.liquidityUsd > 0 && v24 / s.liquidityUsd > o.maxVolLiqRatio) return false;
    if (o.minTrades1h > 0) {
      const h1 = s.windows?.['1h'];
      if (!h1 || h1.buyers + h1.sellers < o.minTrades1h) return false;
    }
    if (s.createdAt) {
      const age = (now - Date.parse(s.createdAt)) / 86_400_000;
      if (!(age >= o.minAgeDays)) return false;
    }
    return true;
  });
}

export const BATCH_MAX = 30;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// One GeckoTerminal call per 30 pools; when GeckoTerminal is cooling the same
// call goes to CoinGecko's onchain mirror (own key and quota). Cooling/budget on
// both mid-way returns the partial result: callers keep cached snapshots for
// pools not returned.
// `expectMint` maps a pool to the token we track there (see normalizeGecko); unmapped pools use the default check.
export async function geckoPoolsMulti(
  pools: string[],
  timeoutMs = 12_000,
  gov: Governor = governor,
  expectMint: ReadonlyMap<string, string | null> = new Map(),
): Promise<Snapshot[]> {
  const out: Snapshot[] = [];
  for (const group of chunk(pools, BATCH_MAX)) {
    const items = await geckoMultiGroup(group, timeoutMs, gov);
    if (items === null) return out;
    for (const item of items) {
      try {
        out.push(normalizeGecko(item, expectMint.get(item.attributes?.address ?? '')));
      } catch {
        /* skip malformed */
      }
    }
  }
  return out;
}

// null = every configured gecko-family source is cooling or over budget.
async function geckoMultiGroup(group: string[], timeoutMs: number, gov: Governor): Promise<GeckoPoolItem[] | null> {
  const targets: Array<{ id: 'gecko' | 'coingecko'; url: string; init?: RequestInit }> = [
    { id: 'gecko', url: `https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/${group.join(',')}` },
  ];
  if (coingeckoConfigured()) {
    targets.push({ id: 'coingecko', url: `${coingeckoOnchainBase()}/networks/solana/pools/multi/${group.join(',')}`, init: { headers: coingeckoHeaders() } });
  }
  for (const t of targets) {
    try {
      const r = await gov.governedFetch(t.id, t.url, t.init, { timeoutMs });
      return ((await r.json()) as { data?: GeckoPoolItem[] })?.data ?? [];
    } catch (e) {
      if (!(e instanceof SourceCoolingError)) throw e;
    }
  }
  return null;
}

// One DexScreener call per 30 mints. Returns pairs grouped by base token mint.
export async function dexTokensBatch(mints: string[], timeoutMs = 12_000, gov: Governor = governor): Promise<Map<string, Snapshot[]>> {
  const out = new Map<string, Snapshot[]>();
  for (const group of chunk(mints, BATCH_MAX)) {
    try {
      const r = await gov.governedFetch(
        'dexscreener',
        `https://api.dexscreener.com/tokens/v1/solana/${group.join(',')}`,
        undefined,
        { timeoutMs },
      );
      const raw = (await r.json()) as unknown;
      if (!Array.isArray(raw)) continue;
      for (const p of raw as DexPair[]) {
        try {
          const s = normalizeDex(p);
          if (!s.tokenMint) continue;
          out.set(s.tokenMint, [...(out.get(s.tokenMint) ?? []), s]);
        } catch {
          /* skip */
        }
      }
    } catch (e) {
      if (e instanceof SourceCoolingError) return out;
      throw e;
    }
  }
  return out;
}
