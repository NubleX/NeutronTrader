// NeutronTrader engine - the route risk score. Aggregators rank routes on output and speed; this also scores
// what can go wrong on the way: the bridge's design, its recorded incidents, the token's security flags and flagged
// counterparties. Pure: the caller passes the incident list (DefiLlama hacks, api.llama.fi/hacks, free), GoPlus flags
// and flagged-address hits. Score 0-100, higher is riskier; weights are judgment calls, written here so they can be argued.
// A clean record means "no incident recorded", not "safe": DefiLlama's list has gaps (no Wormhole 2022 entry).
// GoPlus token-security flags of the token a route delivers (fetched by the caller; null when unknown).
export interface TokenSecurity {
  token: string;
  honeypot: boolean | null;
  buyTaxPct: number | null;
  sellTaxPct: number | null;
  mintable: boolean | null;
  ownerChangeBalance: boolean | null;
  hiddenOwner: boolean | null;
  cannotSellAll: boolean | null;
  openSource: boolean | null;
  raw: string; // the whole record as JSON
}
import { fairOut, type RouteQuote, type Source } from './routes.ts';

export interface Hack {
  date: number; // unix seconds
  name: string;
  classification: string;
  technique: string;
  amountUsd: number | null;
  bridgeHack: boolean;
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** DefiLlama /hacks rows; malformed rows are dropped. */
export function parseHacks(raw: unknown): Hack[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((v) => {
    const x = rec(v);
    const date = Number(x.date);
    if (typeof x.name !== 'string' || !Number.isFinite(date)) return [];
    const amt = Number(x.amount);
    return [{
      date, name: x.name, classification: String(x.classification ?? ''), technique: String(x.technique ?? ''),
      amountUsd: x.amount === null || x.amount === undefined || !Number.isFinite(amt) ? null : amt, bridgeHack: x.bridgeHack === true,
    }];
  });
}

/**
 * How a bridge moves value, from each project's own docs:
 * - intent: a relayer or solver pays the user from its own funds and is repaid later; the user is exposed only
 *   during the fill window and no pool of user money sits in the bridge (0-TVL designs like deBridge DLN);
 * - canonical: a rollup's own bridge, as safe as the rollup;
 * - burn-mint: the issuer burns and mints its own token (Circle CCTP);
 * - pool: liquidity pools on each chain hold user money;
 * - lock-mint: the source locks, the target mints a wrapped copy (the design behind the largest bridge hacks);
 * - unknown: not classified yet; scored as risky until it is.
 */
export type Design = 'intent' | 'canonical' | 'burn-mint' | 'pool' | 'lock-mint' | 'unknown';

export const DESIGN_POINTS: Record<Design, number> = { intent: 10, canonical: 5, 'burn-mint': 5, pool: 25, 'lock-mint': 35, unknown: 30 };

export interface BridgeInfo { design: Design; hackNames: readonly string[] } // hackNames: exact DefiLlama names

/** Keyed by the tool our quote parser records (routes.ts parseQuote; LI.FI passes its own tool key). */
export const BRIDGES: Readonly<Record<string, BridgeInfo>> = {
  across: { design: 'intent', hackNames: ['Across'] },
  dln: { design: 'intent', hackNames: ['deBridge', 'DLN'] },
  relay: { design: 'intent', hackNames: ['Relay'] },
  relaydepository: { design: 'intent', hackNames: ['Relay'] },
  near: { design: 'intent', hackNames: ['NEAR Intents'] },
  lifiIntents: { design: 'intent', hackNames: [] }, // LI.FI's own incidents come in through AGGREGATOR_HACKS
  arbitrum: { design: 'canonical', hackNames: [] },
  cctp: { design: 'burn-mint', hackNames: [] },
  stargate: { design: 'pool', hackNames: ['Stargate Finance'] },
  stargateV2: { design: 'pool', hackNames: ['Stargate Finance'] },
  layerswap: { design: 'unknown', hackNames: ['LayerSwap'] },
  polymer: { design: 'unknown', hackNames: [] },
  polymerStandard: { design: 'unknown', hackNames: [] },
};

/** An aggregator's own contracts sit in the path of every route it returns, so its incidents count too. */
export const AGGREGATOR_HACKS: Readonly<Partial<Record<Source, readonly string[]>>> = { lifi: ['LI.FI', 'LiFi Finance'] };

export type Level = 'low' | 'medium' | 'high' | 'block';

export interface Risk { score: number; level: Level; reasons: string[] }

export interface Flags {
  token?: TokenSecurity | null; // GoPlus flags of the token received (null: not checked)
  flagged?: readonly string[]; // flagged-address hits (sanctions or scam lists) on the token, its deployer or the route's contracts
}

const DAY = 86_400;
const HALF_LIFE_DAYS = 365;
const RECENT_DAYS = 30;
const INCIDENT_CAP = 45;

/** Off-chain incidents (DNS, phishing, social engineering) do not touch the contracts an API caller uses. */
const offChain = (h: Hack): boolean => /frontend|social engineering|phishing/i.test(`${h.classification} ${h.technique}`);

/** Points for one incident: base by kind plus a log of the amount, halved every year. */
export function incidentPoints(h: Hack, nowSec: number): number {
  const ageDays = Math.max(0, (nowSec - h.date) / DAY);
  const size = Math.log10(1 + (h.amountUsd ?? 0) / 1e5);
  const base = offChain(h) ? 3 + 2 * size : 8 + 6 * size;
  return base * 0.5 ** (ageDays / HALF_LIFE_DAYS);
}

export function levelOf(score: number): Level {
  return score >= 70 ? 'block' : score >= 40 ? 'high' : score >= 20 ? 'medium' : 'low';
}

const usd = (n: number | null): string => (n === null ? 'amount unknown' : `$${(n / 1e6).toFixed(1)}M`);

/** Risk of one quote's route. */
export function routeRisk(q: Pick<RouteQuote, 'source' | 'tool'>, hacks: readonly Hack[], nowSec: number, flags: Flags = {}): Risk {
  const reasons: string[] = [];
  if (flags.flagged?.length) return { score: 100, level: 'block', reasons: [`flagged address: ${flags.flagged.join(', ')}`] };
  const t = flags.token;
  if (t?.honeypot) return { score: 100, level: 'block', reasons: ['token is a honeypot (GoPlus)'] };
  if (t?.cannotSellAll) return { score: 100, level: 'block', reasons: ['token cannot be sold in full (GoPlus)'] };

  const info = BRIDGES[q.tool ?? ''];
  const design: Design = info?.design ?? 'unknown';
  let score = DESIGN_POINTS[design];
  reasons.push(`${q.tool ?? 'no tool'}: ${design} design (+${DESIGN_POINTS[design]})`);

  const names = new Set([...(info?.hackNames ?? []), ...(AGGREGATOR_HACKS[q.source] ?? [])]);
  const mine = hacks.filter((h) => names.has(h.name) && h.date <= nowSec);
  let inc = 0;
  for (const h of mine) {
    const p = incidentPoints(h, nowSec);
    inc += p;
    const ageDays = Math.floor((nowSec - h.date) / DAY);
    reasons.push(`${h.name} ${new Date(h.date * 1000).toISOString().slice(0, 10)}: ${h.technique || h.classification}, ${usd(h.amountUsd)} (+${p.toFixed(1)})`);
    if (ageDays <= RECENT_DAYS) {
      const bump = offChain(h) ? 10 : 25;
      inc += bump;
      reasons.push(`incident ${ageDays} d ago (+${bump})`);
    }
  }
  score += Math.min(INCIDENT_CAP, inc);
  if (!mine.length) reasons.push('no incident recorded (DefiLlama hacks; the list has gaps)');

  if (t) {
    const taxPct = Math.max(t.buyTaxPct ?? 0, t.sellTaxPct ?? 0);
    if (taxPct > 5) { score += 30; reasons.push(`token tax ${taxPct.toFixed(1)}% (+30)`); }
    for (const [on, what] of [[t.mintable, 'owner can mint'], [t.hiddenOwner, 'hidden owner'], [t.ownerChangeBalance, 'owner can change balances']] as const) {
      if (on) { score += 10; reasons.push(`${what} (+10)`); }
    }
    if (t.openSource === false) { score += 15; reasons.push('token source not verified (+15)'); }
  }
  score = Math.min(100, Math.round(score));
  return { score, level: levelOf(score), reasons };
}

/**
 * The safe pick: among quotes that are not blocked and pay within `slackBps` of the best output per dollar sent, the lowest risk,
 * then the highest output, then the fastest. With slack 0 it is the best output among unblocked quotes.
 */
export function bestSafe(qs: readonly RouteQuote[], riskOf: (q: RouteQuote) => Risk, slackBps = 5): RouteQuote | null {
  const ok = qs.map((q) => ({ q, r: riskOf(q) })).filter((x) => x.r.level !== 'block');
  if (!ok.length) return null;
  const top = Math.max(...ok.map((x) => fairOut(x.q)));
  return ok
    .filter((x) => fairOut(x.q) >= top * (1 - slackBps / 1e4))
    .sort((a, b) => a.r.score - b.r.score || fairOut(b.q) - fairOut(a.q) || (a.q.etaSec ?? 1e9) - (b.q.etaSec ?? 1e9))[0]!.q;
}
