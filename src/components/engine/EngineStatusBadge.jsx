// NeutronTrader - header badge: engine state, PAPER mode, optional launch engine module.

import { useEngineStatus } from '../../hooks/useEngine';
import { engineAvailable } from '../../services/engineService';

const COLORS = { up: '#6f9a64', starting: 'var(--gold-lit)', restarting: 'var(--gold-lit)', down: 'var(--red-lit)', stopped: 'var(--fg-2)' };

export function EngineStatusBadge() {
  const { host, pluginStatus } = useEngineStatus();
  if (!engineAvailable()) return null;
  const state = host?.state || 'starting';
  const plugin = pluginStatus?.state === 'running' ? pluginStatus.name : pluginStatus?.state === 'error' ? 'module error' : null;
  return (
    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '11px', whiteSpace: 'nowrap' }} title={host?.lastError || ''}>
      <span style={{ padding: '2px 6px', border: '1px solid var(--gold-lit)', color: 'var(--gold-lit)', borderRadius: '2px' }}>PAPER</span>
      <span style={{ color: COLORS[state] || 'var(--fg-2)' }}>engine {state}</span>
      {plugin && <span style={{ color: pluginStatus?.state === 'running' ? '#6f9a64' : 'var(--red-lit)' }}>{plugin}</span>}
    </div>
  );
}
