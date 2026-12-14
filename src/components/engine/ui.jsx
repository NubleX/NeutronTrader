// NeutronTrader - small shared pieces for the engine panels.

export const selectStyle = { width: '100%', padding: '8px', background: 'var(--card-bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '2px' };
export const thStyle = { textAlign: 'left', padding: '6px 8px', color: 'var(--text-light)', fontWeight: 'normal', fontSize: '12px', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
export const tdStyle = { padding: '5px 8px', borderBottom: '1px solid var(--border)', fontSize: '14px', whiteSpace: 'nowrap' };

export function Card({ title, right, children, style }) {
  return (
    <div className="card" style={{ padding: '16px', marginBottom: '16px', ...style }}>
      {(title || right) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
          {title && <h3 style={{ fontSize: '16px', margin: 0 }}>{title}</h3>}
          {right}
        </div>
      )}
      {children}
    </div>
  );
}

export function Table({ columns, rows, empty = 'Nothing yet', maxHeight = 320, rowKey }) {
  if (!rows || rows.length === 0) return <div style={{ color: 'var(--text-light)', fontSize: '14px' }}>{empty}</div>;
  return (
    <div style={{ maxHeight, overflow: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>{columns.map((c) => <th key={c.key} style={thStyle}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r, i) : i}>
              {columns.map((c) => (
                <td key={c.key} style={{ ...tdStyle, ...(c.style ? c.style(r) : {}) }}>{c.render ? c.render(r) : r[c.key] ?? '-'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ErrorLine({ error }) {
  return error ? <div style={{ color: 'var(--red-lit)', fontSize: '14px', marginTop: '8px' }}>{error}</div> : null;
}

export function Badge({ children, color = 'var(--fg-2)' }) {
  return (
    <span style={{ fontSize: '12px', padding: '2px 6px', borderRadius: '2px', border: `1px solid ${color}`, color, marginLeft: '6px', whiteSpace: 'nowrap' }}>
      {children}
    </span>
  );
}

export function SubTabs({ tabs, active, onChange }) {
  return (
    <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', borderBottom: '1px solid var(--border)' }}>
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          style={{ background: 'none', border: 'none', borderBottom: active === t.id ? '2px solid var(--primary)' : '2px solid transparent', color: active === t.id ? 'var(--text)' : 'var(--text-light)', fontWeight: active === t.id ? 600 : 400, padding: '8px 12px', cursor: 'pointer' }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
