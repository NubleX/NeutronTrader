// NeutronTrader engine - shared Solana stablecoin and wrapped-SOL mint registry.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';

export const STABLE_MINTS: Record<string, true> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: true, // USDC
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: true, // USDT
};

export function isStableMint(mint: string): boolean {
  return !!STABLE_MINTS[mint];
}
