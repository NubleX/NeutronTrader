// NeutronTrader - host for the Bun engine sidecar (engine/server.ts).
//
// Spawns the engine, talks newline-delimited JSON RPC over its stdin/stdout
// (no port is opened), restarts it with backoff if it dies, and forwards its
// push events to the renderer. Only methods on ENGINE_METHODS can be called
// from the renderer; main.js registers one ipcMain handler per entry.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { EventEmitter } = require('events');

// Renderer-callable engine methods: IPC channel `engine:<method>` -> engine RPC `<method>`.
const ENGINE_METHODS = [
  'engine.ping', 'engine.status',
  'paper.start', 'paper.step', 'paper.stop', 'paper.list', 'paper.variants',
  'report.performance', 'report.tradebook',
  'ta.rules', 'ta.signal', 'ta.indicators',
  'routes.chains', 'routes.quote',
  'carry.scan', 'carry.history',
  'market.trending', 'market.mint', 'market.arb',
  'plugin.status', 'plugin.start', 'plugin.stop', 'plugin.unload', 'plugin.snapshot', 'plugin.command',
];

// API keys the engine may use for market data and route quotes. Stored in the
// key vault (OS keyring via safeStorage) and handed to the engine in memory.
const ENGINE_KEY_NAMES = ['helius', 'birdeye', 'across', 'coingecko', 'jupiter', 'solanatracker'];

const CALL_TIMEOUT_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;

class EngineHost extends EventEmitter {
  constructor({ app, keyVault, storageService }) {
    super();
    this.app = app;
    this.keyVault = keyVault;
    this.storageService = storageService;
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.state = 'stopped'; // stopped | starting | up | restarting | down
    this.lastError = null;
    this.restarts = 0;
    this.backoffMs = 1000;
    this.stopping = false;
    this.restartTimer = null;
    this.launching = false;
    this.runtime = null;
  }

  // Dev: `bun engine/server.ts` from the repo. Packaged: the compiled binary in resources, except when a
  // strategy plugin folder is set: a compiled Bun binary cannot resolve the plugin's own node_modules, so the
  // bundled engine (resources/engine/server.js) runs on the system Bun instead (a plugin checkout needs Bun anyway).
  command(pluginPath) {
    const bun = process.env.BUN_BIN || findBun();
    if (this.app.isPackaged) {
      const src = path.join(process.resourcesPath, 'engine', 'server.js');
      if (pluginPath && bun !== 'bun' && fs.existsSync(src)) {
        return { cmd: bun, args: [src], cwd: path.dirname(src), runtime: 'bun (plugin)' };
      }
      const bin = path.join(process.resourcesPath, 'engine', process.platform === 'win32' ? 'neutron-engine.exe' : 'neutron-engine');
      return { cmd: bin, args: [], cwd: path.dirname(bin), runtime: 'compiled' };
    }
    const repo = path.join(__dirname, '..');
    return { cmd: bun, args: [path.join(repo, 'engine', 'server.ts')], cwd: path.join(repo, 'engine'), runtime: 'bun (dev)' };
  }

  dataDir() {
    return path.join(this.app.getPath('userData'), 'engine');
  }

  status() {
    return {
      state: this.state,
      pid: this.child ? this.child.pid : null,
      restarts: this.restarts,
      runtime: this.runtime || null,
      lastError: this.lastError,
      dataDir: this.dataDir(),
    };
  }

  async start() {
    if (this.child || this.launching) return;
    this.launching = true;
    this.stopping = false;
    this.setState(this.restarts > 0 ? 'restarting' : 'starting');
    let pluginPath = null;
    try {
      pluginPath = await this.storageService.getSetting('engine_plugin_path', null);
    } catch { /* no plugin */ }
    this.launching = false;
    if (this.stopping || this.child) return;
    const { cmd, args, cwd, runtime } = this.command(pluginPath);
    this.runtime = runtime;
    fs.mkdirSync(this.dataDir(), { recursive: true });
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NEUTRON_ENGINE_DATA: this.dataDir() },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      this.fail(`could not start the engine: ${e.message}`);
      return;
    }
    this.child = child;

    readline.createInterface({ input: child.stdout }).on('line', (line) => this.onLine(line));
    readline.createInterface({ input: child.stderr }).on('line', (line) => console.log(`[engine] ${line}`));

    child.on('error', (e) => {
      const message = e.code === 'ENOENT' ? `engine runtime not found (${cmd}); install Bun or set BUN_BIN` : e.message;
      if (child.pid === undefined) {
        // The process never started, and Node may emit no 'exit' after a spawn error: clean up and retry here.
        this.lastError = message;
        console.error(`[engine] ${message}`);
        if (this.child === child) this.child = null;
        this.rejectAll(new Error(message));
        if (!this.stopping) this.scheduleRestart();
        return;
      }
      this.fail(message);
    });
    child.on('exit', (code, signal) => {
      this.child = null;
      this.rejectAll(new Error('engine exited'));
      if (this.stopping) {
        this.setState('stopped');
        return;
      }
      this.lastError = `engine exited (${signal || code})`;
      this.scheduleRestart();
    });
  }

  fail(message) {
    this.lastError = message;
    console.error(`[engine] ${message}`);
    if (this.child) {
      try { this.child.kill('SIGKILL'); } catch { /* already gone */ }
    } else {
      this.scheduleRestart();
    }
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    this.setState('down');
    const wait = this.backoffMs;
    this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.restarts++;
      this.start();
    }, wait);
  }

  async onReady(data) {
    this.backoffMs = 1000;
    this.lastError = null;
    this.setState('up');
    console.log(`[engine] ready v${data && data.version} pid ${data && data.pid}`);
    try {
      await this.pushKeys();
      const pluginPath = await this.storageService.getSetting('engine_plugin_path', null);
      if (pluginPath) {
        const st = await this.call('plugin.load', { path: pluginPath });
        if (st && st.state === 'loaded') await this.call('plugin.start', {});
      }
    } catch (e) {
      console.warn('[engine] post-start setup failed:', e.message);
    }
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.warn('[engine] non-JSON line on stdout ignored');
      return;
    }
    if (msg && typeof msg.event === 'string') {
      if (msg.event === 'engine:ready') this.onReady(msg.data);
      this.emit('push', msg.event, msg.data);
      return;
    }
    const entry = msg && this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) {
      const err = new Error(msg.error.message || 'engine error');
      err.code = msg.error.code;
      entry.reject(err);
    } else {
      entry.resolve(msg.result);
    }
  }

  call(method, params = {}, timeoutMs = CALL_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this.child || this.state !== 'up') {
        reject(new Error(`engine is ${this.state}`));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`engine call ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  rejectAll(err) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  async pushKeys() {
    const keys = {};
    for (const name of ENGINE_KEY_NAMES) {
      keys[name] = (await this.keyVault.getSecret(`engine_key_${name}`)) || null;
    }
    return this.call('engine.setKeys', { keys });
  }

  async storeKey(name, value) {
    if (!ENGINE_KEY_NAMES.includes(name)) throw new Error(`unknown key ${name}`);
    if (value) await this.keyVault.storeSecret(`engine_key_${name}`, String(value).trim());
    else await this.keyVault.deleteSecret(`engine_key_${name}`);
    if (this.state === 'up') await this.pushKeys();
    return this.keyNames();
  }

  async keyNames() {
    const out = {};
    for (const name of ENGINE_KEY_NAMES) out[name] = Boolean(await this.keyVault.getSecret(`engine_key_${name}`));
    return out;
  }

  // Remember the private plugin folder and load it now.
  async setPluginPath(dir) {
    const clean = dir ? String(dir).trim() : '';
    await this.storageService.saveSetting('engine_plugin_path', clean || null);
    if (!clean) return this.call('plugin.unload', {});
    if (this.runtime === 'compiled') {
      // The compiled binary cannot import a plugin: restart on the system Bun; onReady loads the plugin.
      if (this.command(clean).runtime === 'compiled') throw new Error('a strategy plugin needs Bun installed (https://bun.sh) or BUN_BIN set');
      this.restartNow();
      return { state: 'loaded', path: clean, reason: 'engine restarting on Bun to load the plugin', capabilities: [] };
    }
    const st = await this.call('plugin.load', { path: clean });
    if (st && st.state === 'loaded') return this.call('plugin.start', {});
    return st;
  }

  async getPluginPath() {
    return this.storageService.getSetting('engine_plugin_path', null);
  }

  restartNow() {
    this.stop();
    const wait = () => {
      if (this.child) {
        setTimeout(wait, 100);
        return;
      }
      this.restarts++;
      this.start();
    };
    setTimeout(wait, 100);
  }

  setState(state) {
    this.state = state;
    this.emit('push', 'engine:state', this.status());
  }

  stop() {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.child) {
      try {
        this.child.stdin.end();
        this.child.kill('SIGTERM');
      } catch { /* already gone */ }
    }
  }
}

function findBun() {
  const home = process.env.HOME || '';
  const candidates = [path.join(home, '.bun', 'bin', 'bun'), '/usr/local/bin/bun', '/usr/bin/bun'];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch { /* keep looking */ }
  }
  return 'bun';
}

module.exports = { EngineHost, ENGINE_METHODS, ENGINE_KEY_NAMES };
