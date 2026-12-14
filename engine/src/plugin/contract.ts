// NeutronTrader engine - the contract a private strategy plugin implements.
//
// Extra engine modules (for example a Solana launch engine) can live outside this repository. A module folder
// exports createPlugin() from <folder>/src/neutron/plugin.ts; the engine imports it at runtime once the user
// picks that folder under Exchanges > Engine and confirms. Modules are paper only: the host never hands them a
// signing key.

import type { Governor } from '../data/governor.ts';

export const PLUGIN_API_VERSION = 1;
export const PLUGIN_ENTRY = 'src/neutron/plugin.ts';

export type Capability = 'launches' | 'walletIntel' | 'variants';
export const CAPABILITIES: readonly Capability[] = ['launches', 'walletIntel', 'variants'];

export interface PluginContext {
  dataDir: string; // absolute folder the plugin writes to (also the engine's working directory)
  apiKey(name: string): string | null; // keys the user stored in NeutronTrader (helius, birdeye, ...); read-only
  emit(event: string, data: unknown): void; // reaches the renderer as engine event `plugin:<event>`
  log(message: string): void; // engine stderr
  governor: Governor; // the engine's rate governor, for plugins that want to share its budgets
}

export interface EnginePlugin {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  capabilities: Capability[];
  start(ctx: PluginContext): Promise<void>;
  stop(): Promise<void>;
  // Read-only views: 'launches', 'rides', 'journal', 'wallets', 'stats', ... (whatever capabilities promise).
  snapshot(kind: string, params?: unknown): unknown | Promise<unknown>;
  // Optional actions ('wallet.score', 'launches.setVenue', ...). Paper only.
  command?(name: string, params: unknown): unknown | Promise<unknown>;
}

export interface PluginModule {
  createPlugin(): EnginePlugin;
}
