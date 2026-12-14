// NeutronTrader engine - the paper-trading ledger: position lifecycle, tiered take-profit, P&L, drawdown,
// CSV export. No real orders are placed anywhere in this module.
//
// Fees: swapFeePct (taker fee) applies on both the entry and the exit leg; transferTaxPct is accepted
// per position for tokens that charge one (0 by default). This module makes no network calls.

import type { ExitReason } from './exitPolicy.ts';

export interface TierRule {
  pct: number; // take profit at this % gain
  frac: number; // fraction of the ORIGINAL position size to close here
}

export interface Position {
  pool: string;
  tokenMint: string | null;
  symbol: string | null;
  entryPrice: number;
  size: number; // gross quote amount committed (pre-fee)
  effectiveSize: number; // net value that actually entered the position after entry-leg fee/tax
  transferTaxPct: number; // per-position Token-2022 transfer tax, 0 if none/unknown
  remainingFrac: number; // fraction of original position still open (1 -> 0)
  tiers: TierRule[];
  tiersHit: number[]; // tier pcts already taken
  highWaterPrice: number;
  openedAt: string; // ISO
  openedAtMs: number; // clock the broker's time stop measures against (simulated time in replay)
  stopPct: number; // initial stop for this position, negative %; cfg.stopLossPct unless the opener set one
  entryLiquidityUsd: number | null; // pool liquidity at entry, for the liquidity-drain exit
  atrPct: number | null; // 1m ATR % at entry: scales the chandelier trail
  sellStreak: number; // consecutive SELL signals seen while open (signal-sell confirmation)
  venue?: string | null; // where the position's market trades (exits follow it when it moves)
  markHit?: boolean; // part of the position was closed at the progress mark
}

export interface OpenOptions {
  size?: number; // gross quote amount for this position; defaults to cfg.size
  stopPct?: number;
  entryLiquidityUsd?: number | null;
  nowMs?: number;
  atrPct?: number | null;
  venue?: string | null;
}

export interface LedgerStats {
  openCount: number;
  closedCount: number;
  winRate: number;
  realized: number;
  unrealized: number;
  maxDrawdown: number;
  feesPaid: number;
  balance: number;
  equity: number;
}

// Summary numbers for any set of positions and closes (a ledger's own, or a caller's booked closes that carry
// extra fixed costs the raw ledger does not see).
export function ledgerStats(
  open: Iterable<Position>,
  closed: readonly ClosedTrade[],
  lastPrices: Record<string, number>,
  swapFeePct: number,
  balance: number,
): LedgerStats {
  const positions = [...open];
  const closedCount = closed.length;
  const wins = closed.filter((t) => t.pnl > 0).length;
  const winRate = closedCount > 0 ? wins / closedCount : 0;
  const realized = closed.reduce((s, t) => s + t.pnl, 0);
  const feesPaid = closed.reduce((s, t) => s + t.fees, 0);

  let unrealized = 0;
  let openValue = 0;
  for (const pos of positions) {
    const price = lastPrices[pos.pool] ?? pos.entryPrice;
    const u = unrealizedPnl(pos, price, swapFeePct);
    unrealized += u;
    openValue += pos.size * pos.remainingFrac + u;
  }

  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of closed) {
    running += t.pnl;
    if (running > peak) peak = running;
    const dd = peak - running;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  return { openCount: positions.length, closedCount, winRate, realized, unrealized, maxDrawdown, feesPaid, balance, equity: balance + openValue };
}

export interface ClosedTrade {
  pool: string;
  symbol: string | null;
  entryPrice: number;
  exitPrice: number;
  size: number; // gross quote amount this close represents
  frac: number; // fraction of original position this close represents
  pnl: number; // net of swap fee + transfer tax on both legs
  fees: number; // total fees+tax paid on this close (entry-leg portion + exit-leg portion)
  reason: 'take-profit' | 'signal-sell' | 'manual' | ExitReason;
  openedAt: string;
  closedAt: string;
  peakPct?: number; // the position's highest price over entry, %, up to this close (exit price included)
  sellAttempts?: number; // sell attempts this close took under the paper failed-sell model (1 = the first landed)
}

export interface LedgerConfig {
  size: number;
  buyScore: number;
  sellScore: number;
  stopLossPct: number; // negative, e.g. -6 means -6%
  swapFeePct: number; // AMM swap fee per leg, e.g. 0.003 = 0.3%
  startingBalance: number; // the paper bankroll the engine actually trades against
}

// What closing `pos` right now at `priceNow` would net, net of the exit-leg
// swap fee + transfer tax. Shared by stats() (aggregate unrealized P&L) and
// the per-position views, so both agree.
export function unrealizedPnl(pos: Position, priceNow: number, swapFeePct: number): number {
  const grossValue = pos.effectiveSize * pos.remainingFrac * (priceNow / pos.entryPrice);
  const netValue = grossValue * (1 - swapFeePct - pos.transferTaxPct);
  return netValue - pos.size * pos.remainingFrac;
}

export interface LedgerSnapshot {
  balance: number;
  open: Position[];
  closed: ClosedTrade[];
  lossCooldownUntil: Array<[string, number]>;
  lossStreak: Array<[string, number]>;
}

export class PaperLedger {
  readonly open = new Map<string, Position>();
  readonly closed: ClosedTrade[] = [];
  readonly cfg: LedgerConfig;
  // The actual paper bankroll - openPosition()/closePartial() move cash in
  // and out of this instead of trading against an imaginary infinite
  // balance. Public/mutable like `open`/`closed` - broker.ts reads it to
  // decide whether a trade can be afforded at all.
  balance: number;
  private readonly lossCooldownUntil = new Map<string, number>();
  private readonly cooldownMs: number;
  private readonly lossStreak = new Map<string, number>(); // consecutive losing closes per pool

  constructor(cfg: Partial<LedgerConfig> = {}, cooldownMs = 15 * 60_000) {
    this.cfg = {
      size: cfg.size ?? 0.1,
      buyScore: cfg.buyScore ?? 70,
      sellScore: cfg.sellScore ?? 40,
      stopLossPct: cfg.stopLossPct ?? -6,
      swapFeePct: cfg.swapFeePct ?? 0.003,
      startingBalance: cfg.startingBalance ?? 1000,
    };
    this.balance = this.cfg.startingBalance;
    this.cooldownMs = cooldownMs;
  }

  isInCooldown(pool: string, now = Date.now()): boolean {
    const until = this.lossCooldownUntil.get(pool);
    return !!until && now < until;
  }

  canAfford(size = this.cfg.size): boolean {
    return this.balance >= size;
  }

  openPosition(
    pool: string,
    tokenMint: string | null,
    symbol: string | null,
    price: number,
    tiers: TierRule[],
    now: string,
    transferTaxPct = 0,
    opts: OpenOptions = {},
  ): Position {
    const entryFeeFrac = this.cfg.swapFeePct + transferTaxPct;
    const size = opts.size ?? this.cfg.size;
    const pos: Position = {
      pool,
      tokenMint,
      symbol,
      entryPrice: price,
      size: size,
      effectiveSize: size * (1 - entryFeeFrac),
      transferTaxPct,
      remainingFrac: 1,
      tiers,
      tiersHit: [],
      highWaterPrice: price,
      openedAt: now,
      openedAtMs: opts.nowMs ?? Date.now(),
      stopPct: opts.stopPct ?? this.cfg.stopLossPct,
      entryLiquidityUsd: opts.entryLiquidityUsd ?? null,
      atrPct: opts.atrPct ?? null,
      sellStreak: 0,
      venue: opts.venue ?? null,
      markHit: false,
    };
    this.balance -= size;
    this.open.set(pool, pos);
    return pos;
  }

  // Closes `frac` of the ORIGINAL position size. Returns the closed-trade
  // record, or null if there's nothing left to close.
  closePartial(pool: string, price: number, frac: number, reason: ClosedTrade['reason'], now: string): ClosedTrade | null {
    const pos = this.open.get(pool);
    if (!pos) return null;
    const closeFrac = Math.min(frac, pos.remainingFrac);
    if (closeFrac <= 0) return null;

    const sizeSolClosed = pos.size * closeFrac;
    const effectiveSolClosed = pos.effectiveSize * closeFrac;
    const entryFeePortion = sizeSolClosed - effectiveSolClosed;

    const grossExitValue = effectiveSolClosed * (price / pos.entryPrice);
    const exitFeeFrac = this.cfg.swapFeePct + pos.transferTaxPct;
    const netExitValue = grossExitValue * (1 - exitFeeFrac);
    const exitFeePortion = grossExitValue - netExitValue;

    const pnl = netExitValue - sizeSolClosed;
    const fees = entryFeePortion + exitFeePortion;

    this.balance += netExitValue;

    const trade: ClosedTrade = {
      pool: pos.pool,
      symbol: pos.symbol,
      entryPrice: pos.entryPrice,
      exitPrice: price,
      size: sizeSolClosed,
      frac: closeFrac,
      pnl,
      fees,
      reason,
      openedAt: pos.openedAt,
      closedAt: now,
      peakPct: (Math.max(pos.highWaterPrice, price) / pos.entryPrice - 1) * 100,
    };
    this.closed.push(trade);
    if (this.closed.length > 2000) this.closed.splice(0, this.closed.length - 2000);

    pos.remainingFrac -= closeFrac;
    if (pos.remainingFrac <= 1e-9) {
      this.open.delete(pool);
      // A pool that just lost is left alone for a while, and longer each time it loses again (doubling, at most a day),
      // so the engine does not buy and sell the same loser over and over. A win resets the streak.
      if (pnl < 0) {
        const streak = (this.lossStreak.get(pool) ?? 0) + 1;
        this.lossStreak.set(pool, streak);
        this.lossCooldownUntil.set(pool, Date.now() + Math.min(this.cooldownMs * 2 ** (streak - 1), 24 * 3_600_000));
      } else {
        this.lossStreak.delete(pool);
      }
    }

    return trade;
  }

  closeAll(pool: string, price: number, reason: ClosedTrade['reason'], now: string): ClosedTrade | null {
    const pos = this.open.get(pool);
    if (!pos) return null;
    return this.closePartial(pool, price, pos.remainingFrac, reason, now);
  }

  // Everything needed to rebuild this ledger after a restart (JSON-safe). `closed` keeps the newest `closedTail`.
  snapshot(closedTail = 500): LedgerSnapshot {
    return {
      balance: this.balance,
      open: [...this.open.values()].map((p) => ({ ...p, tiers: p.tiers.map((t) => ({ ...t })), tiersHit: [...p.tiersHit] })),
      closed: this.closed.slice(-closedTail),
      lossCooldownUntil: [...this.lossCooldownUntil.entries()],
      lossStreak: [...this.lossStreak.entries()],
    };
  }

  restore(snap: LedgerSnapshot): void {
    this.balance = snap.balance;
    this.open.clear();
    for (const p of snap.open) this.open.set(p.pool, { ...p });
    this.closed.splice(0, this.closed.length, ...snap.closed);
    this.lossCooldownUntil.clear();
    for (const [k, v] of snap.lossCooldownUntil) this.lossCooldownUntil.set(k, v);
    this.lossStreak.clear();
    for (const [k, v] of snap.lossStreak) this.lossStreak.set(k, v);
  }

  stats(lastPrices: Record<string, number>): LedgerStats {
    return ledgerStats(this.open.values(), this.closed, lastPrices, this.cfg.swapFeePct, this.balance);
  }

  toCsv(): string {
    const header = 'pool,symbol,entryPrice,exitPrice,size,frac,pnl,fees,reason,openedAt,closedAt';
    const rows = this.closed.map((t) =>
      [t.pool, t.symbol ?? '', t.entryPrice, t.exitPrice, t.size, t.frac, t.pnl, t.fees, t.reason, t.openedAt, t.closedAt].join(
        ',',
      ),
    );
    return [header, ...rows].join('\n');
  }
}
