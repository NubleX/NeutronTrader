// Explicit momentum signal scorer (display score in NeutronTrader). No ML, no black box.
// Every input is a measured number, every weight is visible and tunable.
// Honest labeling: this produces momentum/liquidity SIGNALS, not predictions.
// Ported from NeutronTrader src/components/enhanced/core/package/signals.js.

export interface Window {
  priceChange: number;
  vol: number;
  buyUsd: number;
  buyers: number;
  sellers: number;
}

export interface Snapshot {
  pool: string;
  tokenMint?: string | null;
  symbol?: string | null;
  quoteSymbol?: string | null; // other side of the pair, e.g. SOL
  source?: 'gecko' | 'dex' | 'birdeye';
  dex?: string | null;
  fdv?: number;
  createdAt?: string | null;
  priceNow: number;
  price1m: number;
  price5m: number;
  volumeNow: number;
  volumeBaseline: number;
  liquidityUsd: number;
  top10HolderPct: number; // 0-100
  holdersKnown?: boolean; // false: top10HolderPct is a placeholder, not a measurement
  freshWalletRatio: number; // 0-1
  holders?: number;
  buyers5m?: number;
  sellers5m?: number;
  priceChange5m?: number;
  athUsd?: number;
  windows?: Partial<Record<'5m' | '1h' | '6h' | '1d', Window>>;
  flow?: {
    pressure: number;
    largeBuyUsd?: number; // biggest single-wallet net buy of this token in the flow window
    cex?: string[]; // recent exchange-flow signal kinds for this token (cex-funded-buy, cex-listing, cex-inflow, cex-outflow)
  };
}

export interface Weights {
  mom1m: number;
  mom5m: number;
  volume: number;
  liquidity: number;
  holders: number;
  fresh: number;
  buyers?: number;
}

export interface Thresholds {
  buyScore: number;
  sellScore: number;
  volFire: number;
  momFire: number;
  flowFire: number;
  liqMin: number;
  accumDayVol: number;
  accumRiseLo: number;
  accumRiseHi: number;
  accumPressure: number;
  accumPxMax: number;
  dipDdMin: number;
  liqFullUsd: number; // liquidity at/above this scores at full strength; below it the score is scaled down (0 disables)
  liqMultFloor: number; // the scale never goes below this
  largeBuyUsd: number; // one wallet netting this much into the token fires 'large-buy'
}

export const DEFAULT_WEIGHTS: Weights = {
  mom1m: 0.25,
  mom5m: 0.2,
  volume: 0.2,
  liquidity: 0.15,
  holders: 0.1,
  fresh: 0.1,
};

// Runner profile: thin books are the norm for fresh runners, so punishing
// absent depth means never buying what gets hunted. When thin-liquidity
// fires, depth/holder-concentration stop grading and momentum + volume +
// buyer dominance decide. Standard profile untouched otherwise.
export const RUNNER_WEIGHTS: Weights = {
  mom1m: 0.2,
  mom5m: 0.25,
  volume: 0.25,
  buyers: 0.15,
  liquidity: 0.05,
  holders: 0.05,
  fresh: 0.05,
};

export const DEFAULT_THRESHOLDS: Thresholds = {
  buyScore: 70, // paper position opens at/above
  sellScore: 40, // paper position closes at/below
  volFire: 0.8, // 4x+ baseline volume
  momFire: 0.75, // strong 1m momentum
  flowFire: 0.7, // buy-pressure share of window USD
  liqMin: 0.1, // below this, pool flagged thin regardless of score
  accumDayVol: 1_000_000, // established coin: 1d USD volume floor
  accumRiseLo: 2, // accumulation: 5m rise window, not explosion
  accumRiseHi: 12,
  accumPressure: 0.6, // buy share of 5m USD
  accumPxMax: 3, // price not yet blown (|5m %|)
  dipDdMin: 0.7, // dip-accumulation: down this much from ATH first
  // Thin, freshly pumped pairs saturate momentum and volume, so the raw score is scaled by liquidity.
  liqFullUsd: 50_000,
  liqMultFloor: 0.4,
  largeBuyUsd: 5000,
};

function clamp01(x: number): number {
  if (!isFinite(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export interface Factors {
  mom1m: number;
  mom5m: number;
  volume: number;
  liquidity: number;
  holders: number;
  fresh: number;
  buyers: number;
}

export function factors(snap: Snapshot): Factors {
  const mom1m = snap.price1m > 0 ? clamp01((snap.priceNow / snap.price1m - 1) * 15) : 0;
  const mom5m = snap.price5m > 0 ? clamp01((snap.priceNow / snap.price5m - 1) * 6) : 0;
  const volume = snap.volumeBaseline > 0 ? clamp01(snap.volumeNow / snap.volumeBaseline / 5) : 0;
  const liquidity = clamp01(snap.liquidityUsd / 100_000);
  // An unmeasured concentration grades neutral; reading the placeholder 0 as
  // "perfectly distributed" handed every unchecked coin the full holder weight.
  const holders = snap.holdersKnown === false ? 0.5 : 1 - clamp01(snap.top10HolderPct / 100);
  const fresh = clamp01(snap.freshWalletRatio);
  const nb = Number(snap.buyers5m) || 0;
  const ns = Number(snap.sellers5m) || 0;
  const buyers = nb + ns > 0 ? nb / (nb + ns) : 0.5;
  return { mom1m, mom5m, volume, liquidity, holders, fresh, buyers };
}

export interface Scored {
  pool: string;
  score: number;
  factors: Factors;
  fires: string[];
  signal: 'BUY' | 'SELL' | 'HOLD';
  profile: 'standard' | 'runner';
}

export function score(snap: Snapshot, weights?: Partial<Weights>, thresholds?: Partial<Thresholds>): Scored {
  const t: Thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const f = factors(snap);
  const fires: string[] = [];
  if (f.volume >= t.volFire) fires.push('volume-spike');
  if (f.mom1m >= t.momFire) fires.push('momentum-1m');
  if (f.liquidity < t.liqMin) fires.push('thin-liquidity');

  let profile: 'standard' | 'runner' = 'standard';
  let w: Weights;
  if (weights) {
    w = { ...DEFAULT_WEIGHTS, ...weights };
  } else if (fires.includes('thin-liquidity')) {
    w = { ...RUNNER_WEIGHTS };
    profile = 'runner';
  } else {
    w = { ...DEFAULT_WEIGHTS };
  }

  // No 1m candle resolution in production (price1m === priceNow): grading
  // the missing input as zero would waste its weight. Fold it into 5m.
  if (snap.price1m === snap.priceNow) {
    w.mom5m = (w.mom5m || 0) + (w.mom1m || 0);
    w.mom1m = 0;
  }

  const raw =
    f.mom1m * w.mom1m +
    f.mom5m * w.mom5m +
    f.volume * w.volume +
    f.liquidity * w.liquidity +
    f.holders * w.holders +
    f.fresh * w.fresh +
    f.buyers * (w.buyers || 0);
  const liqMult = t.liqFullUsd > 0 ? Math.min(1, Math.max(t.liqMultFloor, (Number(snap.liquidityUsd) || 0) / t.liqFullUsd)) : 1;
  const out = Math.round(raw * liqMult * 100);

  // Optional live-flow overlay. Weightless by design: it fires alerts, it
  // does not move the score, so flow can never inflate a signal on its own.
  const pressure = snap.flow && isFinite(snap.flow.pressure) ? snap.flow.pressure : 0;
  if (snap.flow && pressure >= t.flowFire) fires.push('buy-pressure');
  if (snap.flow && (snap.flow.largeBuyUsd || 0) >= t.largeBuyUsd) fires.push('large-buy');
  if (snap.flow && (snap.flow.cex?.length ?? 0) > 0) fires.push('cex-flow');

  // Accumulation footprint: OLD coin, LARGE base volume, SUDDEN quiet
  // buying (moderate rise, buy-dominated, price not yet moved). This is
  // the pre-blowup pattern - surfaced as a fire, never a score bonus.
  const w5 = snap.windows?.['5m'];
  const d1 = snap.windows?.['1d'];
  const rise5 = d1 && d1.vol > 0 && w5 ? w5.vol / (d1.vol / 288) : 0;
  const share5 = w5 && w5.vol > 0 ? w5.buyUsd / w5.vol : 0;
  const px5 = snap.priceChange5m != null ? Math.abs(snap.priceChange5m) : 99;
  if (
    d1 &&
    d1.vol >= t.accumDayVol &&
    rise5 >= t.accumRiseLo &&
    rise5 <= t.accumRiseHi &&
    share5 >= t.accumPressure &&
    px5 <= t.accumPxMax
  ) {
    fires.push('accumulation');
  }

  // Dip-accumulation: coin that LOST a lot (deep drawdown from ATH) with
  // fresh quiet buying underneath. Same accumulation footprint, plus the
  // corpse requirement.
  const ath = Number(snap.athUsd) || 0;
  const dd = ath > 0 ? 1 - snap.priceNow / ath : 0;
  if (dd >= t.dipDdMin && rise5 >= t.accumRiseLo && rise5 <= t.accumRiseHi && share5 >= t.accumPressure && px5 <= t.accumPxMax) {
    fires.push('dip-accumulation');
  }

  const signal = out >= t.buyScore ? 'BUY' : out <= t.sellScore ? 'SELL' : 'HOLD';
  return { pool: snap.pool, score: out, factors: f, fires, signal, profile };
}
