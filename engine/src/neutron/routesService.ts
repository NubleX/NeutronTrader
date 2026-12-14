// NeutronTrader engine - risk-scored cross-chain USDC routes (read-only).
//
// Asks each bridge API for a quote (routes/routes.ts builds and
// parses them), then scores every quote on the bridge's design and its
// incident history from DefiLlama's hack list (routes/risk.ts). Nothing is
// signed or sent: quotes use placeholder addresses.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import type { Governor } from '../data/governor.ts';
import { CHAINS, best, buildRequest, parseQuote, type ChainKey, type RouteQuote, type Source } from '../routes/routes.ts';
import { bestSafe, parseHacks, routeRisk, type Hack, type Risk } from '../routes/risk.ts';
import { keyVault } from '../security/keyVault.ts';
import { RpcError } from './rpc.ts';
import { arr, num, obj, str } from './validate.ts';

export const ROUTE_SOURCES: readonly Source[] = ['lifi', 'debridge', 'relay', 'across', 'near'];
const HACKS_URL = 'https://api.llama.fi/hacks';
const HACKS_CACHE = 'data/hacks.json';
const HACKS_TTL_MS = 12 * 3_600_000;

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface ScoredQuote extends RouteQuote {
  risk: Risk;
}

export interface RouteAnswer {
  from: ChainKey;
  to: ChainKey;
  sizeUsd: number;
  quotes: ScoredQuote[];
  best: ScoredQuote | null; // most USDC out
  safe: ScoredQuote | null; // lowest risk within 5 bps of the best output
  misses: Array<{ source: Source; reason: string }>;
  hacksKnown: number;
}

export class RoutesService {
  private hacks: Hack[] = [];
  private hacksAt = 0;

  constructor(
    private readonly gov: Governor,
    private readonly fetcher: Fetcher = (url, init) => fetch(url, init),
  ) {}

  chains(): Array<{ key: ChainKey; evmId: number | null }> {
    return (Object.keys(CHAINS) as ChainKey[]).map((key) => ({ key, evmId: CHAINS[key].evmId }));
  }

  async loadHacks(nowMs = Date.now()): Promise<Hack[]> {
    if (this.hacks.length && nowMs - this.hacksAt < HACKS_TTL_MS) return this.hacks;
    try {
      const res = await this.gov.governedFetch('defillama', HACKS_URL, {}, { timeoutMs: 60_000 });
      const raw = (await res.json()) as unknown;
      this.hacks = parseHacks(raw);
      this.hacksAt = nowMs;
      mkdirSync('data', { recursive: true });
      writeFileSync(HACKS_CACHE, JSON.stringify(raw));
    } catch {
      if (!this.hacks.length && existsSync(HACKS_CACHE)) {
        this.hacks = parseHacks(JSON.parse(readFileSync(HACKS_CACHE, 'utf8')) as unknown);
        this.hacksAt = nowMs - HACKS_TTL_MS + 600_000; // try the network again in 10 minutes
      }
    }
    return this.hacks;
  }

  async quote(params: unknown): Promise<RouteAnswer> {
    const o = obj(params);
    const from = str(o, 'from', { max: 20 }) as ChainKey;
    const to = str(o, 'to', { max: 20 }) as ChainKey;
    if (!CHAINS[from] || !CHAINS[to]) throw new RpcError('bad-params', `chains must be among ${Object.keys(CHAINS).join(', ')}`);
    if (from === to) throw new RpcError('bad-params', 'from and to must differ');
    const sizeUsd = num(o, 'sizeUsd', { min: 1, max: 1_000_000 });
    const wanted = o.sources === undefined ? ROUTE_SOURCES : arr(o, 'sources', 10).map(String);
    const sources = ROUTE_SOURCES.filter((s) => wanted.includes(s));

    const acrossKey = keyVault.getApiKey('across');
    const misses: RouteAnswer['misses'] = [];
    const [hacks, results] = await Promise.all([
      this.loadHacks(),
      Promise.all(
        sources.map(async (source): Promise<RouteQuote | null> => {
          if (source === 'across' && !acrossKey) {
            misses.push({ source, reason: 'needs an Across API key (Exchanges tab)' });
            return null;
          }
          const req = buildRequest(source, CHAINS[from], CHAINS[to], sizeUsd);
          if (!req) {
            misses.push({ source, reason: 'route not offered' });
            return null;
          }
          try {
            const auth: Record<string, string> = source === 'across' && acrossKey ? { authorization: `Bearer ${acrossKey}` } : {};
            const res = await this.fetcher(req.url, {
              ...req.init,
              headers: { accept: 'application/json', ...((req.init?.headers as Record<string, string> | undefined) ?? {}), ...auth },
              signal: AbortSignal.timeout(20_000),
            });
            const text = await res.text();
            let body: unknown = null;
            try {
              body = JSON.parse(text);
            } catch {
              /* not JSON */
            }
            const q = res.ok ? parseQuote(source, body, CHAINS[from], CHAINS[to], sizeUsd, Date.now()) : null;
            if (!q) misses.push({ source, reason: res.ok ? 'no usable quote' : `HTTP ${res.status}` });
            return q;
          } catch (e) {
            misses.push({ source, reason: e instanceof Error ? e.message.slice(0, 120) : 'request failed' });
            return null;
          }
        }),
      ),
    ]);

    const nowSec = Math.floor(Date.now() / 1000);
    const riskOf = (q: RouteQuote): Risk => routeRisk(q, hacks, nowSec);
    const quotes = results.filter((q): q is RouteQuote => q !== null);
    const scored = quotes.map((q) => ({ ...q, risk: riskOf(q) })).sort((a, b) => b.outUsd / b.inUsd - a.outUsd / a.inUsd);
    const pick = (q: RouteQuote | null): ScoredQuote | null => (q ? scored.find((s) => s.source === q.source && s.tool === q.tool) ?? null : null);
    return { from, to, sizeUsd, quotes: scored, best: pick(best(quotes)), safe: pick(bestSafe(quotes, riskOf)), misses, hacksKnown: hacks.length };
  }
}
