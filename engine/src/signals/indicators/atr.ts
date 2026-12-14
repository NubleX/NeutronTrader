// NeutronTrader engine - Average True Range (Wilder smoothing).
import type { OhlcvBar } from './types.ts';

export function atr(bars: OhlcvBar[], period = 14): number[] {
  const result: number[] = new Array(bars.length);
  result.fill(NaN, 0, period);

  if (bars.length < period + 1) return result;

  const trueRanges: number[] = new Array(bars.length);
  trueRanges[0] = bars[0]!.high - bars[0]!.low;

  for (let i = 1; i < bars.length; i++) {
    const highLow = bars[i]!.high - bars[i]!.low;
    const highClose = Math.abs(bars[i]!.high - bars[i - 1]!.close);
    const lowClose = Math.abs(bars[i]!.low - bars[i - 1]!.close);
    trueRanges[i] = Math.max(highLow, highClose, lowClose);
  }

  let trSum = 0;
  for (let i = 0; i < period; i++) {
    trSum += trueRanges[i]!;
  }
  let atrVal = trSum / period;
  result[period] = atrVal;

  for (let i = period + 1; i < bars.length; i++) {
    atrVal = (atrVal * (period - 1) + trueRanges[i]!) / period;
    result[i] = atrVal;
  }

  return result;
}
