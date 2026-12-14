// NeutronTrader engine - indicator rules for the Strategy Composer and the
// paper desk. Each rule reads closed bars and answers BUY / SELL / HOLD with a
// reason, the same shape electron/strategies/technicalStrategies.js returns,
// so main.js can mix these rules with its own in one composed strategy.
// The indicator maths live in signals/indicators.

import { atr } from '../signals/indicators/atr.ts';
import { emaFromBars } from '../signals/indicators/ema.ts';
import { supertrend } from '../signals/indicators/supertrend.ts';
import type { OhlcvBar } from '../signals/indicators/types.ts';
import { vwap } from '../signals/indicators/vwap.ts';
import { RpcError } from './rpc.ts';
import { arr, obj, optNum, type Obj } from './validate.ts';

export type Action = 'BUY' | 'SELL' | 'HOLD';

export interface RuleSignal {
  action: Action;
  reason: string;
  value: number | null;
}

export const ENGINE_RULES = ['emaCross', 'supertrend', 'vwapReversion', 'atrBreakout'] as const;
export type EngineRule = (typeof ENGINE_RULES)[number];

export function isEngineRule(name: string): name is EngineRule {
  return (ENGINE_RULES as readonly string[]).includes(name);
}

const fin = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
const fmt = (v: number): string => (Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(4));

// Adapter candles ({openTime, open, high, low, close, volume}, numbers or numeric strings) to OhlcvBar.
export function toBars(raw: readonly unknown[]): OhlcvBar[] {
  const bars: OhlcvBar[] = [];
  for (const c of raw) {
    if (typeof c !== 'object' || c === null) continue;
    const r = c as Record<string, unknown>;
    const n = (k: string): number => Number(r[k]);
    const bar: OhlcvBar = {
      ts: Number(r.openTime ?? r.ts ?? r.time),
      open: n('open'),
      high: n('high'),
      low: n('low'),
      close: n('close'),
      volume: Number(r.volume ?? 0),
      trades: Number(r.trades ?? 0),
    };
    if ([bar.ts, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) && bar.close > 0) bars.push(bar);
  }
  return bars.sort((a, b) => a.ts - b.ts);
}

export function emaCross(bars: OhlcvBar[], fastPeriod = 9, slowPeriod = 21): RuleSignal {
  if (fastPeriod >= slowPeriod) return { action: 'HOLD', reason: 'EMA: fast period must be below slow period', value: null };
  const fast = emaFromBars(bars, fastPeriod);
  const slow = emaFromBars(bars, slowPeriod);
  const i = bars.length - 1;
  const [f1, s1, f0, s0] = [fast[i], slow[i], fast[i - 1], slow[i - 1]];
  if (!fin(f1) || !fin(s1) || !fin(f0) || !fin(s0)) return { action: 'HOLD', reason: 'EMA: not enough bars', value: null };
  const spread = ((f1 - s1) / s1) * 100;
  if (f0 <= s0 && f1 > s1) return { action: 'BUY', reason: `EMA ${fastPeriod}/${slowPeriod} bullish cross`, value: spread };
  if (f0 >= s0 && f1 < s1) return { action: 'SELL', reason: `EMA ${fastPeriod}/${slowPeriod} bearish cross`, value: spread };
  return { action: 'HOLD', reason: `EMA ${fastPeriod}/${slowPeriod} no cross (${spread.toFixed(2)}%)`, value: spread };
}

export function supertrendFlip(bars: OhlcvBar[], atrPeriod = 10, multiplier = 3): RuleSignal {
  const { line, direction } = supertrend(bars, atrPeriod, multiplier);
  const i = bars.length - 1;
  const [d1, d0, l1] = [direction[i], direction[i - 1], line[i]];
  if (!fin(d1) || !fin(d0) || !fin(l1)) return { action: 'HOLD', reason: 'Supertrend: not enough bars', value: null };
  if (d0 === -1 && d1 === 1) return { action: 'BUY', reason: `Supertrend flipped up (line ${fmt(l1)})`, value: l1 };
  if (d0 === 1 && d1 === -1) return { action: 'SELL', reason: `Supertrend flipped down (line ${fmt(l1)})`, value: l1 };
  return { action: 'HOLD', reason: `Supertrend ${d1 === 1 ? 'up' : 'down'}, no flip`, value: l1 };
}

// Session VWAP (resets at 00:00 UTC). Buys a stretch below it, sells a stretch above it.
export function vwapReversion(bars: OhlcvBar[], bandPct = 1): RuleSignal {
  if (bars.length < 2) return { action: 'HOLD', reason: 'VWAP: not enough bars', value: null };
  const v = vwap(bars)[bars.length - 1];
  const close = bars[bars.length - 1]!.close;
  if (!fin(v) || !(v > 0)) return { action: 'HOLD', reason: 'VWAP: no volume in session', value: null };
  const dev = (close / v - 1) * 100;
  if (dev <= -bandPct) return { action: 'BUY', reason: `${dev.toFixed(2)}% below session VWAP ${fmt(v)}`, value: dev };
  if (dev >= bandPct) return { action: 'SELL', reason: `${dev.toFixed(2)}% above session VWAP ${fmt(v)}`, value: dev };
  return { action: 'HOLD', reason: `within ${bandPct}% of session VWAP (${dev.toFixed(2)}%)`, value: dev };
}

// A close that moves more than k x ATR from the previous close.
export function atrBreakout(bars: OhlcvBar[], period = 14, k = 1.5): RuleSignal {
  const a = atr(bars, period);
  const i = bars.length - 1;
  const prevAtr = a[i - 1];
  if (i < 1 || !fin(prevAtr)) return { action: 'HOLD', reason: 'ATR: not enough bars', value: null };
  const move = bars[i]!.close - bars[i - 1]!.close;
  const ratio = prevAtr > 0 ? move / prevAtr : 0;
  if (ratio >= k) return { action: 'BUY', reason: `close up ${ratio.toFixed(2)} x ATR(${period})`, value: ratio };
  if (ratio <= -k) return { action: 'SELL', reason: `close down ${(-ratio).toFixed(2)} x ATR(${period})`, value: ratio };
  return { action: 'HOLD', reason: `move ${ratio.toFixed(2)} x ATR(${period})`, value: ratio };
}

export function runRule(rule: EngineRule, bars: OhlcvBar[], p: Obj): RuleSignal {
  switch (rule) {
    case 'emaCross':
      return emaCross(bars, optNum(p, 'fastPeriod', { min: 2, max: 200, int: true }) ?? 9, optNum(p, 'slowPeriod', { min: 3, max: 400, int: true }) ?? 21);
    case 'supertrend':
      return supertrendFlip(bars, optNum(p, 'atrPeriod', { min: 2, max: 200, int: true }) ?? 10, optNum(p, 'multiplier', { min: 0.5, max: 10 }) ?? 3);
    case 'vwapReversion':
      return vwapReversion(bars, optNum(p, 'bandPct', { min: 0.05, max: 20 }) ?? 1);
    case 'atrBreakout':
      return atrBreakout(bars, optNum(p, 'period', { min: 2, max: 200, int: true }) ?? 14, optNum(p, 'k', { min: 0.1, max: 10 }) ?? 1.5);
  }
}

// RPC: ta.signal {rule, params, candles} -> RuleSignal
export function taSignal(params: unknown): RuleSignal {
  const o = obj(params);
  const rule = o.rule;
  if (typeof rule !== 'string' || !isEngineRule(rule)) throw new RpcError('bad-params', `rule must be one of ${ENGINE_RULES.join(', ')}`);
  const bars = toBars(arr(o, 'candles', 5000));
  return runRule(rule, bars, o.params === undefined ? {} : obj(o.params, 'params.params'));
}

// RPC: ta.indicators {candles, emaFast?, emaSlow?} -> last values for display.
export function taIndicators(params: unknown): Record<string, number | null> {
  const o = obj(params);
  const bars = toBars(arr(o, 'candles', 5000));
  const last = (xs: number[]): number | null => {
    const v = xs[xs.length - 1];
    return fin(v) ? v : null;
  };
  const fast = optNum(o, 'emaFast', { min: 2, max: 200, int: true }) ?? 9;
  const slow = optNum(o, 'emaSlow', { min: 3, max: 400, int: true }) ?? 21;
  const st = supertrend(bars, 10, 3);
  return {
    bars: bars.length,
    close: bars.length ? bars[bars.length - 1]!.close : null,
    emaFast: last(emaFromBars(bars, fast)),
    emaSlow: last(emaFromBars(bars, slow)),
    atr14: last(atr(bars, 14)),
    vwap: bars.length ? last(vwap(bars)) : null,
    supertrend: last(st.line),
    supertrendDir: last(st.direction),
  };
}
