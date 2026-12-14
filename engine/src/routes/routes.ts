// NeutronTrader engine - cross-chain route quotes. One normalised RouteQuote per answer from each free cross-chain
// quote API (LI.FI, deBridge DLN, Relay, Across, NEAR Intents), built from USDC to USDC so the cost is directly
// 1 - out/in. Request builders and parsers are pure; fetching lives in neutron/routesService.ts.

export type ChainKey = 'ethereum' | 'base' | 'arbitrum' | 'optimism' | 'polygon' | 'bsc' | 'avalanche' | 'hyperevm' | 'solana';

export interface ChainInfo { key: ChainKey; evmId: number | null; usdc: string; decimals: number; lifiId: string; debridgeId: string; relayId: number; acrossId: number | null; nearAsset: string | null }

// USDC per chain (native issuance where it exists). BSC's Binance-Peg USDC has 18 decimals. nearAsset: the NEAR Intents
// 1Click asset id (from /v0/tokens, 2026-11-15); HyperEVM's listing there is ambiguous, so it is left out.
export const CHAINS: Record<ChainKey, ChainInfo> = {
  ethereum: { key: 'ethereum', evmId: 1, usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6, lifiId: '1', debridgeId: '1', relayId: 1, acrossId: 1, nearAsset: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near' },
  base: { key: 'base', evmId: 8453, usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6, lifiId: '8453', debridgeId: '8453', relayId: 8453, acrossId: 8453, nearAsset: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near' },
  arbitrum: { key: 'arbitrum', evmId: 42161, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6, lifiId: '42161', debridgeId: '42161', relayId: 42161, acrossId: 42161, nearAsset: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near' },
  optimism: { key: 'optimism', evmId: 10, usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', decimals: 6, lifiId: '10', debridgeId: '10', relayId: 10, acrossId: 10, nearAsset: 'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ' },
  polygon: { key: 'polygon', evmId: 137, usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6, lifiId: '137', debridgeId: '137', relayId: 137, acrossId: 137, nearAsset: 'nep141:pol-0x3c499c542cef5e3811e1192ce70d8cc03d5c3359.omdep.near' },
  bsc: { key: 'bsc', evmId: 56, usdc: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18, lifiId: '56', debridgeId: '56', relayId: 56, acrossId: 56, nearAsset: 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near' },
  avalanche: { key: 'avalanche', evmId: 43114, usdc: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', decimals: 6, lifiId: '43114', debridgeId: '43114', relayId: 43114, acrossId: 43114, nearAsset: 'nep141:avax-0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e.omdep.near' },
  hyperevm: { key: 'hyperevm', evmId: 999, usdc: '0xb88339CB7199b77E23DB6E890353E22632Ba630f', decimals: 6, lifiId: '999', debridgeId: '100000022', relayId: 999, acrossId: 999, nearAsset: null },
  solana: { key: 'solana', evmId: null, usdc: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, lifiId: '1151111081099710', debridgeId: '7565164', relayId: 792703809, acrossId: 34268394551451, nearAsset: 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near' },
};

// Placeholder addresses for quotes only: nothing is ever signed or sent from them.
export const EVM_ADDR = '0x1111111111111111111111111111111111111111';
export const SOL_ADDR = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const addr = (c: ChainInfo): string => (c.evmId === null ? SOL_ADDR : EVM_ADDR);
const units = (usd: number, c: ChainInfo): string => (BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(c.decimals - 6)).toString();
const fromUnits = (raw: string | number | undefined | null, c: ChainInfo): number | null => {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n / 10 ** c.decimals : null;
};

export type Source = 'lifi' | 'debridge' | 'relay' | 'across' | 'near';

export interface RouteQuote {
  source: Source;
  tool: string | null;
  from: ChainKey;
  to: ChainKey;
  sizeUsd: number;
  inUsd: number; // what the user sends (deBridge prepends its operating expense)
  outUsd: number; // USDC received
  costBps: number; // (in - out) / in, in basis points, before origin gas
  gasUsd: number | null; // origin gas when the API states it
  nativeFee: string | null; // a flat fee charged in the native coin (deBridge fixFee, wei / lamports)
  etaSec: number | null;
  quotedAt: number;
}

export interface Req { url: string; init?: RequestInit }

export function buildRequest(source: Source, from: ChainInfo, to: ChainInfo, sizeUsd: number): Req | null {
  const amount = units(sizeUsd, from);
  switch (source) {
    case 'lifi':
      return { url: `https://li.quest/v1/quote?fromChain=${from.lifiId}&toChain=${to.lifiId}&fromToken=${from.usdc}&toToken=${to.usdc}&fromAmount=${amount}&fromAddress=${addr(from)}&toAddress=${addr(to)}` };
    case 'debridge':
      return { url: `https://dln.debridge.finance/v1.0/dln/order/create-tx?srcChainId=${from.debridgeId}&srcChainTokenIn=${from.usdc}&srcChainTokenInAmount=${amount}&dstChainId=${to.debridgeId}&dstChainTokenOut=${to.usdc}&dstChainTokenOutAmount=auto&prependOperatingExpenses=true` };
    case 'relay':
      return { url: 'https://api.relay.link/quote', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: addr(from), recipient: addr(to), originChainId: from.relayId, destinationChainId: to.relayId, originCurrency: from.usdc, destinationCurrency: to.usdc, amount, tradeType: 'EXACT_INPUT' }) } };
    case 'across': {
      // Across API V5 (the V4 /suggested-fees API is deprecated). Needs `Authorization: Bearer <ACROSS_API_KEY>`, which
      // the caller adds so no key enters this pure module.
      if (from.acrossId === null || to.acrossId === null) return null;
      const eco = from.evmId === null ? 'solana' : 'evm';
      return { url: 'https://api.across.to/v1/quotes', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        origin: { token: { chainId: from.acrossId, address: from.usdc }, depositor: addr(from), amount },
        destination: { token: { chainId: to.acrossId, address: to.usdc }, recipient: addr(to) },
        amountType: 'exact_input', maxFee: { bps: 500 },
        capabilities: { operations: [{ kind: 'approve_token', ecosystem: eco }, { kind: 'send_transaction', ecosystem: eco }] },
      }) } };
    }
    case 'near': {
      // NEAR Intents 1Click, keyless (anonymous mode, which the docs say adds an app fee of about 10 bps). `dry: true`
      // returns a quote without opening a deposit address.
      if (!from.nearAsset || !to.nearAsset) return null;
      return { url: 'https://1click.chaindefuser.com/v0/quote', init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        dry: true, swapType: 'EXACT_INPUT', slippageTolerance: 100, originAsset: from.nearAsset, depositType: 'ORIGIN_CHAIN',
        destinationAsset: to.nearAsset, amount, recipient: addr(to), recipientType: 'DESTINATION_CHAIN', refundTo: addr(from),
        refundType: 'ORIGIN_CHAIN', deadline: new Date(Date.now() + 15 * 60_000).toISOString(), quoteWaitingTimeMs: 3000,
      }) } };
    }
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** Normalise one API answer; null when it carries no usable quote. */
export function parseQuote(source: Source, raw: unknown, from: ChainInfo, to: ChainInfo, sizeUsd: number, quotedAt: number): RouteQuote | null {
  let inUsd: number | null = sizeUsd;
  let outUsd: number | null = null;
  let gasUsd: number | null = null;
  let etaSec: number | null = null;
  let tool: string | null = null;
  let nativeFee: string | null = null;
  const j = obj(raw);
  if (source === 'lifi') {
    const e = obj(j.estimate);
    outUsd = fromUnits(e.toAmount as string, to);
    const gas = Array.isArray(e.gasCosts) ? e.gasCosts.map((g) => num(obj(g).amountUSD) ?? 0) : [];
    gasUsd = gas.length ? gas.reduce((a, b) => a + b, 0) : null;
    etaSec = num(e.executionDuration);
    tool = typeof j.tool === 'string' ? j.tool : null;
  } else if (source === 'debridge') {
    const est = obj(j.estimation);
    inUsd = fromUnits(obj(est.srcChainTokenIn).amount as string, from);
    outUsd = fromUnits((obj(est.dstChainTokenOut).recommendedAmount ?? obj(est.dstChainTokenOut).amount) as string, to);
    etaSec = num(obj(j.order).approximateFulfillmentDelay);
    nativeFee = j.fixFee === undefined || j.fixFee === null ? null : String(j.fixFee);
    tool = 'dln';
  } else if (source === 'relay') {
    const d = obj(j.details);
    outUsd = fromUnits(obj(d.currencyOut).amount as string, to);
    gasUsd = num(obj(obj(j.fees).gas).amountUsd);
    etaSec = num(d.timeEstimate);
    tool = 'relay';
  } else if (source === 'across') {
    inUsd = fromUnits(obj(j.origin).amount as string, from);
    outUsd = fromUnits(obj(j.destination).amount as string, to);
    const ms = num(j.expectedFillTimeMs);
    etaSec = ms === null ? null : ms / 1000;
    tool = 'across';
  } else if (source === 'near') {
    const qq = obj(j.quote);
    inUsd = fromUnits(qq.amountIn as string, from);
    outUsd = fromUnits(qq.amountOut as string, to);
    etaSec = num(qq.timeEstimate);
    tool = 'near';
  }
  if (outUsd === null || inUsd === null || inUsd <= 0 || outUsd <= 0 || outUsd > inUsd * 1.05) return null;
  return { source, tool, from: from.key, to: to.key, sizeUsd, inUsd, outUsd, costBps: ((inUsd - outUsd) / inUsd) * 10_000, gasUsd, nativeFee, etaSec, quotedAt };
}

/** The quote matrix: every home chain to every other chain, at each size. */
export function matrix(homes: ChainKey[], all: ChainKey[], sizes: number[]): Array<{ from: ChainKey; to: ChainKey; sizeUsd: number }> {
  const out: Array<{ from: ChainKey; to: ChainKey; sizeUsd: number }> = [];
  for (const from of homes) for (const to of all) if (from !== to) for (const sizeUsd of sizes) out.push({ from, to, sizeUsd });
  return out;
}

/** Output per dollar actually sent, scaled to the asked size: deBridge (prependOperatingExpenses) asks for more than
 * the size, so raw output overstates it. Flat native-coin fees (deBridge fixFee) are not in it. */
export const fairOut = (q: RouteQuote): number => (q.outUsd * q.sizeUsd) / q.inUsd;

/** Best quote per route: highest output per dollar sent, ties broken by speed. */
export function best(qs: RouteQuote[]): RouteQuote | null {
  return [...qs].sort((a, b) => fairOut(b) - fairOut(a) || (a.etaSec ?? 1e9) - (b.etaSec ?? 1e9))[0] ?? null;
}
