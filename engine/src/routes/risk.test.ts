import { describe, expect, test } from 'bun:test';
import type { TokenSecurity } from './risk.ts';
import hacksRaw from './fixtures/hacks.json';
import { bestSafe, incidentPoints, levelOf, parseHacks, routeRisk, type Hack, type Risk } from './risk.ts';
import type { RouteQuote } from './routes.ts';

const hacks = parseHacks(hacksRaw); // real DefiLlama rows, cut 2026-11-15
const NOW = Date.parse('2026-11-15T00:00:00Z') / 1000;

const quote = (over: Partial<RouteQuote>): RouteQuote => ({
  source: 'relay', tool: 'relay', from: 'base', to: 'arbitrum', sizeUsd: 1000, inUsd: 1000, outUsd: 999.8, costBps: 2,
  gasUsd: null, nativeFee: null, etaSec: 5, quotedAt: NOW * 1000, ...over,
});

const token = (over: Partial<TokenSecurity>): TokenSecurity => ({
  token: '0xabc', honeypot: false, buyTaxPct: 0, sellTaxPct: 0, mintable: false, ownerChangeBalance: false,
  hiddenOwner: false, cannotSellAll: false, openSource: true, raw: '{}', ...over,
});

describe('parseHacks', () => {
  test('reads the fixture and drops malformed rows', () => {
    expect(hacks.length).toBe(11);
    expect(parseHacks([{ name: 'x' }, null, 'y'])).toEqual([]);
    expect(parseHacks({})).toEqual([]);
    const across = hacks.filter((h) => h.name === 'Across');
    expect(across.map((h) => h.technique).sort()).toEqual(['DNS Hijack', 'Spoofed Event Log']);
  });
});

describe('incidentPoints', () => {
  const h: Hack = { date: NOW, name: 'X', classification: 'Bridge & Cross-Chain', technique: 'Forged Proof', amountUsd: 1e7, bridgeHack: true };
  test('halves every year', () => {
    expect(incidentPoints({ ...h, date: NOW - 365 * 86_400 }, NOW)).toBeCloseTo(incidentPoints(h, NOW) / 2, 6);
  });
  test('an off-chain incident weighs less than a contract one of the same size', () => {
    expect(incidentPoints({ ...h, classification: 'Frontend & Infrastructure', technique: 'DNS Hijack' }, NOW)).toBeLessThan(incidentPoints(h, NOW));
  });
});

describe('routeRisk', () => {
  test('an intent bridge with no record is low, and says the list has gaps', () => {
    const r = routeRisk(quote({}), hacks, NOW);
    expect(r).toMatchObject({ score: 10, level: 'low' });
    expect(r.reasons.at(-1)).toContain('gaps');
  });
  test('Across carries its July exploit and the DNS hijack of 2026-11-10', () => {
    const r = routeRisk(quote({ source: 'across', tool: 'across' }), hacks, NOW);
    expect(r.level).toBe('medium');
    expect(r.reasons.some((s) => s.includes('Spoofed Event Log'))).toBe(true);
    expect(r.reasons.some((s) => s.startsWith('incident 5 d ago (+10)'))).toBe(true);
  });
  test('a route through LI.FI also carries LI.FI incidents', () => {
    const direct = routeRisk(quote({ source: 'across', tool: 'across' }), hacks, NOW).score;
    const viaLifi = routeRisk(quote({ source: 'lifi', tool: 'across' }), hacks, NOW).score;
    expect(viaLifi).toBeGreaterThan(direct);
  });
  test('incidents after the quote time do not count', () => {
    const before = Date.parse('2026-07-01T00:00:00Z') / 1000;
    expect(routeRisk(quote({ source: 'across', tool: 'across' }), hacks, before).score).toBe(10);
  });
  test('an unknown tool scores as risky until classified', () => {
    expect(routeRisk(quote({ source: 'lifi', tool: 'somethingNew' }), [], NOW)).toMatchObject({ score: 30, level: 'medium' });
  });
  test('honeypots, unsellable tokens and flagged addresses block', () => {
    expect(routeRisk(quote({}), hacks, NOW, { token: token({ honeypot: true }) }).level).toBe('block');
    expect(routeRisk(quote({}), hacks, NOW, { token: token({ cannotSellAll: true }) }).level).toBe('block');
    expect(routeRisk(quote({}), hacks, NOW, { flagged: ['deployer 0xdead (sanctions)'] }).level).toBe('block');
  });
  test('token flags add up', () => {
    const r = routeRisk(quote({}), [], NOW, { token: token({ sellTaxPct: 10, mintable: true, openSource: false }) });
    expect(r.score).toBe(10 + 30 + 10 + 15);
    expect(r.level).toBe('high');
  });
  test('levels', () => {
    expect([0, 19, 20, 39, 40, 69, 70].map(levelOf)).toEqual(['low', 'low', 'medium', 'medium', 'high', 'high', 'block']);
  });
});

describe('bestSafe', () => {
  const riskOf = (q: RouteQuote): Risk => routeRisk(q, hacks, NOW);
  const across = quote({ source: 'across', tool: 'across', outUsd: 999.9 });
  const relay = quote({ outUsd: 999.85 });
  test('takes a lower-risk route that pays within the slack', () => {
    expect(bestSafe([across, relay], riskOf, 5)).toBe(relay);
  });
  test('slack 0 keeps the best output', () => {
    expect(bestSafe([across, relay], riskOf, 0)).toBe(across);
  });
  test('never returns a blocked route', () => {
    expect(bestSafe([relay], () => ({ score: 100, level: 'block', reasons: [] }))).toBeNull();
  });
});
