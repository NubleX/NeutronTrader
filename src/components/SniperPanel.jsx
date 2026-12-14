// NeutronTrader - Listing sniper control panel
// src/components/SniperPanel.jsx

import { useState, useEffect, useRef } from 'react';
import {
  startSniper, stopSniper, getSniperHistory,
  updateSniperConfig, startListingDetector, stopListingDetector,
  onSniperAlert, onNewListing
} from '../services/sniperService';

const EXCHANGES = ['binance', 'coinbase', 'kraken', 'okx', 'bybit'];

const DEFAULT_CONFIG = {
  exchange: ['binance'],
  allocationUSDT: 50,
  maxAllocPerListing: 50,
  maxConcurrentSnipes: 3,
  stopLossPct: 10,
  sellWindowMs: 900000,
  dryRun: false,
  maxSlippagePct: 2,
  depthPct: 2,
  minDepthUSDT: 0,
};

function fmt(n, d = 2) { return Number(n).toFixed(d); }

function ListingAlert({ alert }) {
  const age = Math.round((Date.now() - alert.detectedAt) / 1000);
  return (
    <div style={{
      display: 'flex', gap: '12px', alignItems: 'center',
      padding: '8px 12px', background: 'rgba(111, 154, 100, 0.12)', borderRadius: '2px',
      border: '1px solid rgba(111, 154, 100, 0.3)', marginBottom: '8px', fontSize: '15px'
    }}>
      <span style={{ fontWeight: 'bold', color: '#6f9a64', width: '100px' }}>{alert.symbol}</span>
      <span style={{ color: 'var(--fg-2)', width: '80px' }}>{alert.exchange}</span>
      <span style={{ color: 'var(--fg-2)', width: '100px' }}>{alert.source}</span>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }}>{age < 60 ? `${age}s ago` : `${Math.round(age/60)}m ago`}</span>
      {alert.title && (
        <span style={{ color: 'var(--fg-2)', fontSize: '12px', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {alert.title}
        </span>
      )}
    </div>
  );
}

function SnipeRow({ entry }) {
  const pnl = entry.pnl;
  const isPending = pnl === undefined || pnl === null;
  return (
    <div style={{
      display: 'grid', gridTemplateColumns: '100px 80px 80px 80px 80px 1fr',
      gap: '8px', fontSize: '15px', padding: '6px 0',
      borderBottom: '1px solid var(--border-md)', alignItems: 'center'
    }}>
      <span style={{ fontWeight: 'bold' }}>{entry.symbol}</span>
      <span style={{ color: 'var(--fg-2)' }}>{entry.exchange}</span>
      <span>${fmt(entry.entryPrice || 0)}</span>
      <span style={{ color: entry.skipped ? 'var(--fg-2)' : isPending ? 'var(--gold-lit)' : (pnl >= 0 ? '#6f9a64' : 'var(--red-lit)') }}>
        {entry.skipped ? 'SKIPPED' : entry.dryRun ? 'DRY RUN' : isPending ? 'OPEN' : `${pnl >= 0 ? '+' : ''}${fmt(pnl)} USDT`}
      </span>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }} title={entry.reason || ''}>
        {entry.skipped ? entry.reason : entry.depth?.slippagePct != null ? `slip ${fmt(entry.depth.slippagePct)}%` : (entry.source || '-')}
      </span>
      <span style={{ color: 'var(--fg-2)', fontSize: '12px' }}>
        {entry.executedAt ? new Date(entry.executedAt).toLocaleTimeString() : '-'}
      </span>
    </div>
  );
}

export default function SniperPanel() {
  const [running, setRunning] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [alerts, setAlerts] = useState([]);
  const [history, setHistory] = useState([]);
  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [tab, setTab] = useState('alerts');
  const [stats, setStats] = useState({ total: 0, won: 0, totalPnl: 0 });
  const cleanupRef = useRef([]);

  useEffect(() => {
    loadHistory();

    const cleanupAlert = onSniperAlert(entry => {
      setHistory(prev => [entry, ...prev].slice(0, 100));
      setStats(prev => ({
        total: prev.total + 1,
        won: prev.won + (entry.pnl > 0 ? 1 : 0),
        totalPnl: prev.totalPnl + (entry.pnl || 0),
      }));
    });

    const cleanupListing = onNewListing(listing => {
      setAlerts(prev => [{ ...listing, detectedAt: Date.now() }, ...prev].slice(0, 30));
    });

    cleanupRef.current = [cleanupAlert, cleanupListing];

    return () => cleanupRef.current.forEach(fn => typeof fn === 'function' && fn());
  }, []);

  const loadHistory = async () => {
    const h = await getSniperHistory();
    if (Array.isArray(h)) {
      setHistory(h.slice(0, 100));
      const total = h.length;
      const won = h.filter(e => (e.pnl || 0) > 0).length;
      const totalPnl = h.reduce((s, e) => s + (e.pnl || 0), 0);
      setStats({ total, won, totalPnl });
    }
  };

  const handleStartDetector = async () => {
    await startListingDetector({ webhookPort: 7890 });
    setDetecting(true);
  };

  const handleStopDetector = async () => {
    await stopListingDetector();
    setDetecting(false);
  };

  const handleStartSniper = async () => {
    const payload = {
      ...config,
      sellAfterMs: config.sellWindowMs,
      exchange: config.exchange,
    };
    await updateSniperConfig(payload);
    const result = await startSniper(payload);
    if (result?.success !== false) setRunning(true);
  };

  const handleStopSniper = async () => {
    await stopSniper();
    setRunning(false);
  };

  const winRate = stats.total > 0 ? ((stats.won / stats.total) * 100).toFixed(0) : '-';

  return (
    <div style={{ maxWidth: '900px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h2 style={{ margin: 0 }}>Listing Sniper</h2>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '14px', color: 'var(--fg-2)' }}>Detector:</span>
          <span style={{
            padding: '3px 10px', borderRadius: '2px', fontSize: '14px',
            background: detecting ? 'rgba(111, 154, 100, 0.14)' : 'var(--walnut)',
            color: detecting ? '#6f9a64' : 'var(--fg-2)'
          }}>
            {detecting ? 'ON' : 'OFF'}
          </span>
          {detecting
            ? <button onClick={handleStopDetector} className="btn-stop" style={{ fontSize: '14px', padding: '4px 10px' }}>Stop Detector</button>
            : <button onClick={handleStartDetector} className="btn-go" style={{ fontSize: '14px', padding: '4px 10px' }}>Start Detector</button>
          }

          <span style={{ fontSize: '14px', color: 'var(--fg-2)', marginLeft: '8px' }}>Auto-Sniper:</span>
          <span style={{
            padding: '3px 10px', borderRadius: '2px', fontSize: '14px',
            background: running ? 'rgba(150, 35, 35, 0.22)' : 'var(--walnut)',
            color: running ? 'var(--red-lit)' : 'var(--fg-2)'
          }}>
            {running ? 'ARMED' : 'OFF'}
          </span>
          {running
            ? <button onClick={handleStopSniper} className="btn-stop" style={{ padding: '4px 10px', fontSize: '14px' }}>Disarm</button>
            : <button onClick={handleStartSniper} className="btn-go" style={{ padding: '4px 10px', fontSize: '14px' }}>Arm Sniper</button>
          }
        </div>
      </div>

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px', marginBottom: '20px' }}>
        {[
          { label: 'Total Snipes', value: stats.total },
          { label: 'Win Rate', value: stats.total ? `${winRate}%` : '-' },
          { label: 'Total P&L', value: `${stats.totalPnl >= 0 ? '+' : ''}${fmt(stats.totalPnl)} USDT`, color: stats.totalPnl >= 0 ? '#6f9a64' : 'var(--red-lit)' },
          { label: 'Listings Detected', value: alerts.length },
        ].map(({ label, value, color }) => (
          <div key={label} className="card" style={{ padding: '12px' }}>
            <div style={{ fontSize: '12px', color: 'var(--fg-2)', marginBottom: '4px' }}>{label}</div>
            <div style={{ fontSize: '20px', fontWeight: 'bold', color: color || 'var(--cream)' }}>{value}</div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '2px', marginBottom: '16px' }}>
        {['alerts', 'history', 'config'].map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '8px 16px', border: 'none', cursor: 'pointer',
            background: tab === t ? 'var(--walnut)' : 'var(--obsidian)',
            color: tab === t ? 'var(--gold)' : 'var(--fg-2)',
            borderBottom: tab === t ? '2px solid var(--gold)' : '2px solid transparent'
          }}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
            {t === 'alerts' && alerts.length > 0 && (
              <span style={{ marginLeft: '6px', background: '#2c3a26', color: 'var(--cream)', borderRadius: '2px', padding: '1px 6px', fontSize: '12px' }}>
                {alerts.length}
              </span>
            )}
          </button>
        ))}
      </div>

      {tab === 'alerts' && (
        <div className="card">
          <div style={{ fontSize: '14px', color: 'var(--fg-2)', marginBottom: '12px' }}>
            Live listing alerts from exchange APIs, announcement scrapers, and webhooks (localhost:7890)
          </div>
          {alerts.length === 0 ? (
            <div style={{ color: 'var(--fg-2)', padding: '20px 0', textAlign: 'center' }}>
              {detecting ? 'Watching for new listings...' : 'Start the detector to watch for listings'}
            </div>
          ) : (
            <div>
              {alerts.map((a, i) => <ListingAlert key={i} alert={a} />)}
            </div>
          )}
        </div>
      )}

      {tab === 'history' && (
        <div className="card">
          <div style={{
            display: 'grid', gridTemplateColumns: '100px 80px 80px 80px 80px 1fr',
            gap: '8px', fontSize: '12px', color: 'var(--fg-2)', padding: '4px 0',
            borderBottom: '1px solid var(--border-md)', marginBottom: '4px'
          }}>
            <span>SYMBOL</span><span>EXCHANGE</span><span>ENTRY</span><span>P&L</span><span>SOURCE</span><span>TIME</span>
          </div>
          {history.length === 0 ? (
            <div style={{ color: 'var(--fg-2)', padding: '20px 0', textAlign: 'center' }}>No snipes executed yet</div>
          ) : (
            history.map((e, i) => <SnipeRow key={i} entry={e} />)
          )}
        </div>
      )}

      {tab === 'config' && (
        <div className="card" style={{ maxWidth: '400px' }}>
          <h3 style={{ fontSize: '16px', marginBottom: '16px' }}>Sniper Configuration</h3>
          <div className="form-group">
            <label>Target Exchanges</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {EXCHANGES.map(ex => (
                <label key={ex} style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '15px' }}>
                  <input type="checkbox" checked={(config.exchange || []).includes(ex)}
                    onChange={e => {
                      setConfig(p => {
                        const current = Array.isArray(p.exchange) ? p.exchange : [p.exchange].filter(Boolean);
                        const next = e.target.checked
                          ? [...new Set([...current, ex])]
                          : current.filter(x => x !== ex);
                        return { ...p, exchange: next.length ? next : ['binance'] };
                      });
                    }} />
                  {ex}
                </label>
              ))}
            </div>
          </div>
          <div className="form-group">
            <label>Allocation per snipe (USDT)</label>
            <input type="number" value={config.allocationUSDT}
              onChange={e => setConfig(p => ({ ...p, allocationUSDT: parseFloat(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>Max per listing (USDT)</label>
            <input type="number" value={config.maxAllocPerListing}
              onChange={e => setConfig(p => ({ ...p, maxAllocPerListing: parseFloat(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>Max slippage on entry (%)</label>
            <input type="number" min="0" step="0.1" value={config.maxSlippagePct}
              onChange={e => setConfig(p => ({ ...p, maxSlippagePct: parseFloat(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>Min book depth (USDT within {config.depthPct}% of best ask)</label>
            <input type="number" min="0" value={config.minDepthUSDT}
              onChange={e => setConfig(p => ({ ...p, minDepthUSDT: parseFloat(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>Max concurrent snipes</label>
            <input type="number" value={config.maxConcurrentSnipes}
              onChange={e => setConfig(p => ({ ...p, maxConcurrentSnipes: parseInt(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>
              <input type="checkbox" checked={config.dryRun}
                onChange={e => setConfig(p => ({ ...p, dryRun: e.target.checked }))} />
              {' '}Dry-run mode (no real orders)
            </label>
          </div>
          <div className="form-group">
            <label>Stop Loss (%)</label>
            <input type="number" value={config.stopLossPct}
              onChange={e => setConfig(p => ({ ...p, stopLossPct: parseFloat(e.target.value) }))} />
          </div>
          <div className="form-group">
            <label>Auto-sell window (minutes)</label>
            <input type="number" value={Math.round(config.sellWindowMs / 60000)}
              onChange={e => setConfig(p => ({ ...p, sellWindowMs: parseInt(e.target.value) * 60000 }))} />
          </div>
          <button className="primary-btn" onClick={() => updateSniperConfig(config)} style={{ marginTop: '8px' }}>
            Save Config
          </button>
        </div>
      )}
    </div>
  );
}
