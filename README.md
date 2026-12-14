<div align="center">
  <img src="assets/neutron_logo.jpg" alt="NeutronTrader Logo" width="600"/>

# NeutronTrader v0.5.0

![License](https://img.shields.io/badge/license-GPL%20v3-blue.svg)
![Version](https://img.shields.io/badge/version-0.5.0-orange.svg)
![Platform](https://img.shields.io/badge/platform-Linux-lightgrey.svg)
![Electron](https://img.shields.io/badge/Electron-45-a8823a.svg)
![Engine](https://img.shields.io/badge/engine-Bun%20%2B%20TypeScript-a8823a.svg)
![Language](https://img.shields.io/badge/language-JavaScript%20%2B%20React-yellow.svg)
![Tests](https://img.shields.io/badge/engine%20tests-bun%20test-6f9a64.svg)
![npm audit](https://img.shields.io/badge/npm%20audit-0%20vulnerabilities-6f9a64.svg)
![Status](https://img.shields.io/badge/status-alpha--development-orange.svg)

</div>

## Alpha version warning

### Version: 0.5.0

**A multi-exchange algorithmic trading desktop platform with live arbitrage detection, listing sniper, strategy backtesting, and DeFi integration - built with Electron and React.**

NeutronTrader is under active development. Features work, but interfaces and APIs will change between releases. Prefer **testnet API keys** until v1.0. Mainnet market data works without keys; trading requires configured credentials.

---

## About

NeutronTrader started as a single-exchange Binance testnet bot and has grown into a cross-exchange trading platform. It connects to **Binance, Coinbase, Kraken, OKX, and Bybit** simultaneously, detects cross-exchange spreads in real time, monitors new token listings, and includes portfolio views plus optional on-chain BSC wallet reads.

Everything runs as a desktop app via Electron - no cloud dependency, no subscription, no custody of your keys.

---

## What's New in v0.5.0

A Bun engine sidecar joins the Electron app. It runs paper trading, extra indicators, cross-chain routes, funding carry, Solana market data, Solana pool reads and DEX gaps. Everything in it is paper or read-only: it holds no signing key and places no order.

- **Paper desk** (Paper tab) - paper bots on public candles from any of the five exchanges. Each signal is booked through several exit policies side by side (signal exits, take-profit plus trail, ATR stop and trail, time stop) by a paper broker with fees, slippage and a risk gate. Bots, open positions and trades survive restarts.
- **Performance report** - per strategy, exit policy, symbol or exchange: win rate, net P&L, average return, per-trade Sharpe and t-stat, max drawdown, profit factor.
- **Engine indicators** - EMA cross, Supertrend, session VWAP reversion and ATR breakout, usable in the Strategy Composer, the bot and the backtest.
- **Backtest exit policies** - replay the same backtest signals through the exit policies and compare them.
- **Markets tab** - risk-scored cross-chain USDC routes (LI.FI, deBridge, Relay, NEAR Intents, Across with a key), each scored on bridge design and incident history; Hyperliquid funding rates with a 30-day carry replay after fees.
- **Solana tab** - trending pools from GeckoTerminal and DexScreener with a momentum score, per-mint lookup across sources, cross-venue spread alerts, and **Pools**: every pool of a token on Raydium (AMM, CPMM, CLMM), Orca Whirlpool, Meteora (DLMM, DAMM v1 and v2) and PumpSwap, read straight from chain with its exact price, fee per leg and the USD a buy needs to move the price 2%.
- **Market-event exits** - paper bots can close at a progress mark (a known end such as a curve's migration or a sale's cap), split the exit there and let the rest ride the trail, and follow a market that moves venue (hold and re-arm the trail on the new venue, or sell there).
- **Sniper depth gate** - the listing sniper reads the order book first and skips a listing its size would move more than the slippage cap, or one without the minimum depth near the best ask.
- **Arbitrage tab: Solana DEX gaps** - the biggest price gaps between venues of the same token, from the ID ArtCraft live ledger ([web3.idarti.com](https://web3.idarti.com)) or built locally from Jupiter and DexScreener when it is unreachable, with depth, volume, quote and venue filters. Cross-chain USDC route quotes sit next to it, with a link to [RoT BoT](https://t.me/RotAURABot) on Telegram for the same quotes on the go.
- **Engine tests** - `npm run engine:test` (bun test).
- **New look** - a dark interface in the ID ArtCraft / Kyber Kraaft style: void black, burnished gold, red kept for danger and losses. EB Garamond and Share Tech Mono are bundled with the app (SIL OFL), no web fonts at runtime.
- **Security** - every open Dependabot alert fixed (`npm audit`: 0 vulnerabilities). Electron 45.6, ws 8.23, cross-spawn 7.1.2, and npm overrides for tar 8, minimatch 11, glob 14 and @electron/asar 4 where electron-builder still pins vulnerable versions. Building now needs Node 22.12 or newer.
- **Fix** - the Binance Spot Testnet ticker stream uses `stream.testnet.binance.vision` (the old host answers 404) and connection failures are logged instead of ignored (#106).

## What's New in v0.4.2

Security maintenance release, no feature changes:

- **Dependency security fixes** - lockfile refreshed via `npm audit fix`; vulnerabilities down from 23 (2 critical, 13 high) to 7 moderate
- Patched: shell-quote (critical), axios, undici, tar, joi, brace-expansion, and others; Electron now resolves to 42.11.15
- Remaining 7 moderate findings are the build-time-only `sprintf-js` chain under electron-builder; the only npm fix is a breaking downgrade, so it is deferred

## What's New in v0.4.1

- **Neutron Terminal** - live price grid, gross/net spread cards, configurable MIN NET% threshold
- **Strategy Composer** - combine RSI, SMA, Bollinger Bands, MACD with AND/OR/MAJORITY logic and validation guardrails
- **Backtesting engine** - equity curve, trade log, Sharpe, drawdown, win rate
- **Portfolio view** - aggregate CEX balances + BSC wallet (paste `0x` address)
- **WebSocket price feed** - REST/WS toggle on Dashboard (Binance/Bybit streams)
- **Persistent arbitrage history** - filter opportunities and executions with P&L attribution
- **Desktop notifications** - arb, listings, bot signals (respects Dashboard PAUSE)
- **Mainnet/Testnet toggle** - Binance mode switch on Exchanges tab
- **Sniper improvements** - multi-exchange filter, dry-run, per-listing limits

---

## Screenshots

<div align="center">

**Neutron Terminal - live cross-exchange prices and arbitrage detection**

<img src="assets/0.5.0-dashboard.png" alt="Neutron Terminal with live prices across five exchanges, spread cards and net arbitrage" width="800"/>

*Live prices across five exchanges, gross and net spread per pair after taker fees, and the best current spread.*

---

**Arbitrage - Solana DEX gaps**

<img src="assets/0.5.0-arbitrage.png" alt="Arbitrage tab with Solana DEX gaps: buy and sell venue, gap, pools, liquidity and volume" width="800"/>

*Cross-venue gaps on Solana from the web3.idarti.com ledger (or built locally), filtered by depth, volume, quote and venue.*

---

**Markets - cross-chain USDC routes**

<img src="assets/0.5.0-crosschain.png" alt="Cross-chain USDC route quotes from Relay, NEAR Intents, deBridge and LI.FI with cost, ETA and risk" width="800"/>

*Route quotes from several bridges side by side, scored on bridge design and incident history; read-only.*

---

**Strategy Composer - multi-indicator rules with guardrails**

<img src="assets/0.5.0-strategy.png" alt="Strategy Composer with combine mode, MACD settings and notification preferences" width="800"/>

*Combine indicators with AND, OR or a weighted majority, and set notification thresholds.*

---

**Listing Sniper - new listing detection**

<img src="assets/0.5.0-listing-sniper.png" alt="Listing Sniper with the detector on and two Binance listing announcements" width="800"/>

*Exchange symbol lists and announcement feeds watched for new listings; snipes pass an order book depth gate first.*

</div>

---

## Features

**Multi-Exchange Market Data**

- Aggregates live prices from five major CEXes - public endpoints, no API keys required
- Staggered REST polling (default) or WebSocket mode for lower latency
- Cross-exchange spread cards show gross, fees, and net after taker rates

**Cross-Exchange Arbitrage**

- Detects net-profitable spreads after fees on both legs
- Configurable MIN NET% threshold on Dashboard
- Arbitrage Engine tab for auto-execution when exchange keys are configured
- Persistent history with filters (symbol, type, min profit %)

**Listing Sniper**

- Polls exchange symbol lists every 30s and Binance announcements every 60s
- Alerts fire on new listings; optional auto-snipe with dry-run mode

**Trading Strategies (Scheduled Bot)**

- SMA, RSI, Bollinger Bands, MACD - cron-scheduled in the Electron main process
- Strategy Composer for composed multi-indicator configs
- Backtest tab replays historical candles against saved configs

**Portfolio & DeFi**

- CEX balance aggregation (requires API keys)
- BSC wallet balance read via pasted EVM address
- DeFi wallet manager for Ethereum, Arbitrum, Polygon, BSC (lazy-loaded ethers.js)

**Security & Risk**

- AES-256-GCM encrypted key vault - keys never leave the main process
- Per-trade position sizing and daily loss circuit breaker
- Manual circuit breaker reset from the UI

---

## Installation

### Prerequisites

- Node.js 22.12 or newer
- npm
- [Bun](https://bun.sh) 1.3+ (runs and builds the engine sidecar; the packaged app ships a compiled engine)

### Build from source

```bash
git clone https://github.com/NubleX/NeutronTrader.git
cd NeutronTrader
npm install
npm run engine:install
```

### Running

```bash
# Development (Vite dev server + Electron, hot-reload)
npm run dev

# Production build (React → dist/, compiled engine → build/engine/, then package)
npm run dist

# Engine tests and the scrub check run before committing engine/
npm run engine:test
npm run engine:scrub
```

The dev server runs on port **5173**. On Linux, Electron may need `--no-sandbox` if running as root (Kali):

```bash
electron --no-sandbox .
```

Built packages land in `release/`:

- `NeutronTrader-x.x.x.AppImage` - portable
- `neutron-trader_x.x.x_amd64.deb` - install via `dpkg -i`

---

## Usage

### No API keys needed to start

Price feed, spread detection, and listing alerts use public exchange endpoints. Launch the app and the Neutron Terminal is already running.

### Dashboard

- Live price grid across 5 exchanges
- Spread cards: gross / fees / **net** - green border when net clears MIN NET%
- **PAUSE** freezes updates and suppresses desktop notifications
- **REST / WS** toggles polling vs WebSocket streams

### Exchanges (for trading)

1. Open the **Exchanges** tab
2. Enter API key and secret per exchange
3. Use **MAINNET / TESTNET** toggle for Binance
4. Credentials are encrypted locally - never transmitted

For safe testing: [Binance Testnet](https://testnet.binance.vision/)

### Arbitrage

1. Open the **Arbitrage** tab → **Start** to enable the execution engine
2. Set min profit % and symbols in **Config** (saved across tab switches)
3. Dashboard MIN NET% controls which opportunities appear in the terminal table
4. **Solana DEX gaps** lists live cross-venue gaps on Solana (read-only); **Move USDC between chains** quotes risk-scored bridge routes

> **Note:** Real CEX arb on liquid pairs is typically **negative net** after taker fees (~0.2% round-trip on Binance/OKX/Bybit). The spread cards show net explicitly so threshold settings match what you see.

### Strategy Composer & Backtest

1. **Composer** - add 2+ strategies, pick combine mode, save config
2. **Backtest** - load a saved config, pick exchange/symbol/interval, run

### Portfolio

1. **Portfolio** tab → **Connect Wallet** → paste BSC/EVM address (`0x...`)
2. View CEX balances (with keys) + on-chain BNB/BEP-20 tokens

### Listing Sniper

1. **Sniper** tab → start listing detector
2. Configure entry size, max entry slippage, minimum book depth, exchange filter, dry-run
3. Skipped listings show the reason (book too thin, slippage over the cap, no asks yet)

---

## Architecture

NeutronTrader uses Electron process isolation - API keys and trading logic live in the main process; the React renderer communicates via IPC only.

```
main.js                  ← Electron entry, IPC handlers, cron scheduler
electron/
  priceFeedAggregator.js ← Staggered cross-exchange price polling + WS mode
  riskManager.js         ← Circuit breaker, position sizing
  orderManager.js        ← Multi-exchange order routing
  exchanges/             ← Binance, Coinbase, Kraken, OKX, Bybit adapters
  strategies/            ← ArbitrageEngine, SniperEngine, backtestEngine
  listingDetector/       ← Symbol poller, announcement scraper, webhook
  defi/                  ← chainManager, walletManager (lazy-loaded)
  security/              ← keyVault (AES-256-GCM)
  storageService.js      ← Trade history and settings (JSON file DB)
  engineHost.js          ← Spawns and supervises the Bun engine; stdio JSON RPC; restarts it on a crash
  paperBotHost.js        ← Paper bots: public candles → strategy → engine paper desk
  preload.js             ← contextBridge → window.electronAPI

engine/                  ← Bun + strict TypeScript sidecar (paper and read-only)
  server.ts              ← Newline-delimited JSON RPC on stdin/stdout, no network port
  src/neutron/           ← RPC methods, paper desk, exit variants, TA rules, performance, routes, carry
  src/paper/ exec/ risk/ ← Paper ledger and broker, executor seam, risk manager
  src/signals/           ← Indicators (EMA, ATR, Supertrend, VWAP) and the momentum display score
  src/data/              ← Rate governor, Solana market-data peers (GeckoTerminal, DexScreener, Birdeye)
  src/routes/ carry/     ← Cross-chain route quotes and risk; Hyperliquid funding
  src/pools/             ← Solana pool decoders and reader (Raydium, Orca, Meteora, PumpSwap), batched RPC reads
  src/arb/               ← Solana DEX gap ledger (shared feed or local build)
  scripts/scrubCheck.ts  ← Fails on unreviewed addresses, secrets, home paths and research figures in engine/

src/
  App.jsx                ← Tab navigation
  components/            ← Dashboard, ArbitragePanel, StrategyComposer, ...
  hooks/                 ← usePriceFeed, useWallet
  services/              ← IPC wrappers
```

---

## Security Notice

**This is alpha software.** Until v1.0:

- Prefer testnet keys over live exchange credentials
- DeFi wallet features are experimental - do not import wallets holding significant funds
- No third-party audit has been performed on the key vault implementation

Use only on systems and exchanges you are authorized to access.

---

## Contributing

Contributions welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and [ROADMAP.md](ROADMAP.md) for planned work.

---

## License

NeutronTrader is licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE).

---

## Acknowledgements

**NeutronTrader Development Team (2025–..):**

- **Igor Dunaev / NubleX** - Lead Developer, Architecture, Project Maintainer

**Technology Stack:**

- [Electron](https://www.electronjs.org/) - Desktop framework
- [React](https://react.dev/) - UI
- [ethers.js](https://ethers.org/) - EVM chain interaction
- [Recharts](https://recharts.org/) - Charts
- Exchange public APIs - Binance, Coinbase, Kraken, OKX, Bybit

Visit [idarti.com](https://www.idarti.com)

---

*NeutronTrader - Multi-exchange algorithmic trading for the desktop.*
