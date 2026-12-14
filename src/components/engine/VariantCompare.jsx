// NeutronTrader - exit-variant picker and results for the Backtest tab (engine paper.replay).

import { useEffect, useState } from 'react';
import { paper, engineAvailable, fmtNum, fmtPct, pnlColor } from '../../services/engineService';
import { Card, Table } from './ui';

export function ExitVariantPicker({ value, onChange }) {
  const [variants, setVariants] = useState([]);
  useEffect(() => {
    if (engineAvailable()) paper.variants().then(setVariants).catch(() => setVariants([]));
  }, []);
  if (!variants.length) return null;
  const toggle = (id) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="form-group">
      <label title="Replays the same signals through each exit policy in the engine's paper broker: stops, take-profit tiers, trails and time exits, with fees.">
        Compare exit policies (engine)
      </label>
      {variants.map((v) => (
        <label key={v.id} style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '12px', color: 'var(--text)', margin: '2px 0' }}>
          <input type="checkbox" checked={value.includes(v.id)} onChange={() => toggle(v.id)} style={{ width: 'auto' }} />
          <b>{v.id}</b> - {v.label}
        </label>
      ))}
    </div>
  );
}

export function VariantResults({ replay }) {
  if (replay.error) return <Card title="Exit policies"><div style={{ color: 'var(--red-lit)', fontSize: '12px' }}>{replay.error}</div></Card>;
  const rows = replay.variants.map((v) => ({
    variant: v.variant,
    label: v.label,
    trades: v.trades.length,
    winRate: v.stats.winRate * 100,
    realized: v.stats.realized,
    fees: v.stats.feesPaid,
    maxDd: v.stats.maxDrawdown,
    equity: v.stats.equity,
  }));
  return (
    <Card title="Exit policies on the same signals" right={<span style={{ fontSize: '11px', color: 'var(--fg-2)' }}>{replay.note}</span>}>
      <Table
        rowKey={(r) => r.variant}
        columns={[
          { key: 'variant', label: 'Variant', render: (r) => <span title={r.label}>{r.variant}</span> },
          { key: 'trades', label: 'Closes' },
          { key: 'winRate', label: 'Win', render: (r) => fmtPct(r.winRate, 0) },
          { key: 'realized', label: 'Realized', render: (r) => fmtNum(r.realized), style: (r) => ({ color: pnlColor(r.realized) }) },
          { key: 'fees', label: 'Fees', render: (r) => fmtNum(r.fees) },
          { key: 'maxDd', label: 'Max DD', render: (r) => fmtNum(r.maxDd) },
          { key: 'equity', label: 'Equity', render: (r) => fmtNum(r.equity) },
        ]}
        rows={rows}
      />
    </Card>
  );
}
