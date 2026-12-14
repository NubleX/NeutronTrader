// NeutronTrader engine - exit-policy variants for the CEX paper desk.
//
// Every paper bot books the same signals through each selected variant, so
// the exit rule is compared on identical entries. These are untuned starting points for
// spot pairs on centralized exchanges, not results of any study: the
// Performance view is where they earn or lose their place.

import { DEFAULT_EXIT_POLICY, atrStopPct, type ExitPolicy } from '../paper/exitPolicy.ts';
import type { TierRule } from '../paper/ledger.ts';

export interface Variant {
  id: string;
  label: string;
  exits: ExitPolicy;
  tiers: TierRule[];
  stopPct: (atrPct: number | null) => number; // negative %
}

const OFF: Partial<ExitPolicy> = {
  breakevenAfterFirstTier: false,
  trailActivatePct: 0,
  trailGivebackPct: 0,
  timeStopMin: 0,
  liqDrainPct: 0,
  trailAtrK: 0,
  minHoldMin: 0,
  sellConfirmSteps: 1,
  freeRoll: false,
};

const policy = (p: Partial<ExitPolicy>): ExitPolicy => ({ ...DEFAULT_EXIT_POLICY, ...OFF, ...p });

export const VARIANTS: Readonly<Record<string, Variant>> = {
  signal: {
    id: 'signal',
    label: 'Signal exits, fixed 5% stop',
    exits: policy({}),
    tiers: [],
    stopPct: () => -5,
  },
  trail: {
    id: 'trail',
    label: 'Half at +3%, trail the rest (arm +4%, give back 2%)',
    exits: policy({ breakevenAfterFirstTier: true, trailActivatePct: 4, trailGivebackPct: 2 }),
    tiers: [{ pct: 3, frac: 0.5 }],
    stopPct: () => -5,
  },
  atr: {
    id: 'atr',
    label: 'ATR stop (2.5 x ATR, 2-10%), ATR trail, free roll',
    exits: policy({ trailActivatePct: 3, trailGivebackPct: 2, trailAtrK: 2, freeRoll: true, sellConfirmSteps: 2 }),
    tiers: [{ pct: 4, frac: 0.33 }],
    stopPct: (atrPct) => atrStopPct(atrPct, { k: 2.5, minPct: 2, maxPct: 10, fallbackPct: -5 }),
  },
  time: {
    id: 'time',
    label: 'Take +5%, stop -5%, leave after 4 h',
    exits: policy({ timeStopMin: 240, timeStopMinGainPct: 0.5 }),
    tiers: [{ pct: 5, frac: 1 }],
    stopPct: () => -5,
  },
};

export const VARIANT_IDS = Object.keys(VARIANTS);
