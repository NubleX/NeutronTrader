// NeutronTrader - Solana DEX gaps on the Arbitrage tab: the biggest price gaps between venues of the same token, from
// the shared ID ArtCraft ledger (web3.idarti.com) or a local build, plus cross-chain route quotes and RoT BoT.
import { useCallback, useEffect, useState } from 'react';
import { engineAvailable, fmtNum, fmtUsd, solana } from '../../services/engineService';
import { RoutesView } from './MarketsPanel';
import { Badge, Card, ErrorLine, Table, selectStyle } from './ui';

const ROTBOT_URL = 'https://t.me/RotAURABot';
const LEDGER_URL = 'https://web3.idarti.com';
const REFRESH_MS = 15_000;

const fmtPrice = (n) => (n >= 1 ? fmtNum(n, 4) : Number(n).toPrecision(4));
const pairLink = (pair) => `https://dexscreener.com/solana/${pair}`;

export function DexGapsView() {
  const [filters, setFilters] = useState({ minLiquidityUsd: 10000, minVolumeUsd: 1000, minGapPct: 0, quote: 'any', venue: 'any', verifiedOnly: false });
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await solana.dexGaps(filters));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [filters]);

  useEffect(() => {
    if (!engineAvailable()) return undefined;
    load();
    const t = setInterval(load, data?.status?.via ? REFRESH_MS : 2_000);
    return () => clearInterval(t);
  }, [load, data?.status?.via]);

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'number' ? Number(e.target.value) : e.target.value }));
  const status = data?.status;
  const source = status?.via === 'live feed' ? 'ID ArtCraft live feed' : status?.via === 'local' ? 'built locally' : 'connecting';
  const age = status?.updatedAt ? Math.max(0, Math.round((Date.now() - status.updatedAt) / 1000)) : null;

  const columns = [
    { key: 'symbol', label: 'Token', render: (r) => <span>{r.symbol} {r.verified && <Badge color="var(--gold)">verified</Badge>}</span> },
    { key: 'buy', label: 'Buy on', render: (r) => <a href={pairLink(r.buy.pair)} target="_blank" rel="noreferrer">{r.buy.dex} {fmtPrice(r.buy.priceUsd)}</a> },
    { key: 'sell', label: 'Sell on', render: (r) => <a href={pairLink(r.sell.pair)} target="_blank" rel="noreferrer">{r.sell.dex} {fmtPrice(r.sell.priceUsd)}</a> },
    { key: 'gap', label: 'Gap', render: (r) => <span style={{ color: r.gapPct >= 1 ? 'var(--gold-lit)' : 'var(--cream)' }}>{fmtNum(r.gapPct, 2)}%</span> },
    { key: 'venues', label: 'Venues', render: (r) => `${r.venues} / ${r.pools} pools` },
    { key: 'liq', label: 'Liquidity', render: (r) => fmtUsd(r.liquidityUsd) },
    { key: 'vol', label: '24h volume', render: (r) => fmtUsd(r.volume24hUsd) },
  ];

  return (
    <>
      <Card
        title="Solana DEX gaps"
        right={<span style={{ fontSize: '14px', color: 'var(--fg-2)' }}>{source}{age !== null ? `, ${age}s ago` : ''}</span>}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: '12px', alignItems: 'end', marginBottom: '14px' }}>
          <label>Min depth (USD)<input type="number" min="0" step="1000" value={filters.minLiquidityUsd} onChange={set('minLiquidityUsd')} style={selectStyle} /></label>
          <label>Min 24h volume<input type="number" min="0" step="500" value={filters.minVolumeUsd} onChange={set('minVolumeUsd')} style={selectStyle} /></label>
          <label>Min gap %<input type="number" min="0" step="0.1" value={filters.minGapPct} onChange={set('minGapPct')} style={selectStyle} /></label>
          <label>Quote
            <select value={filters.quote} onChange={set('quote')} style={selectStyle}>
              <option value="any">SOL, USDC, USDT</option><option value="SOL">SOL</option><option value="USDC">USDC</option>
            </select>
          </label>
          <label>Venue
            <select value={filters.venue} onChange={set('venue')} style={selectStyle}>
              <option value="any">any</option>
              {(data?.venues || []).map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', gap: '8px', alignItems: 'center', paddingBottom: '10px' }}>
            <input type="checkbox" checked={filters.verifiedOnly} onChange={set('verifiedOnly')} /> Verified only
          </label>
        </div>
        <ErrorLine error={error || (status?.error && !data?.rows?.length ? status.error : '')} />
        <Table columns={columns} rows={data?.rows} rowKey={(r) => r.mint} empty={status?.via ? 'No gaps pass these filters' : 'Waiting for the first ledger snapshot'} />
        <p style={{ marginTop: '12px', fontSize: '14px', color: 'var(--fg-2)' }}>
          Spot prices only: a gap is a lead, not a profit. Swap fees, slippage and the transfer between venues usually eat gaps under 1%.
          Live ledger and round-trip quotes on <a href={LEDGER_URL} target="_blank" rel="noreferrer">web3.idarti.com</a>.
        </p>
      </Card>

      <Card
        title="Move USDC between chains"
        right={<a className="rotbot-link" href={ROTBOT_URL} target="_blank" rel="noreferrer">Ask RoT BoT on Telegram</a>}
      >
        <p style={{ fontSize: '14px', color: 'var(--fg-2)', marginBottom: '10px' }}>
          The same risk-scored route quotes RoT BoT gives with /route, here in the app. Read-only: nothing is signed or sent.
        </p>
        <RoutesView />
      </Card>
    </>
  );
}
