import { describe, expect, test } from 'bun:test';
import { MemoryKeyVault } from './keyVault.ts';

describe('MemoryKeyVault', () => {
  test('stores, replaces and clears keys', () => {
    const v = new MemoryKeyVault();
    v.setKeys({ birdeye: 'a', helius: 'b' });
    expect(v.getApiKey('birdeye')).toBe('a');
    v.setKeys({ birdeye: '', helius: 'c' });
    expect(v.getApiKey('birdeye')).toBeNull();
    expect(v.getApiKey('helius')).toBe('c');
    expect(v.names()).toEqual(['helius']);
  });
});
