// NeutronTrader - New listing sniper engine

const { BaseStrategy } = require('./baseStrategy');
const { storageService } = require('../storageService');
const { depthGate } = require('./bookDepth');

function normalizeExchanges(exchange) {
  if (Array.isArray(exchange)) return exchange.map(e => e.toLowerCase());
  if (typeof exchange === 'string') return [exchange.toLowerCase()];
  return ['binance'];
}

class SniperEngine extends BaseStrategy {
  constructor(listingDetector, riskManager, orderManager, config = {}) {
    super('sniper', riskManager, orderManager);
    this.listingDetector = listingDetector;
    this._openSnipes = new Set();
    this.config = {
      exchange:        config.exchange       || ['binance'],
      allocationUSDT:  config.allocationUSDT || 100,
      maxAllocPerListing: config.maxAllocPerListing || config.allocationUSDT || 100,
      maxConcurrentSnipes: config.maxConcurrentSnipes || 3,
      stopLossPct:     config.stopLossPct    || 0.10,
      sellAfterMs:     config.sellAfterMs    || 900000,
      dryRun:          config.dryRun         || false,
      // Depth gate: the allocation must fill at no more than maxSlippagePct average slippage, against at least
      // minDepthUSDT resting within depthPct of the best ask. The book is retried while a fresh listing fills it.
      maxSlippagePct:  config.maxSlippagePct ?? 2,
      depthPct:        config.depthPct       ?? 2,
      minDepthUSDT:    config.minDepthUSDT   ?? 0,
      depthChecks:     config.depthChecks    ?? 3,
      ...config,
    };
    this.config.exchange = normalizeExchanges(this.config.exchange);
    this._history = [];
  }

  start() {
    super.start();
    if (this.listingDetector) {
      this.listingDetector.on('new-listing', listing => this._onNewListing(listing));
    }
    console.log('[SniperEngine] Started', this.config.dryRun ? '(DRY RUN)' : '');
  }

  stop() {
    super.stop();
    if (this.listingDetector) {
      this.listingDetector.removeAllListeners('new-listing');
    }
    this._openSnipes.clear();
    console.log('[SniperEngine] Stopped');
  }

  setListingDetector(detector) {
    if (this.listingDetector) {
      this.listingDetector.removeAllListeners('new-listing');
    }
    this.listingDetector = detector;
    if (this.isRunning() && detector) {
      detector.on('new-listing', listing => this._onNewListing(listing));
    }
  }

  _isExchangeAllowed(exchange) {
    const allowed = normalizeExchanges(this.config.exchange);
    return allowed.includes((exchange || '').toLowerCase());
  }

  async _onNewListing(listing) {
    if (!this.isRunning()) return;

    const { symbol, exchange } = listing;

    if (!this._isExchangeAllowed(exchange)) return;

    if (this._openSnipes.size >= this.config.maxConcurrentSnipes) {
      console.log(`[SniperEngine] Max concurrent snipes (${this.config.maxConcurrentSnipes}) reached`);
      return;
    }

    const alloc = Math.min(this.config.allocationUSDT, this.config.maxAllocPerListing);

    console.log(`[SniperEngine] New listing detected: ${symbol} on ${exchange}`);

    const riskResult = this.riskManager.validate({
      positionSizeUSDT: alloc,
      symbol,
      exchange,
    });

    if (!riskResult.approved) {
      console.log(`[SniperEngine] Risk rejected for ${symbol}: ${riskResult.reason}`);
      return;
    }

    const gate = await this._checkDepth(exchange, symbol, alloc);
    if (!gate.ok) {
      console.log(`[SniperEngine] Skipped ${symbol} on ${exchange}: ${gate.reason}`);
      const skipped = { symbol, exchange, listing, skipped: true, reason: gate.reason, depth: gate, allocationUSDT: alloc, executedAt: Date.now() };
      this._history.push(skipped);
      if (this._history.length > 200) this._history.shift();
      this.emit('skipped', skipped);
      return;
    }

    const positionId = `sniper_${symbol}_${Date.now()}`;
    this.riskManager.recordOpen(positionId);
    this._openSnipes.add(positionId);

    try {
      let result;
      if (this.config.dryRun) {
        result = {
          dryRun: true,
          orderId: positionId,
          symbol,
          exchange,
          allocationUSDT: alloc,
          message: 'Dry run — no order placed',
        };
        console.log(`[SniperEngine] DRY RUN snipe: ${symbol} on ${exchange} (${alloc} USDT)`);
      } else {
        result = await this.orderManager.executeSniper({
          exchange,
          symbol,
          quantity: alloc,
          stopLossPct: this.config.stopLossPct,
          sellAfterMs: this.config.sellAfterMs,
        });
      }

      const record = {
        symbol,
        exchange,
        listing,
        result,
        dryRun: this.config.dryRun,
        allocationUSDT: alloc,
        depth: gate,
        executedAt: Date.now(),
      };

      this._history.push(record);
      if (this._history.length > 200) this._history.shift();

      await storageService.saveSetting(`listing_snipe_${positionId}`, record);

      this.emit('sniped', record);
      if (!this.config.dryRun && result?.orderId) {
        this.riskManager.recordOpen(result.orderId);
      }
    } catch (err) {
      console.error(`[SniperEngine] Failed to snipe ${symbol}:`, err.message);
      this.riskManager.recordClose(positionId, 0);
    } finally {
      this._openSnipes.delete(positionId);
    }
  }

  // Reads the book until it passes the depth gate or the checks run out (a fresh listing's book fills in seconds).
  async _checkDepth(exchange, symbol, alloc) {
    const adapter = this.orderManager && this.orderManager.adapters && this.orderManager.adapters.get(exchange);
    if (!adapter || typeof adapter.getOrderBook !== 'function') return { ok: false, reason: `no order book for ${exchange}` };
    let last = { ok: false, reason: 'order book not read' };
    for (let i = 0; i < Math.max(1, this.config.depthChecks); i++) {
      await new Promise(r => setTimeout(r, 2000));
      if (!this.isRunning()) return { ok: false, reason: 'sniper stopped' };
      try {
        last = depthGate(await adapter.getOrderBook(symbol, 100), {
          sizeQuote: alloc,
          maxSlippagePct: this.config.maxSlippagePct,
          depthPct: this.config.depthPct,
          minDepthQuote: this.config.minDepthUSDT,
        });
      } catch (err) {
        last = { ok: false, reason: `order book read failed: ${err.message}` };
      }
      if (last.ok) return last;
    }
    return last;
  }

  updateConfig(newConfig) {
    if (newConfig.exchange !== undefined) {
      newConfig.exchange = normalizeExchanges(newConfig.exchange);
    }
    this.config = { ...this.config, ...newConfig };
  }

  getHistory() { return [...this._history]; }

  getOptimalSellWindowMs() {
    if (this._history.length === 0) return this.config.sellAfterMs;
    const windows = this._history
      .filter(h => h.result?.sellAfterMs)
      .map(h => h.result.sellAfterMs);
    if (windows.length === 0) return this.config.sellAfterMs;
    const sorted = [...windows].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }
}

module.exports = { SniperEngine };
