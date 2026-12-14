import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { tokenOverview, ohlcv, birdeyeEndpointAvailable, __resetBirdeyeCooldownsForTests } from './birdeye.ts';
import { governor, SourceCoolingError } from './governor.ts';

let originalFetch: typeof fetch;
let originalKey: string | undefined;
let calls = 0;

function mockFetch(impl: () => Response): void {
  calls = 0;
  globalThis.fetch = (() => {
    calls++;
    return Promise.resolve(impl());
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalKey = process.env.BIRDEYE_API_KEY;
  process.env.BIRDEYE_API_KEY = 'x';
  governor.reset();
  __resetBirdeyeCooldownsForTests();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.BIRDEYE_API_KEY;
  else process.env.BIRDEYE_API_KEY = originalKey;
  governor.reset();
});

describe('birdeye quota cooldown', () => {
  it('cools only the quota-hit endpoint; the cooled path makes no network request', async () => {
    mockFetch(() => new Response('{"success":false,"message":"Compute units usage limit exceeded"}', { status: 400 }));
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 400/);
    const err = await tokenOverview('m').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).retryInMs).toBeGreaterThan(3_500_000);
    expect(calls).toBe(1);
    expect(birdeyeEndpointAvailable('/defi/token_overview')).toBe(false);
    expect(birdeyeEndpointAvailable('/defi/ohlcv')).toBe(true);
    expect(governor.canCall('birdeye')).toBe(true);
  });

  it('another endpoint still reaches the network after one is cooled', async () => {
    mockFetch(() => new Response('{"success":false,"message":"Compute units usage limit exceeded"}', { status: 400 }));
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 400/);
    mockFetch(() => new Response('{"data":{"items":[]}}', { status: 200 }));
    expect(await ohlcv('m', '1m', 0, 60)).toEqual([]);
    expect(calls).toBe(1);
  });

  it('does not cool on a 400 with an unrelated body', async () => {
    mockFetch(() => new Response('{"success":false,"message":"invalid address"}', { status: 400 }));
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 400/);
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 400/);
    expect(calls).toBe(2);
  });

  it('does not cool on a 404', async () => {
    mockFetch(() => new Response('quota exceeded', { status: 404 }));
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 404/);
    await expect(tokenOverview('m')).rejects.toThrow(/HTTP 404/);
    expect(calls).toBe(2);
  });
});
