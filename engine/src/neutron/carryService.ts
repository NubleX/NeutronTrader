// NeutronTrader engine - Hyperliquid funding carry (read-only research view).
//
// scan: the perps by 24 h volume with the next hourly funding rate and its APR.
// history: hourly funding for one coin over N days, replayed as an always-in
// delta-neutral carry (long spot, short perp) with Hyperliquid base-tier fees
// (carry/carryMath.ts). Nothing is traded.

import { HyperliquidInfo, type PerpCtx } from '../carry/hyperliquid.ts';
import { replayCarry, type CarryCosts, type CarryResult, type CarryRule } from '../carry/carryMath.ts';
import { RpcError } from './rpc.ts';
import { obj, optNum, str } from './validate.ts';

const HOURS_PER_YEAR = 8760;
const ALWAYS_IN: CarryRule = { lookbackH: 1, enterAbove: -Infinity, exitBelow: -Infinity };
const PERP_TAKER_PCT = 0.045;
const SPOT_TAKER_PCT = 0.07;

export interface CarryRow {
  coin: string;
  fundingPerHour: number;
  aprPct: number;
  markPx: number;
  openInterestUsd: number;
  dayVolumeUsd: number;
  premium: number;
  maxLeverage: number;
}

export function carryRows(perps: readonly PerpCtx[], top: number): CarryRow[] {
  return [...perps]
    .filter((p) => p.markPx > 0)
    .sort((a, b) => b.dayNtlVlm - a.dayNtlVlm)
    .slice(0, top)
    .map((p) => ({
      coin: p.coin,
      fundingPerHour: p.fundingPerHour,
      aprPct: p.fundingPerHour * HOURS_PER_YEAR * 100,
      markPx: p.markPx,
      openInterestUsd: p.openInterest * p.markPx,
      dayVolumeUsd: p.dayNtlVlm,
      premium: p.premium,
      maxLeverage: p.maxLeverage,
    }));
}

export class CarryService {
  constructor(private readonly info: HyperliquidInfo = new HyperliquidInfo()) {}

  async scan(params: unknown): Promise<{ at: string; rows: CarryRow[] }> {
    const top = optNum(obj(params), 'top', { min: 1, max: 100, int: true }) ?? 20;
    return { at: new Date().toISOString(), rows: carryRows(await this.info.perps(), top) };
  }

  async history(params: unknown): Promise<{ coin: string; days: number; points: number; result: CarryResult; costs: CarryCosts }> {
    const o = obj(params);
    const coin = str(o, 'coin', { max: 20, re: /^[A-Za-z0-9]+$/ });
    const days = optNum(o, 'days', { min: 1, max: 90, int: true }) ?? 30;
    const notionalUsd = optNum(o, 'notionalUsd', { min: 10, max: 1e7 }) ?? 1000;
    const leverage = optNum(o, 'leverage', { min: 1, max: 20 }) ?? 2;
    const now = Date.now();
    const series = (await this.info.fundingSince(coin, now - days * 86_400_000, now)).map((f) => ({ timeMs: f.timeMs, rate: f.rate }));
    if (series.length < 2) throw new RpcError('no-data', `no funding history for ${coin}`);
    const costs: CarryCosts = { notionalUsd, perpFeePct: PERP_TAKER_PCT, spotFeePct: SPOT_TAKER_PCT, slippagePct: 0.05, fixedUsd: 0, leverage };
    return { coin, days, points: series.length, result: replayCarry(series, ALWAYS_IN, costs), costs };
  }
}
