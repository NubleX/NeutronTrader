// NeutronTrader - Arbitrage monitoring and control panel
// src/components/ArbitragePanel.jsx

import { useState, useEffect, useRef } from 'react';
import {
  startArbitrage, stopArbitrage, getArbitrageHistory, getArbitrageStatus,
  getPriceFeedSnapshot,
  onArbitrageExecuted, getRiskStatus, resetCircuitBreaker, updateRiskConfig
} from '../services/arbitrageService';
import { onArbitrageOpportunity } from '../services/multiExchangeService';
import { DexGapsView } from './engine/DexGapsView';

const DEFAULT_CONFIG = {
  minProfitPct: 0.3,
  maxPositionUSDT: 100,
  symbols: ['BTC/USDT', 'ETH/USDT', 'BNB/USDT', 'SOL/USDT', 'XRP/USDT'],
  exchanges: ['binance', 'coinbase', 'kraken', 'okx', 'bybit'],
};

const DEFAULT_RISK = {
  minProfitPct: 0.3,
  maxPositionUSDT: 100,
  dailyLossLimitUSDT: 50,
  maxOpenPositions: 3,
};

const CONFIG_STORAGE_KEY = 'neutron_arb_config';

function loadConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
  } catch { return { ...DEFAULT_CONFIG }; }
}

function persistConfig(cfg) {
  try { localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg)); } catch {}
}

function fmt(n, decimals = 4) {
  return Number(n).toFixed(decimals);
}

function OpportunityRow({ opp }) {
  const profit = ((opp.netProfit || 0) * 100).toFixed(3);
  return (
    <div style={{
      display: 'grid', gridTemplateColumns: '140px 90px 90px 90px 90px 1fr',
      gap: '8px', fontSize: '15px', padding: '6px 0',
      borderBottom: '1px solid var(--border-md)', alignItems: 'center'
    }}>
      <span style={{ fontWeight: 'bold' }}>{opp.symbol}</span>
      <span style={{ color: 'var(--gold)' }}>{opp.buyExchange}</span>
      <span style={{ color: 'var(--gold-lit)' }}>{opp.sellExchange}</span>
      <span>${fmt(opp.buyPrice, 2)}</span>
      <span>${fmt(opp.sellPrice, 2)}</span>
      <span style={{ color: opp.netProfit > 0 ? '#6f9a64' : 'var(--red-lit)', fontWeight: 'bold' }}>
        {profit}%
      </span>
    </div>
  );
}

function HistoryRow({ entry }) {
  const pnl = entry.pnl || 0;
  const isOpp = entry.arbType === 'opportunity' || entry.type === 'opportunity';
  return (
    <div style={{
      display: 'grid', gridTemplateColumns: '100px 140px 120px 90px 90px 1fr',
      gap: '8px', fontSize: '15px', padding: '6px 0',
      borderBottom: '1px solid var(--border-md)', alignItems: 'center'
    }}>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }}>{isOpp ? 'OPP' : 'EXEC'}</span>
      <span style={{ fontWeight: 'bold' }}>{entry.symbol}</span>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }}>
        {entry.buyExchange} → {entry.sellExchange}
      </span>
      <span style={{ color: isOpp ? 'var(--gold-lit)' : (pnl >= 0 ? '#6f9a64' : 'var(--red-lit)') }}>
        {isOpp ? `${entry.netProfitPct || entry.netProfit || 0}%` : `${pnl >= 0 ? '+' : ''}${fmt(pnl, 2)} USDT`}
      </span>
      <span style={{ color: entry.success !== false ? '#6f9a64' : 'var(--red-lit)' }}>
        {isOpp ? '—' : (entry.success ? 'OK' : 'FAILED')}
      </span>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }}>
        {entry.executedAt || entry.timestamp
          ? new Date(entry.executedAt || entry.timestamp).toLocaleString()
          : '—'}
      </span>
    </div>
  );
}

export default function ArbitragePanel() {
  const [running, setRunning] = useState(false);
  const [opportunities, setOpportunities] = useState([]);
  const [history, setHistory] = useState([]);
  const [snapshot, setSnapshot] = useState({});
  const [riskStatus, setRiskStatus] = useState(null);
  const [config, setConfig] = useState(loadConfig);
  const [riskConfig, setRiskConfig] = useState(DEFAULT_RISK);
  const [pnlTotal, setPnlTotal] = useState(0);
  const [tab, setTab] = useState('live');
  const [historyFilters, setHistoryFilters] = useState({
    arbType: '',
    symbol: '',
    minProfitPct: '',
    startTime: '',
    endTime: '',
  });
  const cleanupRef = useRef([]);
  const snapshotTimer = useRef(null);

  useEffect(() => {
    loadHistory();
    loadRiskStatus();

    const cleanupOpp = onArbitrageOpportunity(opp => {
      setOpportunities(prev => [opp, ...prev].slice(0, 50));
    });

    const cleanupExec = onArbitrageExecuted(entry => {
      setHistory(prev => [entry, ...prev].slice(0, 100));
      setPnlTotal(prev => prev + (entry.pnl || 0));
      loadRiskStatus();
    });

    cleanupRef.current = [cleanupOpp, cleanupExec];

    getArbitrageStatus().then(status => {
      if (status?.running) {
        setRunning(true);
        startSnapshotPolling();
      }
    });

    return () => {
      cleanupRef.current.forEach(fn => typeof fn === 'function' && fn());
      if (snapshotTimer.current) clearInterval(snapshotTimer.current);
    };
  }, []);

  const loadHistory = async (filters = historyFilters) => {
    const payload = {};
    if (filters.arbType) payload.arbType = filters.arbType;
    if (filters.symbol) payload.symbol = filters.symbol;
    if (filters.minProfitPct) payload.minProfitPct = parseFloat(filters.minProfitPct);
    if (filters.startTime) payload.startTime = new Date(filters.startTime).getTime();
    if (filters.endTime) payload.endTime = new Date(filters.endTime).getTime();
    const h = await getArbitrageHistory(payload);
    if (Array.isArray(h)) {
      setHistory(h.slice(0, 200));
      const executed = h.filter(e => e.arbType === 'executed' || e.type === 'executed');
      const total = executed.reduce((s, e) => s + (e.pnl || 0), 0);
      setPnlTotal(total);
    }
  };

  const loadRiskStatus = async () => {
    const rs = await getRiskStatus();
    setRiskStatus(rs);
  };

  const startSnapshotPolling = () => {
    snapshotTimer.current = setInterval(async () => {
      const s = await getPriceFeedSnapshot();
      if (s) setSnapshot(s);
    }, 5000);
  };

  const handleStart = async () => {
    const result = await startArbitrage({
      minProfitPct: config.minProfitPct,
      maxPositionUSDT: config.maxPositionUSDT,
      symbols: config.symbols,
    });
    if (result?.success !== false) {
      setRunning(true);
      startSnapshotPolling();
    }
  };

  const handleStop = async () => {
    await stopArbitrage();
    setRunning(false);
    if (snapshotTimer.current) clearInterval(snapshotTimer.current);
  };

  const handleResetCircuitBreaker = async () => {
    await resetCircuitBreaker();
    await loadRiskStatus();
  };

  const handleRiskSave = async () => {
    await updateRiskConfig(riskConfig);
    await loadRiskStatus();
  };

  const circuitOpen = riskStatus?.circuitBreakerTripped;

  return (
    <div style={{ maxWidth: '900px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h2 style={{ margin: 0 }}>Arbitrage Engine</h2>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          {circuitOpen && (
            <span style={{ color: 'var(--red-lit)', fontSize: '15px', fontWeight: 'bold' }}>
              CIRCUIT BREAKER OPEN
            </span>
          )}
          <span style={{
            padding: '4px 12px', borderRadius: '2px', fontSize: '15px',
            background: running ? 'rgba(111, 154, 100, 0.14)' : 'var(--walnut)',
            color: running ? '#6f9a64' : 'var(--fg-2)'
          }}>
            {running ? 'RUNNING' : 'STOPPED'}
          </span>
          {circuitOpen ? (
            <button onClick={handleResetCircuitBreaker} style={{ background: 'var(--red)', color: 'var(--cream)', border: 'none', padding: '8px 16px', borderRadius: '2px', cursor: 'pointer' }}>
              Reset Circuit Breaker
            </button>
          ) : running ? (
            <button onClick={handleStop} className="btn-stop">
              Stop
            </button>
          ) : (
            <button onClick={handleStart} className="btn-go">
              Start
            </button>
          )}
        </div>
      </div>

      {/* P&L summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px', marginBottom: '20px' }}>
        {[
          { label: 'Total P&L', value: `${pnlTotal >= 0 ? '+' : ''}${fmt(pnlTotal, 2)} USDT`, color: pnlTotal >= 0 ? '#6f9a64' : 'var(--red-lit)' },
          { label: 'Trades', value: history.length },
          { label: 'Open Positions', value: riskStatus?.openPositions || 0 },
          { label: 'Daily Loss', value: `${fmt(riskStatus?.dailyLoss || 0, 2)} USDT`, color: 'var(--gold-lit)' },
        ].map(({ label, value, color }) => (
          <div key={label} className="card" style={{ padding: '12px' }}>
            <div style={{ fontSize: '12px', color: 'var(--fg-2)', marginBottom: '4px' }}>{label}</div>
            <div style={{ fontSize: '20px', fontWeight: 'bold', color: color || 'var(--cream)' }}>{value}</div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '2px', marginBottom: '16px' }}>
        {['live', 'dex', 'history', 'config'].map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '8px 16px', border: 'none', cursor: 'pointer',
            background: tab === t ? 'var(--walnut)' : 'var(--obsidian)',
            color: tab === t ? 'var(--gold)' : 'var(--fg-2)',
            borderBottom: tab === t ? '2px solid var(--gold)' : '2px solid transparent'
          }}>
            {t === 'live' ? 'CEX live' : t === 'dex' ? 'Solana DEX gaps' : t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'live' && (
        <div className="card">
          <div style={{
            display: 'grid', gridTemplateColumns: '140px 90px 90px 90px 90px 1fr',
            gap: '8px', fontSize: '12px', color: 'var(--fg-2)', padding: '4px 0',
            borderBottom: '1px solid var(--border-md)', marginBottom: '4px'
          }}>
            <span>SYMBOL</span><span>BUY ON</span><span>SELL ON</span><span>BUY PRICE</span><span>SELL PRICE</span><span>NET PROFIT</span>
          </div>
          {opportunities.length === 0 ? (
            <div style={{ color: 'var(--fg-2)', padding: '20px 0', textAlign: 'center' }}>
              {running ? 'Waiting for arbitrage opportunities...' : 'Start the engine to detect opportunities'}
            </div>
          ) : (
            opportunities.map((opp, i) => <OpportunityRow key={i} opp={opp} />)
          )}
        </div>
      )}

      {tab === 'dex' && <DexGapsView />}

      {tab === 'history' && (
        <div className="card">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', marginBottom: '16px' }}>
            <div className="form-group">
              <label>Type</label>
              <select value={historyFilters.arbType}
                onChange={e => setHistoryFilters(p => ({ ...p, arbType: e.target.value }))}
                style={{ width: '100%', padding: '8px', background: 'var(--obsidian)', color: 'var(--cream)', border: '1px solid var(--border-md)', borderRadius: '2px' }}>
                <option value="">All</option>
                <option value="opportunity">Opportunities</option>
                <option value="executed">Executions</option>
              </select>
            </div>
            <div className="form-group">
              <label>Symbol</label>
              <input value={historyFilters.symbol}
                onChange={e => setHistoryFilters(p => ({ ...p, symbol: e.target.value }))}
                placeholder="BTC/USDT" />
            </div>
            <div className="form-group">
              <label>Min Profit %</label>
              <input type="number" step="0.1" value={historyFilters.minProfitPct}
                onChange={e => setHistoryFilters(p => ({ ...p, minProfitPct: e.target.value }))} />
            </div>
          </div>
          <button className="primary-btn" onClick={() => loadHistory(historyFilters)} style={{ marginBottom: '12px' }}>
            Apply Filters
          </button>
          <div style={{
            display: 'grid', gridTemplateColumns: '100px 140px 120px 90px 90px 1fr',
            gap: '8px', fontSize: '12px', color: 'var(--fg-2)', padding: '4px 0',
            borderBottom: '1px solid var(--border-md)', marginBottom: '4px'
          }}>
            <span>TYPE</span><span>SYMBOL</span><span>ROUTE</span><span>P&L / %</span><span>STATUS</span><span>TIME</span>
          </div>
          {history.length === 0 ? (
            <div style={{ color: 'var(--fg-2)', padding: '20px 0', textAlign: 'center' }}>No executed trades yet</div>
          ) : (
            history.map((entry, i) => <HistoryRow key={i} entry={entry} />)
          )}
        </div>
      )}

      {tab === 'config' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          <div className="card">
            <h3 style={{ fontSize: '16px', marginBottom: '16px' }}>Engine Config</h3>
            <div className="form-group">
              <label>Min Profit % (after fees)</label>
              <input type="number" step="0.05" value={config.minProfitPct}
                onChange={e => {
                  const next = { ...config, minProfitPct: parseFloat(e.target.value) };
                  setConfig(next); persistConfig(next);
                }} />
            </div>
            <div className="form-group">
              <label>Max Position Size (USDT)</label>
              <input type="number" value={config.maxPositionUSDT}
                onChange={e => {
                  const next = { ...config, maxPositionUSDT: parseFloat(e.target.value) };
                  setConfig(next); persistConfig(next);
                }} />
            </div>
            <div className="form-group">
              <label>Symbols (comma-separated)</label>
              <input type="text" value={config.symbols.join(', ')}
                onChange={e => {
                  const next = { ...config, symbols: e.target.value.split(',').map(s => s.trim()) };
                  setConfig(next); persistConfig(next);
                }} />
            </div>
          </div>

          <div className="card">
            <h3 style={{ fontSize: '16px', marginBottom: '16px' }}>Risk Limits</h3>
            <div className="form-group">
              <label>Daily Loss Limit (USDT)</label>
              <input type="number" value={riskConfig.dailyLossLimitUSDT}
                onChange={e => setRiskConfig(p => ({ ...p, dailyLossLimitUSDT: parseFloat(e.target.value) }))} />
            </div>
            <div className="form-group">
              <label>Max Open Positions</label>
              <input type="number" value={riskConfig.maxOpenPositions}
                onChange={e => setRiskConfig(p => ({ ...p, maxOpenPositions: parseInt(e.target.value) }))} />
            </div>
            <div className="form-group">
              <label>Max Position Size (USDT)</label>
              <input type="number" value={riskConfig.maxPositionUSDT}
                onChange={e => setRiskConfig(p => ({ ...p, maxPositionUSDT: parseFloat(e.target.value) }))} />
            </div>
            <button className="primary-btn" onClick={handleRiskSave} style={{ marginTop: '8px' }}>
              Save Risk Limits
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
