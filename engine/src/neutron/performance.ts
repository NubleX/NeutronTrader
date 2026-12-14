// NeutronTrader engine - performance report over closed paper trades
// (ROADMAP v0.5.0 "Performance reporting"). Pure: the caller passes the rows.
//
// Sharpe here is per trade (mean / standard deviation of per-trade returns),
// not annualized: trades are irregular in time, so an annualization factor
// would invent precision the data does not have. tStat = sharpe x sqrt(n).

export interface TradeRow {
  pnl: number; // net of fees, in quote units
  size: number; // gross size committed, in quote units
  fees: number;
  closedAt: string; // ISO
  group: string; // strategy / variant / exchange label to group by
}

export interface PerformanceStats {
  group: string;
  trades: number;
  wins: number;
  winRate: number; // 0..1
  netPnl: number;
  fees: number;
  avgReturnPct: number; // mean per-trade return on size, %
  sharpePerTrade: number | null; // null under 2 trades or zero dispersion
  tStat: number | null;
  maxDrawdown: number; // worst fall of cumulative net P&L, quote units (>= 0)
  profitFactor: number | null; // gross wins / gross losses; null when there are no losses
  firstAt: string | null;
  lastAt: string | null;
}

export function performanceOf(group: string, rows: readonly TradeRow[]): PerformanceStats {
  const sorted = [...rows].sort((a, b) => a.closedAt.localeCompare(b.closedAt));
  const n = sorted.length;
  const returns = sorted.map((r) => (r.size > 0 ? (r.pnl / r.size) * 100 : 0));
  const mean = n ? returns.reduce((s, x) => s + x, 0) / n : 0;
  const variance = n > 1 ? returns.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1) : 0;
  const sd = Math.sqrt(variance);
  const sharpe = n > 1 && sd > 0 ? mean / sd : null;

  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  let grossWin = 0;
  let grossLoss = 0;
  for (const r of sorted) {
    running += r.pnl;
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
    if (r.pnl > 0) grossWin += r.pnl;
    else grossLoss -= r.pnl;
  }
  const wins = sorted.filter((r) => r.pnl > 0).length;
  return {
    group,
    trades: n,
    wins,
    winRate: n ? wins / n : 0,
    netPnl: running,
    fees: sorted.reduce((s, r) => s + r.fees, 0),
    avgReturnPct: mean,
    sharpePerTrade: sharpe,
    tStat: sharpe === null ? null : sharpe * Math.sqrt(n),
    maxDrawdown,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    firstAt: sorted[0]?.closedAt ?? null,
    lastAt: sorted[n - 1]?.closedAt ?? null,
  };
}

// One row per group plus an "all" row, groups ordered by net P&L.
export function performanceReport(rows: readonly TradeRow[]): PerformanceStats[] {
  const byGroup = new Map<string, TradeRow[]>();
  for (const r of rows) {
    const list = byGroup.get(r.group) ?? [];
    list.push(r);
    byGroup.set(r.group, list);
  }
  const groups = [...byGroup.entries()].map(([g, rs]) => performanceOf(g, rs)).sort((a, b) => b.netPnl - a.netPnl);
  return rows.length ? [performanceOf('all', rows), ...groups] : [];
}
