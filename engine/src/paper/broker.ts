// NeutronTrader engine - the paper-trading broker. Paper only by design: no
// "arm live" switch exists here. Wraps RiskManager +
// PaperLedger; a kill switch halts the loop and discards in-flight results.
//
// Decisions and execution are separate: decide() is the decision core (the code a real-money build would share,
// unchanged) and only emits OrderIntents; an Executor (src/exec/executor.ts) fills them. step() is decide() driven
// synchronously by PaperExecutor, so its behavior is exactly what it was before the split.

import { RiskManager } from '../risk/riskManager.ts';
import { PaperLedger, type Position, type TierRule } from './ledger.ts';
import type { Scored } from '../signals/momentum.ts';
import { DEFAULT_EXIT_POLICY, evaluateExit, markSplitDue, tookProfit, venueChanged, type ExitPolicy, type ExitReason } from './exitPolicy.ts';
import { PaperExecutor, driveSync, type Decision, type Fill, type OrderIntent, type PositionBook, type SyncExecutor } from '../exec/executor.ts';

// Per-call market context. Everything is optional so a bare step() keeps
// the old fixed-stop behavior plus the policy's price-only rules.
export interface StepContext {
  nowMs?: number; // defaults to the wall clock; replay passes simulated time
  liquidityUsd?: number | null; // current pool liquidity (recorded at entry, watched for drains)
  hazard?: string | null; // caller-detected reason to leave an open position now
  stopPct?: number; // initial stop for a position opened by this call (negative %)
  size?: number; // gross size for a position opened by this call; defaults to the ledger's size
  atrPct?: number | null; // 1m ATR % at entry, stored on a position opened by this call (chandelier trail)
  progress?: number | null; // 0..1 toward the market's known end (progress-mark exit)
  venue?: string | null; // where the market trades now (venue-change rule)
}

// Whether a SELL signal may close this position now: the exit policy can ask for a minimum hold, several
// consecutive SELLs, and leave a free-rolling remainder (first tier taken) to the trail.
export function signalSellAllowed(pos: Position, nowMs: number, exits: ExitPolicy): boolean {
  if (exits.freeRoll && tookProfit(pos)) return false;
  if (exits.minHoldMin > 0 && nowMs - pos.openedAtMs < exits.minHoldMin * 60_000) return false;
  return pos.sellStreak >= Math.max(1, exits.sellConfirmSteps);
}

export interface BrokerCaps {
  perTrade: number;
  dayLoss: number;
  maxOpen: number;
  maxConsecutiveLosses: number;
}

export type BrokerEvent =
  | { type: 'open'; pool: string; price: number; score: number }
  | { type: 'cooldown'; pool: string }
  | { type: 'close'; pool: string; price: number; pnl: number; reason: string; frac?: number }
  | { type: 'risk-rejected'; pool: string; reason: string }
  | { type: 'venue'; pool: string; from: string; to: string; price: number };

export class PaperBroker {
  readonly risk: RiskManager;
  caps: BrokerCaps;
  readonly exits: ExitPolicy;
  maxSlippageBps = 10_000; // bound written into every intent; the paper default accepts any fill
  private halted = false;
  private seq = 0;

  constructor(caps: Partial<BrokerCaps> = {}, risk?: RiskManager, exits: Partial<ExitPolicy> = {}) {
    this.exits = { ...DEFAULT_EXIT_POLICY, ...exits };
    this.caps = {
      perTrade: caps.perTrade ?? 0.1,
      dayLoss: caps.dayLoss ?? 1.0,
      maxOpen: caps.maxOpen ?? 5,
      maxConsecutiveLosses: caps.maxConsecutiveLosses ?? 10,
    };
    this.risk =
      risk ??
      new RiskManager({
        maxPosition: this.caps.perTrade,
        dailyLossLimit: this.caps.dayLoss,
        maxOpenPositions: this.caps.maxOpen,
        maxConsecutiveLosses: this.caps.maxConsecutiveLosses,
      });
  }

  kill(): void {
    this.halted = true;
  }

  isHalted(): boolean {
    return this.halted;
  }

  reset(): void {
    this.halted = false;
  }

  // One signal, one decision. Called once per pool per cycle. transferTaxPct
  // defaults to 0 - pass it when the caller has looked up a Token-2022
  // transfer fee (e.g. via birdeye.tokenSecurity().transferFeeEnable).
  step(
    ledger: PaperLedger,
    scored: Scored,
    priceNow: number,
    now: string,
    tiers: TierRule[],
    transferTaxPct = 0,
    ctx: StepContext = {},
    executor: SyncExecutor = new PaperExecutor(ledger),
  ): BrokerEvent[] {
    return driveSync(this.decide(ledger, scored, priceNow, now, tiers, transferTaxPct, ctx), executor);
  }

  // The decision core. Reads the position book, applies the risk checks and exit policy, and yields one
  // OrderIntent per order it wants filled. The caller feeds the Fill back; a position or close only exists once a fill
  // says so. A failed entry fill opens nothing and a failed exit fill leaves the position for the next step to retry,
  // which is the fail-safe behaviour a network executor needs (logging and alerting a failed fill is the executor's job).
  *decide(
    book: PositionBook,
    scored: Scored,
    priceNow: number,
    now: string,
    tiers: TierRule[],
    transferTaxPct = 0,
    ctx: StepContext = {},
  ): Decision<BrokerEvent[]> {
    if (this.halted) return [];
    const events: BrokerEvent[] = [];
    const pos = book.open.get(scored.pool);
    const nowMs = ctx.nowMs ?? Date.now();
    const intent = (part: Pick<OrderIntent, 'side' | 'reason'> & Partial<OrderIntent>): OrderIntent => ({
      id: `${scored.pool}:${nowMs}:${this.seq++}`,
      pool: scored.pool,
      refPrice: priceNow,
      maxSlippageBps: this.maxSlippageBps,
      nowMs,
      nowIso: now,
      ...part,
    });

    if (pos) {
      pos.highWaterPrice = Math.max(pos.highWaterPrice, priceNow);
      pos.sellStreak = scored.signal === 'SELL' ? pos.sellStreak + 1 : 0;
      const changePct = (priceNow / pos.entryPrice - 1) * 100;

      const roundTripFeePct = (book.cfg.swapFeePct + pos.transferTaxPct) * 2 * 100;
      // The market moved venue: with 'hold' the position stays and its trail re-arms from the new venue's price.
      if (venueChanged(pos, ctx.venue) && this.exits.onVenueChange === 'hold') {
        events.push({ type: 'venue', pool: scored.pool, from: pos.venue!, to: ctx.venue!, price: priceNow });
        pos.venue = ctx.venue!;
        pos.highWaterPrice = priceNow;
      } else if (!pos.venue && ctx.venue) pos.venue = ctx.venue;
      const exit = evaluateExit(pos, { priceNow, nowMs, liquidityUsd: ctx.liquidityUsd, hazard: ctx.hazard, progress: ctx.progress, venue: ctx.venue }, this.exits, roundTripFeePct);
      if (exit) {
        const fill: Fill = yield intent({ side: 'sell', reason: exit.reason });
        if (!fill.ok) return events;
        if (fill.closed) events.push({ type: 'close', pool: scored.pool, price: priceNow, pnl: fill.closed.pnl, reason: exit.reason });
        this.risk.recordClose(scored.pool, fill.closed?.pnl ?? 0);
        return events;
      }

      const splitFrac = markSplitDue(pos, ctx.progress, this.exits);
      if (splitFrac !== null) {
        const fill: Fill = yield intent({ side: 'sell', reason: 'progress-mark', frac: splitFrac });
        const trade = fill.ok ? fill.closed : undefined;
        if (trade) {
          pos.markHit = true;
          events.push({ type: 'close', pool: scored.pool, price: priceNow, pnl: trade.pnl, reason: 'progress-mark', frac: trade.frac });
          if (book.open.has(scored.pool)) this.risk.recordPartial(scored.pool, trade.pnl);
          else this.risk.recordClose(scored.pool, trade.pnl);
        }
      }

      for (const tier of pos.tiers) {
        if (pos.tiersHit.includes(tier.pct)) continue;
        if (changePct >= tier.pct) {
          const fill: Fill = yield intent({ side: 'sell', reason: 'take-profit', frac: tier.frac });
          const trade = fill.ok ? fill.closed : undefined;
          if (trade) {
            pos.tiersHit.push(tier.pct);
            events.push({
              type: 'close',
              pool: scored.pool,
              price: priceNow,
              pnl: trade.pnl,
              reason: 'take-profit',
              frac: trade.frac,
            });
            if (book.open.has(scored.pool)) this.risk.recordPartial(scored.pool, trade.pnl);
            else this.risk.recordClose(scored.pool, trade.pnl);
          }
        }
      }

      if (scored.signal === 'SELL' && book.open.has(scored.pool) && signalSellAllowed(pos, nowMs, this.exits)) {
        const fill: Fill = yield intent({ side: 'sell', reason: 'signal-sell' });
        const trade = fill.ok ? fill.closed : undefined;
        if (trade) {
          events.push({ type: 'close', pool: scored.pool, price: priceNow, pnl: trade.pnl, reason: 'signal-sell' });
          this.risk.recordClose(scored.pool, trade.pnl);
        }
      }

      return events;
    }

    // No open position for this pool.
    if (scored.signal !== 'BUY') return events;

    if (book.isInCooldown(scored.pool)) {
      events.push({ type: 'cooldown', pool: scored.pool });
      return events;
    }

    const size = ctx.size ?? book.cfg.size;
    if (!book.canAfford(size)) {
      events.push({ type: 'risk-rejected', pool: scored.pool, reason: 'insufficient paper balance' });
      return events;
    }

    const verdict = this.risk.validate({ positionSize: size, pool: scored.pool });
    if (!verdict.approved) {
      events.push({ type: 'risk-rejected', pool: scored.pool, reason: verdict.reason });
      return events;
    }

    const fill: Fill = yield intent({
      side: 'buy',
      reason: 'entry',
      size: size,
      open: {
        tiers,
        transferTaxPct,
        options: { stopPct: ctx.stopPct, entryLiquidityUsd: ctx.liquidityUsd ?? null, nowMs, atrPct: ctx.atrPct ?? null, venue: ctx.venue ?? null },
      },
    });
    if (!fill.ok) {
      events.push({ type: 'risk-rejected', pool: scored.pool, reason: `entry order failed: ${fill.error ?? 'unknown'}` });
      return events;
    }
    this.risk.recordOpen(scored.pool);
    events.push({ type: 'open', pool: scored.pool, price: priceNow, score: scored.score });
    return events;
  }

  // Close a whole position outside the score loop (e.g. the followed wallet sold). Returns the event, if any.
  exitNow(
    ledger: PaperLedger,
    pool: string,
    priceNow: number,
    now: string,
    reason: ExitReason | 'take-profit',
    executor: SyncExecutor = new PaperExecutor(ledger),
  ): BrokerEvent | null {
    if (this.halted || !ledger.open.has(pool)) return null;
    const at = Number.isFinite(Date.parse(now)) ? Date.parse(now) : Date.now(); // the read's own time (replay and tests pass simulated time)
    const fill = executor.execute({ id: `${pool}:${at}:${this.seq++}`, pool, side: 'sell', refPrice: priceNow, maxSlippageBps: this.maxSlippageBps, reason, nowMs: at, nowIso: now });
    if (!fill.ok || !fill.closed) return null;
    this.risk.recordClose(pool, fill.closed.pnl);
    return { type: 'close', pool, price: priceNow, pnl: fill.closed.pnl, reason };
  }

  // Close `frac` of the ORIGINAL position outside the score loop (split exits); the last share closes it.
  exitPartial(
    ledger: PaperLedger,
    pool: string,
    priceNow: number,
    now: string,
    reason: ExitReason | 'take-profit',
    frac: number,
    executor: SyncExecutor = new PaperExecutor(ledger),
  ): BrokerEvent | null {
    if (this.halted || !ledger.open.has(pool)) return null;
    const at = Number.isFinite(Date.parse(now)) ? Date.parse(now) : Date.now();
    const fill = executor.execute({ id: `${pool}:${at}:${this.seq++}`, pool, side: 'sell', refPrice: priceNow, maxSlippageBps: this.maxSlippageBps, reason, nowMs: at, nowIso: now, frac });
    if (!fill.ok || !fill.closed) return null;
    if (ledger.open.has(pool)) this.risk.recordPartial(pool, fill.closed.pnl);
    else this.risk.recordClose(pool, fill.closed.pnl);
    return { type: 'close', pool, price: priceNow, pnl: fill.closed.pnl, reason, frac: fill.closed.frac };
  }
}
