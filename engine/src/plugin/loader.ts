// NeutronTrader engine - loads and supervises an optional private plugin.

import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { CAPABILITIES, PLUGIN_API_VERSION, PLUGIN_ENTRY, type Capability, type EnginePlugin, type PluginContext, type PluginModule } from './contract.ts';

export type PluginState = 'none' | 'loaded' | 'running' | 'error';

export interface PluginStatus {
  state: PluginState;
  path: string | null;
  reason: string | null;
  id: string | null;
  name: string | null;
  version: string | null;
  capabilities: Capability[];
}

export type Importer = (file: string) => Promise<unknown>;

export async function loadPlugin(dir: string, importer: Importer = (f) => import(f)): Promise<{ plugin: EnginePlugin } | { reason: string }> {
  if (!isAbsolute(dir)) return { reason: 'the plugin path must be absolute' };
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) return { reason: `no folder at ${root}` };
  const entry = join(root, PLUGIN_ENTRY);
  if (!existsSync(entry)) return { reason: `${PLUGIN_ENTRY} not found in that folder (the checkout has no NeutronTrader plugin)` };
  let mod: unknown;
  try {
    mod = await importer(entry);
  } catch (e) {
    return { reason: `import failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  const create = (mod as Partial<PluginModule> | null)?.createPlugin;
  if (typeof create !== 'function') return { reason: 'the plugin does not export createPlugin()' };
  let plugin: EnginePlugin;
  try {
    plugin = create();
  } catch (e) {
    return { reason: `createPlugin() threw: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!plugin || typeof plugin !== 'object') return { reason: 'createPlugin() returned nothing' };
  if (plugin.apiVersion !== PLUGIN_API_VERSION) return { reason: `plugin API ${String(plugin.apiVersion)}, engine API ${PLUGIN_API_VERSION}` };
  if (typeof plugin.id !== 'string' || typeof plugin.start !== 'function' || typeof plugin.stop !== 'function' || typeof plugin.snapshot !== 'function') {
    return { reason: 'the plugin is missing id, start, stop or snapshot' };
  }
  if (!Array.isArray(plugin.capabilities) || !plugin.capabilities.every((c) => (CAPABILITIES as readonly string[]).includes(c))) {
    return { reason: 'the plugin declares unknown capabilities' };
  }
  return { plugin };
}

export class PluginHost {
  private plugin: EnginePlugin | null = null;
  private status_: PluginStatus = { state: 'none', path: null, reason: null, id: null, name: null, version: null, capabilities: [] };

  constructor(
    private readonly makeContext: () => PluginContext,
    private readonly importer?: Importer,
  ) {}

  status(): PluginStatus {
    return { ...this.status_, capabilities: [...this.status_.capabilities] };
  }

  has(cap: Capability): boolean {
    return this.status_.state === 'running' && this.status_.capabilities.includes(cap);
  }

  async load(dir: string): Promise<PluginStatus> {
    await this.stop();
    const r = await loadPlugin(dir, this.importer);
    if ('reason' in r) {
      this.plugin = null;
      this.status_ = { state: 'error', path: dir, reason: r.reason, id: null, name: null, version: null, capabilities: [] };
    } else {
      this.plugin = r.plugin;
      this.status_ = { state: 'loaded', path: dir, reason: null, id: r.plugin.id, name: r.plugin.name ?? r.plugin.id, version: r.plugin.version ?? null, capabilities: [...r.plugin.capabilities] };
    }
    return this.status();
  }

  async start(): Promise<PluginStatus> {
    if (!this.plugin) return this.status();
    if (this.status_.state === 'running') return this.status();
    try {
      await this.plugin.start(this.makeContext());
      this.status_ = { ...this.status_, state: 'running', reason: null };
    } catch (e) {
      this.status_ = { ...this.status_, state: 'error', reason: `start failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    return this.status();
  }

  async stop(): Promise<PluginStatus> {
    if (this.plugin && this.status_.state === 'running') {
      try {
        await this.plugin.stop();
      } catch {
        /* stopping is best effort */
      }
      this.status_ = { ...this.status_, state: 'loaded' };
    }
    return this.status();
  }

  async unload(): Promise<PluginStatus> {
    await this.stop();
    this.plugin = null;
    this.status_ = { state: 'none', path: null, reason: null, id: null, name: null, version: null, capabilities: [] };
    return this.status();
  }

  async snapshot(kind: string, params?: unknown): Promise<unknown> {
    if (!this.plugin || this.status_.state !== 'running') throw new Error('engine plugin not installed or not running');
    return await this.plugin.snapshot(kind, params);
  }

  async command(name: string, params: unknown): Promise<unknown> {
    if (!this.plugin || this.status_.state !== 'running') throw new Error('engine plugin not installed or not running');
    if (!this.plugin.command) throw new Error('the plugin takes no commands');
    return await this.plugin.command(name, params);
  }
}
