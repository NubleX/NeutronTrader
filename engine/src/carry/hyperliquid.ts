// NeutronTrader engine - carry: Hyperliquid's public info API (POST https://api.hyperliquid.xyz/info, no key). Perp contexts
// (funding, open interest, marks, volume), hourly funding history, spot markets and order books. Read-only: nothing here
// signs or sends. Every call goes through the governor as source 'hyperliquid'.

import { governor, SourceCoolingError, type Governor } from '../data/governor.ts';

export const HL_INFO_URL = 'https://api.hyperliquid.xyz/info';

// Fixed interest component of Hyperliquid funding: 0.01% per 8 h = 0.00125% per hour, 11.6% APR paid to shorts (docs,
// Trading > Funding). A coin funding at exactly this rate carries no premium.
export const HL_BASE_FUNDING_PER_HOUR = 0.0000125;

export type InfoPost = (body: Record<string, unknown>) => Promise<unknown>;

export interface PerpCtx {
  coin: string;
  maxLeverage: number;
  fundingPerHour: number; // the rate of the next hourly payment, as a fraction (0.0000125 = 0.00125%)
  premium: number;
  markPx: number;
  oraclePx: number;
  openInterest: number; // in coins
  dayNtlVlm: number; // USD
}

export interface FundingPoint {
  coin: string;
  timeMs: number;
  rate: number; // per hour, fraction
  premium: number;
}

export interface SpotMarket {
  name: string; // what the book call takes: 'PURR/USDC' or '@<index>'
  base: string; // base token name, e.g. 'UBTC', 'HYPE'
  quote: string;
  markPx: number;
  dayNtlVlm: number;
}

export interface BookLevel {
  px: number;
  sz: number;
}

export interface Book {
  bids: BookLevel[];
  asks: BookLevel[];
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function governedInfoPost(gov: Governor = governor): InfoPost {
  return async (body) => {
    const res = await gov.governedFetch('hyperliquid', HL_INFO_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { timeoutMs: 15_000 });
    return (await res.json()) as unknown;
  };
}

// For batch jobs (the study): wait out the governor's budget or cooldown instead of failing, up to `tries` times.
export function patientPost(post: InfoPost, tries = 20, sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms)): InfoPost {
  return async (body) => {
    for (let i = 0; ; i++) {
      try {
        return await post(body);
      } catch (e) {
        if (!(e instanceof SourceCoolingError) || e.reason === 'off' || i + 1 >= tries) throw e;
        await sleep(Math.min(60_000, Math.max(250, e.retryInMs)));
      }
    }
  };
}

export function parsePerpCtxs(raw: unknown): PerpCtx[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const meta: unknown = raw[0];
  const ctxs: unknown = raw[1];
  if (!isObj(meta) || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) return [];
  const out: PerpCtx[] = [];
  meta.universe.forEach((u: unknown, i: number) => {
    const c: unknown = ctxs[i];
    if (!isObj(u) || !isObj(c) || typeof u.name !== 'string' || u.isDelisted === true) return;
    out.push({
      coin: u.name,
      maxLeverage: num(u.maxLeverage),
      fundingPerHour: num(c.funding),
      premium: num(c.premium),
      markPx: num(c.markPx),
      oraclePx: num(c.oraclePx),
      openInterest: num(c.openInterest),
      dayNtlVlm: num(c.dayNtlVlm),
    });
  });
  return out;
}

export function parseFunding(raw: unknown): FundingPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: FundingPoint[] = [];
  for (const r of raw) {
    if (!isObj(r) || typeof r.coin !== 'string' || typeof r.time !== 'number') continue;
    out.push({ coin: r.coin, timeMs: r.time, rate: num(r.fundingRate), premium: num(r.premium) });
  }
  return out;
}

export function parseSpotMarkets(raw: unknown): SpotMarket[] {
  if (!Array.isArray(raw) || raw.length < 2) return [];
  const meta: unknown = raw[0];
  const ctxs: unknown = raw[1];
  if (!isObj(meta) || !Array.isArray(meta.tokens) || !Array.isArray(meta.universe) || !Array.isArray(ctxs)) return [];
  const tokenName = new Map<number, string>();
  for (const t of meta.tokens) if (isObj(t) && typeof t.index === 'number' && typeof t.name === 'string') tokenName.set(t.index, t.name);
  const ctxByCoin = new Map<string, Record<string, unknown>>();
  for (const c of ctxs) if (isObj(c) && typeof c.coin === 'string') ctxByCoin.set(c.coin, c);
  const out: SpotMarket[] = [];
  for (const u of meta.universe) {
    if (!isObj(u) || typeof u.name !== 'string' || !Array.isArray(u.tokens) || u.tokens.length < 2) continue;
    const base = tokenName.get(num(u.tokens[0]));
    const quote = tokenName.get(num(u.tokens[1]));
    if (!base || !quote) continue;
    const c = ctxByCoin.get(u.name);
    out.push({ name: u.name, base, quote, markPx: num(c?.markPx), dayNtlVlm: num(c?.dayNtlVlm) });
  }
  return out;
}

export function parseBook(raw: unknown): Book | null {
  if (!isObj(raw) || !Array.isArray(raw.levels) || raw.levels.length < 2) return null;
  const side = (v: unknown): BookLevel[] =>
    Array.isArray(v) ? v.filter(isObj).map((l) => ({ px: num(l.px), sz: num(l.sz) })).filter((l) => l.px > 0 && l.sz > 0) : [];
  return { bids: side(raw.levels[0]), asks: side(raw.levels[1]) };
}

export class HyperliquidInfo {
  constructor(private readonly post: InfoPost = governedInfoPost()) {}

  async perps(): Promise<PerpCtx[]> {
    return parsePerpCtxs(await this.post({ type: 'metaAndAssetCtxs' }));
  }

  // One page (at most 500 hourly points) from startMs.
  async fundingPage(coin: string, startMs: number): Promise<FundingPoint[]> {
    return parseFunding(await this.post({ type: 'fundingHistory', coin, startTime: startMs }));
  }

  // Every hourly point from startMs up to now, page by page.
  async fundingSince(coin: string, startMs: number, nowMs = Date.now()): Promise<FundingPoint[]> {
    const out: FundingPoint[] = [];
    let from = startMs;
    for (let guard = 0; guard < 100 && from < nowMs; guard++) {
      const page = await this.fundingPage(coin, from);
      if (page.length === 0) break;
      out.push(...page);
      const last = page[page.length - 1]!.timeMs;
      if (last < from) break;
      from = last + 1;
      if (page.length < 500) break;
    }
    return out;
  }

  async spotMarkets(): Promise<SpotMarket[]> {
    return parseSpotMarkets(await this.post({ type: 'spotMetaAndAssetCtxs' }));
  }

  async book(coin: string): Promise<Book | null> {
    return parseBook(await this.post({ type: 'l2Book', coin }));
  }
}
