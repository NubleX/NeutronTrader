import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { best, buildRequest, CHAINS, matrix, parseQuote, type RouteQuote } from './routes.ts';

const fx = (n: string): unknown => JSON.parse(readFileSync(`${import.meta.dir}/fixtures/${n}.json`, 'utf8'));
const { ethereum, base, solana, bsc } = CHAINS;

describe('route quotes (recorded answers, Ethereum USDC -> Base USDC, $100)', () => {
  it('parses LI.FI', () => {
    const q = parseQuote('lifi', fx('lifi'), ethereum, base, 100, 0)!;
    expect(q.tool).toBe('across');
    expect(q.outUsd).toBeCloseTo(99.736748, 6);
    expect(q.costBps).toBeCloseTo(26.3, 1);
    expect(q.gasUsd).toBeCloseTo(0.0577, 4);
  });

  it('parses deBridge with its prepended operating expense as the input', () => {
    const q = parseQuote('debridge', fx('debridge'), ethereum, base, 100, 0)!;
    expect(q.inUsd).toBeCloseTo(100.256745, 6);
    expect(q.outUsd).toBeCloseTo(99.920018, 6);
    expect(q.nativeFee).toBe('1000000000000000');
  });

  it('parses Relay', () => {
    const q = parseQuote('relay', fx('relay'), ethereum, base, 100, 0)!;
    expect(q.outUsd).toBeCloseTo(99.969226, 6);
    expect(q.etaSec).toBe(1);
  });

  it('parses Across API V5 (recorded: Arbitrum USDC -> Base USDC, $1,000)', () => {
    const q = parseQuote('across', fx('across-v5'), CHAINS.arbitrum, base, 1000, 0)!;
    expect(q.inUsd).toBe(1000);
    expect(q.outUsd).toBeCloseTo(999.865033, 6);
    expect(q.costBps).toBeCloseTo(1.35, 2);
    expect(q.etaSec).toBeCloseTo(1.252, 3);
  });

  it('parses NEAR Intents 1Click (recorded: Ethereum USDC -> Solana USDC, $1,000)', () => {
    const q = parseQuote('near', fx('near'), ethereum, CHAINS.solana, 1000, 0)!;
    expect(q.inUsd).toBe(1000);
    expect(q.outUsd).toBeCloseTo(999.941664, 6);
    expect(q.etaSec).toBe(42);
    expect(q.tool).toBe('near');
  });

  it('builds no NEAR Intents request where a chain has no asset id', () => {
    expect(buildRequest('near', CHAINS.hyperevm, base, 100)).toBeNull();
    expect(JSON.parse(String(buildRequest('near', ethereum, CHAINS.solana, 100)!.init!.body)).dry).toBe(true);
  });

  it('rejects an answer without a quote', () => {
    expect(parseQuote('lifi', { message: 'No available quotes' }, ethereum, base, 100, 0)).toBeNull();
  });
});

describe('requests and matrix', () => {
  it('scales amounts to the token decimals (BSC USDC has 18)', () => {
    expect(buildRequest('lifi', bsc, base, 100)!.url).toContain(`fromAmount=${100n * 10n ** 18n}`);
    expect(buildRequest('lifi', ethereum, base, 100)!.url).toContain('fromAmount=100000000');
  });

  it('uses Solana ids and addresses per source, Across included', () => {
    expect(buildRequest('debridge', solana, base, 100)!.url).toContain('srcChainId=7565164');
    const across = JSON.parse(String(buildRequest('across', solana, base, 100)!.init!.body));
    expect(across.origin.token.chainId).toBe(34268394551451);
    expect(across.capabilities.operations[0].ecosystem).toBe('solana');
    expect(JSON.parse(String(buildRequest('relay', solana, base, 100)!.init!.body)).originChainId).toBe(792703809);
  });

  it('builds every home -> other route at each size', () => {
    const m = matrix(['base', 'solana'], ['base', 'solana', 'ethereum'], [100, 1000]);
    expect(m.length).toBe(8);
    expect(m.some((r) => r.from === r.to)).toBe(false);
  });

  it('best picks the highest output, then the fastest', () => {
    const q = (source: RouteQuote['source'], outUsd: number, etaSec: number): RouteQuote => ({ source, tool: null, from: 'base', to: 'solana', sizeUsd: 100, inUsd: 100, outUsd, costBps: 0, gasUsd: null, nativeFee: null, etaSec, quotedAt: 0 });
    expect(best([q('lifi', 99.5, 10), q('relay', 99.7, 30), q('across', 99.7, 5)])!.source).toBe('across');
  });

  it('best compares output per dollar sent, so a fee added on top does not win', () => {
    const relay: RouteQuote = { source: 'relay', tool: 'relay', from: 'base', to: 'bsc', sizeUsd: 1000, inUsd: 1000, outUsd: 997.9, costBps: 21, gasUsd: null, nativeFee: null, etaSec: 1, quotedAt: 0 };
    const dln: RouteQuote = { ...relay, source: 'debridge', tool: 'dln', inUsd: 1003, outUsd: 999.2 }; // asks for 1,003
    expect(best([relay, dln])!.source).toBe('relay');
  });
});
