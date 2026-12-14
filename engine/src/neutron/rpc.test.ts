import { describe, expect, test } from 'bun:test';
import { RpcError, RpcServer, pushLine } from './rpc.ts';

describe('RpcServer', () => {
  const server = new RpcServer();
  server.register('math.add', (p) => {
    const { a, b } = p as { a: number; b: number };
    if (typeof a !== 'number' || typeof b !== 'number') throw new RpcError('bad-params', 'a and b must be numbers');
    return a + b;
  });
  server.register('boom', () => {
    throw new Error('kaput');
  });

  test('answers a known method', async () => {
    expect(JSON.parse((await server.handleLine('{"id":1,"method":"math.add","params":{"a":2,"b":3}}'))!)).toEqual({ id: 1, result: 5 });
  });
  test('unknown method', async () => {
    const r = JSON.parse((await server.handleLine('{"id":"x","method":"nope"}'))!);
    expect(r.error.code).toBe('unknown-method');
    expect(r.id).toBe('x');
  });
  test('bad params and internal errors keep the id', async () => {
    expect(JSON.parse((await server.handleLine('{"id":2,"method":"math.add","params":{"a":"1"}}'))!).error.code).toBe('bad-params');
    expect(JSON.parse((await server.handleLine('{"id":3,"method":"boom"}'))!)).toEqual({ id: 3, error: { code: 'internal', message: 'kaput' } });
  });
  test('bad json, missing id, blank lines', async () => {
    expect(JSON.parse((await server.handleLine('{oops'))!).error.code).toBe('bad-json');
    expect(JSON.parse((await server.handleLine('{"method":"math.add"}'))!).error.code).toBe('bad-request');
    expect(await server.handleLine('   ')).toBeNull();
  });
  test('duplicate registration throws', () => {
    expect(() => server.register('boom', () => 1)).toThrow();
  });
  test('push lines carry no id', () => {
    expect(JSON.parse(pushLine('paper:event', { a: 1 }))).toEqual({ event: 'paper:event', data: { a: 1 } });
  });
});
