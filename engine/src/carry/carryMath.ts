// NeutronTrader engine - carry: replays a delta-neutral funding trade on stored hourly rates. Long spot N, short perp N: price
// moves cancel, and the short receives rate x N every hour (pays when the rate is negative). Pure, no network.
//
// Rule: at each hour, average the previous `lookbackH` rates (only the past, never the hour being paid). Flat and the
// average is above `enterAbove`: open, paying entry costs, and collect this hour's payment. In a position and the average
// is below `exitBelow`: close, paying exit costs, without this hour's payment. Open at the end: closed at the last hour.
//
// Not modelled: basis P&L (spot vs perp mark at entry vs exit, assumed equal), notional drift with price (constant N),
// rebalancing and liquidation of the short, and interest on idle margin.

export interface CarryRule {
  lookbackH: number;
  enterAbove: number; // per hour, fraction
  exitBelow: number; // per hour, fraction
}

export interface CarryCosts {
  notionalUsd: number; // N, each leg
  perpFeePct: number; // per perp fill, percent (0.045 = Hyperliquid base taker)
  spotFeePct: number; // per spot fill, percent
  slippagePct: number; // per fill on each leg, percent (half-spread plus impact)
  fixedUsd: number; // per round trip (bridging, transfers), charged at the open
  leverage: number; // perp leverage: margin = N / leverage, capital = N + N / leverage
}

export interface CarryResult {
  hours: number; // hours the replay covered
  hoursIn: number;
  trades: number; // round trips
  fundingUsd: number;
  costsUsd: number;
  netUsd: number;
  capitalUsd: number;
  netAprPct: number; // net over capital, annualized over the hours covered
  grossAprPct: number; // funding only
  negShare: number; // share of in-position hours paid against us
  maxDrawdownUsd: number; // worst fall of the cumulative net
  breakEvenHours: number | null; // hours of the average in-position rate to pay one round trip
  dailyT: number | null; // t-stat of daily net while in a position (null under 2 days)
  days: number;
}

export interface RatePoint {
  timeMs: number;
  rate: number;
}

const HOURS_PER_YEAR = 8760;

export function roundTripCostUsd(c: CarryCosts): number {
  const perLeg = (c.perpFeePct + c.spotFeePct + 2 * c.slippagePct) / 100;
  return 2 * perLeg * c.notionalUsd + c.fixedUsd;
}

export function capitalUsd(c: CarryCosts): number {
  return c.notionalUsd * (1 + 1 / Math.max(1, c.leverage));
}

export function replayCarry(series: readonly RatePoint[], rule: CarryRule, costs: CarryCosts): CarryResult {
  const N = costs.notionalUsd;
  const openCost = ((costs.perpFeePct + costs.spotFeePct + 2 * costs.slippagePct) / 100) * N + costs.fixedUsd;
  const closeCost = ((costs.perpFeePct + costs.spotFeePct + 2 * costs.slippagePct) / 100) * N;
  let open = false;
  let trades = 0;
  let hoursIn = 0;
  let neg = 0;
  let funding = 0;
  let cost = 0;
  let cum = 0;
  let peak = 0;
  let maxDd = 0;
  let inRateSum = 0;
  const daily = new Map<number, number>();
  const step = (delta: number, timeMs: number): void => {
    cum += delta;
    peak = Math.max(peak, cum);
    maxDd = Math.max(maxDd, peak - cum);
    const day = Math.floor(timeMs / 86_400_000);
    daily.set(day, (daily.get(day) ?? 0) + delta);
  };
  const start = Math.max(1, rule.lookbackH);
  let window = 0;
  for (let i = 0; i < Math.min(start, series.length); i++) window += series[i]!.rate;
  for (let i = start; i < series.length; i++) {
    const avg = window / start;
    const p = series[i]!;
    if (!open && avg > rule.enterAbove) {
      open = true;
      trades++;
      cost += openCost;
      step(-openCost, p.timeMs);
    } else if (open && avg < rule.exitBelow) {
      open = false;
      cost += closeCost;
      step(-closeCost, p.timeMs);
    }
    if (open) {
      const pay = p.rate * N;
      funding += pay;
      hoursIn++;
      inRateSum += p.rate;
      if (p.rate < 0) neg++;
      step(pay, p.timeMs);
    }
    window += p.rate - series[i - start]!.rate;
  }
  if (open && series.length > 0) {
    cost += closeCost;
    step(-closeCost, series[series.length - 1]!.timeMs);
  }
  const hours = Math.max(0, series.length - start);
  const capital = capitalUsd(costs);
  const net = funding - cost;
  const annual = hours > 0 ? HOURS_PER_YEAR / hours : 0;
  const avgIn = hoursIn > 0 ? inRateSum / hoursIn : 0;
  const days = [...daily.values()];
  return {
    hours,
    hoursIn,
    trades,
    fundingUsd: funding,
    costsUsd: cost,
    netUsd: net,
    capitalUsd: capital,
    netAprPct: capital > 0 ? (net / capital) * annual * 100 : 0,
    grossAprPct: capital > 0 ? (funding / capital) * annual * 100 : 0,
    negShare: hoursIn > 0 ? neg / hoursIn : 0,
    maxDrawdownUsd: maxDd,
    breakEvenHours: avgIn > 0 ? roundTripCostUsd(costs) / (avgIn * N) : null,
    dailyT: tStat(days),
    days: days.length,
  };
}

export function tStat(xs: readonly number[]): number | null {
  if (xs.length < 2) return null;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1);
  if (v === 0) return mean === 0 ? 0 : mean > 0 ? Infinity : -Infinity;
  return mean / Math.sqrt(v / xs.length);
}

// Average cost in percent of filling `usd` against one side of a book, over the mid. null when the book is too thin.
export function impactPct(levels: ReadonlyArray<{ px: number; sz: number }>, mid: number, usd: number): number | null {
  if (!(mid > 0) || !(usd > 0)) return null;
  let left = usd;
  let coins = 0;
  for (const l of levels) {
    const take = Math.min(left, l.px * l.sz);
    coins += take / l.px;
    left -= take;
    if (left <= 1e-9) break;
  }
  if (left > 1e-9 || coins <= 0) return null;
  const avgPx = usd / coins;
  return (Math.abs(avgPx - mid) / mid) * 100;
}
