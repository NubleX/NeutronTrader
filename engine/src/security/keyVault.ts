// NeutronTrader engine - in-memory API key store.
//
// The data modules call keyVault.getApiKey(name), but
// nothing is ever written to disk here: Electron main reads the keys from its
// own encrypted vault (electron/security/keyVault.js, OS keyring via
// safeStorage) and hands them to the engine over the stdio RPC at start.

export class MemoryKeyVault {
  private readonly keys = new Map<string, string>();

  setKeys(keys: Readonly<Record<string, string | null | undefined>>): void {
    for (const [name, value] of Object.entries(keys)) {
      if (typeof value === 'string' && value.length > 0) this.keys.set(name, value);
      else this.keys.delete(name);
    }
  }

  getApiKey(name: string): string | null {
    return this.keys.get(name) ?? null;
  }

  names(): string[] {
    return [...this.keys.keys()].sort();
  }
}

export const keyVault = new MemoryKeyVault();
