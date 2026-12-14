// NeutronTrader engine - constant-product maths shared by every pool model.
//
// A pool is reduced to two reserves in raw base units: the token being traded (base) and what it is priced in
// (quote). Concentrated pools pass their virtual reserves inside the active range, so the same maths gives their fills
// and depth while the price stays in that range.

export interface Reserves {
  base: number;
  quote: number;
  quoteMint: string;
}

export const WSOL = 'So11111111111111111111111111111111111111112';

// Quote per base, raw units.
export function rawPrice(r: Reserves): number {
  return r.base > 0 ? r.quote / r.base : 0;
}

// Base received for `quoteIn` raw quote; the fee comes off the input before it moves the reserves.
export function cpBuy(r: Reserves, quoteIn: number, feePct: number): number {
  if (!(quoteIn > 0) || !(r.base > 0) || !(r.quote > 0)) return 0;
  const net = quoteIn * (1 - feePct / 100);
  return r.base - (r.base * r.quote) / (r.quote + net);
}

// Quote received for `baseIn` raw base; the fee comes off the output.
export function cpSell(r: Reserves, baseIn: number, feePct: number): number {
  if (!(baseIn > 0) || !(r.base > 0) || !(r.quote > 0)) return 0;
  const gross = r.quote - (r.base * r.quote) / (r.base + baseIn);
  return gross * (1 - feePct / 100);
}

// Gross quote that pushes the price up by `movePct` percent: on x*y=k the quote side grows by sqrt(1+m).
export function depthToMove(r: Reserves, movePct: number, feePct: number): number {
  if (!(movePct > 0) || !(r.quote > 0)) return 0;
  const net = r.quote * (Math.sqrt(1 + movePct / 100) - 1);
  return net / (1 - feePct / 100);
}

// Price impact of a buy, in percent of the price before it.
export function buyImpactPct(r: Reserves, quoteIn: number, feePct: number): number {
  const out = cpBuy(r, quoteIn, feePct);
  if (!(out > 0)) return 0;
  const after = (r.quote + quoteIn * (1 - feePct / 100)) / (r.base - out);
  return (after / rawPrice(r) - 1) * 100;
}

// The same pool seen from the other token.
export function flip(r: Reserves, baseMint: string): Reserves {
  return { base: r.quote, quote: r.base, quoteMint: baseMint };
}
