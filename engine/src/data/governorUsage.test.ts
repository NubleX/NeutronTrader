import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGovernor, SourceCoolingError, type StateChange } from './governor.ts';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'gov-usage-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const OCT = Date.UTC(2026, 9, 9, 12, 0, 0);

function make(usagePath: string | null, start = OCT, caps = { solanatracker: 3 }) {
  let t = start;
  const calls: string[] = [];
  const gov = createGovernor({
    now: () => t,
    caps,
    usagePath,
    fetchImpl: async (url) => { calls.push(url); return new Response('{}', { status: 200 }); },
  });
  return { gov, calls, set: (v: number) => { t = v; }, advance: (ms: number) => { t += ms; } };
}

describe('monthly usage cap', () => {
  test('counts governed calls per source and reports cap', async () => {
    const h = make(null);
    await h.gov.governedFetch('solanatracker', 'u1');
    await h.gov.governedFetch('solanatracker', 'u2');
    await h.gov.governedFetch('gecko', 'u3');
    const u = h.gov.usage();
    expect(u.solanatracker).toEqual({ month: '2026-10', used: 2, cap: 3 });
    expect(u.gecko).toEqual({ month: '2026-10', used: 1, cap: null });
  });

  test('exhausted cap throws budget without a network call and fires the event', async () => {
    const h = make(null);
    const events: StateChange[] = [];
    h.gov.onStateChange((e) => events.push(e));
    for (let i = 0; i < 3; i++) {
      await h.gov.governedFetch('solanatracker', `u${i}`);
      h.advance(60_000);
    }
    expect(h.gov.canCall('solanatracker')).toBe(false);
    let err: unknown;
    try { await h.gov.governedFetch('solanatracker', 'blocked'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SourceCoolingError);
    expect((err as SourceCoolingError).reason).toBe('budget');
    expect((err as SourceCoolingError).retryInMs).toBe(3_600_000);
    expect(h.calls).not.toContain('blocked');
    expect(events.some((e) => e.source === 'solanatracker' && e.to === 'budget')).toBe(true);
  });

  test('counters reset when the month rolls over', async () => {
    const h = make(null);
    for (let i = 0; i < 3; i++) { await h.gov.governedFetch('solanatracker', `u${i}`); h.advance(60_000); }
    expect(h.gov.canCall('solanatracker')).toBe(false);
    h.set(Date.UTC(2026, 10, 1, 0, 0, 1));
    expect(h.gov.canCall('solanatracker')).toBe(true);
    expect(h.gov.usage().solanatracker).toEqual({ month: '2026-11', used: 0, cap: 3 });
  });

  test('persists on cap crossing and reloads; stale month is ignored', async () => {
    const path = join(dir, 'sub', 'usage.json');
    const a = make(path);
    for (let i = 0; i < 3; i++) { await a.gov.governedFetch('solanatracker', `u${i}`); a.advance(60_000); }
    expect(JSON.parse(readFileSync(path, 'utf8')).solanatracker.used).toBe(3);
    const b = make(path);
    expect(b.gov.usage().solanatracker.used).toBe(3);
    expect(b.gov.canCall('solanatracker')).toBe(false);
    const c = make(path, Date.UTC(2026, 10, 2));
    expect(c.gov.usage().solanatracker.used).toBe(0);
  });

  test('throttles writes to once per 10 seconds', async () => {
    const path = join(dir, 'usage.json');
    const h = make(path, OCT, { solanatracker: 100 });
    await h.gov.governedFetch('solanatracker', 'a');
    h.advance(1_000);
    await h.gov.governedFetch('solanatracker', 'b');
    expect(JSON.parse(readFileSync(path, 'utf8')).solanatracker.used).toBe(1);
    h.advance(10_000);
    await h.gov.governedFetch('solanatracker', 'c');
    expect(JSON.parse(readFileSync(path, 'utf8')).solanatracker.used).toBe(3);
  });

  test('corrupt file means zero usage', () => {
    const path = join(dir, 'usage.json');
    writeFileSync(path, '{not json');
    expect(make(path).gov.usage().solanatracker.used).toBe(0);
  });
});
