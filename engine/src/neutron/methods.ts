// NeutronTrader engine - every RPC method the engine answers, in one table.
// Electron main mirrors this list as its allowlist (electron/engineHost.js).

import { resolve } from 'node:path';
import { crossVenueArbitrage, discoverTrending, fetchMint } from '../data/aggregator.ts';
import { governor } from '../data/governor.ts';
import { Tradebook } from '../paper/tradebook.ts';
import { PluginHost } from '../plugin/loader.ts';
import { keyVault } from '../security/keyVault.ts';
import { score } from '../signals/momentum.ts';
import { CarryService } from './carryService.ts';
import { PaperDesk } from './paperDesk.ts';
import { SessionStore } from './sessionStore.ts';
import { performanceReport, type TradeRow } from './performance.ts';
import { RoutesService } from './routesService.ts';
import { RpcError, RpcServer, type Emit } from './rpc.ts';
import { ENGINE_RULES, taIndicators, taSignal } from './ta.ts';
import { obj, oneOf, optNum, optStr, str } from './validate.ts';

export const ENGINE_VERSION = '0.5.0-alpha.0';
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
  const plugin = new PluginHost(() => ({
    dataDir: deps.dataDir,
    apiKey: (name) => keyVault.getApiKey(name),
    emit: (event, data) => deps.emit(`plugin:${event}`, data),
    log: deps.log,
    governor,
  }));

  const reg = (method: string, h: (p: unknown) => unknown): void => server.register(method, h);

  // engine
  reg('engine.ping', () => ({ pong: true, version: ENGINE_VERSION }));
  reg('engine.status', () => ({
    version: ENGINE_VERSION,
    mode: 'paper',
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    dataDir: deps.dataDir,
    keys: keyVault.names(),
    plugin: plugin.status(),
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

  // optional private strategy plugin
  reg('plugin.status', () => plugin.status());
  reg('plugin.load', async (p) => {
    const st = await plugin.load(str(obj(p), 'path', { max: 500 }));
    deps.emit('plugin:status', st);
    return st;
  });
  reg('plugin.start', async () => {
    const st = await plugin.start();
    deps.emit('plugin:status', st);
    return st;
  });
  reg('plugin.stop', async () => {
    const st = await plugin.stop();
    deps.emit('plugin:status', st);
    return st;
  });
  reg('plugin.unload', async () => {
    const st = await plugin.unload();
    deps.emit('plugin:status', st);
    return st;
  });
  reg('plugin.snapshot', async (p) => {
    const o = obj(p);
    try {
      return await plugin.snapshot(str(o, 'kind', { max: 40 }), o.params);
    } catch (e) {
      throw new RpcError('plugin', e instanceof Error ? e.message : String(e));
    }
  });
  reg('plugin.command', async (p) => {
    const o = obj(p);
    try {
      return await plugin.command(str(o, 'name', { max: 60 }), o.params ?? {});
    } catch (e) {
      throw new RpcError('plugin', e instanceof Error ? e.message : String(e));
    }
  });

  return {
    server,
    async shutdown() {
      await plugin.unload();
      sessions.close();
      tradebook.close();
    },
  };
}
