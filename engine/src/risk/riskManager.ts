// NeutronTrader engine - pre-trade risk validation for paper sessions: position size cap, daily loss limit,
// open-position cap and a consecutive-loss circuit breaker. Amounts are in the session's quote currency.

export interface RiskConfig {
  minProfitPct: number;
  maxPosition: number;
  dailyLossLimit: number;
  dailyLossLimitPct: number;
  maxOpenPositions: number;
  maxConsecutiveLosses: number;
  // A loss-streak trip releases itself after this long; a daily-limit trip re-trips until the UTC day rolls.
  breakerCooldownMs: number;
}

export interface Opportunity {
  netProfitPct?: number;
  positionSize?: number;
  symbol?: string;
  pool?: string;
}

export interface RiskVerdict {
  approved: boolean;
  reason: string;
}

export interface RiskStatus {
  circuitBreakerTripped: boolean;
  dailyLosses: number;
  consecutiveLosses: number;
  openPositions: number;
  config: RiskConfig;
}

export interface RiskSnapshot {
  dailyStats: { date: string; losses: number; consecutiveLosses: number };
  openPositions: string[];
  circuitBreakerTripped: boolean;
  trippedAt: number;
  partialPnl: Array<[string, number]>;
}

export class RiskManager {
  readonly config: RiskConfig;
  private dailyStats: { date: string; losses: number; consecutiveLosses: number };
  private openPositions: Set<string>;
  private circuitBreakerTripped: boolean;
  private trippedAt = 0;
  // Realized P&L from partial exits of a still-open position; a position counts as one win or loss.
  private readonly partialPnl = new Map<string, number>();

  constructor(config: Partial<RiskConfig> = {}, private readonly clock: () => number = Date.now) {
    this.config = {
      minProfitPct: config.minProfitPct ?? 0.5,
      maxPosition: config.maxPosition ?? 1,
      dailyLossLimit: config.dailyLossLimit ?? 2,
      dailyLossLimitPct: config.dailyLossLimitPct ?? 5,
      maxOpenPositions: config.maxOpenPositions ?? 5,
      maxConsecutiveLosses: config.maxConsecutiveLosses ?? 10,
      breakerCooldownMs: config.breakerCooldownMs ?? 60 * 60_000,
    };

    this.dailyStats = { date: this.today(), losses: 0, consecutiveLosses: 0 };
    this.openPositions = new Set();
    this.circuitBreakerTripped = false;
  }

  snapshot(): RiskSnapshot {
    return {
      dailyStats: { ...this.dailyStats },
      openPositions: [...this.openPositions],
      circuitBreakerTripped: this.circuitBreakerTripped,
      trippedAt: this.trippedAt,
      partialPnl: [...this.partialPnl.entries()],
    };
  }

  restore(snap: RiskSnapshot): void {
    this.dailyStats = { ...snap.dailyStats };
    this.openPositions = new Set(snap.openPositions);
    this.circuitBreakerTripped = snap.circuitBreakerTripped;
    this.trippedAt = snap.trippedAt;
    this.partialPnl.clear();
    for (const [k, v] of snap.partialPnl) this.partialPnl.set(k, v);
  }

  private today(): string {
    return new Date(this.clock()).toISOString().slice(0, 10);
  }

  private resetDailyIfNeeded(): void {
    const today = this.today();
    if (this.dailyStats.date !== today) {
      this.dailyStats = { date: today, losses: 0, consecutiveLosses: 0 };
      this.circuitBreakerTripped = false;
    }
  }

  validate(opportunity: Opportunity): RiskVerdict {
    this.resetDailyIfNeeded();

    if (this.circuitBreakerTripped && this.clock() - this.trippedAt >= this.config.breakerCooldownMs) {
      this.circuitBreakerTripped = false;
      this.dailyStats.consecutiveLosses = 0;
    }

    if (this.circuitBreakerTripped) {
      return { approved: false, reason: 'Circuit breaker tripped - daily loss limit or consecutive losses exceeded' };
    }

    const { netProfitPct, positionSize } = opportunity;

    if (netProfitPct !== undefined && netProfitPct < this.config.minProfitPct) {
      return { approved: false, reason: `Net profit ${netProfitPct.toFixed(3)}% below minimum ${this.config.minProfitPct}%` };
    }

    if (positionSize !== undefined && positionSize > this.config.maxPosition) {
      return { approved: false, reason: `Position size ${positionSize} exceeds limit ${this.config.maxPosition}` };
    }

    if (this.openPositions.size >= this.config.maxOpenPositions) {
      return { approved: false, reason: `Max open positions (${this.config.maxOpenPositions}) reached` };
    }

    if (this.dailyStats.losses >= this.config.dailyLossLimit) {
      this.trip();
      return { approved: false, reason: `Daily loss limit ${this.config.dailyLossLimit} reached` };
    }

    return { approved: true, reason: 'Risk checks passed' };
  }

  recordOpen(positionId: string): void {
    this.openPositions.add(positionId);
  }

  private trip(): void {
    this.circuitBreakerTripped = true;
    this.trippedAt = this.clock();
  }

  // A partial exit (take-profit tier) of a position that stays open.
  recordPartial(positionId: string, pnl: number): void {
    this.partialPnl.set(positionId, (this.partialPnl.get(positionId) ?? 0) + pnl);
  }

  // Final exit: `pnl` is the last leg, earlier partials of the same position are added.
  recordClose(positionId: string, lastLegPnl: number): void {
    const pnl = lastLegPnl + (this.partialPnl.get(positionId) ?? 0);
    this.partialPnl.delete(positionId);
    this.openPositions.delete(positionId);
    this.resetDailyIfNeeded();

    if (pnl < 0) {
      this.dailyStats.losses += Math.abs(pnl);
      this.dailyStats.consecutiveLosses++;
      if (this.dailyStats.consecutiveLosses >= this.config.maxConsecutiveLosses) {
        this.trip();
      }
    } else {
      this.dailyStats.consecutiveLosses = 0;
    }
  }

  resetCircuitBreaker(): void {
    this.circuitBreakerTripped = false;
    this.dailyStats.consecutiveLosses = 0;
  }

  getStatus(): RiskStatus {
    this.resetDailyIfNeeded();
    return {
      circuitBreakerTripped: this.circuitBreakerTripped,
      dailyLosses: this.dailyStats.losses,
      consecutiveLosses: this.dailyStats.consecutiveLosses,
      openPositions: this.openPositions.size,
      config: this.config,
    };
  }
}
