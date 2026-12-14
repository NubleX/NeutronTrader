// NeutronTrader engine - per-source request governor. Every outbound market-data
// HTTP call goes through governedFetch, so one provider's 429 cools only
// that provider and total call volume stays inside a known budget.
// Pure aside from the injected fetch/clock/usage path: unit-testable without network.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type SourceId = 'gecko' | 'coingecko' | 'dexscreener' | 'birdeye' | 'solanatracker' | 'solanatracker_trades' | 'solanatracker_trending' | 'jupiter' | 'raydium' | 'orca' | 'meteora' | 'solana_rpc' | 'hyperliquid' | 'defillama' | 'goplus';
export const SOURCE_IDS: readonly SourceId[] = ['gecko', 'coingecko', 'dexscreener', 'birdeye', 'solanatracker', 'solanatracker_trades', 'solanatracker_trending', 'jupiter', 'raydium', 'orca', 'meteora', 'solana_rpc', 'hyperliquid', 'defillama', 'goplus'];

export interface SourceLimit {
  perMin: number;
  burst: number;
}

// Starting estimates of each provider's free tier. Tune after observing
// real call volume (see Task 8 verification).
export const SOURCE_LIMITS: Record<SourceId, SourceLimit> = {
  gecko: { perMin: 10, burst: 3 },
  coingecko: { perMin: 25, burst: 3 }, // Demo plan: 30/min
  dexscreener: { perMin: 60, burst: 10 },
  birdeye: { perMin: 30, burst: 5 },
  solanatracker: { perMin: 20, burst: 3 },
  solanatracker_trades: { perMin: 6, burst: 2 },
  solanatracker_trending: { perMin: 2, burst: 1 },
  jupiter: { perMin: 40, burst: 5 },
  raydium: { perMin: 20, burst: 3 },
  orca: { perMin: 20, burst: 3 },
  meteora: { perMin: 20, burst: 3 },
  // Solana JSON-RPC reads (pool accounts): public mainnet RPC or a Helius key.
  solana_rpc: { perMin: 120, burst: 20 },
  // Carry: Hyperliquid's public /info allows 1200 weight per minute per IP (fundingHistory and l2Book weigh 20); DefiLlama
  // free about 500 calls per 5 minutes.
  hyperliquid: { perMin: 40, burst: 10 },
  defillama: { perMin: 30, burst: 5 },
  goplus: { perMin: 20, burst: 3 }, // token security (research): free tier, limit undocumented
};

// SolanaTracker Data API free plan: 2,500 credits/month (~1 credit per call).
// CoinGecko Demo plan: 10,000 calls/month (cap leaves headroom).
// Chart + trades caps leave headroom; counters persist across restarts.
// Helius free plan: about 1M credits a month; NEUTRON_RPC_MONTHLY_CAP caps what Solana RPC reads may spend.
const rpcCap = Number(process.env.NEUTRON_RPC_MONTHLY_CAP);
export const SOURCE_MONTHLY_CAPS: Partial<Record<SourceId, number>> = {
  solanatracker: 1500,
  solanatracker_trades: 500,
  solanatracker_trending: 100,
  coingecko: 9000,
  solana_rpc: Number.isFinite(rpcCap) && rpcCap >= 0 ? rpcCap : 300_000,
};
export const DEFAULT_USAGE_PATH = 'data/governorUsage.json';
const USAGE_SAVE_MIN_MS = 10_000;
const BUDGET_RETRY_CAP_MS = 3_600_000;

export interface SourceUsage {
  month: string;
  used: number;
  cap: number | null;
}

const monthKey = (t: number): string => new Date(t).toISOString().slice(0, 7);
const msUntilNextMonth = (t: number): number => {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - t;
};

export interface SourceHealth {
  state: 'ok' | 'cooling' | 'budget' | 'off';
  cooldownMs: number;
  budgetLeft: number;
  callsLastMin: number;
}

export interface StateChange {
  source: SourceId;
  from: 'ok' | 'cooling' | 'budget';
  to: 'ok' | 'cooling' | 'budget';
  cooldownMs: number;
}

// "Skip this source now" - callers treat it as a normal condition, not an alert.
export class SourceCoolingError extends Error {
  readonly source: SourceId;
  readonly reason: 'cooling' | 'budget' | 'off';
  readonly retryInMs: number;
  constructor(source: SourceId, reason: 'cooling' | 'budget' | 'off', retryInMs: number) {
    super(`${source} ${reason} (retry in ${Math.ceil(retryInMs / 1000)}s)`);
    this.name = 'SourceCoolingError';
    this.source = source;
    this.reason = reason;
    this.retryInMs = retryInMs;
  }
}

// A URL safe to log: query values whose name looks like a credential are masked (Helius, for one, takes its key as
// ?api-key=), so an HTTP error never carries a key into the feed, logs or a screenshot.
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const name of [...u.searchParams.keys()]) if (/key|token|secret|auth|sig/i.test(name)) u.searchParams.set(name, '***');
    return u.toString().replaceAll('%2A%2A%2A', '***');
  } catch {
    return url.replace(/([?&][^=&]*(?:key|token|secret|auth|sig)[^=&]*=)[^&]*/gi, '$1***');
  }
}

export class SourceHttpError extends Error {
  readonly source: SourceId;
  readonly status: number;
  readonly body: string;
  constructor(source: SourceId, status: number, url: string, body = '') {
    super(`${source} HTTP ${status} ${redactUrl(url).slice(0, 100)}`);
    this.name = 'SourceHttpError';
    this.source = source;
    this.status = status;
    this.body = body;
  }
}

const MIN_MS = 60_000;
const COOLDOWN_BASE_MS = 15_000;
const COOLDOWN_MAX_MS = 120_000;
const RETRY_AFTER_CAP_MS = 300_000;
const STRIKE_DECAY_MS = 120_000;

// Retry-After in whole/decimal seconds only. HTTP-date and garbage return
// null so the caller falls back to the exponential schedule.
export function parseRetryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const ms = Number(trimmed) * 1000;
  if (ms <= 0) return null;
  return Math.min(ms, RETRY_AFTER_CAP_MS);
}

export interface GovernorDeps {
  limits?: Record<SourceId, SourceLimit>;
  now?: () => number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  caps?: Partial<Record<SourceId, number>>;
  // File for monthly usage counters; null/undefined disables persistence.
  usagePath?: string | null;
}

export interface GovernedOpts {
  timeoutMs?: number;
  // The source is a bag of unrelated hosts: a 429 cools only the host
  // that sent it, silently, instead of the whole source.
  perHost?: boolean;
}

export interface Governor {
  governedFetch(source: SourceId, url: string, init?: RequestInit, opts?: GovernedOpts): Promise<Response>;
  canCall(source: SourceId): boolean;
  health(): Record<SourceId, SourceHealth>;
  usage(): Record<SourceId, SourceUsage>;
  onStateChange(listener: (e: StateChange) => void): () => void;
  cool(source: SourceId, ms: number): void;
  // A user switch: a source switched off answers every call with SourceCoolingError('off').
  setEnabled(source: SourceId, on: boolean): void;
  isEnabled(source: SourceId): boolean;
  reset(): void;
}

interface Bucket {
  tokens: number;
  lastRefill: number;
  cooldownUntil: number;
  cooldownSetAt: number;
  strikes: number;
  lastStrikeAt: number;
  calls: number[];
  lastCooling: boolean;
  lastBudget: boolean;
}

export function createGovernor(deps: GovernorDeps = {}): Governor {
  const limits = deps.limits ?? SOURCE_LIMITS;
  const now = deps.now ?? (() => Date.now());
  const doFetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const listeners = new Set<(e: StateChange) => void>();
  const buckets = {} as Record<SourceId, Bucket>;
  const caps = deps.caps ?? SOURCE_MONTHLY_CAPS;
  const usagePath = deps.usagePath ?? null;
  const counters = {} as Record<SourceId, { month: string; used: number }>;
  let lastSave = -Infinity;
  let dirty = false;

  const loadUsage = (): void => {
    const month = monthKey(now());
    for (const id of SOURCE_IDS) counters[id] = { month, used: 0 };
    if (usagePath === null || !existsSync(usagePath)) return;
    try {
      const raw: unknown = JSON.parse(readFileSync(usagePath, 'utf8'));
      if (raw === null || typeof raw !== 'object') return;
      for (const id of SOURCE_IDS) {
        const e = (raw as Record<string, unknown>)[id] as { month?: unknown; used?: unknown } | undefined;
        if (e && e.month === month && typeof e.used === 'number' && Number.isFinite(e.used) && e.used >= 0) {
          counters[id] = { month, used: Math.floor(e.used) };
        }
      }
    } catch {
      // corrupt file means zero usage
    }
  };
  const saveUsage = (force: boolean): void => {
    if (usagePath === null) return;
    const t = now();
    if (!force && t - lastSave < USAGE_SAVE_MIN_MS) return;
    try {
      mkdirSync(dirname(usagePath), { recursive: true });
      const tmp = `${usagePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(counters));
      renameSync(tmp, usagePath);
      lastSave = t;
      dirty = false;
    } catch {
      // persistence is best effort; the in-memory cap still holds
    }
  };
  const counter = (id: SourceId): { month: string; used: number } => {
    const c = counters[id];
    const month = monthKey(now());
    if (c.month !== month) {
      c.month = month;
      c.used = 0;
      dirty = true;
    }
    return c;
  };
  const capped = (id: SourceId): boolean => {
    const cap = caps[id];
    return cap !== undefined && counter(id).used >= cap;
  };
  loadUsage();

  const fresh = (id: SourceId): Bucket => ({
    tokens: limits[id].burst,
    lastRefill: now(),
    cooldownUntil: 0,
    cooldownSetAt: -Infinity,
    strikes: 0,
    lastStrikeAt: -Infinity,
    calls: [],
    lastCooling: false,
    lastBudget: false,
  });
  const reset = (): void => {
    for (const id of SOURCE_IDS) buckets[id] = fresh(id);
  };
  reset();

  const refill = (id: SourceId): void => {
    const b = buckets[id];
    const t = now();
    const elapsed = Math.max(0, t - b.lastRefill);
    b.tokens = Math.min(limits[id].burst, b.tokens + (elapsed * limits[id].perMin) / MIN_MS);
    b.lastRefill = t;
    b.calls = b.calls.filter((c) => t - c < MIN_MS);
  };

  const notify = (id: SourceId): void => {
    const b = buckets[id];
    const cooling = now() < b.cooldownUntil;
    if (cooling === b.lastCooling) return;
    const e: StateChange = {
      source: id,
      from: b.lastCooling ? 'cooling' : 'ok',
      to: cooling ? 'cooling' : 'ok',
      cooldownMs: Math.max(0, b.cooldownUntil - now()),
    };
    b.lastCooling = cooling;
    for (const l of listeners) l(e);
  };

  const setBudget = (id: SourceId, starved: boolean, cooldownMs: number): void => {
    const b = buckets[id];
    if (b.lastBudget === starved) return;
    b.lastBudget = starved;
    const e: StateChange = { source: id, from: starved ? 'ok' : 'budget', to: starved ? 'budget' : 'ok', cooldownMs };
    for (const l of listeners) l(e);
  };

  const disabled = new Set<SourceId>();
  const hostCool = new Map<string, { until: number; strikes: number; lastStrikeAt: number }>();
  const hostKey = (source: SourceId, url: string): string => {
    try {
      return `${source}|${new URL(url).hostname}`;
    } catch {
      return `${source}|?`;
    }
  };

  return {
    async governedFetch(source, url, init, opts = {}) {
      if (disabled.has(source)) throw new SourceCoolingError(source, 'off', BUDGET_RETRY_CAP_MS);
      const hk = opts.perHost ? hostKey(source, url) : null;
      const hc = hk === null ? undefined : hostCool.get(hk);
      if (hc && now() < hc.until) throw new SourceCoolingError(source, 'cooling', hc.until - now());
      refill(source);
      const b = buckets[source];
      const t = now();
      if (t < b.cooldownUntil) {
        notify(source);
        throw new SourceCoolingError(source, 'cooling', b.cooldownUntil - t);
      }
      if (capped(source)) {
        const retryIn = Math.min(BUDGET_RETRY_CAP_MS, msUntilNextMonth(t));
        setBudget(source, true, retryIn);
        throw new SourceCoolingError(source, 'budget', retryIn);
      }
      if (b.tokens < 1) {
        notify(source);
        const retryIn = Math.ceil(((1 - b.tokens) * MIN_MS) / limits[source].perMin);
        setBudget(source, true, retryIn);
        throw new SourceCoolingError(source, 'budget', retryIn);
      }
      b.tokens -= 1;
      b.calls.push(t);
      const c = counter(source);
      c.used += 1;
      dirty = true;
      const cap = caps[source];
      saveUsage(cap !== undefined && c.used >= cap);

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 12_000);
      let res: Response;
      let errBody = '';
      try {
        res = await doFetch(url, { ...init, signal: ctrl.signal });
        // Keep the timer armed until the body is fully read so a stalled body
        // cannot hang the caller's later .json()/.text().
        if (res.ok) {
          const buf = await res.arrayBuffer();
          res = new Response(buf.byteLength === 0 ? null : buf, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
        } else {
          try {
            errBody = (await res.text()).slice(0, 200);
          } catch {
            void res.body?.cancel().catch(() => undefined);
          }
        }
      } finally {
        clearTimeout(timer);
      }

      if (res.status === 429 && hk !== null) {
        const h = hostCool.get(hk) ?? { until: 0, strikes: 0, lastStrikeAt: -Infinity };
        if (t > h.lastStrikeAt) {
          if (t - h.lastStrikeAt > STRIKE_DECAY_MS) h.strikes = 0;
          h.strikes += 1;
          h.lastStrikeAt = t;
        }
        const ms = parseRetryAfterMs(res.headers.get('retry-after')) ?? Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * 2 ** (h.strikes - 1));
        h.until = Math.max(h.until, now() + ms);
        hostCool.set(hk, h);
        if (hostCool.size > 2000) hostCool.delete(hostCool.keys().next().value as string);
        throw new SourceHttpError(source, 429, url, errBody);
      }
      if (res.status === 429) {
        // One strike per cooldown window: a request dispatched before the
        // current cooldown was set belongs to the same rate-limit event, so it
        // may only extend the cooldown, never escalate or shorten it.
        if (t > b.cooldownSetAt) {
          if (t - b.lastStrikeAt > STRIKE_DECAY_MS) b.strikes = 0;
          b.strikes += 1;
          b.lastStrikeAt = t;
        }
        const ms =
          parseRetryAfterMs(res.headers.get('retry-after')) ??
          Math.min(COOLDOWN_MAX_MS, COOLDOWN_BASE_MS * 2 ** (b.strikes - 1));
        b.cooldownUntil = Math.max(b.cooldownUntil, now() + ms);
        b.cooldownSetAt = now();
        notify(source);
        throw new SourceHttpError(source, 429, url, errBody);
      }
      if (!res.ok) throw new SourceHttpError(source, res.status, url, errBody);
      notify(source);
      setBudget(source, false, 0);
      return res;
    },

    canCall(source) {
      refill(source);
      const b = buckets[source];
      return now() >= b.cooldownUntil && b.tokens >= 1 && !capped(source);
    },

    health() {
      const out = {} as Record<SourceId, SourceHealth>;
      for (const id of SOURCE_IDS) {
        refill(id);
        notify(id);
        const b = buckets[id];
        const t = now();
        const cooling = t < b.cooldownUntil;
        if (!cooling && b.tokens >= 1 && !capped(id)) setBudget(id, false, 0);
        out[id] = {
          state: disabled.has(id) ? 'off' : cooling ? 'cooling' : b.tokens < 1 || capped(id) ? 'budget' : 'ok',
          cooldownMs: cooling ? b.cooldownUntil - t : 0,
          budgetLeft: Math.floor(b.tokens),
          callsLastMin: b.calls.length,
        };
      }
      return out;
    },

    usage() {
      if (dirty) saveUsage(false);
      const out = {} as Record<SourceId, SourceUsage>;
      for (const id of SOURCE_IDS) {
        const c = counter(id);
        out[id] = { month: c.month, used: c.used, cap: caps[id] ?? null };
      }
      return out;
    },

    onStateChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setEnabled(source, on) {
      if (on) disabled.delete(source);
      else disabled.add(source);
    },

    isEnabled(source) {
      return !disabled.has(source);
    },

    cool(source, ms) {
      const b = buckets[source];
      b.cooldownUntil = Math.max(b.cooldownUntil, now() + ms);
      b.cooldownSetAt = now();
      notify(source);
    },

    reset,
  };
}

// Process-wide instance used by all data modules.
export const governor: Governor = createGovernor({ usagePath: DEFAULT_USAGE_PATH });

const SHORT: Record<SourceId, string> = { gecko: 'GT', coingecko: 'CG', dexscreener: 'DS', birdeye: 'BE', solanatracker: 'ST', solanatracker_trades: 'SX', solanatracker_trending: 'TR', jupiter: 'JU', raydium: 'RA', orca: 'OR', meteora: 'ME', solana_rpc: 'RP', hyperliquid: 'HY', defillama: 'DL', goplus: 'GP' };

export function formatSourceHealth(
  h: Record<SourceId, SourceHealth>,
  limits: Record<SourceId, SourceLimit> = SOURCE_LIMITS,
): string {
  return SOURCE_IDS.map((id) => {
    const s = h[id];
    const body =
      s.state === 'off'
        ? 'off'
        : s.state === 'cooling'
        ? `cool ${Math.ceil(s.cooldownMs / 1000)}s`
        : s.state === 'budget'
          ? 'budget'
          : `ok ${s.callsLastMin}/${limits[id].perMin}`;
    return `${SHORT[id]} ${body}`;
  }).join('  ');
}
