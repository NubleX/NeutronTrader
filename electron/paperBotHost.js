// NeutronTrader - paper bots for the CEX side.
//
// A paper bot polls public candles from an exchange adapter (no API keys),
// evaluates a strategy (a built-in one, an engine rule or a Composer config)
// and sends the signal to the engine's paper desk (engine/src/neutron/paperDesk.ts),
// which books it through each selected exit variant with fees and slippage.
// No order ever reaches an exchange from here.

const { runStrategy, executeComposedStrategyAsync, ENGINE_RULES } = require('./strategies/technicalStrategies');

const INTERVAL_MS = { '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };
const CANDLE_LIMIT = 200;
const MAX_POLL_MS = 60_000;
const SYMBOL_RE = /^[A-Za-z0-9._:/-]{2,30}$/;
const SAVED_KEY = 'paper_bots';

class PaperBotHost {
  constructor({ engineHost, getAdapter, storageService }) {
    this.engine = engineHost;
    this.getAdapter = getAdapter;
    this.storageService = storageService;
    this.bots = new Map(); // local id -> bot
    this.seq = 0;
    this.loaded = false;
    // The engine keeps every paper session (open positions included) in its own database. Whenever it comes up,
    // the saved bots re-attach to their sessions; only a session the engine no longer has is opened afresh.
    this.engine.on('push', (event) => {
      if (event === 'engine:ready') this.reattach().catch((e) => console.warn('[paper] reattach failed:', e.message));
    });
  }

  // Bot configs and their engine session ids, kept in the settings store so bots survive an app restart.
  async save() {
    const list = [...this.bots.values()].map((b) => ({ id: b.id, cfg: b.cfg, sessionId: b.sessionId, resets: b.resets, createdAt: b.createdAt }));
    await this.storageService.saveSetting(SAVED_KEY, list);
  }

  schedule(bot) {
    clearInterval(bot.timer);
    const pollMs = Math.min(INTERVAL_MS[bot.cfg.interval], MAX_POLL_MS);
    bot.timer = setInterval(() => this.tick(bot), pollMs);
    this.tick(bot);
  }

  validate(cfg) {
    if (!cfg || typeof cfg !== 'object') throw new Error('config required');
    if (!SYMBOL_RE.test(String(cfg.symbol || ''))) throw new Error('invalid symbol');
    if (!INTERVAL_MS[cfg.interval]) throw new Error(`interval must be one of ${Object.keys(INTERVAL_MS).join(', ')}`);
    if (!(Number(cfg.sizeQuote) > 0)) throw new Error('size must be greater than 0');
    if (cfg.strategy === 'composed' && !(cfg.composedConfig && Array.isArray(cfg.composedConfig.rules) && cfg.composedConfig.rules.length)) {
      throw new Error('composed strategy needs a Composer config with rules');
    }
    this.getAdapter(cfg.exchange); // throws on an unknown exchange
  }

  strategyLabel(cfg) {
    return cfg.strategy === 'composed' ? `composed:${cfg.composedConfig.name || 'unnamed'}` : cfg.strategy;
  }

  async openSession(bot) {
    const view = await this.engine.call('paper.start', {
      exchange: bot.cfg.exchange,
      symbol: bot.cfg.symbol,
      strategy: this.strategyLabel(bot.cfg),
      sizeQuote: Number(bot.cfg.sizeQuote),
      startBalance: bot.cfg.startBalance ? Number(bot.cfg.startBalance) : undefined,
      feePct: bot.cfg.feePct !== undefined ? Number(bot.cfg.feePct) : undefined,
      slippageBps: bot.cfg.slippageBps !== undefined ? Number(bot.cfg.slippageBps) : undefined,
      variants: bot.cfg.variants && bot.cfg.variants.length ? bot.cfg.variants : undefined,
    });
    bot.sessionId = view.id;
    return view;
  }

  async start(input) {
    const cfg = { ...input, exchange: (input && input.exchange) || 'binance' };
    this.validate(cfg);
    const id = `paper-${Date.now().toString(36)}-${this.seq++}`;
    const bot = { id, cfg, sessionId: null, timer: null, lastError: null, lastTickAt: null, busy: false, resets: 0, createdAt: Date.now() };
    await this.openSession(bot);
    this.bots.set(id, bot);
    await this.save();
    this.schedule(bot);
    return this.summary(bot);
  }

  async tick(bot) {
    if (bot.busy || this.engine.state !== 'up') return;
    bot.busy = true;
    try {
      if (!bot.sessionId) {
        // The engine lost this session (or never had it): open a new one and remember it.
        await this.openSession(bot);
        bot.resets++;
        await this.save();
      }
      const raw = await this.getAdapter(bot.cfg.exchange).getCandlesticks(bot.cfg.symbol, bot.cfg.interval, { limit: CANDLE_LIMIT });
      const candles = Array.isArray(raw) ? raw : [];
      if (candles.length < 3) throw new Error('not enough candles');
      const now = Date.now();
      const last = candles[candles.length - 1];
      // Signals read closed bars only; the price is the live close of the forming bar.
      const closed = Number(last.closeTime) > now ? candles.slice(0, -1) : candles;
      const price = parseFloat(last.close);
      const signal = await this.evaluate(bot.cfg, closed, price);
      const slim = closed.slice(-CANDLE_LIMIT).map((c) => ({ openTime: c.openTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
      await this.engine.call('paper.step', { id: bot.sessionId, price, signal: signal.action, reason: String(signal.reason || '').slice(0, 300), candles: slim });
      bot.lastError = null;
      bot.lastTickAt = now;
    } catch (e) {
      bot.lastError = e.message;
      if (e.code === 'not-found') bot.sessionId = null; // the engine lost the session; reattach opens a new one
    } finally {
      bot.busy = false;
    }
  }

  evaluate(cfg, candles, price) {
    const engineSignal = (rule) =>
      this.engine.call('ta.signal', { rule: rule.strategy, params: rule.params || {}, candles: candles.slice(-CANDLE_LIMIT) });
    if (cfg.strategy === 'composed') return executeComposedStrategyAsync(candles, cfg.composedConfig, price, engineSignal);
    if (ENGINE_RULES.includes(cfg.strategy)) return engineSignal({ strategy: cfg.strategy, params: cfg.strategyParams || {} });
    return Promise.resolve(runStrategy(cfg.strategy, candles, cfg.strategyParams || {}, price));
  }

  // On every engine start: load saved bots once (app start), then match each bot to its stored engine session.
  async reattach() {
    const sessions = await this.engine.call('paper.list', {});
    const live = new Set(sessions.map((x) => x.id));
    if (!this.loaded) {
      this.loaded = true;
      const saved = await this.storageService.getSetting(SAVED_KEY, []);
      for (const entry of Array.isArray(saved) ? saved : []) {
        try {
          this.validate(entry.cfg);
          this.bots.set(entry.id, { id: entry.id, cfg: entry.cfg, sessionId: entry.sessionId, timer: null, lastError: null, lastTickAt: null, busy: false, resets: entry.resets || 0, createdAt: entry.createdAt || Date.now() });
        } catch (e) {
          console.warn(`[paper] saved bot ${entry && entry.id} skipped: ${e.message}`);
        }
      }
    }
    for (const bot of this.bots.values()) {
      if (!bot.sessionId || !live.has(bot.sessionId)) {
        try {
          await this.openSession(bot);
          bot.resets++;
          bot.lastError = 'paper session was missing in the engine; a new one was opened';
        } catch (e) {
          bot.lastError = `reattach failed: ${e.message}`;
        }
      }
      this.schedule(bot);
    }
    // Sessions no bot owns (a bot removed while the engine was down) are closed.
    const owned = new Set([...this.bots.values()].map((b) => b.sessionId));
    for (const id of live) if (!owned.has(id)) await this.engine.call('paper.stop', { id }).catch(() => undefined);
    await this.save();
  }

  async stop(id) {
    const bot = this.bots.get(id);
    if (!bot) return false;
    clearInterval(bot.timer);
    this.bots.delete(id);
    await this.save();
    if (bot.sessionId) await this.engine.call('paper.stop', { id: bot.sessionId }).catch(() => undefined);
    return true;
  }

  stopAll() {
    for (const bot of this.bots.values()) clearInterval(bot.timer);
    this.bots.clear();
  }

  summary(bot) {
    return {
      id: bot.id,
      sessionId: bot.sessionId,
      exchange: bot.cfg.exchange,
      symbol: bot.cfg.symbol,
      interval: bot.cfg.interval,
      strategy: this.strategyLabel(bot.cfg),
      sizeQuote: Number(bot.cfg.sizeQuote),
      variants: bot.cfg.variants || [],
      lastTickAt: bot.lastTickAt,
      lastError: bot.lastError,
      resets: bot.resets,
    };
  }

  list() {
    return [...this.bots.values()].map((b) => this.summary(b));
  }
}

module.exports = { PaperBotHost, INTERVAL_MS };
