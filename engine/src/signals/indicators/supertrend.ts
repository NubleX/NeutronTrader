// NeutronTrader engine - Supertrend: ATR bands around hl2 that flip with the trend.
import { atr } from './atr.ts';
import type { OhlcvBar } from './types.ts';

export interface SupertrendResult {
  line: number[];
  direction: number[];
}

export function supertrend(
  bars: OhlcvBar[],
  atrPeriod = 10,
  multiplier = 3,
): SupertrendResult {
  const atrValues = atr(bars, atrPeriod);
  const line: number[] = new Array(bars.length);
  const direction: number[] = new Array(bars.length);

  line.fill(NaN);
  direction.fill(NaN);

  if (bars.length < atrPeriod + 1) return { line, direction };

  let finalUpper = 0;
  let finalLower = 0;
  let prevDir = 1; // seed; the first bar's direction is derived from where close sits

  for (let i = atrPeriod; i < bars.length; i++) {
    const hl2 = (bars[i]!.high + bars[i]!.low) / 2;
    const basicUpper = hl2 + multiplier * atrValues[i]!;
    const basicLower = hl2 - multiplier * atrValues[i]!;

    if (i === atrPeriod) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      prevDir = bars[i]!.close > basicUpper ? 1 : bars[i]!.close < basicLower ? -1 : 1;
    } else {
      finalUpper = basicUpper < finalUpper || bars[i - 1]!.close > finalUpper
        ? basicUpper
        : finalUpper;
      finalLower = basicLower > finalLower || bars[i - 1]!.close < finalLower
        ? basicLower
        : finalLower;
    }

    // Flip rules: if we were trending up, we stay up until close pierces finalLower;
    // if we were trending down, we stay down until close pierces finalUpper.
    const dir = prevDir === 1
      ? (bars[i]!.close < finalLower ? -1 : 1)
      : (bars[i]!.close > finalUpper ? 1 : -1);

    direction[i] = dir;
    line[i] = dir === 1 ? finalLower : finalUpper;
    prevDir = dir;
  }

  return { line, direction };
}
