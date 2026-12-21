import { instrumentRpcServer, type RpcCallEvent } from './rpcTelemetry';

class FakeServer {
  async getAccount(id: string) {
    return { id };
  }
  async simulateTransaction() {
    throw new TypeError('boom');
  }
  label = 'fake';
}

describe('instrumentRpcServer (#415)', () => {
  it('returns the server unchanged when no hook is given', () => {
    const server = new FakeServer();
    expect(instrumentRpcServer(server, undefined)).toBe(server);
  });

  it('emits an ok event with the operation name and duration', async () => {
    const events: RpcCallEvent[] = [];
    let t = 100;
    const server = instrumentRpcServer(new FakeServer(), (e) => events.push(e), () => (t += 25));
    await expect(server.getAccount('G1')).resolves.toEqual({ id: 'G1' });
    expect(events).toEqual([{ operation: 'getAccount', durationMs: 25, outcome: 'ok' }]);
  });

  it('emits an error event with the error class name and rethrows the original error', async () => {
    const events: RpcCallEvent[] = [];
    const server = instrumentRpcServer(new FakeServer(), (e) => events.push(e));
    await expect(server.simulateTransaction()).rejects.toThrow('boom');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ operation: 'simulateTransaction', outcome: 'error', errorName: 'TypeError' });
    expect(JSON.stringify(events[0])).not.toContain('boom');
  });

  it('does not let a throwing hook change the call result', async () => {
    const server = instrumentRpcServer(new FakeServer(), () => {
      throw new Error('telemetry down');
    });
    await expect(server.getAccount('G2')).resolves.toEqual({ id: 'G2' });
  });

  it('passes non-function properties through untouched', () => {
    const server = instrumentRpcServer(new FakeServer(), () => {});
    expect(server.label).toBe('fake');
  });
});
