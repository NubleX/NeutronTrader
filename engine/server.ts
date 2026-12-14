// NeutronTrader engine - entry point. Started by Electron main
// (electron/engineHost.js) with NEUTRON_ENGINE_DATA set; speaks newline-
// delimited JSON RPC on stdin/stdout (src/neutron/rpc.ts). Paper only: nothing
// in the engine holds a signing key or places an order.

import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

// stdout carries the protocol: route every console write to stderr first.
const toErr = (...a: unknown[]): void => console.error(...a);
console.log = toErr;
console.info = toErr;
console.warn = toErr;
console.debug = toErr;

const dataDir = resolve(process.env.NEUTRON_ENGINE_DATA ?? '');
if (!process.env.NEUTRON_ENGINE_DATA) {
  console.error('NEUTRON_ENGINE_DATA is not set');
  process.exit(2);
}
mkdirSync(resolve(dataDir, 'data'), { recursive: true });
// The ported modules keep their default relative paths (data/*.sqlite, data/governorUsage.json):
// running from the data folder puts all of them there. Import them only after the chdir.
process.chdir(dataDir);

const { createEngine, ENGINE_VERSION } = await import('./src/neutron/methods.ts');
const { pushLine } = await import('./src/neutron/rpc.ts');

const write = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const engine = createEngine({
  dataDir,
  emit: (event, data) => write(pushLine(event, data)),
  log: (msg) => console.error(`[plugin] ${msg}`),
});

// Requests still being answered; shutdown waits for them (at most DRAIN_MS) so no reply is dropped.
const inFlight = new Set<Promise<void>>();
const DRAIN_MS = 2_000;

let shuttingDown = false;
const shutdown = async (code: number): Promise<never> => {
  if (!shuttingDown) {
    shuttingDown = true;
    await Promise.race([Promise.allSettled([...inFlight]), Bun.sleep(DRAIN_MS)]);
    await engine.shutdown().catch(() => undefined);
  }
  process.exit(code);
};
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGINT', () => void shutdown(0));

write(pushLine('engine:ready', { version: ENGINE_VERSION, pid: process.pid, dataDir }));

// One line, one request; requests run concurrently so a slow quote never blocks a paper step.
for await (const line of console) {
  const job = engine.server.handleLine(line).then((out) => {
    if (out !== null) write(out);
  });
  inFlight.add(job);
  void job.finally(() => inFlight.delete(job));
}
await shutdown(0);
