// NeutronTrader engine - pure exit rules for an open paper position: breakeven after the first take-profit,
// trailing stop (fixed or ATR-scaled), time stop, liquidity drain, caller hazards, a progress mark (whole or split
// exit) and a venue change (a bonding curve migrating to a pool, a token moving to a new exchange). Each rule only ever raises the exit floor
// above the initial stop (or exits on an explicit hazard), so none of them
// can make a losing exit worse than the fixed stop already did.

import type { Position } from './ledger.ts';
import { atr } from '../signals/indicators/atr.ts';
import type { OhlcvBar } from '../signals/indicators/types.ts';

export interface ExitPolicy {
  breakevenAfterFirstTier: boolean; // after the first take-profit, the rest may not close below entry plus round-trip fees
  trailActivatePct: number; // trailing arms once the high-water gain reaches this; 0 disables
  trailGivebackPct: number; // then exit when price falls this far below the high-water mark
  timeStopMin: number; // momentum that has not shown up by now is not coming; 0 disables
  timeStopMinGainPct: number; // the time stop spares positions at least this far up
  liqDrainPct: number; // exit when pool liquidity falls this far below its value at entry; 0 disables
  // Chandelier trail: with k > 0 and a known entry ATR, the trail arms at max(trailActivatePct, k x ATR%)
  // and gives back max(trailGivebackPct, k x ATR%) from the high-water mark. 0 keeps the fixed trail.
  trailAtrK: number;
  minHoldMin: number; // signal-sell is ignored this long after entry (price stops still apply); 0 disables
  sellConfirmSteps: number; // consecutive SELL signals needed before signal-sell closes; 1 = immediately
  freeRoll: boolean; // after the first take-profit tier the rest ignores signal-sell and rides the trail
  // Progress mark: the caller reports how far the market has run toward a known end (0..1: a curve's fill toward
  // migration, a sale's raise toward its cap, a listing countdown). At the mark the position closes, or with
  // markSplitFrac < 1 only that fraction of it closes and the rest rides the trail as after a take-profit. 0 disables.
  progressMark: number;
  markSplitFrac: number;
  // When the market moves venue mid-position: 'hold' keeps it and prices exits on the new venue (the trail re-arms
  // from there), 'exit' sells on the new venue at its first price.
  onVenueChange: 'hold' | 'exit';
}

export const DEFAULT_EXIT_POLICY: ExitPolicy = {
  breakevenAfterFirstTier: true,
  trailActivatePct: 6,
  trailGivebackPct: 5,
  timeStopMin: 90,
  timeStopMinGainPct: 2,
  liqDrainPct: 30,
  trailAtrK: 0,
  minHoldMin: 0,
  sellConfirmSteps: 1,
  freeRoll: false,
  progressMark: 0,
  markSplitFrac: 1,
  onVenueChange: 'hold',
};

export type ExitReason = 'stop-loss' | 'breakeven-stop' | 'trailing-stop' | 'time-stop' | 'hazard' | 'forced-exit' | 'progress-mark' | 'venue-change';

export interface ExitContext {
  priceNow: number;
  nowMs: number;
  liquidityUsd?: number | null; // 0 or missing means unknown (normalizers map an absent field to 0), never "drained"
  hazard?: string | null; // caller-detected danger (e.g. a banned wallet trading the pool)
  progress?: number | null; // 0..1 toward the market's known end, when the caller knows one
  venue?: string | null; // where the market trades now
}

export interface ExitDecision {
  reason: ExitReason;
  detail: string;
}

// roundTripFeePct: entry + exit leg costs in percent, so a breakeven exit
// really nets about zero.
export function evaluateExit(
  pos: Position,
  ctx: ExitContext,
  policy: ExitPolicy = DEFAULT_EXIT_POLICY,
  roundTripFeePct = 0,
): ExitDecision | null {
  if (ctx.hazard) return { reason: 'hazard', detail: ctx.hazard };
  if (policy.onVenueChange === 'exit' && venueChanged(pos, ctx.venue)) {
    return { reason: 'venue-change', detail: `moved from ${pos.venue} to ${ctx.venue}` };
  }
  if (policy.progressMark > 0 && policy.markSplitFrac >= 1 && markReached(ctx.progress, policy)) {
    return { reason: 'progress-mark', detail: `progress ${(ctx.progress! * 100).toFixed(0)}% >= mark ${(policy.progressMark * 100).toFixed(0)}%` };
  }

  const entryLiq = pos.entryLiquidityUsd;
  if (policy.liqDrainPct > 0 && entryLiq != null && entryLiq > 0 && ctx.liquidityUsd != null && ctx.liquidityUsd > 0) {
    const drainPct = (1 - ctx.liquidityUsd / entryLiq) * 100;
    if (drainPct >= policy.liqDrainPct) {
      return { reason: 'hazard', detail: `liquidity drained ${drainPct.toFixed(0)}% since entry` };
    }
  }

  const changePct = (ctx.priceNow / pos.entryPrice - 1) * 100;
  const hwGainPct = (pos.highWaterPrice / pos.entryPrice - 1) * 100;

  // Highest active floor wins; its rule names the exit.
  let floorPct = pos.stopPct;
  let reason: ExitReason = 'stop-loss';
  if (policy.breakevenAfterFirstTier && tookProfit(pos) && roundTripFeePct > floorPct) {
    floorPct = roundTripFeePct;
    reason = 'breakeven-stop';
  }
  const trail = trailFor(pos, ctx.nowMs, policy);
  if (trail.activatePct > 0 && hwGainPct >= trail.activatePct) {
    const trailPct = ((pos.highWaterPrice * (1 - trail.givebackPct / 100)) / pos.entryPrice - 1) * 100;
    if (trailPct > floorPct) {
      floorPct = trailPct;
      reason = 'trailing-stop';
    }
  }
  if (changePct <= floorPct) {
    return { reason, detail: `${changePct.toFixed(1)}% <= floor ${floorPct.toFixed(1)}%` };
  }

  if (
    policy.timeStopMin > 0 &&
    !tookProfit(pos) &&
    ctx.nowMs - pos.openedAtMs >= policy.timeStopMin * 60_000 &&
    changePct < policy.timeStopMinGainPct
  ) {
    return { reason: 'time-stop', detail: `${policy.timeStopMin}m held at ${changePct.toFixed(1)}%` };
  }
  return null;
}

// A take-profit tier or a split at the mark has already banked part of the position.
export function tookProfit(pos: Position): boolean {
  return pos.tiersHit.length > 0 || pos.markHit === true;
}

export function venueChanged(pos: Position, venue: string | null | undefined): boolean {
  return !!venue && !!pos.venue && venue !== pos.venue;
}

function markReached(progress: number | null | undefined, policy: ExitPolicy): boolean {
  return progress != null && Number.isFinite(progress) && progress >= policy.progressMark;
}

// The fraction of the original position to close at the mark when the policy splits there; null when not due.
export function markSplitDue(pos: Position, progress: number | null | undefined, policy: ExitPolicy): number | null {
  if (policy.progressMark <= 0 || policy.markSplitFrac >= 1 || pos.markHit === true) return null;
  return markReached(progress, policy) && policy.markSplitFrac > 0 ? policy.markSplitFrac : null;
}

// Trail geometry for one position right now. Fixed percentages unless the policy scales them by the
// position's entry ATR (chandelier).
export function trailFor(pos: Position, nowMs: number, policy: ExitPolicy): { activatePct: number; givebackPct: number } {
  if (policy.trailActivatePct <= 0) return { activatePct: 0, givebackPct: policy.trailGivebackPct };
  const atr = pos.atrPct != null && Number.isFinite(pos.atrPct) && pos.atrPct > 0 ? pos.atrPct : null;
  if (policy.trailAtrK > 0 && atr !== null) {
    const k = policy.trailAtrK * atr;
    return { activatePct: Math.max(policy.trailActivatePct, k), givebackPct: Math.max(policy.trailGivebackPct, k) };
  }
  return { activatePct: policy.trailActivatePct, givebackPct: policy.trailGivebackPct };
}

// Initial stop from 1m volatility: a flat -6% is noise on a coin whose 1m
// ATR is 3%, and loose on one that barely moves. Clamped so a quiet coin
// never gets a hair-trigger and a wild one never risks more than maxPct.
export function atrStopPct(atrPct: number | null, opts: { k?: number; minPct?: number; maxPct?: number; fallbackPct?: number } = {}): number {
  const k = opts.k ?? 2.5;
  const minPct = opts.minPct ?? 4;
  const maxPct = opts.maxPct ?? 10;
  const fallback = opts.fallbackPct ?? -6;
  if (atrPct == null || !isFinite(atrPct) || atrPct <= 0) return fallback;
  return -Math.min(maxPct, Math.max(minPct, k * atrPct));
}

// Latest ATR as a percent of the latest close, from the tail of 1m bars
// (only the last `tail` bars are read). Null until there is enough history.
export function atrPctOf(bars: readonly OhlcvBar[], period = 14, tail = 120): number | null {
  const recent = bars.slice(Math.max(0, bars.length - tail));
  if (recent.length < period + 1) return null;
  const last = atr(recent, period)[recent.length - 1];
  const close = recent[recent.length - 1]!.close;
  if (last == null || !isFinite(last) || !(close > 0)) return null;
  return (last / close) * 100;
}
