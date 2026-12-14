// NeutronTrader engine - parameter checks for RPC handlers. Every value that
// crosses the stdio boundary is untrusted until one of these accepts it.

import { RpcError } from './rpc.ts';

export type Obj = Record<string, unknown>;

export function obj(v: unknown, what = 'params'): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new RpcError('bad-params', `${what} must be an object`);
  return v as Obj;
}

export function str(o: Obj, key: string, opts: { max?: number; re?: RegExp } = {}): string {
  const v = o[key];
  if (typeof v !== 'string' || v.length === 0) throw new RpcError('bad-params', `${key} must be a non-empty string`);
  if (v.length > (opts.max ?? 200)) throw new RpcError('bad-params', `${key} is too long`);
  if (opts.re && !opts.re.test(v)) throw new RpcError('bad-params', `${key} has an invalid format`);
  return v;
}

export function optStr(o: Obj, key: string, opts: { max?: number; re?: RegExp } = {}): string | undefined {
  return o[key] === undefined || o[key] === null ? undefined : str(o, key, opts);
}

export function num(o: Obj, key: string, opts: { min?: number; max?: number; int?: boolean } = {}): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new RpcError('bad-params', `${key} must be a finite number`);
  if (opts.int && !Number.isInteger(v)) throw new RpcError('bad-params', `${key} must be an integer`);
  if (opts.min !== undefined && v < opts.min) throw new RpcError('bad-params', `${key} must be >= ${opts.min}`);
  if (opts.max !== undefined && v > opts.max) throw new RpcError('bad-params', `${key} must be <= ${opts.max}`);
  return v;
}

export function optNum(o: Obj, key: string, opts: { min?: number; max?: number; int?: boolean } = {}): number | undefined {
  return o[key] === undefined || o[key] === null ? undefined : num(o, key, opts);
}

export function oneOf<T extends string>(o: Obj, key: string, values: readonly T[]): T {
  const v = o[key];
  if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) throw new RpcError('bad-params', `${key} must be one of ${values.join(', ')}`);
  return v as T;
}

export function arr(o: Obj, key: string, maxLen = 5000): unknown[] {
  const v = o[key];
  if (!Array.isArray(v)) throw new RpcError('bad-params', `${key} must be an array`);
  if (v.length > maxLen) throw new RpcError('bad-params', `${key} has more than ${maxLen} items`);
  return v;
}
