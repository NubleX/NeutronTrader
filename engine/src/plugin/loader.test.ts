import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGovernor } from '../data/governor.ts';
import { PLUGIN_API_VERSION, type EnginePlugin } from './contract.ts';
import { PluginHost, loadPlugin } from './loader.ts';

const root = mkdtempSync(join(tmpdir(), 'nt-plugin-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const checkout = (name: string): string => {
  const dir = join(root, name);
  mkdirSync(join(dir, 'src', 'neutron'), { recursive: true });
  writeFileSync(join(dir, 'src', 'neutron', 'plugin.ts'), '// stub, the importer is mocked\n');
  return dir;
};

const good = (over: Partial<EnginePlugin> = {}): EnginePlugin => ({
  id: 'demo',
  name: 'Demo',
  version: '0.0.1',
  apiVersion: PLUGIN_API_VERSION,
  capabilities: ['launches'],
  start: async () => {},
  stop: async () => {},
  snapshot: (kind) => ({ kind }),
  ...over,
});

const ctx = () => ({ dataDir: root, apiKey: () => null, emit: () => {}, log: () => {}, governor: createGovernor({ usagePath: null }) });

describe('loadPlugin', () => {
  test('rejects relative paths, missing folders and checkouts without an entry', async () => {
    expect(await loadPlugin('relative/path')).toEqual({ reason: 'the plugin path must be absolute' });
    expect('reason' in (await loadPlugin(join(root, 'missing')))).toBe(true);
    mkdirSync(join(root, 'empty'));
    expect(((await loadPlugin(join(root, 'empty'))) as { reason: string }).reason).toContain('not found');
  });
  test('rejects a wrong API version, a missing factory and unknown capabilities', async () => {
    const dir = checkout('bad');
    expect(((await loadPlugin(dir, async () => ({}))) as { reason: string }).reason).toContain('createPlugin');
    expect(((await loadPlugin(dir, async () => ({ createPlugin: () => good({ apiVersion: 99 }) }))) as { reason: string }).reason).toContain('API 99');
    expect(((await loadPlugin(dir, async () => ({ createPlugin: () => good({ capabilities: ['sign' as 'launches'] }) }))) as { reason: string }).reason).toContain('capabilities');
    expect(((await loadPlugin(dir, async () => { throw new Error('syntax'); })) as { reason: string }).reason).toContain('syntax');
  });
  test('loads a valid plugin', async () => {
    const r = await loadPlugin(checkout('ok'), async () => ({ createPlugin: () => good() }));
    expect('plugin' in r && r.plugin.id).toBe('demo');
  });
});

describe('PluginHost', () => {
  test('load, start, snapshot, stop, unload', async () => {
    const host = new PluginHost(ctx, async () => ({ createPlugin: () => good() }));
    expect(host.status().state).toBe('none');
    await expect(host.snapshot('launches')).rejects.toThrow();
    expect((await host.load(checkout('run'))).state).toBe('loaded');
    expect((await host.start()).state).toBe('running');
    expect(host.has('launches')).toBe(true);
    expect(host.has('walletIntel')).toBe(false);
    expect(await host.snapshot('launches')).toEqual({ kind: 'launches' });
    await expect(host.command('x', {})).rejects.toThrow('no commands');
    expect((await host.stop()).state).toBe('loaded');
    expect((await host.unload()).state).toBe('none');
  });
  test('a throwing start leaves the host in error with the reason', async () => {
    const host = new PluginHost(ctx, async () => ({ createPlugin: () => good({ start: async () => { throw new Error('no rpc'); } }) }));
    await host.load(checkout('throws'));
    const s = await host.start();
    expect(s.state).toBe('error');
    expect(s.reason).toContain('no rpc');
  });
});
