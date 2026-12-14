// NeutronTrader - Paper tab: paper bots on public CEX candles, booked by the engine's paper
// broker through several exit policies, plus the performance report over the durable tradebook.

import { useCallback, useEffect, useState } from 'react';
import { paper, engineAvailable, fmtNum, fmtPct, pnlColor } from '../../services/engineService';
import { listStrategyConfigs, STRATEGY_OPTIONS } from '../../services/strategyService';
import { useEngineEvents } from '../../hooks/useEngine';
import { Card, ErrorLine, SubTabs, Table, selectStyle } from './ui';

const EXCHANGES = ['binance', 'bybit', 'okx', 'kraken', 'coinbase'];
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d'];
const DEFAULT_FORM = { exchange: 'binance', symbol: 'BTCUSDT', interval: '5m', strategy: 'emaCross', strategyParams: {}, sizeQuote: 100, feePct: 0.001, variants: ['signal', 'trail', 'atr'] };

function BotForm({ onStarted }) {
  const [form, setForm] = useState(DEFAULT_FORM);
  const [variants, setVariants] = useState(null); // null while loading
  const [configs, setConfigs] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    paper.variants().then(setVariants).catch((e) => {
      setVariants([]);
      setError(`exit policies unavailable: ${e.message}`);
    });
    listStrategyConfigs().then(setConfigs);
  }, []);

  const def = STRATEGY_OPTIONS.find((s) => s.id === form.strategy);
  const set = (patch) => setForm((p) => ({ ...p, ...patch }));

  const start = async () => {
    setBusy(true);
    setError('');
    try {
      const cfg = { ...form, sizeQuote: Number(form.sizeQuote), feePct: Number(form.feePct) };
      if (form.strategy === 'composed' && !form.composedConfig) throw new Error('pick a saved Composer config');
      await paper.startBot(cfg);
      onStarted();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="New paper bot">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }}>
        <div className="form-group">
          <label>Exchange</label>
          <select value={form.exchange} onChange={(e) => set({ exchange: e.target.value })} style={selectStyle}>
            {EXCHANGES.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label>Symbol</label>
          <input value={form.symbol} onChange={(e) => set({ symbol: e.target.value.trim() })} />
        </div>
        <div className="form-group">
          <label>Interval</label>
          <select value={form.interval} onChange={(e) => set({ interval: e.target.value })} style={selectStyle}>
            {INTERVALS.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label>Strategy</label>
          <select value={form.strategy} onChange={(e) => set({ strategy: e.target.value, strategyParams: {}, composedConfig: undefined })} style={selectStyle}>
            {STRATEGY_OPTIONS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            <option value="composed">Composed (saved config)</option>
          </select>
        </div>
        {form.strategy === 'composed' ? (
          <div className="form-group">
            <label>Composer config</label>
            <select value={form.composedConfig?.name || ''} onChange={(e) => set({ composedConfig: configs.find((c) => c.name === e.target.value) })} style={selectStyle}>
              <option value="">Select...</option>
              {configs.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
          </div>
        ) : (
          def?.params?.map((p) => (
            <div className="form-group" key={p.key}>
              <label>{p.label}</label>
              <input type="number" value={form.strategyParams[p.key] ?? p.default}
                onChange={(e) => set({ strategyParams: { ...form.strategyParams, [p.key]: parseFloat(e.target.value) } })} />
            </div>
          ))
        )}
        <div className="form-group">
          <label>Size per trade (quote)</label>
          <input type="number" value={form.sizeQuote} onChange={(e) => set({ sizeQuote: e.target.value })} />
        </div>
        <div className="form-group">
          <label>Fee per leg (0.001 = 0.1%)</label>
          <input type="number" step="0.0001" value={form.feePct} onChange={(e) => set({ feePct: e.target.value })} />
        </div>
      </div>
      <div className="form-group">
        <label>Exit policies (each books the same signals)</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px' }}>
          {variants === null && <span style={{ fontSize: '12px', color: 'var(--text-light)' }}>Loading exit policies...</span>}
          {(variants || []).map((v) => (
            <label key={v.id} title={v.label} style={{ display: 'flex', gap: '4px', alignItems: 'center', fontSize: '12px', color: 'var(--text)' }}>
              <input type="checkbox" style={{ width: 'auto' }} checked={form.variants.includes(v.id)}
                onChange={() => set({ variants: form.variants.includes(v.id) ? form.variants.filter((x) => x !== v.id) : [...form.variants, v.id] })} />
              {v.id}
            </label>
          ))}
        </div>
      </div>
      <button className="primary-btn" onClick={start} disabled={busy || variants === null}>{busy ? 'Starting...' : 'Start paper bot'}</button>
      <span style={{ fontSize: '11px', color: 'var(--fg-2)', marginLeft: '12px' }}>Public candles only; no order reaches an exchange.</span>
      <ErrorLine error={error} />
    </Card>
  );
}

function SessionCard({ bot, session, onStop }) {
  const variants = session?.variants || [];
  return (
    <Card
      title={`${bot.symbol} on ${bot.exchange} - ${bot.strategy} (${bot.interval})`}
      right={<button className="clear-button" onClick={() => onStop(bot.id)}>Stop</button>}
    >
      <div style={{ fontSize: '12px', color: 'var(--text-light)', marginBottom: '8px' }}>
        last {session?.lastSignal || '-'} @ {fmtNum(session?.lastPrice, 4)} - {session?.lastReason || 'waiting for the first candle'}
        {bot.lastError && <span style={{ color: 'var(--red-lit)' }}> - {bot.lastError}</span>}
      </div>
      <Table
        rowKey={(r) => r.variant}
        columns={[
          { key: 'variant', label: 'Exit', render: (r) => <span title={r.label}>{r.variant}</span> },
          { key: 'open', label: 'Open', render: (r) => r.open.length ? `${fmtNum(r.open[0].entryPrice, 4)} (${fmtNum(r.open[0].unrealized)})` : '-' },
          { key: 'closed', label: 'Closes', render: (r) => r.stats.closedCount },
          { key: 'win', label: 'Win', render: (r) => fmtPct(r.stats.winRate * 100, 0) },
          { key: 'realized', label: 'Realized', render: (r) => fmtNum(r.stats.realized), style: (r) => ({ color: pnlColor(r.stats.realized) }) },
          { key: 'fees', label: 'Fees', render: (r) => fmtNum(r.stats.feesPaid) },
          { key: 'equity', label: 'Equity', render: (r) => fmtNum(r.stats.equity) },
        ]}
        rows={variants}
      />
    </Card>
  );
}

function BotsView() {
  const [bots, setBots] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [feed, setFeed] = useState([]);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([paper.listBots(), paper.sessions()]);
      setBots(b);
      setSessions(s);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  useEngineEvents(['paper:'], (event, data) => {
    if (event === 'paper:events') {
      const lines = data.events.map((e) => `${new Date().toLocaleTimeString()} ${data.symbol} [${e.variant}] ${e.type}${e.reason ? ` ${e.reason}` : ''}${e.pnl != null ? ` ${fmtNum(e.pnl)}` : ''} @ ${fmtNum(e.price, 4)}`);
      setFeed((f) => [...lines, ...f].slice(0, 100));
    }
    refresh();
  });

  const stop = async (id) => {
    try {
      await paper.stopBot(id);
      refresh();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <>
      <BotForm onStarted={refresh} />
      <ErrorLine error={error} />
      {bots.map((b) => <SessionCard key={b.id} bot={b} session={sessions.find((s) => s.id === b.sessionId)} onStop={stop} />)}
      <Card title="Paper events">
        <pre style={{ fontSize: '11px', maxHeight: '200px', overflow: 'auto', margin: 0, color: 'var(--text)' }}>{feed.join('\n') || 'No fills yet'}</pre>
      </Card>
    </>
  );
}

function PerformanceView() {
  const [groupBy, setGroupBy] = useState('arm');
  const GROUP_LABELS = { arm: 'strategy / exit', strategy: 'strategy', variant: 'exit policy', symbol: 'symbol', dex: 'exchange' };
  const [report, setReport] = useState(null);
  const [book, setBook] = useState([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [r, b] = await Promise.all([paper.performance({ groupBy }), paper.tradebook({ limit: 200 })]);
      setReport(r);
      setBook(b);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [groupBy]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <>
      <Card
        title="Performance (closed paper trades)"
        right={
          <div style={{ display: 'flex', gap: '8px' }}>
            <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} style={{ ...selectStyle, width: 'auto' }}>
              {Object.entries(GROUP_LABELS).map(([g, label]) => <option key={g} value={g}>by {label}</option>)}
            </select>
            <button className="clear-button" onClick={load}>Refresh</button>
          </div>
        }
      >
        <Table
          rowKey={(r) => r.group}
          columns={[
            { key: 'group', label: 'Group' },
            { key: 'trades', label: 'Trades' },
            { key: 'winRate', label: 'Win', render: (r) => fmtPct(r.winRate * 100, 0) },
            { key: 'netPnl', label: 'Net P&L', render: (r) => fmtNum(r.netPnl), style: (r) => ({ color: pnlColor(r.netPnl) }) },
            { key: 'avgReturnPct', label: 'Avg/trade', render: (r) => fmtPct(r.avgReturnPct) },
            { key: 'sharpePerTrade', label: 'Sharpe/trade', render: (r) => fmtNum(r.sharpePerTrade) },
            { key: 'tStat', label: 't', render: (r) => fmtNum(r.tStat) },
            { key: 'maxDrawdown', label: 'Max DD', render: (r) => fmtNum(r.maxDrawdown) },
            { key: 'profitFactor', label: 'PF', render: (r) => fmtNum(r.profitFactor) },
            { key: 'fees', label: 'Fees', render: (r) => fmtNum(r.fees) },
          ]}
          rows={report?.stats}
          empty="No closed paper trades yet"
        />
        <div style={{ fontSize: '11px', color: 'var(--text-light)', marginTop: '8px' }}>
          Sharpe is per trade (mean over standard deviation of per-trade returns), not annualized; t = Sharpe x sqrt(trades). Under about 30 trades these numbers are noise.
        </div>
      </Card>
      <Card title="Tradebook (latest 200)">
        <Table
          columns={[
            { key: 'closedAt', label: 'Closed', render: (r) => new Date(r.closedAt).toLocaleString() },
            { key: 'symbol', label: 'Symbol', render: (r) => r.symbol || r.pool },
            { key: 'dex', label: 'Venue' },
            { key: 'entryPrice', label: 'Entry', render: (r) => fmtNum(r.entryPrice, 6) },
            { key: 'exitPrice', label: 'Exit', render: (r) => fmtNum(r.exitPrice, 6) },
            { key: 'pnl', label: 'P&L', render: (r) => fmtNum(r.pnl, 4), style: (r) => ({ color: pnlColor(r.pnl) }) },
            { key: 'reason', label: 'Reason' },
          ]}
          rows={book}
          empty="The tradebook is empty"
        />
      </Card>
      <ErrorLine error={error} />
    </>
  );
}

export function PaperPanel() {
  const [tab, setTab] = useState('bots');
  if (!engineAvailable()) return <div className="card">Paper trading runs in the desktop app (engine sidecar).</div>;
  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
      <h2 style={{ marginBottom: '12px' }}>Paper desk</h2>
      <SubTabs tabs={[{ id: 'bots', label: 'Bots' }, { id: 'performance', label: 'Performance' }]} active={tab} onChange={setTab} />
      {tab === 'bots' ? <BotsView /> : <PerformanceView />}
    </div>
  );
}
