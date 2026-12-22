import { abortError, guardRpcServer, raceWithSignal, sleepWithSignal, throwIfAborted } from './abort';
import { waitForTransaction } from './utils/transaction';

describe('abort helpers (#398)', () => {
  it('throwIfAborted does nothing without a signal or while not aborted', () => {
    expect(() => throwIfAborted()).not.toThrow();
    expect(() => throwIfAborted(new AbortController().signal)).not.toThrow();
  });

  it('throwIfAborted throws an AbortError for an aborted signal', () => {
    const c = new AbortController();
    c.abort();
    try { throwIfAborted(c.signal); throw new Error('expected throw'); }
    catch (e) { expect((e as Error).name).toBe('AbortError'); }
  });

  it('sleepWithSignal resolves when not aborted', async () => {
    await expect(sleepWithSignal(1)).resolves.toBeUndefined();
  });

  it('sleepWithSignal rejects promptly when aborted during the wait', async () => {
    const c = new AbortController();
    const started = Date.now();
    const p = sleepWithSignal(5000, c.signal);
    setTimeout(() => c.abort(), 5);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('abortError carries the AbortError name', () => {
    expect(abortError().name).toBe('AbortError');
  });
});

describe('waitForTransaction cancellation (#398)', () => {
  it('stops polling and rejects with AbortError once the signal aborts', async () => {
    let calls = 0;
    const server = {
      getTransaction: async () => { calls += 1; return { status: 'NOT_FOUND' }; },
    } as any;
    const c = new AbortController();
    setTimeout(() => c.abort(), 30);
    await expect(
      waitForTransaction(server, 'hash', { timeoutMs: 10_000, intervalMs: 5, signal: c.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    const callsAtAbort = calls;
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toBe(callsAtAbort);
  });

  it('is unchanged without a signal: returns when the transaction is found', async () => {
    const server = { getTransaction: async () => ({ status: 'SUCCESS' }) } as any;
    await expect(waitForTransaction(server, 'hash', { timeoutMs: 1000, intervalMs: 5 })).resolves.toEqual({ status: 'SUCCESS' });
  });
});

describe('guardRpcServer (#398)', () => {
  it('returns the server unchanged when there is no signal', () => {
    const server = { getHealth: async () => 'ok' };
    expect(guardRpcServer(server)).toBe(server);
  });

  it('refuses RPC calls started after abort and does not call the server', async () => {
    let calls = 0;
    const server = { getHealth: async () => { calls += 1; return 'ok'; }, other: () => 'x' };
    const c = new AbortController();
    const guarded = guardRpcServer(server, c.signal);
    await expect(guarded.getHealth()).resolves.toBe('ok');
    c.abort();
    await expect(guarded.getHealth()).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });

  it('leaves non-network members alone', () => {
    const c = new AbortController();
    c.abort();
    const guarded = guardRpcServer({ other: () => 'x' }, c.signal);
    expect(guarded.other()).toBe('x');
  });
});

describe('in-flight RPC calls (#398)', () => {
  it('rejects a call in flight as soon as the signal aborts', async () => {
    const c = new AbortController();
    let resolveRpc: (v: string) => void = () => undefined;
    const server = { getHealth: () => new Promise<string>((r) => { resolveRpc = r; }) };
    const guarded = guardRpcServer(server, c.signal);
    const call = guarded.getHealth();
    c.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    resolveRpc('late');
  });

  it('settles normally when the call finishes before the signal aborts', async () => {
    const c = new AbortController();
    await expect(raceWithSignal(Promise.resolve('ok'), c.signal)).resolves.toBe('ok');
    c.abort();
  });

  it('propagates an RPC failure unchanged', async () => {
    const c = new AbortController();
    await expect(raceWithSignal(Promise.reject(new Error('rpc down')), c.signal)).rejects.toThrow('rpc down');
  });
});
