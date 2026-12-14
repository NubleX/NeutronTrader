// NeutronTrader engine - every RPC method the engine answers, in one table.
// Electron main mirrors this list as its allowlist (electron/engineHost.js).

import { resolve } from 'node:path';
import { DEFAULT_FILTERS, DexLedgerFeed, ledgerRows, ledgerVenues, type LedgerFilters } from '../arb/dexLedger.ts';
import { crossVenueArbitrage, discoverTrending, fetchMint } from '../data/aggregator.ts';
import { governor } from '../data/governor.ts';
import { Tradebook } from '../paper/tradebook.ts';
import { keyVault } from '../security/keyVault.ts';
import { score } from '../signals/momentum.ts';
import { PoolReader, type RpcCall } from '../pools/reader.ts';
import { PoolService } from '../pools/lookup.ts';
import { CarryService } from './carryService.ts';
import { PaperDesk } from './paperDesk.ts';
import { SessionStore } from './sessionStore.ts';
import { performanceReport, type TradeRow } from './performance.ts';
import { RoutesService } from './routesService.ts';
import { RpcError, RpcServer, type Emit } from './rpc.ts';
import { ENGINE_RULES, taIndicators, taSignal } from './ta.ts';
import { obj, oneOf, optNum, optStr, str } from './validate.ts';

export const ENGINE_VERSION = '0.5.0';
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface EngineDeps {
  dataDir: string;
  emit: Emit;
  log: (msg: string) => void;
}

export interface Engine {
  server: RpcServer;
  shutdown(): Promise<void>;
}

export function createEngine(deps: EngineDeps): Engine {
  const startedAt = Date.now();
  const server = new RpcServer();
  const tradebook = new Tradebook(resolve(deps.dataDir, 'data/tradebook.sqlite'));
  const sessions = new SessionStore(resolve(deps.dataDir, 'data/paper.sqlite'));
  const desk = new PaperDesk(tradebook, deps.emit, sessions);
  const routes = new RoutesService(governor);
  const carry = new CarryService();
  // Solana JSON-RPC: a Helius key when set, else NEUTRON_RPC_URL, else the public mainnet endpoint.
  const solanaRpc: RpcCall = async <T>(method: string, params: unknown[]): Promise<T> => {
    const helius = keyVault.getApiKey('helius');
    const url = helius ? `https://mainnet.helius-rpc.com/?api-key=${helius}` : (process.env.NEUTRON_RPC_URL || 'https://api.mainnet-beta.solana.com');
    const res = await governor.governedFetch('solana_rpc', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }, { timeoutMs: 20_000 });
    const body = (await res.json()) as { result?: T; error?: { message?: string } };
    if (body.error) throw new Error(`RPC ${method}: ${body.error.message ?? 'error'}`);
    return body.result as T;
  };
  const pools = new PoolService(new PoolReader(solanaRpc), async (url) => (await governor.governedFetch('dexscreener', url, undefined, { timeoutMs: 15_000 })).json());

  const reg = (method: string, h: (p: unknown) => unknown): void => server.register(method, h);

  // engine
  reg('engine.ping', () => ({ pong: true, version: ENGINE_VERSION }));
  reg('engine.status', () => ({
    version: ENGINE_VERSION,
    mode: 'paper',
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    dataDir: deps.dataDir,
    keys: keyVault.names(),
    methods: server.methods(),
  }));
  reg('engine.setKeys', (p) => {
    const keys = obj(obj(p).keys, 'keys');
    const clean: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(keys)) {
      if (!/^[a-z0-9_]{2,30}$/.test(k)) throw new RpcError('bad-params', `bad key name ${k}`);
      if (v !== null && (typeof v !== 'string' || v.length > 500)) throw new RpcError('bad-params', `bad value for ${k}`);
      clean[k] = v as string | null;
    }
    keyVault.setKeys(clean);
    return { keys: keyVault.names() };
  });

  // paper desk (CEX)
  reg('paper.start', (p) => desk.start(p));
  reg('paper.step', (p) => desk.step(p));
  reg('paper.stop', (p) => desk.stop(p));
  reg('paper.list', () => desk.list());
  reg('paper.variants', () => desk.variants());
  reg('paper.replay', (p) => desk.replay(p));

  // reports
  reg('report.performance', (p) => {
    const o = obj(p);
    const since = optStr(o, 'since', { max: 40 }) ?? '1970-01-01';
    const groupBy = o.groupBy === undefined ? 'arm' : oneOf(o, 'groupBy', ['arm', 'dex', 'symbol', 'strategy', 'variant'] as const);
    const rows: TradeRow[] = tradebook.since(since).map((t) => {
      const arm = t.arm ?? 'none';
      const [strategy, variant] = arm.includes('/') ? arm.split('/', 2) : [arm, 'none'];
      const group = groupBy === 'arm' ? arm : groupBy === 'dex' ? t.dex ?? 'none' : groupBy === 'symbol' ? t.symbol ?? t.pool : groupBy === 'strategy' ? strategy! : variant!;
      return { pnl: t.pnl, size: t.size, fees: t.fees, closedAt: t.closedAt, group };
    });
    return { groupBy, since, stats: performanceReport(rows) };
  });
  reg('report.tradebook', (p) => tradebook.recent(optNum(obj(p), 'limit', { min: 1, max: 1000, int: true }) ?? 100));

  // technical analysis
  reg('ta.rules', () => [...ENGINE_RULES]);
  reg('ta.signal', (p) => taSignal(p));
  reg('ta.indicators', (p) => taIndicators(p));

  // routes and carry (read-only)
  reg('routes.chains', () => routes.chains());
  reg('routes.quote', (p) => routes.quote(p));
  reg('carry.scan', (p) => carry.scan(p));
  reg('carry.history', (p) => carry.history(p));

  // Solana market data peers (public, keyless; Birdeye joins when its key is set)
  reg('market.trending', async (p) => {
    const curated = obj(p).curated !== false;
    const snaps = await discoverTrending({ curated });
    return snaps.slice(0, 60).map((s) => ({ ...s, scored: score(s) }));
  });
  reg('market.mint', async (p) => {
    const mint = str(obj(p), 'mint', { re: MINT_RE });
    return await fetchMint(mint, { useBirdeye: keyVault.getApiKey('birdeye') !== null });
  });
  reg('market.arb', async (p) => crossVenueArbitrage(str(obj(p), 'mint', { re: MINT_RE })));

  // Solana DEX gaps: the shared ID ArtCraft ledger feed, or a local build when it is unreachable.
  const dexFeed = new DexLedgerFeed({ onUpdate: (snap, via) => deps.emit('arb:dexLedger', { updatedAt: snap.updatedAt, via }) });
  reg('arb.dexGaps', async (p) => {
    const o = p === undefined ? {} : obj(p);
    const f: LedgerFilters = {
      minLiquidityUsd: optNum(o, 'minLiquidityUsd', { min: 0, max: 1e9 }) ?? DEFAULT_FILTERS.minLiquidityUsd,
      minVolumeUsd: optNum(o, 'minVolumeUsd', { min: 0, max: 1e10 }) ?? DEFAULT_FILTERS.minVolumeUsd,
      minGapPct: optNum(o, 'minGapPct', { min: 0, max: 1000 }) ?? DEFAULT_FILTERS.minGapPct,
      quote: (optStr(o, 'quote', { re: /^(any|SOL|USDC)$/ }) ?? 'any') as LedgerFilters['quote'],
      venue: optStr(o, 'venue', { re: /^[a-z0-9_-]{1,24}$/ }) ?? 'any',
      verifiedOnly: o.verifiedOnly === true,
    };
    dexFeed.touch();
    const { snapshot, status } = dexFeed.current();
    return { status, venues: ledgerVenues(snapshot), rows: ledgerRows(snapshot, f, optNum(o, 'limit', { min: 1, max: 50 }) ?? 10) };
  });

  // Solana pools: every pool of a token across the Solana DEXs, read from chain (paper and read-only).
  reg('pools.lookup', async (p) => pools.lookup(str(obj(p), 'mint', { re: MINT_RE })));
  reg('pools.solUsd', async () => ({ solUsd: await pools.solUsd() }));

  return {
    server,
    async shutdown() {
      dexFeed.stop();
      sessions.close();
      tradebook.close();
    },
  };
}
