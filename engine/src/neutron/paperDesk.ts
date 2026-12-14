// NeutronTrader engine - the CEX paper desk.
//
// A paper bot is a session: one exchange, one symbol, one strategy. Electron
// main fetches candles with its exchange adapters, runs the composed strategy
// and sends each signal here (paper.step). Every selected exit variant has its
// own ledger, risk manager and broker (paper/broker.ts), so one
// signal is booked several ways side by side. Closed trades go to the durable
// tradebook with arm = "<strategy>/<variant>" for the performance report.
// Units: every amount is in the session's quote currency (USDT, USD, ...).

import { PaperBroker, type BrokerEvent } from '../paper/broker.ts';
import { PaperExecutor, type Fill, type FillModel, type OrderIntent, type SyncExecutor } from '../exec/executor.ts';
import { atrPctOf } from '../paper/exitPolicy.ts';
import { PaperLedger, unrealizedPnl, type ClosedTrade, type LedgerSnapshot, type LedgerStats } from '../paper/ledger.ts';
import type { RiskSnapshot } from '../risk/riskManager.ts';
import type { SessionStore } from './sessionStore.ts';
import type { Tradebook } from '../paper/tradebook.ts';
import type { Scored } from '../signals/momentum.ts';
import type { Action } from './ta.ts';
import { toBars } from './ta.ts';
import { RpcError, type Emit } from './rpc.ts';
import { VARIANTS, VARIANT_IDS, type Variant } from './variants.ts';
import { arr, num, obj, oneOf, optNum, optStr, str } from './validate.ts';

export interface SessionConfig {
  exchange: string;
  symbol: string;
  strategy: string;
  sizeQuote: number;
  startBalance: number;
  feePct: number; // taker fee per leg, fraction (0.001 = 0.1%)
  slippageBps: number;
  variants: string[];
  dayLossQuote: number;
  // Market-event exits applied on top of every variant (off unless set): see ExitPolicy.
  progressMark?: number;
  markSplitFrac?: number;
  onVenueChange?: 'hold' | 'exit';
}

interface Book {
  variant: Variant;
  ledger: PaperLedger;
  broker: PaperBroker;
}

interface Session {
  id: string;
  cfg: SessionConfig;
  books: Book[];
  startedAt: string;
  steps: number;
  lastPrice: number | null;
  lastSignal: Action | null;
  lastReason: string | null;
  lastStepAt: string | null;
}

interface SessionState {
  steps: number;
  lastPrice: number | null;
  lastSignal: Action | null;
  lastReason: string | null;
  lastStepAt: string | null;
  books: Record<string, { ledger: LedgerSnapshot; risk: RiskSnapshot }>;
}

export interface VariantView {
  variant: string;
  label: string;
  stats: LedgerStats;
  open: Array<{ entryPrice: number; sizeQuote: number; remainingFrac: number; unrealized: number; openedAt: string; stopPct: number }>;
}

export interface SessionView {
  id: string;
  config: SessionConfig;
  startedAt: string;
  steps: number;
  lastPrice: number | null;
  lastSignal: Action | null;
  lastReason: string | null;
  lastStepAt: string | null;
  variants: VariantView[];
}

const SYMBOL_RE = /^[A-Za-z0-9._:/-]{2,30}$/;
const MAX_SESSIONS = 20;

function makeBooks(cfg: SessionConfig, maxConsecutiveLosses: number): Book[] {
  return cfg.variants.map((vid) => {
    const variant = VARIANTS[vid]!;
    const ledger = new PaperLedger({ size: cfg.sizeQuote, swapFeePct: cfg.feePct, startingBalance: cfg.startBalance, stopLossPct: variant.stopPct(null) }, 0);
    const exits = { ...variant.exits, progressMark: cfg.progressMark ?? 0, markSplitFrac: cfg.markSplitFrac ?? 1, onVenueChange: cfg.onVenueChange ?? 'hold' };
    const broker = new PaperBroker({ perTrade: cfg.sizeQuote, dayLoss: cfg.dayLossQuote, maxOpen: 1, maxConsecutiveLosses }, undefined, exits);
    return { variant, ledger, broker };
  });
}

export interface ReplayVariant {
  variant: string;
  label: string;
  stats: LedgerStats;
  trades: ClosedTrade[];
  equity: Array<{ ts: number; value: number }>;
}

// Records each fill the paper executor makes, so closes reach the tradebook.
class RecordingExecutor implements SyncExecutor {
  readonly mode = 'paper' as const;
  readonly closes: ClosedTrade[] = [];
  private readonly inner: PaperExecutor;
  constructor(ledger: PaperLedger, model: FillModel) {
    this.inner = new PaperExecutor(ledger, model);
  }
  execute(intent: OrderIntent): Fill {
    const fill = this.inner.execute(intent);
    if (fill.ok && fill.closed) this.closes.push(fill.closed);
    return fill;
  }
}

export class PaperDesk {
  private readonly sessions = new Map<string, Session>();
  private seq = 0;

  constructor(
    private readonly tradebook: Tradebook,
    private readonly emit: Emit,
    private readonly store: SessionStore | null = null,
  ) {
    if (store) this.restoreAll(store);
  }

  // Rebuild every stored session: same id, same open positions, cash and risk state.
  private restoreAll(store: SessionStore): void {
    for (const row of store.all()) {
      try {
        const cfg = row.config as SessionConfig;
        if (!cfg || !Array.isArray(cfg.variants) || !cfg.variants.every((v) => VARIANTS[v])) continue;
        const state = row.state as SessionState;
        const books = makeBooks(cfg, 6);
        for (const b of books) {
          const saved = state.books?.[b.variant.id];
          if (!saved) continue;
          b.ledger.restore(saved.ledger);
          b.broker.risk.restore(saved.risk);
        }
        this.sessions.set(row.id, {
          id: row.id,
          cfg,
          books,
          startedAt: row.startedAt,
          steps: state.steps ?? 0,
          lastPrice: state.lastPrice ?? null,
          lastSignal: state.lastSignal ?? null,
          lastReason: state.lastReason ?? null,
          lastStepAt: state.lastStepAt ?? null,
        });
      } catch {
        // a session that no longer fits the current shape is skipped, its stored row kept for inspection
      }
    }
  }

  private persist(s: Session): void {
    if (!this.store) return;
    const books: SessionState['books'] = {};
    for (const b of s.books) books[b.variant.id] = { ledger: b.ledger.snapshot(), risk: b.broker.risk.snapshot() };
    const state: SessionState = { steps: s.steps, lastPrice: s.lastPrice, lastSignal: s.lastSignal, lastReason: s.lastReason, lastStepAt: s.lastStepAt, books };
    this.store.save(s.id, s.cfg, state, s.startedAt);
  }

  start(params: unknown): SessionView {
    if (this.sessions.size >= MAX_SESSIONS) throw new RpcError('limit', `at most ${MAX_SESSIONS} paper bots`);
    const o = obj(params);
    const variants = o.variants === undefined ? ['signal', 'trail'] : arr(o, 'variants', 10).map(String);
    for (const v of variants) if (!VARIANTS[v]) throw new RpcError('bad-params', `unknown variant ${v} (have ${VARIANT_IDS.join(', ')})`);
    if (variants.length === 0) throw new RpcError('bad-params', 'pick at least one variant');
    const sizeQuote = num(o, 'sizeQuote', { min: 1, max: 1_000_000 });
    const cfg: SessionConfig = {
      exchange: str(o, 'exchange', { max: 20, re: /^[a-z]+$/ }),
      symbol: str(o, 'symbol', { re: SYMBOL_RE }),
      strategy: str(o, 'strategy', { max: 60 }),
      sizeQuote,
      startBalance: optNum(o, 'startBalance', { min: sizeQuote, max: 1e9 }) ?? Math.max(10_000, sizeQuote * 10),
      feePct: optNum(o, 'feePct', { min: 0, max: 0.05 }) ?? 0.001,
      slippageBps: optNum(o, 'slippageBps', { min: 0, max: 500 }) ?? 5,
      variants: [...new Set(variants)],
      dayLossQuote: optNum(o, 'dayLossQuote', { min: 0, max: 1e9 }) ?? sizeQuote * 3,
      progressMark: optNum(o, 'progressMark', { min: 0, max: 1 }) ?? 0,
      markSplitFrac: optNum(o, 'markSplitFrac', { min: 0.01, max: 1 }) ?? 1,
      onVenueChange: o.onVenueChange === undefined ? 'hold' : oneOf(o, 'onVenueChange', ['hold', 'exit'] as const),
    };
    const id = `pb-${Date.now().toString(36)}-${(this.seq++).toString(36)}`;
    const books = makeBooks(cfg, 6);
    const session: Session = { id, cfg, books, startedAt: new Date().toISOString(), steps: 0, lastPrice: null, lastSignal: null, lastReason: null, lastStepAt: null };
    this.sessions.set(id, session);
    this.persist(session);
    this.emit('paper:session', { id, status: 'started' });
    return this.view(session);
  }

  // One signal for one session. Every variant's broker decides on it; closes are booked to the tradebook.
  step(params: unknown): { id: string; events: Array<BrokerEvent & { variant: string }> } {
    const o = obj(params);
    const session = this.get(str(o, 'id', { max: 60 }));
    const price = num(o, 'price', { min: Number.MIN_VALUE });
    const signal = oneOf(o, 'signal', ['BUY', 'SELL', 'HOLD'] as const);
    const reason = optStr(o, 'reason', { max: 300 }) ?? '';
    const nowMs = optNum(o, 'nowMs', { min: 0 }) ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const progress = optNum(o, 'progress', { min: 0, max: 1 }) ?? null;
    const venue = optStr(o, 'venue', { max: 60 }) ?? null;
    const bars = o.candles === undefined ? [] : toBars(arr(o, 'candles', 5000));
    const atrPct = bars.length ? atrPctOf(bars) : null;
    const pool = `${session.cfg.exchange}:${session.cfg.symbol}`;
    const scored: Scored = {
      pool,
      score: signal === 'BUY' ? 100 : signal === 'SELL' ? 0 : 50,
      factors: { mom1m: 0, mom5m: 0, volume: 0, liquidity: 0, holders: 0, fresh: 0, buyers: 0 },
      fires: reason ? [reason] : [],
      signal,
      profile: 'standard',
    };

    const out: Array<BrokerEvent & { variant: string }> = [];
    for (const book of session.books) {
      const exec = new RecordingExecutor(book.ledger, { slippageBps: session.cfg.slippageBps });
      const events = book.broker.step(book.ledger, scored, price, nowIso, book.variant.tiers, 0, { nowMs, atrPct, stopPct: book.variant.stopPct(atrPct), progress, venue }, exec);
      for (const t of exec.closes) {
        this.tradebook.record({
          pool,
          symbol: session.cfg.symbol,
          dex: session.cfg.exchange,
          entryPrice: t.entryPrice,
          exitPrice: t.exitPrice,
          size: t.size,
          pnl: t.pnl,
          fees: t.fees,
          reason: t.reason,
          openedAt: t.openedAt,
          closedAt: t.closedAt,
          arm: `${session.cfg.strategy}/${book.variant.id}`,
        });
      }
      for (const e of events) out.push({ ...e, variant: book.variant.id });
    }
    session.steps++;
    session.lastPrice = price;
    session.lastSignal = signal;
    session.lastReason = reason || null;
    session.lastStepAt = nowIso;
    this.persist(session);
    if (out.length) this.emit('paper:events', { id: session.id, symbol: session.cfg.symbol, events: out });
    return { id: session.id, events: out };
  }

  // Backtest replay: the caller's per-bar signals booked through each exit variant on simulated time. Nothing is
  // recorded or pushed. Each step fills at the price given for that bar (the backtest passes the next bar's open);
  // exits are checked at those prices only, so a stop inside a bar's range is not modelled.
  replay(params: unknown): { note: string; variants: ReplayVariant[] } {
    const o = obj(params);
    const steps = arr(o, 'steps', 5000).map((raw, i) => {
      const r = obj(raw, `steps[${i}]`);
      return { ts: num(r, 'ts', { min: 0 }), price: num(r, 'price', { min: Number.MIN_VALUE }), signal: oneOf(r, 'signal', ['BUY', 'SELL', 'HOLD'] as const), reason: optStr(r, 'reason', { max: 300 }) ?? '' };
    });
    const bars = o.candles === undefined ? [] : toBars(arr(o, 'candles', 5000));
    const variants = o.variants === undefined ? VARIANT_IDS : arr(o, 'variants', 10).map(String);
    for (const v of variants) if (!VARIANTS[v]) throw new RpcError('bad-params', `unknown variant ${v}`);
    const capital = num(o, 'initialCapital', { min: 1, max: 1e9 });
    const cfg: SessionConfig = {
      exchange: 'replay',
      symbol: 'replay',
      strategy: 'replay',
      sizeQuote: capital * 0.95,
      startBalance: capital,
      feePct: optNum(o, 'feePct', { min: 0, max: 0.05 }) ?? 0.001,
      slippageBps: optNum(o, 'slippageBps', { min: 0, max: 500 }) ?? 0,
      variants: [...new Set(variants)],
      dayLossQuote: capital * 10,
    };
    const books = makeBooks(cfg, 1_000_000);
    const equity = new Map<string, Array<{ ts: number; value: number }>>(books.map((b) => [b.variant.id, []]));
    const pool = 'replay';
    let barIdx = 0;
    for (const step of steps) {
      while (barIdx < bars.length && bars[barIdx]!.ts <= step.ts) barIdx++;
      const atrPct = barIdx > 0 ? atrPctOf(bars.slice(Math.max(0, barIdx - 120), barIdx)) : null;
      const scored: Scored = {
        pool,
        score: step.signal === 'BUY' ? 100 : step.signal === 'SELL' ? 0 : 50,
        factors: { mom1m: 0, mom5m: 0, volume: 0, liquidity: 0, holders: 0, fresh: 0, buyers: 0 },
        fires: step.reason ? [step.reason] : [],
        signal: step.signal,
        profile: 'standard',
      };
      for (const book of books) {
        const exec = new RecordingExecutor(book.ledger, { slippageBps: cfg.slippageBps });
        // Compounding like the signal-only backtest: each entry commits 95% of the cash left, so a loss does not end the run.
        const size = Math.min(cfg.sizeQuote, book.ledger.balance * 0.95);
        book.broker.step(book.ledger, scored, step.price, new Date(step.ts).toISOString(), book.variant.tiers, 0, { nowMs: step.ts, atrPct, stopPct: book.variant.stopPct(atrPct), size }, exec);
        equity.get(book.variant.id)!.push({ ts: step.ts, value: book.ledger.stats({ [pool]: step.price }).equity });
      }
    }
    const last = steps[steps.length - 1];
    return {
      note: 'fills at each step price; stops inside a bar are not modelled',
      variants: books.map((b) => ({
        variant: b.variant.id,
        label: b.variant.label,
        stats: b.ledger.stats(last ? { [pool]: last.price } : {}),
        trades: [...b.ledger.closed],
        equity: equity.get(b.variant.id)!,
      })),
    };
  }

  stop(params: unknown): { id: string; stopped: boolean } {
    const id = str(obj(params), 'id', { max: 60 });
    const stopped = this.sessions.delete(id);
    this.store?.remove(id);
    if (stopped) this.emit('paper:session', { id, status: 'stopped' });
    return { id, stopped };
  }

  list(): SessionView[] {
    return [...this.sessions.values()].map((s) => this.view(s));
  }

  variants(): Array<{ id: string; label: string }> {
    return VARIANT_IDS.map((id) => ({ id, label: VARIANTS[id]!.label }));
  }

  private get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new RpcError('not-found', `no paper bot ${id}`);
    return s;
  }

  private view(s: Session): SessionView {
    const price = s.lastPrice;
    const pool = `${s.cfg.exchange}:${s.cfg.symbol}`;
    return {
      id: s.id,
      config: s.cfg,
      startedAt: s.startedAt,
      steps: s.steps,
      lastPrice: price,
      lastSignal: s.lastSignal,
      lastReason: s.lastReason,
      lastStepAt: s.lastStepAt,
      variants: s.books.map((b) => ({
        variant: b.variant.id,
        label: b.variant.label,
        stats: b.ledger.stats(price === null ? {} : { [pool]: price }),
        open: [...b.ledger.open.values()].map((p) => ({
          entryPrice: p.entryPrice,
          sizeQuote: p.size,
          remainingFrac: p.remainingFrac,
          unrealized: price === null ? 0 : unrealizedPnl(p, price, s.cfg.feePct),
          openedAt: p.openedAt,
          stopPct: p.stopPct,
        })),
      })),
    };
  }
}
