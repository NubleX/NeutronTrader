// NeutronTrader engine - the execution seam. The decision core (PaperBroker.decide) never touches money: it emits
// OrderIntents and reads back Fills. An Executor turns an intent into a fill. The engine ships only
// PaperExecutor; nothing here signs, sends or holds a key.

import type { ClosedTrade, OpenOptions, PaperLedger, Position, TierRule } from '../paper/ledger.ts';

export type ExecMode = 'paper' | 'live';

// Why an order exists: an exit rule, a tier, a signal, or the entry itself.
export type OrderReason = ClosedTrade['reason'] | 'entry';

// Everything an open needs besides the size: take-profit tiers, a looked-up transfer tax and the ledger options.
export interface OpenParams {
  tiers: TierRule[];
  transferTaxPct: number;
  options: Omit<OpenOptions, 'size'>;
}

export interface OrderIntent {
  id: string; // idempotency key: an executor must never run the same id twice (live retries reuse it)
  pool: string;
  side: 'buy' | 'sell';
  refPrice: number; // the price the decision was made at; a fill may move away from it by at most maxSlippageBps
  maxSlippageBps: number;
  reason: OrderReason;
  nowMs: number;
  nowIso: string;
  size?: number; // buy: gross quote amount to commit
  frac?: number; // sell: fraction of the ORIGINAL position to close; omitted means everything still open
  open?: OpenParams; // buy only
}

export interface Fill {
  intentId: string;
  ok: boolean;
  price: number; // the price actually filled at (equals refPrice when there is no slippage)
  error?: string;
  opened?: Position; // a buy that filled
  closed?: ClosedTrade; // a sell that filled
}

export interface SyncExecutor {
  readonly mode: ExecMode;
  execute(intent: OrderIntent): Fill;
}

// A network executor answers later. SyncExecutor is assignable to this, so one driver loop serves both.
export interface AsyncExecutor {
  readonly mode: ExecMode;
  execute(intent: OrderIntent): Fill | Promise<Fill>;
}

// What the decision core may read about positions. PaperLedger satisfies it; a live position book would too.
export type PositionBook = Pick<PaperLedger, 'open' | 'cfg' | 'canAfford' | 'isInCooldown'>;

// A decision is a coroutine: it yields an intent, receives the fill, and returns its result when done.
export type Decision<R> = Generator<OrderIntent, R, Fill>;

export function driveSync<R>(decision: Decision<R>, executor: SyncExecutor): R {
  let step = decision.next();
  while (!step.done) step = decision.next(executor.execute(step.value));
  return step.value;
}

export async function driveAsync<R>(decision: Decision<R>, executor: AsyncExecutor): Promise<R> {
  let step = decision.next();
  while (!step.done) step = decision.next(await executor.execute(step.value));
  return step.value;
}

// The paper cost model that sits behind the executor. Zero slippage keeps today's fills exactly.
export interface FillModel {
  slippageBps: number; // adverse move against every fill: buys pay more, sells receive less
}

export const NO_SLIPPAGE: FillModel = { slippageBps: 0 };

function refuse(intent: OrderIntent, error: string): Fill {
  return { intentId: intent.id, ok: false, price: intent.refPrice, error };
}

export class PaperExecutor implements SyncExecutor {
  readonly mode = 'paper' as const;

  constructor(
    private readonly ledger: PaperLedger,
    private readonly model: FillModel = NO_SLIPPAGE,
  ) {}

  execute(intent: OrderIntent): Fill {
    if (this.model.slippageBps > intent.maxSlippageBps) return refuse(intent, 'slippage above the intent limit');
    const slip = this.model.slippageBps / 10_000;

    if (intent.side === 'buy') {
      if (!intent.open || intent.size === undefined) return refuse(intent, 'buy intent without size or open parameters');
      const price = intent.refPrice * (1 + slip);
      const opened = this.ledger.openPosition(intent.pool, null, null, price, intent.open.tiers, intent.nowIso, intent.open.transferTaxPct, {
        ...intent.open.options,
        size: intent.size,
      });
      return { intentId: intent.id, ok: true, price, opened };
    }

    if (intent.reason === 'entry') return refuse(intent, 'a sell cannot carry the entry reason');
    const price = intent.refPrice * (1 - slip);
    const closed =
      intent.frac === undefined
        ? this.ledger.closeAll(intent.pool, price, intent.reason, intent.nowIso)
        : this.ledger.closePartial(intent.pool, price, intent.frac, intent.reason, intent.nowIso);
    return closed ? { intentId: intent.id, ok: true, price, closed } : refuse(intent, 'no open position to close');
  }
}
