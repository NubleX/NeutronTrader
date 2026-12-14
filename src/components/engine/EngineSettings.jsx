// NeutronTrader - Engine settings on the Exchanges tab: engine status, the optional Solana launch engine
// module folder, and optional market-data keys (stored in the OS-keyring vault, sent to the engine in memory).

import { useEffect, useState } from 'react';
import { engine, engineAvailable, plugin } from '../../services/engineService';
import { useEngineStatus } from '../../hooks/useEngine';
import { Card, ErrorLine } from './ui';

const KEY_HELP = {
  helius: 'Helius: faster Solana launch reads (optional; public RPC works without it)',
  birdeye: 'Birdeye: extra market-data peer for mint lookups',
  across: 'Across: route quotes from the Across V5 API',
  coingecko: 'CoinGecko: higher rate limits',
  jupiter: 'Jupiter: price peer',
  solanatracker: 'SolanaTracker: discovery peer',
};

export function EngineSettings() {
  const { host, pluginStatus } = useEngineStatus();
  const [path, setPath] = useState('');
  const [keys, setKeys] = useState({});
  const [drafts, setDrafts] = useState({});
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!engineAvailable()) return;
    plugin.getPath().then((p) => setPath(p || '')).catch(() => {});
    engine.listKeys().then(setKeys).catch(() => {});
  }, []);

  if (!engineAvailable()) return null;

  const run = async (fn, ok) => {
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setError(e.message);
    }
  };

  const choose = async () => {
    const dir = await plugin.chooseFolder().catch(() => null);
    if (dir) setPath(dir);
  };

  const saveKey = (name) =>
    run(async () => {
      setKeys(await engine.setKey(name, drafts[name] || null));
      setDrafts((d) => ({ ...d, [name]: '' }));
    }, `${name} key ${drafts[name] ? 'saved' : 'removed'}`);

  return (
    <Card title="Engine (paper only)" right={<button className="clear-button" onClick={() => run(engine.restart, 'engine restarting')}>Restart engine</button>}>
      <div style={{ fontSize: '12px', color: 'var(--text)', marginBottom: '12px' }}>
        Sidecar: <b>{host?.state || '-'}</b>{host?.restarts ? `, ${host.restarts} restarts` : ''}{host?.lastError ? ` - ${host.lastError}` : ''}
        <div style={{ color: 'var(--text-light)' }}>Data folder: {host?.dataDir || '-'}</div>
      </div>

      <div className="form-group">
        <label>Solana launch engine module (folder)</label>
        <div style={{ display: 'flex', gap: '8px' }}>
          <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/absolute/path/to/module" style={{ flex: 1 }} />
          <button className="clear-button" onClick={choose}>Browse</button>
          <button className="primary-btn" onClick={() => run(() => plugin.setPath(path), path ? 'module loaded' : 'module removed')}>{path ? 'Load' : 'Remove'}</button>
        </div>
        <div style={{ fontSize: '11px', color: pluginStatus?.state === 'error' ? 'var(--red-lit)' : 'var(--fg-2)', marginTop: '4px' }}>
          {pluginStatus?.state === 'running' && `${pluginStatus.name} ${pluginStatus.version || ''} running`}
          {pluginStatus?.state === 'error' && pluginStatus.reason}
          {(!pluginStatus || pluginStatus.state === 'none') && 'Not installed: Solana > Launches and Wallet intel stay off. Market data, routes and carry work without it.'}
        </div>
      </div>

      <div className="form-group">
        <label>Market-data keys (optional)</label>
        {Object.keys(KEY_HELP).map((name) => (
          <div key={name} style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ width: '110px', fontSize: '12px' }} title={KEY_HELP[name]}>{name}{keys[name] ? ' (set)' : ''}</span>
            <input type="password" autoComplete="off" value={drafts[name] || ''} placeholder={keys[name] ? 'stored - type to replace' : KEY_HELP[name]}
              onChange={(e) => setDrafts((d) => ({ ...d, [name]: e.target.value }))} style={{ flex: 1 }} />
            <button className="clear-button" onClick={() => saveKey(name)}>{drafts[name] ? 'Save' : 'Clear'}</button>
          </div>
        ))}
      </div>
      {msg && <div style={{ color: '#6f9a64', fontSize: '12px' }}>{msg}</div>}
      <ErrorLine error={error} />
    </Card>
  );
}
