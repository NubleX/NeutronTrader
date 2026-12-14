// NeutronTrader - Expandable help tooltip

import { useState } from 'react';

export default function HelpIcon({ text }) {
  const [open, setOpen] = useState(false);

  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', marginLeft: '6px' }}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        title="Click for help"
        style={{
          width: '18px', height: '18px', borderRadius: '50%',
          border: '1px solid rgba(168, 130, 58, 0.2)', background: 'var(--obsidian)', color: 'var(--fg-2)',
          fontSize: '11px', cursor: 'pointer', lineHeight: 1, padding: 0,
        }}
      >
        ?
      </button>
      {open && (
        <span style={{
          display: 'block', marginTop: '6px', padding: '8px 10px',
          background: 'var(--walnut)', border: '1px solid rgba(168, 130, 58, 0.38)', borderRadius: '2px',
          fontSize: '12px', color: 'var(--fg-2)', maxWidth: '320px', lineHeight: 1.4,
        }}>
          {text}
        </span>
      )}
    </span>
  );
}
