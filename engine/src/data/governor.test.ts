import { describe, expect, test } from 'bun:test';
import {
  createGovernor,
  formatSourceHealth,
  parseRetryAfterMs,
  SourceCoolingError,
  SourceHttpError,
  SOURCE_LIMITS,
  type StateChange,
} from './governor.ts';

function harness(limits = SOURCE_LIMITS) {
  let t = 1_000_000;
  const calls: string[] = [];
  let responder: (url: string) => Response = () => new Response('{}', { status: 200 });
  const gov = createGovernor({
    limits,
    now: () => t,
    fetchImpl: async (url) => {
      calls.push(url);
      return responder(url);
    },
  });
  return {
    gov,
    calls,
    advance: (ms: number) => { t += ms; },
    respond: (r: (url: string) => Response) => { responder = r; },
    setNow: (v: number) => { t = v; },
  };
}

const tight = { ...SOURCE_LIMITS, gecko: { perMin: 60, burst: 2 } };

describe('token bucket', () => {
  test('burst then budget error without touching the network', async () => {
    const h = harness(tight);
    await h.gov.governedFetch('gecko', 'u1');
    await h.gov.governedFetch('gecko', 'u2');
    await expect(h.gov.governedFetch('gecko', 'u3')).rejects.toBeInstanceOf(SourceCoolingError);
    expect(h.calls).toEqual(['u1', 'u2']);
  });

  test('refills at perMin and allows the next call', async () => {
    const h = harness(tight);
    await h.gov.governedFetch('gecko', 'u1');
    await h.gov.governedFetch('gecko', 'u2');
    h.advance(1000); // 60/min = 1 token per second
    await h.gov.governedFetch('gecko', 'u3');
    expect(h.calls).toHaveLength(3);
  });

  test('sources do not share budgets', async () => {
    const h = harness(tight);
    await h.gov.governedFetch('gecko', 'g1');
    await h.gov.governedFetch('gecko', 'g2');
    await h.gov.governedFetch('dexscreener', 'd1');
    expect(h.calls).toEqual(['g1', 'g2', 'd1']);
  });

  test('clock moving backwards never inflates tokens or breaks the bucket', async () => {
    const h = harness(tight);
    await h.gov.governedFetch('gecko', 'u1');
    h.setNow(0);
    await h.gov.governedFetch('gecko', 'u2');
    await expect(h.gov.governedFetch('gecko', 'u3')).rejects.toBeInstanceOf(SourceCoolingError);
  });
});

describe('429 cooldown', () => {
  test('perHost: a 429 cools only that host, silently', async () => {
    const h = harness();
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    h.respond((url) => (url.includes('rdap.org') ? new Response('', { status: 429, headers: { 'retry-after': '300' } }) : new Response('{}', { status: 200 })));
    await expect(h.gov.governedFetch('metadata', 'https://rdap.org/domain/a.com', undefined, { perHost: true })).rejects.toBeInstanceOf(SourceHttpError);
    await expect(h.gov.governedFetch('metadata', 'https://rdap.org/domain/b.com', undefined, { perHost: true })).rejects.toBeInstanceOf(SourceCoolingError);
    await h.gov.governedFetch('metadata', 'https://ipfs.io/ipfs/x', undefined, { perHost: true });
    expect(h.calls).toEqual(['https://rdap.org/domain/a.com', 'https://ipfs.io/ipfs/x']);
    expect(events.filter((e) => e.to === 'cooling')).toEqual([]);
    h.advance(300_001);
    h.respond(() => new Response('{}', { status: 200 }));
    await h.gov.governedFetch('metadata', 'https://rdap.org/domain/c.com', undefined, { perHost: true });
    expect(h.calls).toHaveLength(3);
  });

  test('honors Retry-After seconds and blocks calls until it expires', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429, headers: { 'retry-after': '7' } }));
    await expect(h.gov.governedFetch('gecko', 'u1')).rejects.toBeInstanceOf(SourceHttpError);
    h.respond(() => new Response('{}', { status: 200 }));
    h.advance(6_999);
    await expect(h.gov.governedFetch('gecko', 'u2')).rejects.toBeInstanceOf(SourceCoolingError);
    expect(h.calls).toEqual(['u1']);
    h.advance(2);
    await h.gov.governedFetch('gecko', 'u3');
    expect(h.calls).toEqual(['u1', 'u3']);
  });

  test('exponential 15s, 30s, 60s, 120s, 120s without Retry-After', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429 }));
    const expected = [15_000, 30_000, 60_000, 120_000, 120_000];
    for (const ms of expected) {
      await expect(h.gov.governedFetch('birdeye', 'u')).rejects.toBeInstanceOf(SourceHttpError);
      const err = await h.gov.governedFetch('birdeye', 'u').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SourceCoolingError);
      expect((err as SourceCoolingError).retryInMs).toBe(ms);
      h.advance(ms);
    }
  });

  test('strikes decay after more than 2 minutes without a 429', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429 }));
    for (const ms of [15_000, 30_000]) {
      await expect(h.gov.governedFetch('birdeye', 'u')).rejects.toBeInstanceOf(SourceHttpError);
      h.advance(ms);
    }
    h.advance(120_001);
    await expect(h.gov.governedFetch('birdeye', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    const err = await h.gov.governedFetch('birdeye', 'u').catch((e: unknown) => e);
    expect((err as SourceCoolingError).retryInMs).toBe(15_000);
  });

  test('a success between 429s does not reset escalation', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429 }));
    await expect(h.gov.governedFetch('gecko', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    h.advance(15_000);
    h.respond(() => new Response('{}', { status: 200 }));
    await h.gov.governedFetch('gecko', 'u');
    h.respond(() => new Response('', { status: 429 }));
    await expect(h.gov.governedFetch('gecko', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    const err = await h.gov.governedFetch('gecko', 'u').catch((e: unknown) => e);
    expect((err as SourceCoolingError).retryInMs).toBe(30_000);
  });

  test('garbage or HTTP-date Retry-After falls back to the exponential schedule', async () => {
    expect(parseRetryAfterMs('soon')).toBeNull();
    expect(parseRetryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
    expect(parseRetryAfterMs('-5')).toBeNull();
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('7')).toBe(7000);
    expect(parseRetryAfterMs('99999')).toBe(300_000);
    expect(parseRetryAfterMs('')).toBeNull();
    expect(parseRetryAfterMs('  ')).toBeNull();
    expect(parseRetryAfterMs('0x10')).toBeNull();
    expect(parseRetryAfterMs('1e3')).toBeNull();
    expect(parseRetryAfterMs('0')).toBeNull();
    expect(parseRetryAfterMs('0.0')).toBeNull();
    expect(parseRetryAfterMs('12')).toBe(12_000);
    expect(parseRetryAfterMs('1.5')).toBe(1500);
    const h = harness();
    h.respond(() => new Response('', { status: 429, headers: { 'retry-after': 'soon' } }));
    await expect(h.gov.governedFetch('gecko', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    const err = await h.gov.governedFetch('gecko', 'u').catch((e: unknown) => e);
    expect((err as SourceCoolingError).retryInMs).toBe(15_000);
  });

  test('concurrent 429s count as one strike', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429 }));
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) => h.gov.governedFetch('birdeye', `u${i}`)),
    );
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    const err = await h.gov.governedFetch('birdeye', 'next').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).retryInMs).toBe(15_000);
  });

  test('a late 429 with a shorter Retry-After never shortens an active cooldown', async () => {
    const h = harness();
    let n = 0;
    h.respond(() => new Response('', { status: 429, headers: { 'retry-after': n++ === 0 ? '60' : '5' } }));
    await Promise.allSettled([h.gov.governedFetch('gecko', 'a'), h.gov.governedFetch('gecko', 'b')]);
    const err = await h.gov.governedFetch('gecko', 'c').catch((e: unknown) => e);
    expect((err as SourceCoolingError).retryInMs).toBe(60_000);
  });

  test('Retry-After 0 is treated as unset so the source still cools', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429, headers: { 'retry-after': '0' } }));
    await expect(h.gov.governedFetch('gecko', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    const err = await h.gov.governedFetch('gecko', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).retryInMs).toBe(15_000);
  });

  test('a 429 on one source does not cool another', async () => {
    const h = harness();
    h.respond((u) => (u.startsWith('g') ? new Response('', { status: 429 }) : new Response('{}')));
    await expect(h.gov.governedFetch('gecko', 'g1')).rejects.toBeInstanceOf(SourceHttpError);
    await h.gov.governedFetch('dexscreener', 'd1');
    expect(h.gov.canCall('gecko')).toBe(false);
    expect(h.gov.canCall('dexscreener')).toBe(true);
  });
});

describe('other failures', () => {
  test('non-429 HTTP error throws SourceHttpError with status and does not cool', async () => {
    const h = harness();
    h.respond(() => new Response('nope', { status: 404 }));
    const err = await h.gov.governedFetch('gecko', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceHttpError);
    expect((err as SourceHttpError).status).toBe(404);
    expect(h.gov.canCall('gecko')).toBe(true);
  });

  test('timeout aborts the request', async () => {
    const gov = createGovernor({
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    await expect(gov.governedFetch('gecko', 'u', undefined, { timeoutMs: 20 })).rejects.toThrow('aborted');
  });

  test('timeout also covers a response body that never completes', async () => {
    const gov = createGovernor({
      fetchImpl: async (_url, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => controller.error(new Error('body aborted')));
          },
        });
        return new Response(stream, { status: 200 });
      },
    });
    await expect(gov.governedFetch('gecko', 'u', undefined, { timeoutMs: 20 })).rejects.toThrow('body aborted');
  });

  test('OK response is returned with readable body and original status', async () => {
    const h = harness();
    const payload = { a: 1, b: ['x'] };
    h.respond(() => new Response(JSON.stringify(payload), { status: 200, headers: { 'x-k': 'v' } }));
    const res = await h.gov.governedFetch('gecko', 'u');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-k')).toBe('v');
    expect(await res.json()).toEqual(payload);
  });

  test('empty OK body is returned without throwing', async () => {
    const h = harness();
    h.respond(() => new Response(null, { status: 204 }));
    const res = await h.gov.governedFetch('gecko', 'u');
    expect(res.status).toBe(204);
  });
});

describe('error body and cool()', () => {
  test('SourceHttpError.body carries the response snippet truncated to 200 chars', async () => {
    const h = harness();
    h.respond(() => new Response('x'.repeat(500), { status: 400 }));
    const err = await h.gov.governedFetch('birdeye', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceHttpError);
    expect((err as SourceHttpError).body).toBe('x'.repeat(200));
    expect((err as SourceHttpError).message).not.toContain('xxxx');
    h.respond(() => new Response('{"message":"quota"}', { status: 429 }));
    const err429 = await h.gov.governedFetch('gecko', 'u').catch((e: unknown) => e);
    expect((err429 as SourceHttpError).body).toBe('{"message":"quota"}');
  });

  test('cool() blocks the source, fires one ok->cooling event, leaves strikes alone', async () => {
    const h = harness();
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    h.gov.cool('birdeye', 3_600_000);
    h.gov.cool('birdeye', 1000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'birdeye', from: 'ok', to: 'cooling', cooldownMs: 3_600_000 });
    const err = await h.gov.governedFetch('birdeye', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).reason).toBe('cooling');
    expect((err as SourceCoolingError).retryInMs).toBe(3_600_000);
    expect(h.calls).toEqual([]);
    h.advance(3_600_001);
    h.respond(() => new Response('', { status: 429 }));
    await expect(h.gov.governedFetch('birdeye', 'u')).rejects.toBeInstanceOf(SourceHttpError);
    const next = await h.gov.governedFetch('birdeye', 'u').catch((e: unknown) => e);
    expect((next as SourceCoolingError).retryInMs).toBe(15_000);
  });
});

describe('budget events', () => {
  test('emits ok->budget once on starvation and budget->ok on a later success', async () => {
    const h = harness(tight);
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    await h.gov.governedFetch('gecko', 'u1');
    await h.gov.governedFetch('gecko', 'u2');
    await h.gov.governedFetch('gecko', 'u3').catch(() => undefined);
    await h.gov.governedFetch('gecko', 'u4').catch(() => undefined);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'gecko', from: 'ok', to: 'budget' });
    h.advance(1000);
    await h.gov.governedFetch('gecko', 'u5');
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ source: 'gecko', from: 'budget', to: 'ok' });
  });

  test('health() reports recovery when the budget refills', async () => {
    const h = harness(tight);
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    await h.gov.governedFetch('gecko', 'u1');
    await h.gov.governedFetch('gecko', 'u2');
    await h.gov.governedFetch('gecko', 'u3').catch(() => undefined);
    h.gov.health();
    expect(events).toHaveLength(1);
    h.advance(1000);
    h.gov.health();
    h.gov.health();
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ from: 'budget', to: 'ok' });
  });
});

describe('health and events', () => {
  test('state change fires once per transition', async () => {
    const h = harness();
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    h.respond(() => new Response('', { status: 429, headers: { 'retry-after': '10' } }));
    await h.gov.governedFetch('gecko', 'u').catch(() => undefined);
    await h.gov.governedFetch('gecko', 'u').catch(() => undefined);
    h.gov.health();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: 'gecko', from: 'ok', to: 'cooling' });
    h.advance(10_001);
    h.gov.health();
    h.gov.health();
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ source: 'gecko', from: 'cooling', to: 'ok' });
  });

  test('health reports state, budget and calls in the last minute', async () => {
    const h = harness(tight);
    await h.gov.governedFetch('gecko', 'u1');
    const hh = h.gov.health();
    expect(hh.gecko.state).toBe('ok');
    expect(hh.gecko.callsLastMin).toBe(1);
    expect(hh.gecko.budgetLeft).toBe(1);
    await h.gov.governedFetch('gecko', 'u2');
    expect(h.gov.health().gecko.state).toBe('budget');
  });

  test('formatSourceHealth is compact', () => {
    const h = harness(tight);
    expect(formatSourceHealth(h.gov.health(), tight)).toBe('GT ok 0/60  CG ok 0/25  DS ok 0/60  BE ok 0/30  ST ok 0/20  SX ok 0/6  TR ok 0/2  JU ok 0/40  RA ok 0/20  OR ok 0/20  ME ok 0/20  HL ok 0/600  MD ok 0/180  HY ok 0/40  DL ok 0/30  GP ok 0/20');
  });

  test('reset clears cooldowns and budgets', async () => {
    const h = harness();
    h.respond(() => new Response('', { status: 429 }));
    await h.gov.governedFetch('gecko', 'u').catch(() => undefined);
    expect(h.gov.canCall('gecko')).toBe(false);
    h.gov.reset();
    expect(h.gov.canCall('gecko')).toBe(true);
  });
});

describe('governor on/off switch', () => {
  test('a switched-off source refuses calls without fetching and reports off', async () => {
    let fetched = 0;
    const gov = createGovernor({ usagePath: null, fetchImpl: async () => {
      fetched++;
      return new Response('{}');
    } });
    gov.setEnabled('dexscreener', false);
    const err = await gov.governedFetch('dexscreener', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).reason).toBe('off');
    expect(fetched).toBe(0);
    expect(gov.health().dexscreener.state).toBe('off');
    expect(gov.isEnabled('dexscreener')).toBe(false);
    gov.setEnabled('dexscreener', true);
    await gov.governedFetch('dexscreener', 'u');
    expect(fetched).toBe(1);
  });
});
