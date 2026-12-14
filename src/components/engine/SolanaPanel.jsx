// NeutronTrader - Solana tab: the optional launch engine module (launches, wallet intel)
// and the public market-data peers (trending pools, per-mint view, cross-venue spread). Paper only.

import { useCallback, useEffect, useState } from 'react';
import { engineAvailable, fmtNum, fmtPct, fmtUsd, plugin, pnlColor, short, solana } from '../../services/engineService';
import { useEngineEvents, useEngineStatus } from '../../hooks/useEngine';
import { Badge, Card, ErrorLine, SubTabs, Table } from './ui';

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const STATE_COLORS = { trading: '#6f9a64', warming: 'var(--gold-lit)', stopped: 'var(--fg-2)', blocked: 'var(--red-lit)' };

function NotInstalled({ status }) {
  return (
    <Card title="Launch engine not installed">
      <div style={{ fontSize: '13px', color: 'var(--text)', lineHeight: 1.6 }}>
        The Solana launch engine and minter census are an optional module.
        Install it under More &gt; Exchanges &gt; Engine.
        {status?.state === 'error' && <div style={{ color: 'var(--red-lit)', marginTop: '6px' }}>Last attempt: {status.reason}</div>}
      </div>
    </Card>
  );
}

function LaunchesView({ status }) {
  const [snap, setSnap] = useState(null);
  const [feed, setFeed] = useState([]);
  const [error, setError] = useState('');
  const running = status?.state === 'running' && status.capabilities.includes('launches');

  const load = useCallback(async () => {
    if (!running) return;
    try {
      const s = await plugin.snapshot('launches');
      setSnap(s);
      setFeed((f) => (f.length ? f : (s.feed || []).map((x) => x.line).reverse()));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [running]);

  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  useEngineEvents(['plugin:feed', 'plugin:state'], (event, data) => {
    if (event === 'plugin:feed') setFeed((f) => [`${new Date().toLocaleTimeString()} ${data.line}`, ...f].slice(0, 200));
    if (event === 'plugin:state') setSnap((s) => (s ? { ...s, engine: data } : s));
  });

  if (!running) return <NotInstalled status={status} />;

  const toggle = async () => {
    try {
      const engineState = await plugin.command('engine.toggle', {});
      setSnap((s) => ({ ...s, engine: engineState }));
    } catch (e) {
      setError(e.message);
    }
  };

  const eng = snap?.engine;
  const session = snap?.session?.launch;
  const allTime = snap?.allTime;
  return (
    <>
      <Card
        title={<span>{eng?.label || status.name}<Badge color={STATE_COLORS[eng?.state] || 'var(--fg-2)'}>{eng?.state || '-'}</Badge><Badge color="#c4a052">PAPER</Badge></span>}
        right={<button className="primary-btn" onClick={toggle}>{eng?.state === 'stopped' ? 'Switch on' : 'Switch off'}</button>}
      >
        <div style={{ fontSize: '12px', color: 'var(--text-light)', marginBottom: '8px' }}>{eng?.reason}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
          {(eng?.checks || []).map((c) => (
            <span key={c.id} title={c.detail || ''} style={{ fontSize: '11px', padding: '2px 6px', borderRadius: '2px', border: `1px solid ${c.status === 'up' ? '#6f9a64' : c.required ? 'var(--red-lit)' : 'rgba(168, 130, 58, 0.2)'}`, color: c.status === 'up' ? '#6f9a64' : c.required ? 'var(--red-lit)' : 'var(--fg-2)' }}>
              {c.name}{c.detail ? ` ${c.detail}` : ''}
            </span>
          ))}
        </div>
        <div style={{ fontSize: '12px', color: 'var(--text)' }}>
          Session: {session ? `${session.closedCount} closes, ${fmtPct(session.winRate * 100, 0)} win, ${fmtNum(session.realized, 4)} SOL, cash ${fmtNum(session.balance, 3)} SOL` : '-'}
          {allTime && <> - all time: launches {allTime.launch.trades} ({fmtNum(allTime.launch.pnl, 4)} SOL), rides {allTime.ride.trades} ({fmtNum(allTime.ride.pnl, 4)} SOL)</>}
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text-light)', marginTop: '4px' }}>
          {snap?.venues?.length ? `1h launches: ${snap.venues.map((v) => `${v.venue} ${v.creates}`).join(' ')}` : 'venue counts after the first minute'}
        </div>
      </Card>
      <Card title="Journal (launch trades and graduation rides)">
        <Table
          columns={[
            { key: 'engine', label: 'Engine' },
            { key: 'status', label: 'Status' },
            { key: 'venue', label: 'Venue' },
            { key: 'symbol', label: 'Symbol', render: (r) => r.symbol || short(r.pool) },
            { key: 'pnlPct', label: 'P&L %', render: (r) => fmtPct(r.pnlPct), style: (r) => ({ color: pnlColor(r.pnlPct) }) },
            { key: 'pnl', label: 'P&L SOL', render: (r) => fmtNum(r.pnl, 4), style: (r) => ({ color: pnlColor(r.pnl) }) },
            { key: 'reason', label: 'Exit', render: (r) => r.reason || '-' },
            { key: 'why', label: 'Why', render: (r) => <span title={r.why || ''}>{(r.why || '-').slice(0, 60)}</span> },
          ]}
          rows={snap?.journal}
          empty="No launch trades this session"
        />
      </Card>
      <Card title={snap?.reads?.title || 'Live reads'}>
        <Table
          columns={[
            { key: 'ageSec', label: 'Age', render: (r) => `${r.ageSec}s` },
            { key: 'venue', label: 'Venue' },
            { key: 'symbol', label: 'Symbol', render: (r) => r.symbol || '-' },
            { key: 'mint', label: 'Mint', render: (r) => short(r.mint) },
            { key: 'quote', label: 'Quote' },
            { key: 'kind', label: 'Class' },
            { key: 'decision', label: 'Decision', render: (r) => <span title={r.why}>{r.decision}</span>, style: (r) => ({ color: r.tone === 'bought' ? '#6f9a64' : r.tone === 'danger' ? 'var(--red-lit)' : r.tone === 'reading' ? 'var(--gold-lit)' : 'var(--text-light)' }) },
            { key: 'why', label: 'Why', render: (r) => <span title={r.why}>{r.why.slice(0, 70)}</span> },
          ]}
          rows={snap?.reads?.rows}
          empty="No launch read in the last 10 minutes"
        />
      </Card>
      <Card title="Engine feed">
        <pre style={{ fontSize: '11px', maxHeight: '220px', overflow: 'auto', margin: 0, color: 'var(--text)' }}>{feed.join('\n') || '-'}</pre>
      </Card>
      <ErrorLine error={error} />
    </>
  );
}

function WalletIntelView({ status }) {
  const [snap, setSnap] = useState(null);
  const [error, setError] = useState('');
  const running = status?.state === 'running' && status.capabilities.includes('walletIntel');

  const load = useCallback(async () => {
    if (!running) return;
    try {
      setSnap(await plugin.snapshot('wallets'));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [running]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);

  if (!running) return <NotInstalled status={status} />;

  const act = async (name, params) => {
    try {
      await plugin.command(name, params);
      load();
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <Card title={`Minter census (${snap?.minters?.length || 0} ranked, ${snap?.known ?? 0} tagged wallets)`} right={<button className="clear-button" onClick={load}>Refresh</button>}>
      {snap?.summary && <div style={{ fontSize: '11px', color: 'var(--fg-2)', marginBottom: '8px' }}>{snap.summary}</div>}
      <Table
        maxHeight={520}
        rowKey={(r) => r.address}
        columns={[
          { key: 'address', label: 'Minter', render: (r) => <span title={r.address}>{short(r.address)}</span> },
          { key: 'launches', label: 'Launches' },
          { key: 'score', label: 'Score', render: (r) => fmtNum(r.score) },
          { key: 'gapSec', label: 'Gap', render: (r) => (r.gapSec == null ? '-' : `${Math.round(r.gapSec)}s`) },
          { key: 'repeatShare', label: 'Repeat', render: (r) => fmtPct(r.repeatShare * 100, 0) },
          { key: 'medianMovePct', label: 'Median move', render: (r) => fmtPct(r.medianMovePct, 1) },
          { key: 'balance', label: 'SOL', render: (r) => fmtNum(r.balance, 2) },
          { key: 'venues', label: 'Venues', render: (r) => Object.entries(r.venues || {}).map(([v, n]) => `${v} ${n}`).join(' ') },
          { key: 'tag', label: 'Tag', render: (r) => r.tag || '-' },
          {
            key: 'actions',
            label: '',
            render: (r) => (
              <span style={{ display: 'flex', gap: '4px' }}>
                <button className="clear-button" onClick={() => act('minter.block', { minter: r.address, minutes: r.blocked ? 0 : 1440 })}>{r.blocked ? 'Unblock' : 'Block 24h'}</button>
                <button className="clear-button" onClick={() => act('wallet.tag', { address: r.address, category: 'watch' })}>Watch</button>
              </span>
            ),
          },
        ]}
        rows={snap?.minters}
        empty="The census fills as launches arrive (switch the engine on in Launches)"
      />
      <ErrorLine error={error} />
    </Card>
  );
}

function MarketView() {
  const [rows, setRows] = useState([]);
  const [mint, setMint] = useState('');
  const [detail, setDetail] = useState(undefined); // undefined: not looked up yet; null: no pools
  const [arb, setArb] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadTrending = async () => {
    setBusy(true);
    setError('');
    try {
      setRows(await solana.trending({ curated: true }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    loadTrending();
  }, []);

  const lookup = async (m) => {
    const target = (m || mint).trim();
    if (!MINT_RE.test(target)) {
      setError('enter a Solana mint address');
      return;
    }
    setMint(target);
    setBusy(true);
    setError('');
    try {
      const [d, a] = await Promise.all([solana.mint(target), solana.arb(target)]);
      setDetail(d);
      setArb(a);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card title="Mint lookup (GeckoTerminal, DexScreener, Birdeye with a key)">
        <div style={{ display: 'flex', gap: '8px' }}>
          <input value={mint} onChange={(e) => setMint(e.target.value)} placeholder="Token mint address" style={{ flex: 1 }} />
          <button className="primary-btn" onClick={() => lookup()} disabled={busy}>Look up</button>
        </div>
        {detail && (
          <div style={{ fontSize: '12px', color: 'var(--text)', marginTop: '10px', lineHeight: 1.7 }}>
            <b>{detail.symbol || short(mint)}</b> consensus price {fmtNum(detail.consensusPrice, 8)} from {detail.sources.length} source(s) - best pool {detail.best?.dex || detail.best?.source || '-'}, liquidity {fmtUsd(detail.best?.liquidityUsd)}
            {detail.priceSpreadPct != null && <> - sources disagree by {fmtPct(detail.priceSpreadPct)}</>}
          </div>
        )}
        {arb && (
          <div style={{ fontSize: '12px', color: 'var(--text)', marginTop: '4px' }}>
            Cross-venue: cheapest {arb.cheapest.dex || short(arb.cheapest.pool)} {fmtNum(arb.cheapest.price, 8)}, priciest {arb.priciest.dex || short(arb.priciest.pool)} {fmtNum(arb.priciest.price, 8)}, gross {fmtPct(arb.spreadPct)} before fees (alert only)
          </div>
        )}
        {detail === null && !busy && !error && <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '8px' }}>No pools found.</div>}
      </Card>
      <Card title="Trending Solana pools (curated)" right={<button className="clear-button" onClick={loadTrending} disabled={busy}>{busy ? 'Loading...' : 'Refresh'}</button>}>
        <Table
          maxHeight={460}
          columns={[
            { key: 'symbol', label: 'Symbol', render: (r) => r.symbol || short(r.tokenMint) },
            { key: 'dex', label: 'DEX', render: (r) => r.dex || r.source || '-' },
            { key: 'priceNow', label: 'Price', render: (r) => fmtNum(r.priceNow, 8) },
            { key: 'liquidityUsd', label: 'Liquidity', render: (r) => fmtUsd(r.liquidityUsd) },
            { key: 'chg', label: '5m', render: (r) => fmtPct(r.priceChange5m, 1), style: (r) => ({ color: pnlColor(r.priceChange5m) }) },
            { key: 'fdv', label: 'FDV', render: (r) => fmtUsd(r.fdv) },
            { key: 'score', label: 'Momentum', render: (r) => `${fmtNum(r.scored?.score, 0)} ${r.scored?.signal || ''}`, style: (r) => ({ color: r.scored?.signal === 'BUY' ? '#6f9a64' : r.scored?.signal === 'SELL' ? 'var(--red-lit)' : 'var(--text-light)' }) },
            { key: 'go', label: '', render: (r) => <button className="clear-button" onClick={() => lookup(r.tokenMint)}>Detail</button> },
          ]}
          rows={rows}
          empty={busy ? 'Loading...' : 'No pools (sources cooling or offline)'}
        />
        <div style={{ fontSize: '11px', color: 'var(--text-light)', marginTop: '6px' }}>Momentum is a display score from price, volume and liquidity moves; it is not a trade signal.</div>
      </Card>
      <ErrorLine error={error} />
    </>
  );
}

export function SolanaPanel() {
  const [tab, setTab] = useState('launches');
  const { pluginStatus } = useEngineStatus();
  if (!engineAvailable()) return <div className="card">Solana features run in the desktop app (engine sidecar).</div>;
  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
      <h2 style={{ marginBottom: '12px' }}>Solana</h2>
      <SubTabs
        tabs={[{ id: 'launches', label: 'Launches' }, { id: 'wallets', label: 'Wallet intel' }, { id: 'market', label: 'Market data' }]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'launches' && <LaunchesView status={pluginStatus} />}
      {tab === 'wallets' && <WalletIntelView status={pluginStatus} />}
      {tab === 'market' && <MarketView />}
    </div>
  );
}
