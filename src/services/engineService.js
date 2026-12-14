// NeutronTrader - renderer wrapper for the Bun engine sidecar (window.electronAPI.engine & co).
// Every function resolves to the data or throws an Error with the engine's message.

const api = () => (typeof window !== 'undefined' ? window.electronAPI : null);

export const engineAvailable = () => Boolean(api()?.engine);

async function unwrap(promise) {
  const res = await promise;
  if (!res || !res.success) throw new Error(res?.error || 'engine unavailable');
  return res.data;
}

const need = () => {
  const a = api();
  if (!a?.engine) throw new Error('Engine features need the desktop app');
  return a;
};

export const engine = {
  status: () => unwrap(need().engine.status()),
  hostStatus: () => unwrap(need().engine.hostStatus()),
  restart: () => unwrap(need().engine.restart()),
  listKeys: () => unwrap(need().engine.listKeys()),
  setKey: (name, value) => unwrap(need().engine.setKey(name, value)),
  onEvent: (cb) => (api()?.engine ? api().engine.onEvent(cb) : () => {}),
};

export const paper = {
  startBot: (cfg) => unwrap(need().paper.startBot(cfg)),
  stopBot: (id) => unwrap(need().paper.stopBot(id)),
  listBots: () => unwrap(need().paper.listBots()),
  sessions: () => unwrap(need().paper.sessions()),
  variants: () => unwrap(need().paper.variants()),
  performance: (params) => unwrap(need().paper.performance(params || {})),
  tradebook: (params) => unwrap(need().paper.tradebook(params || {})),
};

export const routes = {
  chains: () => unwrap(need().routes.chains()),
  quote: (params) => unwrap(need().routes.quote(params)),
};

export const carry = {
  scan: (params) => unwrap(need().carry.scan(params || {})),
  history: (params) => unwrap(need().carry.history(params)),
};

export const solana = {
  trending: (params) => unwrap(need().solana.trending(params || {})),
  mint: (mint) => unwrap(need().solana.mint({ mint })),
  arb: (mint) => unwrap(need().solana.arb({ mint })),
};

export const plugin = {
  status: () => unwrap(need().plugin.status()),
  start: () => unwrap(need().plugin.start()),
  stop: () => unwrap(need().plugin.stop()),
  snapshot: (kind, params) => unwrap(need().plugin.snapshot({ kind, params })),
  command: (name, params) => unwrap(need().plugin.command({ name, params })),
  getPath: () => unwrap(need().plugin.getPath()),
  setPath: (dir) => unwrap(need().plugin.setPath(dir)),
  chooseFolder: () => unwrap(need().plugin.chooseFolder()),
};

export const fmtNum = (n, d = 2) => (n == null || !Number.isFinite(Number(n)) ? '-' : Number(n).toFixed(d));
export const fmtPct = (n, d = 2) => (n == null || !Number.isFinite(Number(n)) ? '-' : `${Number(n).toFixed(d)}%`);
export const fmtUsd = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return '-';
  const v = Number(n);
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${v.toFixed(2)}`;
};
export const short = (s, n = 6) => (s && s.length > n * 2 + 1 ? `${s.slice(0, n)}..${s.slice(-4)}` : s || '-');
export const pnlColor = (n) => (n > 0 ? '#6f9a64' : n < 0 ? 'var(--red-lit)' : 'var(--text-light)');
