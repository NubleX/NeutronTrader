// NeutronTrader - header badge: engine state, PAPER mode, optional launch engine module.

import { useEngineStatus } from '../../hooks/useEngine';
import { engineAvailable } from '../../services/engineService';

const COLORS = { up: '#4caf50', starting: '#ffb300', restarting: '#ffb300', down: '#f44336', stopped: '#888' };

export function EngineStatusBadge() {
  const { host, pluginStatus } = useEngineStatus();
  if (!engineAvailable()) return null;
  const state = host?.state || 'starting';
  const plugin = pluginStatus?.state === 'running' ? pluginStatus.name : pluginStatus?.state === 'error' ? 'module error' : null;
  return (
    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '11px', whiteSpace: 'nowrap' }} title={host?.lastError || ''}>
      <span style={{ padding: '2px 6px', border: '1px solid #ffb300', color: '#ffb300', borderRadius: '3px' }}>PAPER</span>
      <span style={{ color: COLORS[state] || '#888' }}>engine {state}</span>
      {plugin && <span style={{ color: pluginStatus?.state === 'running' ? '#4caf50' : '#f44336' }}>{plugin}</span>}
    </div>
  );
}
