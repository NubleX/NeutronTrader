// NeutronTrader engine - newline-delimited JSON RPC over stdio.
//
// Electron main writes one request per line: {"id":1,"method":"paper.step","params":{...}}
// and reads one line back: {"id":1,"result":...} or {"id":1,"error":{"code","message"}}.
// Pushes from the engine carry no id: {"event":"paper:event","data":{...}}.
// No port is opened, so nothing else on the machine can talk to the engine.

export class RpcError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'RpcError';
  }
}

export type Handler = (params: unknown) => unknown | Promise<unknown>;

export interface RpcRequest {
  id: number | string;
  method: string;
  params?: unknown;
}

export type RpcResponse =
  | { id: number | string | null; result: unknown }
  | { id: number | string | null; error: { code: string; message: string } };

export interface RpcPush {
  event: string;
  data: unknown;
}

const MAX_LINE = 4 * 1024 * 1024;

export class RpcServer {
  private readonly handlers = new Map<string, Handler>();

  register(method: string, handler: Handler): void {
    if (this.handlers.has(method)) throw new Error(`rpc method registered twice: ${method}`);
    this.handlers.set(method, handler);
  }

  methods(): string[] {
    return [...this.handlers.keys()].sort();
  }

  async handle(req: RpcRequest): Promise<RpcResponse> {
    const handler = this.handlers.get(req.method);
    if (!handler) return { id: req.id, error: { code: 'unknown-method', message: `unknown method: ${req.method}` } };
    try {
      const result = await handler(req.params ?? {});
      return { id: req.id, result: result ?? null };
    } catch (e) {
      if (e instanceof RpcError) return { id: req.id, error: { code: e.code, message: e.message } };
      const message = e instanceof Error ? e.message : String(e);
      return { id: req.id, error: { code: 'internal', message } };
    }
  }

  // One raw line in, one serialized response line out (null for blank lines).
  async handleLine(line: string): Promise<string | null> {
    const trimmed = line.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_LINE) return JSON.stringify({ id: null, error: { code: 'too-large', message: 'request line too large' } });
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return JSON.stringify({ id: null, error: { code: 'bad-json', message: 'request is not valid JSON' } });
    }
    const req = parsed as Partial<RpcRequest>;
    const idOk = typeof req.id === 'number' || typeof req.id === 'string';
    if (!idOk || typeof req.method !== 'string') {
      return JSON.stringify({ id: idOk ? req.id : null, error: { code: 'bad-request', message: 'request needs an id and a method' } });
    }
    return JSON.stringify(await this.handle(req as RpcRequest));
  }
}

export type Emit = (event: string, data: unknown) => void;

export function pushLine(event: string, data: unknown): string {
  return JSON.stringify({ event, data } satisfies RpcPush);
}
