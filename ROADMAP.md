# NeutronTrader Roadmap

## v0.5.0 <- current

- [x] **Dark UI** - ID ArtCraft / Kyber Kraaft somber theme, self-hosted fonts
- [x] **Dependency security** - all Dependabot alerts closed, `npm audit` clean
- [x] **Testnet ticker fix** - Binance Spot Testnet stream host (#106)
- [x] **Engine sidecar** - Bun + strict TypeScript, stdio RPC, supervised and restarted by Electron main
- [x] **Paper desk** - paper bots with fees, slippage, risk gate and several exit policies booked side by side
- [x] **Performance reporting** - per strategy / exit / symbol / exchange: win rate, Sharpe per trade, t-stat, max drawdown, profit factor
- [x] **More indicators** - EMA cross, Supertrend, session VWAP, ATR breakout in Composer, bot and backtest
- [x] **Backtest exit policies** - the same signals replayed through each exit policy
- [x] **Cross-chain routes** - risk-scored USDC route quotes (read-only)
- [x] **Funding carry** - Hyperliquid funding scan and carry replay (read-only)
- [x] **Solana market data** - trending pools, per-mint view, cross-venue spread alerts
- [x] **Solana pools** - every pool of a token on Raydium, Orca, Meteora and PumpSwap read from chain: price, fee, depth
- [x] **Market-event exits** - progress-mark exit (whole or split) and follow-the-venue (hold or sell when a market migrates or lists elsewhere)
- [x] **Sniper depth gate** - a snipe must fill within a slippage cap against a minimum order book depth
- [x] **Solana DEX gaps** - live cross-venue gaps from web3.idarti.com, with a local fallback
- [x] **Automated test suite (engine)** - bun test over the engine modules
- [x] **Durable paper sessions** - bots, open positions, cash and risk state survive engine and app restarts
- [ ] DeFi arbitrage: CEX spot vs DEX pool deltas through the engine's market-data peers

---

## v0.4.2

- [x] **Dependency security sweep** - `npm audit fix` across the lockfile (shell-quote, axios, undici, tar, joi, brace-expansion, electron)
- [ ] Remaining: 7 moderate `sprintf-js` findings via electron-builder (build-time only; awaiting upstream fix)

---

## v0.4.1

What shipped in this release:

- [x] **MACD strategy** - signal/histogram crossover with configurable fast/slow/signal periods
- [x] **Strategy Composer UI** - combine RSI, SMA, Bollinger Bands, MACD with AND/OR/MAJORITY logic
- [x] **Backtesting engine** - replay historical candles with equity curve and metrics
- [x] **Portfolio view** - aggregate CEX balances + BSC wallet via pasted EVM address
- [x] **Persistent arbitrage history** - filter and replay opportunities with P&L attribution
- [x] **WebSocket price feed** - REST/WS toggle on Dashboard (Binance, Bybit streams)
- [x] **Notification system** - desktop alerts for arb, listings, bot signals (respects PAUSE)
- [x] **Sniper improvements** - multi-exchange filter, dry-run mode, per-listing limits
- [x] **Mainnet/Testnet toggle** - Binance mode switch on Exchanges tab
- [x] **Neutron Terminal UX** - live push updates, gross/net spread cards, MIN NET% threshold
- [x] **Composer guardrails** - validation limits and educational tooltips
- [x] **Bybit mainnet fix** - price feed uses live API by default (was testnet)
- [x] **Production build pipeline** - AppImage + .deb via electron-builder

---

## v0.3.1

- [x] Multi-exchange support (Binance, Coinbase, Kraken, OKX, Bybit)
- [x] Cross-exchange arbitrage engine
- [x] Listing sniper
- [x] DeFi wallet manager (Ethereum, Arbitrum, Polygon, BSC)
- [x] Encrypted key vault, risk manager, RSI/Bollinger strategies
- [x] Staggered price feed aggregator

---

## v0.5.0

- [ ] **TradingView chart integration** - full TradingView widget on Dashboard
- [ ] **Multi-pair bot** - run scheduled bot on multiple pairs with shared risk budget
- [ ] **DeFi arbitrage** - CEX spot vs DEX pool price deltas
- [ ] **Custom strategy JSON** - define strategy logic as JSON rules, no code changes
- [x] **Performance reporting** - per-strategy win rate, Sharpe, max drawdown (table; charts still open)

---

## v1.0.0

- [ ] **Mainnet trading with safety rails** - graduated unlock requiring testnet history
- [ ] **Full audit of key vault and encryption layer**
- [ ] **Strategy marketplace / import**
- [ ] **Complete documentation and user guide**
- [ ] **Automated test suite** (engine done in v0.5.0; Electron main and renderer still open)

---

## Beyond v1.0

- [ ] Additional exchange adapters (Bitfinex, HTX, Gate.io, dYdX)
- [ ] On-chain analytics dashboard
- [ ] Machine learning signal layer
- [ ] Mobile companion app for monitoring and alerts

---

## Contributing

Check [open issues](https://github.com/NubleX/NeutronTrader/issues) or pick anything from the roadmap above. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to get started.
