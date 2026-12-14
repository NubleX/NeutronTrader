// NeutronTrader engine - Jupiter price API client. Price-only peer (no pool address),
// used for consensus/spread in aggregator.ts. Requires JUPITER_API_KEY.

import { keyVault } from '../security/keyVault.ts';
import { governor, SourceCoolingError, type Governor } from './governor.ts';

const URL_BASE = 'https://api.jup.ag/price/v3';
const IDS_MAX = 50;

function apiKey(): string | null {
  return process.env.JUPITER_API_KEY || keyVault.getApiKey('jupiter') || null;
}

export function jupiterConfigured(): boolean {
  try {
    return apiKey() !== null;
  } catch {
    return false;
  }
}

export interface JupiterPrice {
  usdPrice: number;
  liquidity: number | null;
}

export function parseJupiterPrices(raw: unknown): Map<string, JupiterPrice> {
  const out = new Map<string, JupiterPrice>();
  if (raw === null || typeof raw !== 'object') return out;
  for (const [mint, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || typeof v !== 'object') continue;
    const { usdPrice, liquidity } = v as { usdPrice?: unknown; liquidity?: unknown };
    if (typeof usdPrice !== 'number' || !isFinite(usdPrice) || usdPrice <= 0) continue;
    out.set(mint, { usdPrice, liquidity: typeof liquidity === 'number' && isFinite(liquidity) ? liquidity : null });
  }
  return out;
}

export async function jupiterPrices(mints: string[], timeoutMs = 12_000, gov: Governor = governor): Promise<Map<string, JupiterPrice>> {
  const out = new Map<string, JupiterPrice>();
  const key = apiKey();
  if (key === null) return out;
  for (let i = 0; i < mints.length; i += IDS_MAX) {
    const ids = mints.slice(i, i + IDS_MAX).join(',');
    try {
      const r = await gov.governedFetch('jupiter', `${URL_BASE}?ids=${ids}`, { headers: { 'x-api-key': key, accept: 'application/json' } }, { timeoutMs });
      for (const [m, p] of parseJupiterPrices(await r.json().catch(() => null))) out.set(m, p);
    } catch (e) {
      if (e instanceof SourceCoolingError) return out;
      throw e;
    }
  }
  return out;
}
