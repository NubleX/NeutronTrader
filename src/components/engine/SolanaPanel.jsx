// NeutronTrader - Solana tab: every pool of a token across the Solana DEXs (read from chain), and the public
// market-data peers (trending pools, per-mint view, cross-venue spread). Read-only.

import { useEffect, useState } from 'react';
import { engineAvailable, fmtNum, fmtPct, fmtUsd, pnlColor, pools, short, solana } from '../../services/engineService';
import { Card, ErrorLine, SubTabs, Table } from './ui';

const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MODEL_NOTE = {
  'constant-product': 'x*y=k',
  concentrated: 'active range',
  bins: 'bins',
};

function PoolsView({ initialMint }) {
  const [mint, setMint] = useState(initialMint || '');
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
      setData(await pools.lookup(target));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (initialMint) lookup(initialMint);
  }, [initialMint]);

  const title = data
    ? `${data.symbol || short(data.mint)}: ${data.rows.length} pool(s) read from chain${data.spreadPct != null ? `, ${fmtPct(data.spreadPct)} between cheapest and priciest` : ''}`
    : 'Pools of a token across Solana';

  return (
    <>
      <Card title="Look up a token's pools">
        <div style={{ display: 'flex', gap: '8px' }}>
          <input value={mint} onChange={(e) => setMint(e.target.value)} placeholder="Token mint address" style={{ flex: 1 }} onKeyDown={(e) => e.key === 'Enter' && lookup()} />
          <button className="btn-go" onClick={() => lookup()} disabled={busy}>{busy ? 'Reading...' : 'Read pools'}</button>
        </div>
        <div style={{ fontSize: '14px', color: 'var(--fg-2)', marginTop: '8px' }}>
          Raydium (AMM, CPMM, CLMM), Orca Whirlpool, Meteora (DLMM, DAMM v1 and v2) and PumpSwap pools are read from chain:
          exact price, fee per leg and the USD a buy needs to move the price {data?.depthMovePct ?? 2}%. A Helius key (Exchanges &gt; Engine) makes the reads faster.
        </div>
      </Card>
      <Card title={title} right={data && <span style={{ fontSize: '13px', color: 'var(--fg-2)' }}>SOL {fmtUsd(data.solUsd)}</span>}>
        <Table
          maxHeight={520}
          rowKey={(r) => r.address}
          columns={[
            { key: 'venueLabel', label: 'Venue', render: (r) => <a href={`https://dexscreener.com/solana/${r.address}`} target="_blank" rel="noreferrer">{r.venueLabel}</a> },
            { key: 'quoteSymbol', label: 'Quote' },
            { key: 'price', label: 'Price', render: (r) => `${fmtNum(r.price, 10)} ${r.quoteSymbol}` },
            { key: 'priceUsd', label: 'USD', render: (r) => fmtNum(r.priceUsd, 10) },
            { key: 'gapPct', label: 'vs median', render: (r) => fmtPct(r.gapPct, 2), style: (r) => ({ color: Math.abs(r.gapPct ?? 0) >= 1 ? 'var(--gold-lit)' : 'var(--fg-2)' }) },
            { key: 'feePct', label: 'Fee', render: (r) => (r.feePct == null ? '-' : `${fmtNum(r.feePct, 2)}%`) },
            { key: 'depthUsd', label: `Depth +${data?.depthMovePct ?? 2}%`, render: (r) => (r.depthUsd == null ? '-' : fmtUsd(r.depthUsd)) },
            { key: 'volume24hUsd', label: 'Vol 24h', render: (r) => fmtUsd(r.volume24hUsd) },
            { key: 'model', label: 'Model', render: (r) => <span style={{ color: 'var(--fg-2)' }}>{MODEL_NOTE[r.model] || r.model}</span> },
          ]}
          rows={data?.rows}
          empty={busy ? 'Reading pools...' : 'Enter a mint to read its pools'}
        />
        {data?.listed?.length > 0 && (
          <div style={{ fontSize: '13px', color: 'var(--fg-2)', marginTop: '8px' }}>
            Also listed (not decoded here): {data.listed.map((p) => `${p.dex}${p.labels.length ? ` ${p.labels.join('/')}` : ''} ${fmtUsd(p.liquidityUsd)}`).join(', ')}
          </div>
        )}
        <div style={{ fontSize: '12px', color: 'var(--fg-2)', marginTop: '6px' }}>
          Depth on concentrated pools uses the active range only; DLMM depth needs its bins and is not shown. Read-only: nothing is traded.
        </div>
      </Card>
      <ErrorLine error={error} />
    </>
  );
}

function MarketView({ onPools }) {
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
          <button className="btn-go" onClick={() => lookup()} disabled={busy}>Look up</button>
        </div>
        {detail && (
          <div style={{ fontSize: '14px', color: 'var(--text)', marginTop: '10px', lineHeight: 1.7 }}>
            <b>{detail.symbol || short(mint)}</b> consensus price {fmtNum(detail.consensusPrice, 8)} from {detail.sources.length} source(s) - best pool {detail.best?.dex || detail.best?.source || '-'}, liquidity {fmtUsd(detail.best?.liquidityUsd)}
            {detail.priceSpreadPct != null && <> - sources disagree by {fmtPct(detail.priceSpreadPct)}</>}
          </div>
        )}
        {arb && (
          <div style={{ fontSize: '14px', color: 'var(--text)', marginTop: '4px' }}>
            Cross-venue: cheapest {arb.cheapest.dex || short(arb.cheapest.pool)} {fmtNum(arb.cheapest.price, 8)}, priciest {arb.priciest.dex || short(arb.priciest.pool)} {fmtNum(arb.priciest.price, 8)}, gross {fmtPct(arb.spreadPct)} before fees (alert only)
          </div>
        )}
        {detail === null && !busy && !error && <div style={{ fontSize: '14px', color: 'var(--text-light)', marginTop: '8px' }}>No pools found.</div>}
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
            {
              key: 'go',
              label: '',
              render: (r) => (
                <span style={{ display: 'flex', gap: '4px' }}>
                  <button className="clear-button" onClick={() => lookup(r.tokenMint)}>Detail</button>
                  <button className="clear-button" onClick={() => onPools(r.tokenMint)}>Pools</button>
                </span>
              ),
            },
          ]}
          rows={rows}
          empty={busy ? 'Loading...' : 'No pools (sources cooling or offline)'}
        />
        <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '6px' }}>Momentum is a display score from price, volume and liquidity moves; it is not a trade signal.</div>
      </Card>
      <ErrorLine error={error} />
    </>
  );
}

export function SolanaPanel() {
  const [tab, setTab] = useState('pools');
  const [poolMint, setPoolMint] = useState('');
  if (!engineAvailable()) return <div className="card">Solana features run in the desktop app (engine sidecar).</div>;
  const openPools = (m) => {
    setPoolMint(m);
    setTab('pools');
  };
  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
      <h2 style={{ marginBottom: '12px' }}>Solana</h2>
      <SubTabs tabs={[{ id: 'pools', label: 'Pools' }, { id: 'market', label: 'Market data' }]} active={tab} onChange={setTab} />
      {tab === 'pools' && <PoolsView initialMint={poolMint} />}
      {tab === 'market' && <MarketView onPools={openPools} />}
    </div>
  );
}
