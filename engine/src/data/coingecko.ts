// NeutronTrader engine - CoinGecko onchain (GeckoTerminal-backed) endpoint config.
// Same response schema as api.geckoterminal.com, but a separate key and quota,
// so it takes over when GeckoTerminal is cooling. Demo keys use the public
// host and x-cg-demo-api-key; Pro keys (COINGECKO_API_TIER=pro) use
// pro-api.coingecko.com and x-cg-pro-api-key.

import { keyVault } from '../security/keyVault.ts';

function apiKey(): string | null {
  return process.env.COINGECKO_API_KEY || keyVault.getApiKey('coingecko') || null;
}

export function coingeckoConfigured(): boolean {
  try {
    return apiKey() !== null;
  } catch {
    return false;
  }
}

const isPro = (): boolean => (process.env.COINGECKO_API_TIER ?? '').toLowerCase() === 'pro';

export function coingeckoOnchainBase(): string {
  return isPro() ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.coingecko.com/api/v3/onchain';
}

export function coingeckoHeaders(): Record<string, string> {
  const key = apiKey();
  if (key === null) return { accept: 'application/json' };
  return { accept: 'application/json', [isPro() ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: key };
}
