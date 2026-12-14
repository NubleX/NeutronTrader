// NeutronTrader - Markets tab: risk-scored cross-chain USDC routes and Hyperliquid funding carry.
// Both are read-only research views from the engine; nothing is signed or sent.

import { useEffect, useState } from 'react';
import { carry, engineAvailable, fmtNum, fmtPct, fmtUsd, pnlColor, routes } from '../../services/engineService';
import { Badge, Card, ErrorLine, SubTabs, Table, selectStyle } from './ui';

const RISK_COLORS = { low: '#6f9a64', medium: 'var(--gold-lit)', high: '#a8603f', block: 'var(--red-lit)' };

export function RoutesView() {
  const [chains, setChains] = useState([]);
  const [form, setForm] = useState({ from: 'ethereum', to: 'base', sizeUsd: 1000 });
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    routes.chains().then(setChains).catch((e) => setError(e.message));
  }, []);

  const quote = async () => {
    setBusy(true);
    setError('');
    try {
      setAnswer(await routes.quote({ ...form, sizeUsd: Number(form.sizeUsd) }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const mark = (q) => [answer?.best && q.source === answer.best.source && q.tool === answer.best.tool ? 'best' : null, answer?.safe && q.source === answer.safe.source && q.tool === answer.safe.tool ? 'safe' : null].filter(Boolean);

  return (
    <>
      <Card title="Cross-chain USDC route quote">
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: '10px', alignItems: 'end' }}>
          {['from', 'to'].map((k) => (
            <div className="form-group" key={k} style={{ margin: 0 }}>
              <label>{k === 'from' ? 'From' : 'To'}</label>
              <select value={form[k]} onChange={(e) => setForm((p) => ({ ...p, [k]: e.target.value }))} style={selectStyle}>
                {chains.map((c) => <option key={c.key} value={c.key}>{c.key}</option>)}
              </select>
            </div>
          ))}
          <div className="form-group" style={{ margin: 0 }}>
            <label>Amount (USD)</label>
            <input type="number" value={form.sizeUsd} onChange={(e) => setForm((p) => ({ ...p, sizeUsd: e.target.value }))} />
          </div>
          <button className="primary-btn" onClick={quote} disabled={busy}>{busy ? 'Quoting...' : 'Quote'}</button>
        </div>
        <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '8px' }}>
          Quotes from LI.FI, deBridge, Relay, Across (needs a key) and NEAR Intents, with placeholder addresses. Each route is scored on bridge design and incident history (DefiLlama hacks).
          <b>safe</b> is the lowest-risk route paying within 5 bps of the best output.
        </div>
        <ErrorLine error={error} />
      </Card>
      {answer && (
        <Card title={`${answer.from} to ${answer.to}, $${answer.sizeUsd}`} right={<span style={{ fontSize: '12px', color: 'var(--fg-2)' }}>{answer.hacksKnown} incidents known</span>}>
          <Table
            rowKey={(q) => `${q.source}:${q.tool}`}
            columns={[
              { key: 'source', label: 'Source', render: (q) => <span>{q.source}{mark(q).map((m) => <Badge key={m} color={m === 'safe' ? '#6f9a64' : 'var(--gold)'}>{m}</Badge>)}</span> },
              { key: 'tool', label: 'Bridge', render: (q) => q.tool || '-' },
              { key: 'outUsd', label: 'Receive', render: (q) => fmtNum(q.outUsd) },
              { key: 'costBps', label: 'Cost', render: (q) => `${fmtNum(q.costBps, 1)} bps` },
              { key: 'gasUsd', label: 'Gas', render: (q) => (q.gasUsd == null ? '-' : fmtUsd(q.gasUsd)) },
              { key: 'etaSec', label: 'ETA', render: (q) => (q.etaSec == null ? '-' : `${q.etaSec}s`) },
              { key: 'risk', label: 'Risk', render: (q) => <span title={q.risk.reasons.join('\n')}>{q.risk.score} {q.risk.level}</span>, style: (q) => ({ color: RISK_COLORS[q.risk.level] }) },
            ]}
            rows={answer.quotes}
            empty="No source returned a quote"
          />
          {answer.misses.length > 0 && (
            <div style={{ fontSize: '12px', color: 'var(--fg-2)', marginTop: '8px' }}>
              No quote: {answer.misses.map((m) => `${m.source} (${m.reason})`).join(', ')}
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function CarryView() {
  const [scan, setScan] = useState(null);
  const [hist, setHist] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setBusy(true);
    setError('');
    try {
      setScan(await carry.scan({ top: 25 }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const replay = async (coin) => {
    setBusy(true);
    setError('');
    try {
      setHist(await carry.history({ coin, days: 30, notionalUsd: 1000, leverage: 2 }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const r = hist?.result;
  return (
    <>
      <Card title="Hyperliquid funding (top perps by 24h volume)" right={<button className="clear-button" onClick={load} disabled={busy}>{busy ? 'Loading...' : 'Refresh'}</button>}>
        <Table
          maxHeight={420}
          rowKey={(x) => x.coin}
          columns={[
            { key: 'coin', label: 'Coin' },
            { key: 'fundingPerHour', label: 'Funding/h', render: (x) => fmtPct(x.fundingPerHour * 100, 4) },
            { key: 'aprPct', label: 'APR', render: (x) => fmtPct(x.aprPct, 1), style: (x) => ({ color: pnlColor(x.aprPct) }) },
            { key: 'markPx', label: 'Mark', render: (x) => fmtNum(x.markPx, 4) },
            { key: 'openInterestUsd', label: 'Open interest', render: (x) => fmtUsd(x.openInterestUsd) },
            { key: 'dayVolumeUsd', label: '24h volume', render: (x) => fmtUsd(x.dayVolumeUsd) },
            { key: 'go', label: '', render: (x) => <button className="clear-button" onClick={() => replay(x.coin)}>30d carry</button> },
          ]}
          rows={scan?.rows}
          empty={busy ? 'Loading...' : 'No data'}
        />
        <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '6px' }}>APR is the next hourly rate x 8760, before costs. A positive rate pays shorts.</div>
      </Card>
      {r && (
        <Card title={`${hist.coin}: always-in delta-neutral carry, last ${hist.days} days (${hist.points} hourly points)`}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px', fontSize: '14px' }}>
            {[
              ['Net APR on capital', fmtPct(r.netAprPct)],
              ['Gross APR (funding)', fmtPct(r.grossAprPct)],
              ['Net', fmtUsd(r.netUsd)],
              ['Costs', fmtUsd(r.costsUsd)],
              ['Capital', fmtUsd(r.capitalUsd)],
              ['Hours paid against', fmtPct(r.negShare * 100, 0)],
              ['Max drawdown', fmtUsd(r.maxDrawdownUsd)],
              ['Daily t-stat', fmtNum(r.dailyT)],
            ].map(([k, v]) => (
              <div key={k}><div style={{ color: 'var(--fg-2)', fontSize: '12px' }}>{k}</div><div style={{ fontWeight: 'bold' }}>{v}</div></div>
            ))}
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-light)', marginTop: '8px' }}>
            Notional ${hist.costs.notionalUsd} per leg, {hist.costs.leverage}x perp leverage, Hyperliquid base taker fees ({hist.costs.perpFeePct}% perp, {hist.costs.spotFeePct}% spot), {hist.costs.slippagePct}% slippage per fill. Past funding, not a forecast.
          </div>
        </Card>
      )}
      <ErrorLine error={error} />
    </>
  );
}

export function MarketsPanel() {
  const [tab, setTab] = useState('routes');
  if (!engineAvailable()) return <div className="card">Markets run in the desktop app (engine sidecar).</div>;
  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto' }}>
      <h2 style={{ marginBottom: '12px' }}>Markets</h2>
      <SubTabs tabs={[{ id: 'routes', label: 'Routes' }, { id: 'carry', label: 'Funding carry' }]} active={tab} onChange={setTab} />
      {tab === 'routes' ? <RoutesView /> : <CarryView />}
    </div>
  );
}
