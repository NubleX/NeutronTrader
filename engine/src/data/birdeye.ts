// NeutronTrader engine - Birdeye client. One peer stream among several (see
// aggregator.ts) - not treated as "the" primary source.
// Requires BIRDEYE_API_KEY (env var, or stored via security/keyVault.ts).
// The user brings their own key - this module never signs anyone up.

import type { Snapshot, Window } from '../signals/momentum.ts';
import { keyVault } from '../security/keyVault.ts';
import { governor, SourceCoolingError, SourceHttpError } from './governor.ts';

const BASE_URL = 'https://public-api.birdeye.so';

export class BirdeyeConfigError extends Error {}

function apiKey(): string {
  const fromEnv = process.env.BIRDEYE_API_KEY;
  if (fromEnv) return fromEnv;
  const fromVault = keyVault.getApiKey('birdeye');
  if (fromVault) return fromVault;
  throw new BirdeyeConfigError('BIRDEYE_API_KEY not set (env var or the Birdeye key on the Exchanges tab)');
}

export function birdeyeConfigured(): boolean {
  try {
    apiKey();
    return true;
  } catch {
    return false;
  }
}

function headers(): Record<string, string> {
  return { 'X-API-KEY': apiKey(), 'x-chain': 'solana', accept: 'application/json' };
}

const QUOTA_STATUSES = new Set([400, 401, 402, 403]);
const QUOTA_BODY = /usage limit|compute units|quota|exceeded/i;
const QUOTA_COOLDOWN_MS = 3_600_000;

// Birdeye's compute-unit cap is per endpoint: /defi/price can keep working
// while /defi/token_overview and /defi/ohlcv are exhausted.
const endpointCooledUntil = new Map<string, number>();

export function birdeyeEndpointAvailable(path: string): boolean {
  return (endpointCooledUntil.get(path) ?? 0) <= Date.now();
}

export function __resetBirdeyeCooldownsForTests(): void {
  endpointCooledUntil.clear();
}

async function getJson<T>(path: string, params: Record<string, string | number | boolean>, timeoutMs = 12_000): Promise<T> {
  const until = endpointCooledUntil.get(path) ?? 0;
  if (until > Date.now()) throw new SourceCoolingError('birdeye', 'cooling', until - Date.now());
  const url = new URL(BASE_URL + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  try {
    const r = await governor.governedFetch('birdeye', url.toString(), { headers: headers() }, { timeoutMs });
    return (await r.json()) as T;
  } catch (e) {
    if (e instanceof SourceHttpError && QUOTA_STATUSES.has(e.status) && QUOTA_BODY.test(e.body)) {
      endpointCooledUntil.set(path, Date.now() + QUOTA_COOLDOWN_MS);
    }
    throw e;
  }
}

export interface TokenOverview {
  address: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  liquidity?: number;
  price?: number;
  mc?: number;
  supply?: number;
  priceChange5mPercent?: number;
  priceChange1hPercent?: number;
  priceChange24hPercent?: number;
  v5m?: number;
  v5mUSD?: number;
  v24h?: number;
  v24hUSD?: number;
  buy5m?: number;
  sell5m?: number;
  uniqueWallet5m?: number;
  [key: string]: unknown;
}

export async function tokenOverview(mint: string, timeoutMs = 12_000): Promise<TokenOverview> {
  const raw = await getJson<{ data: TokenOverview }>('/defi/token_overview', { address: mint }, timeoutMs);
  return raw.data;
}

export async function tokenPrice(mint: string, timeoutMs = 12_000): Promise<number | null> {
  const raw = await getJson<{ data?: { value?: unknown } }>('/defi/price', { address: mint }, timeoutMs);
  const v = raw?.data?.value;
  return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
}

export interface TokenSecurity {
  creatorAddress?: string | null;
  ownerAddress?: string | null;
  top10HolderPercent?: number;
  mutableMetadata?: boolean;
  freezeable?: boolean;
  freezeAuthority?: string | null;
  transferFeeEnable?: boolean;
  isToken2022?: boolean;
  lockInfo?: unknown;
  [key: string]: unknown;
}

export async function tokenSecurity(mint: string, timeoutMs = 12_000): Promise<TokenSecurity> {
  const raw = await getJson<{ data: TokenSecurity }>('/defi/token_security', { address: mint }, timeoutMs);
  return raw.data;
}

export type OhlcvType = '1m' | '5m' | '15m' | '30m' | '1H' | '4H' | '1D';

export interface OhlcvCandle {
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  unixTime: number;
  type: string;
}

export async function ohlcv(mint: string, type: OhlcvType, timeFrom: number, timeTo: number, timeoutMs = 12_000): Promise<OhlcvCandle[]> {
  const raw = await getJson<{ data: { items: OhlcvCandle[] } }>(
    '/defi/ohlcv',
    { address: mint, type, time_from: timeFrom, time_to: timeTo },
    timeoutMs,
  );
  return raw.data.items;
}

export interface HolderItem {
  amount: string;
  decimals: number;
  mint: string;
  owner: string;
  token_account: string;
  ui_amount: number;
}

export interface TokenHolders {
  holder: number; // total distinct holder count reported by Birdeye
  top10_hold_percent: number;
  items: HolderItem[];
}

// Shape confirmed live against GET /defi/v3/token/holder (50 CU) - not
// guessed from docs. `owner` can repeat across items (e.g. a pool
// authority holding multiple token accounts for different pairs).
export async function tokenHolders(mint: string, limit = 20, offset = 0, timeoutMs = 12_000): Promise<TokenHolders> {
  const raw = await getJson<{ data: TokenHolders }>('/defi/v3/token/holder', { address: mint, limit, offset }, timeoutMs);
  return raw.data;
}

export interface RecentTrade {
  txHash: string;
  source: string;
  blockUnixTime: number;
  owner: string;
  side: 'buy' | 'sell';
  basePrice: number;
  base: { symbol: string; address: string; uiAmount: number };
  quote: { symbol: string; address: string; uiAmount: number };
}

interface RawTradeItem {
  txHash: string;
  source: string;
  blockUnixTime: number;
  owner: string;
  side: 'buy' | 'sell';
  basePrice: number;
  base: { symbol: string; address: string; uiAmount: number };
  quote: { symbol: string; address: string; uiAmount: number };
}

// Shape confirmed live against GET /defi/txs/token (10 CU). Meant to be
// called sparingly - event-driven off src/data/solanaWs.ts activity on a
// watched pool, not polled every cycle. This is the detail-extraction step;
// the free WS is the trigger.
export async function recentTrades(mint: string, limit = 10, timeoutMs = 12_000): Promise<RecentTrade[]> {
  const raw = await getJson<{ data: { items: RawTradeItem[] } }>(
    '/defi/txs/token',
    { address: mint, offset: 0, limit, tx_type: 'swap' },
    timeoutMs,
  );
  return raw.data.items;
}

export interface TopTrader {
  owner: string;
  volume: number;
  volumeBuy: number;
  volumeSell: number;
  trade: number;
  tradeBuy: number;
  tradeSell: number;
  tags?: string[];
}

export async function topTraders(mint: string, timeFrame: '24h' | '1h' | '7d' = '24h', limit = 10, timeoutMs = 12_000): Promise<TopTrader[]> {
  const raw = await getJson<{ data: { items: TopTrader[] } }>(
    '/defi/v2/tokens/top_traders',
    { address: mint, time_frame: timeFrame, sort_by: 'volume', limit },
    timeoutMs,
  );
  return raw.data.items;
}

export async function trendingTokens(limit = 20, timeoutMs = 12_000): Promise<Array<{ address: string; symbol?: string }>> {
  const raw = await getJson<{ data: { tokens: Array<{ address: string; symbol?: string }> } }>(
    '/defi/token_trending',
    { sort_by: 'rank', sort_type: 'asc', limit },
    timeoutMs,
  );
  return raw.data.tokens;
}

// Adapts token_overview into the shared Snapshot shape so it can sit in
// aggregator.ts alongside the Gecko/DexScreener normalizers as a peer.
export function toSnapshot(mint: string, o: TokenOverview): Snapshot {
  const num = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : 0);
  const price = num(o.price);
  if (!(price > 0)) throw new Error(`birdeye overview without price for ${mint}`);
  const v5 = num(o.v5mUSD ?? o.v5m);
  const v24 = num(o.v24hUSD ?? o.v24h);
  const b5 = num(o.buy5m);
  const s5 = num(o.sell5m);
  const windows: Record<string, Window> = {
    '5m': { priceChange: num(o.priceChange5mPercent), vol: v5, buyUsd: v5 * (b5 + s5 > 0 ? b5 / (b5 + s5) : 0), buyers: b5, sellers: s5 },
    '1h': { priceChange: num(o.priceChange1hPercent), vol: 0, buyUsd: 0, buyers: 0, sellers: 0 },
    '6h': { priceChange: 0, vol: 0, buyUsd: 0, buyers: 0, sellers: 0 },
    '1d': { priceChange: num(o.priceChange24hPercent), vol: v24, buyUsd: 0, buyers: 0, sellers: 0 },
  };
  return {
    pool: mint,
    tokenMint: mint,
    symbol: o.symbol || null,
    source: 'birdeye',
    fdv: num(o.mc),
    priceNow: price,
    price1m: price,
    price5m: price / (1 + num(o.priceChange5mPercent) / 100),
    volumeNow: v5,
    volumeBaseline: v24 > 0 ? v24 / 288 : 0,
    liquidityUsd: num(o.liquidity),
    top10HolderPct: 0,
    holdersKnown: false,
    freshWalletRatio: 0,
    priceChange5m: num(o.priceChange5mPercent),
    buyers5m: b5,
    sellers5m: s5,
    windows,
  };
}
