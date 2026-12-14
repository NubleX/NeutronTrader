// NeutronTrader engine - Exponential moving average.
import type { OhlcvBar } from './types.ts';

export function ema(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length);
  result.fill(NaN, 0, period - 1);

  if (values.length < period) return result;

  const alpha = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i]!;
  }
  result[period - 1] = sum / period;

  for (let i = period; i < values.length; i++) {
    result[i] = alpha * values[i]! + (1 - alpha) * result[i - 1]!;
  }

  return result;
}

export function emaFromBars(bars: OhlcvBar[], period: number): number[] {
  const closes = bars.map(b => b.close);
  return ema(closes, period);
}
