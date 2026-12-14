// NeutronTrader - a simple, user-friendly Binance trading bot.
// Copyright (C) 2025  Igor Dunaev (NubleX)

import React, { useState } from 'react';
import Dashboard from './components/Dashboard';
import { usePriceFeed } from './hooks/usePriceFeed';
import TradeSetup from './components/TradeSetup';
import TradingHistory from './components/TradingHistory';
import DiagnosticTest from './components/DiagnosticTest';
import ArbitragePanel from './components/ArbitragePanel';
import SniperPanel from './components/SniperPanel';
import WalletManager from './components/WalletManager';
import ExchangeConfig from './components/ExchangeConfig';
import PortfolioPanel from './components/PortfolioPanel';
import BacktestPanel from './components/BacktestPanel';
import StrategyComposer from './components/StrategyComposer';
import { PaperPanel } from './components/engine/PaperPanel';
import { SolanaPanel } from './components/engine/SolanaPanel';
import { MarketsPanel } from './components/engine/MarketsPanel';
import { EngineStatusBadge } from './components/engine/EngineStatusBadge';
import './styles';
import idMark from './assets/id-mark.svg';

// The main row; the rest sits under "More" so the header fits a laptop screen.
const TABS = [
  { id: 'dashboard',  label: 'Dashboard' },
  { id: 'paper',      label: 'Paper' },
  { id: 'composer',   label: 'Composer' },
  { id: 'backtest',   label: 'Backtest' },
  { id: 'solana',     label: 'Solana' },
  { id: 'markets',    label: 'Markets' },
  { id: 'history',    label: 'History' },
];

const MORE_TABS = [
  { id: 'portfolio',  label: 'Portfolio' },
  { id: 'setup',      label: 'Setup (testnet bot)' },
  { id: 'arbitrage',  label: 'Arbitrage' },
  { id: 'sniper',     label: 'Sniper' },
  { id: 'wallets',    label: 'Wallets' },
  { id: 'exchanges',  label: 'Exchanges' },
  { id: 'diagnostic', label: 'Diagnostic' },
];

function MoreMenu({ activeTab, onSelect }) {
  const [open, setOpen] = useState(false);
  const current = MORE_TABS.find(t => t.id === activeTab);
  return (
    <div className="nav-more" onMouseLeave={() => setOpen(false)}>
      <button className={current ? 'active' : ''} onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open}>
        {current ? current.label : 'More'} ▾
      </button>
      {open && (
        <div className="nav-more-menu" role="menu">
          {MORE_TABS.map(tab => (
            <button
              key={tab.id}
              role="menuitem"
              className={activeTab === tab.id ? 'active' : ''}
              onClick={() => { onSelect(tab.id); setOpen(false); }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const priceFeed = usePriceFeed();

  return (
    <div className="app">
      <header className="app-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <a className="brand" href="https://idarti.com" target="_blank" rel="noreferrer" title="ID ArtCraft">
            <img className="brand-mark" src={idMark} alt="ID ArtCraft" width="30" height="31" />
          </a>
          <h1>NeutronTrader</h1>
          <EngineStatusBadge />
        </div>
        <nav>
          {TABS.map(tab => (
            <button
              key={tab.id}
              className={activeTab === tab.id ? 'active' : ''}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
          <MoreMenu activeTab={activeTab} onSelect={setActiveTab} />
        </nav>
      </header>

      <main>
        {activeTab === 'dashboard'  && (
          <Dashboard
            snapshot={priceFeed.snapshot}
            arbThreshold={priceFeed.arbThreshold}
            onArbThresholdChange={priceFeed.setArbThreshold}
            status={priceFeed.status}
            feedMode={priceFeed.feedMode}
            latencyMs={priceFeed.latencyMs}
            paused={priceFeed.paused}
            stale={priceFeed.stale}
            lastUpdated={priceFeed.lastUpdated}
            onTogglePause={priceFeed.togglePause}
            onToggleFeedMode={priceFeed.toggleFeedMode}
          />
        )}
        {activeTab === 'portfolio'  && <PortfolioPanel />}
        {activeTab === 'setup'      && <TradeSetup apiConfig={{}} />}
        {activeTab === 'composer'   && <StrategyComposer />}
        {activeTab === 'backtest'  && <BacktestPanel />}
        {activeTab === 'history'    && <TradingHistory apiConfig={{}} />}
        {activeTab === 'paper'      && <PaperPanel />}
        {activeTab === 'solana'     && <SolanaPanel />}
        {activeTab === 'markets'    && <MarketsPanel />}
        {activeTab === 'arbitrage'  && <ArbitragePanel />}
        {activeTab === 'sniper'     && <SniperPanel />}
        {activeTab === 'wallets'    && <WalletManager />}
        {activeTab === 'exchanges'  && <ExchangeConfig />}
        {activeTab === 'diagnostic' && <DiagnosticTest apiConfig={{}} />}
      </main>
    </div>
  );
}

export default App;