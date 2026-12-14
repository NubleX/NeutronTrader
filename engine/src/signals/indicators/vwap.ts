// NeutronTrader engine - Session VWAP, reset at 00:00 UTC.
import type { OhlcvBar } from './types.ts';

export function vwap(bars: OhlcvBar[]): number[] {
  const result: number[] = new Array(bars.length);

  let cumulativePv = 0;
  let cumulativeVolume = 0;
  let currentUTCDate = new Date(bars[0]!.ts).getUTCDate();

  for (let i = 0; i < bars.length; i++) {
    const barDate = new Date(bars[i]!.ts).getUTCDate();

    if (barDate !== currentUTCDate) {
      cumulativePv = 0;
      cumulativeVolume = 0;
      currentUTCDate = barDate;
    }

    const typicalPrice =
      (bars[i]!.high + bars[i]!.low + bars[i]!.close) / 3;
    cumulativePv += typicalPrice * bars[i]!.volume;
    cumulativeVolume += bars[i]!.volume;

    result[i] = cumulativePv / cumulativeVolume;
  }

  return result;
}
