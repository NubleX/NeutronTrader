// NeutronTrader engine - Solana DEX gap ledger. The top Solana tokens and, for each, every venue DexScreener lists with
// price, depth and volume; the rows are the biggest price gaps between venues of the same token. The live snapshot comes
// from the shared ID ArtCraft feed (web3.idarti.com, one WebSocket); when that is unreachable or has no venues, the engine
// builds the same snapshot itself from Jupiter and DexScreener. Read-only: nothing here trades.

import { governor } from '../data/governor.ts';

export const LEDGER_SOCKET_URL = 'wss://web3.idarti.com/api/dex-ledger';
const TOP_URL = 'https://lite-api.jup.ag/tokens/v2/toporganicscore/1h?limit=30';
const PAIRS_URL = (mint: string): string => `https://api.dexscreener.com/token-pairs/v1/solana/${mint}`;
export const LEDGER_TOKENS = 20;
const MAX_PAIRS_PER_TOKEN = 30;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface LedgerPair {
  dex: string;
  pair: string;
  quote: string;
  quoteMint: string;
  priceUsd: number;
  liquidityUsd: number;
  baseLiquidityUsd?: number;
  quoteLiquidityUsd?: number;
  volume24hUsd: number;
  txns24h?: number;
}

export interface LedgerToken {
  mint: string;
  symbol: string;
  name: string;
  verified: boolean;
  pairs: LedgerPair[];
}

export interface LedgerSnapshot {
  updatedAt: number;
  tokens: LedgerToken[];
  failedLookups?: number;
  lastError?: string;
}

export type QuoteFilter = 'any' | 'SOL' | 'USDC';

export interface LedgerFilters {
  minLiquidityUsd: number;
  minVolumeUsd: number;
  minGapPct: number;
  quote: QuoteFilter;
  venue: string;
  verifiedOnly: boolean;
}

export const DEFAULT_FILTERS: LedgerFilters = { minLiquidityUsd: 10_000, minVolumeUsd: 1_000, minGapPct: 0, quote: 'any', venue: 'any', verifiedOnly: false };

export interface LedgerRow {
  mint: string;
  symbol: string;
  verified: boolean;
  buy: LedgerPair;
  sell: LedgerPair;
  gapPct: number;
  pools: number;
  venues: number;
  liquidityUsd: number;
  volume24hUsd: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

export function parseTopTokens(raw: unknown, limit = LEDGER_TOKENS): Array<Omit<LedgerToken, 'pairs'>> {
  return (Array.isArray(raw) ? raw : [])
    .filter((t): t is Record<string, unknown> => isObj(t) && typeof t.id === 'string' && BASE58.test(t.id))
    .slice(0, limit)
    .map((t) => ({ mint: t.id as string, symbol: text(t.symbol, 16) || '?', name: text(t.name, 48), verified: t.isVerified === true }));
}

export function parsePairs(mint: string, raw: unknown): LedgerPair[] {
  const out: LedgerPair[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!isObj(p) || !isObj(p.baseToken) || p.baseToken.address !== mint) continue;
    const priceUsd = numOrNull(p.priceUsd);
    const pair = typeof p.pairAddress === 'string' && BASE58.test(p.pairAddress) ? p.pairAddress : '';
    if (!pair || priceUsd === null || priceUsd <= 0) continue;
    const liq = isObj(p.liquidity) ? p.liquidity : {};
    const liquidityUsd = numOrNull(liq.usd) ?? 0;
    const baseAmount = numOrNull(liq.base) ?? 0;
    // Concentrated pools can hold almost all value on one side; keep both sides' USD value.
    const baseLiquidityUsd = Math.min(liquidityUsd, baseAmount * priceUsd);
    const h24 = isObj(p.txns) && isObj(p.txns.h24) ? p.txns.h24 : null;
    out.push({
      dex: text(p.dexId, 24) || '?',
      pair,
      quote: text(isObj(p.quoteToken) ? p.quoteToken.symbol : '', 12),
      quoteMint: isObj(p.quoteToken) && typeof p.quoteToken.address === 'string' && BASE58.test(p.quoteToken.address) ? p.quoteToken.address : '',
      priceUsd,
      liquidityUsd,
      baseLiquidityUsd,
      quoteLiquidityUsd: Math.max(0, liquidityUsd - baseLiquidityUsd),
      volume24hUsd: numOrNull(isObj(p.volume) ? p.volume.h24 : null) ?? 0,
      txns24h: h24 ? (numOrNull(h24.buys) ?? 0) + (numOrNull(h24.sells) ?? 0) : 0,
    });
    if (out.length >= MAX_PAIRS_PER_TOKEN) break;
  }
  return out;
}

export async function buildLedgerSnapshot(fetchJson: (url: string) => Promise<unknown>): Promise<LedgerSnapshot> {
  const tokens = parseTopTokens(await fetchJson(TOP_URL));
  const errors: string[] = [];
  const withPairs = await Promise.all(
    tokens.map(async (t) => {
      try {
        return { ...t, pairs: parsePairs(t.mint, await fetchJson(PAIRS_URL(t.mint))) };
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        return { ...t, pairs: [] };
      }
    }),
  );
  return { updatedAt: Date.now(), tokens: withPairs, failedLookups: errors.length, ...(errors[0] ? { lastError: errors[0].slice(0, 120) } : {}) };
}

/** A snapshot worth showing: at least three tokens with two or more venues. */
export function isUsableSnapshot(s: LedgerSnapshot | null): boolean {
  return !!s && s.tokens.filter((t) => t.pairs.length >= 2).length >= 3;
}

export function isLedgerSnapshot(v: unknown): v is LedgerSnapshot {
  return isObj(v) && typeof v.updatedAt === 'number' && Array.isArray(v.tokens) && v.tokens.every((t) => isObj(t) && typeof t.mint === 'string' && Array.isArray(t.pairs));
}

/** Depth a trade can use: the smaller side of the pool. */
export function pairDepthUsd(p: LedgerPair): number {
  if (p.baseLiquidityUsd === undefined || p.quoteLiquidityUsd === undefined) return p.liquidityUsd / 2;
  return Math.min(p.baseLiquidityUsd, p.quoteLiquidityUsd);
}

const SOL_SYMBOLS = new Set(['SOL', 'WSOL']);
// Pools quoted in an obscure token inherit its price errors, so "any" still means a major quote.
const MAJOR_QUOTES = new Set(['SOL', 'WSOL', 'USDC', 'USDT']);

function quoteMatches(p: LedgerPair, q: QuoteFilter): boolean {
  const s = p.quote.toUpperCase();
  if (q === 'any') return MAJOR_QUOTES.has(s);
  if (q === 'SOL') return SOL_SYMBOLS.has(s);
  return s === 'USDC';
}

function rowFor(token: LedgerToken, pairs: LedgerPair[]): LedgerRow | null {
  const first = pairs[0];
  if (!first) return null;
  let buy = first;
  let sell = first;
  for (const p of pairs) {
    if (p.priceUsd < buy.priceUsd) buy = p;
    if (p.priceUsd > sell.priceUsd) sell = p;
  }
  return {
    mint: token.mint,
    symbol: token.symbol,
    verified: token.verified,
    buy,
    sell,
    gapPct: ((sell.priceUsd - buy.priceUsd) / buy.priceUsd) * 100,
    pools: pairs.length,
    venues: new Set(pairs.map((p) => p.dex)).size,
    liquidityUsd: pairs.reduce((s, p) => s + p.liquidityUsd, 0),
    volume24hUsd: pairs.reduce((s, p) => s + p.volume24hUsd, 0),
  };
}

export function ledgerRows(snapshot: LedgerSnapshot | null, f: LedgerFilters, limit = 10): LedgerRow[] {
  if (!snapshot) return [];
  const rows: LedgerRow[] = [];
  for (const token of snapshot.tokens) {
    if (f.verifiedOnly && !token.verified) continue;
    const pairs = token.pairs.filter((p) => p.priceUsd > 0 && pairDepthUsd(p) >= f.minLiquidityUsd && p.volume24hUsd >= f.minVolumeUsd && quoteMatches(p, f.quote));
    if (pairs.length < 2) continue;
    const row = rowFor(token, pairs);
    if (!row) continue;
    if (f.venue !== 'any' && row.buy.dex !== f.venue && row.sell.dex !== f.venue) continue;
    if (row.gapPct < f.minGapPct) continue;
    rows.push(row);
  }
  return rows.sort((a, b) => b.gapPct - a.gapPct).slice(0, limit);
}

export function ledgerVenues(s: LedgerSnapshot | null): string[] {
  return s ? [...new Set(s.tokens.flatMap((t) => t.pairs.map((p) => p.dex)))].sort() : [];
}

export type LedgerVia = 'live feed' | 'local' | null;

export interface FeedStatus {
  via: LedgerVia;
  updatedAt: number | null;
  error: string | null;
}

interface SocketLike {
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close(): void;
}

export interface FeedDeps {
  openSocket?: (url: string) => SocketLike;
  fetchJson?: (url: string) => Promise<unknown>;
  now?: () => number;
  onUpdate?: (s: LedgerSnapshot, via: LedgerVia) => void;
  retryMinMs?: number; // first reconnect delay (tests shorten it)
}

const LOCAL_REFRESH_MS = 30_000;
const IDLE_STOP_MS = 5 * 60_000;
const SOCKET_WAIT_MS = 6_000;
const RETRY_MIN_MS = 15_000; // first reconnect to the shared feed after it drops
const RETRY_MAX_MS = 5 * 60_000;

/**
 * Keeps the newest snapshot while someone is looking: the shared feed refreshes only while a client is connected, so the
 * socket opens on demand and closes after five idle minutes. Falls back to a local build every 30 s.
 */
export class DexLedgerFeed {
  private snapshot: LedgerSnapshot | null = null;
  private via: LedgerVia = null;
  private error: string | null = null;
  private socket: SocketLike | null = null;
  private localTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs: number;
  private gotSocketData = false;
  private readonly openSocket: (url: string) => SocketLike;
  private readonly fetchJson: (url: string) => Promise<unknown>;

  constructor(private readonly deps: FeedDeps = {}) {
    this.retryMs = deps.retryMinMs ?? RETRY_MIN_MS;
    this.openSocket = deps.openSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.fetchJson =
      deps.fetchJson ??
      (async (url) => {
        const source = url.includes('jup.ag') ? 'jupiter' : 'dexscreener';
        const r = await governor.governedFetch(source, url, undefined, { timeoutMs: 8_000 });
        return (await r.json()) as unknown;
      });
  }

  /** Mark interest; starts the feed if idle. */
  touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), IDLE_STOP_MS);
    if (!this.socket && !this.localTimer && !this.retryTimer) this.start();
  }

  current(): { snapshot: LedgerSnapshot | null; status: FeedStatus } {
    return { snapshot: this.snapshot, status: { via: this.via, updatedAt: this.snapshot?.updatedAt ?? null, error: this.error } };
  }

  private set(s: LedgerSnapshot, via: LedgerVia): void {
    this.snapshot = s;
    this.via = via;
    this.error = null;
    this.deps.onUpdate?.(s, via);
  }

  private start(): void {
    this.gotSocketData = false;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    try {
      const ws = this.openSocket(LEDGER_SOCKET_URL);
      this.socket = ws;
      ws.onmessage = (e) => {
        try {
          const data: unknown = JSON.parse(String(e.data));
          if (!isLedgerSnapshot(data)) return;
          if (isUsableSnapshot(data)) {
            this.gotSocketData = true;
            this.retryMs = this.deps.retryMinMs ?? RETRY_MIN_MS;
            this.stopLocal(); // the shared feed is back: one source at a time
            this.set(data, 'live feed');
          } else if (!this.gotSocketData) {
            // The shared feed cannot reach its sources right now: build the ledger locally instead.
            this.error = data.lastError ? `shared feed: ${data.lastError}` : 'shared feed has no venues';
            this.closeSocket();
            this.startLocal();
            this.scheduleRetry();
          }
        } catch {
          // malformed frame
        }
      };
      ws.onclose = () => {
        this.socket = null;
        if (!this.idleTimer) return; // nobody is looking: stay closed
        this.startLocal();
        this.scheduleRetry();
      };
      ws.onerror = () => {
        this.error = 'shared feed unreachable';
      };
      this.waitTimer = setTimeout(() => {
        this.waitTimer = null;
        if (!this.gotSocketData) this.startLocal(); // stopped again as soon as the socket delivers
      }, SOCKET_WAIT_MS);
    } catch {
      this.startLocal();
    }
  }

  // Try the shared feed again while someone is looking, backing off up to RETRY_MAX_MS.
  private scheduleRetry(): void {
    if (this.retryTimer || !this.idleTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.idleTimer && !this.socket) this.start();
    }, this.retryMs);
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
  }

  private stopLocal(): void {
    if (this.localTimer) clearInterval(this.localTimer);
    this.localTimer = null;
  }

  private startLocal(): void {
    if (this.localTimer) return;
    const run = async (): Promise<void> => {
      try {
        this.set(await buildLedgerSnapshot(this.fetchJson), 'local');
      } catch (err) {
        this.error = err instanceof Error ? err.message : 'ledger unavailable';
      }
    };
    void run();
    this.localTimer = setInterval(() => void run(), LOCAL_REFRESH_MS);
  }

  private closeSocket(): void {
    const ws = this.socket;
    this.socket = null;
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  }

  stop(): void {
    this.closeSocket();
    this.stopLocal();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.waitTimer) clearTimeout(this.waitTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.idleTimer = null;
    this.waitTimer = null;
    this.retryTimer = null;
    this.retryMs = this.deps.retryMinMs ?? RETRY_MIN_MS;
  }
}
