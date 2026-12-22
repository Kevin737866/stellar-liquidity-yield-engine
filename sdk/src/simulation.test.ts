
import { toSimulationDiagnostics } from './simulation';

describe('toSimulationDiagnostics (#395, #396)', () => {
  it('returns the value, fee and events for a successful simulation', () => {
    const d = toSimulationDiagnostics({
      result: { retval: 'SCVAL' },
      minResourceFee: '1234',
      events: ['evt-1', 'evt-2'],
    });
    expect(d).toEqual({
      ok: true,
      returnValue: 'SCVAL',
      minResourceFee: '1234',
      events: ['evt-1', 'evt-2'],
      error: null,
    });
  });

  it('reports a failed simulation with its message and keeps the fee', () => {
    const d = toSimulationDiagnostics({ error: 'HostError: budget exceeded', minResourceFee: 900 });
    expect(d.ok).toBe(false);
    expect(d.error).toEqual({ code: 'SIMULATION_FAILED', message: 'HostError: budget exceeded' });
    expect(d.minResourceFee).toBe('900');
    expect(d.returnValue).toBeNull();
  });

  it('uses a fallback message when the failure has an empty message', () => {
    expect(toSimulationDiagnostics({ error: '   ' }).error?.message).toBe('Simulation failed without a message');
    expect(toSimulationDiagnostics({ error: '' }).error?.code).toBe('SIMULATION_FAILED');
  });

  it('treats a missing response as malformed', () => {
    expect(toSimulationDiagnostics(null).error?.code).toBe('MALFORMED_RESPONSE');
    expect(toSimulationDiagnostics('not an object').error?.code).toBe('MALFORMED_RESPONSE');
  });

  it('treats a response with neither error nor result as malformed', () => {
    const d = toSimulationDiagnostics({ minResourceFee: '5' });
    expect(d.ok).toBe(false);
    expect(d.error?.code).toBe('MALFORMED_RESPONSE');
    expect(d.minResourceFee).toBe('5');
  });

  it('returns null fee and no events when the RPC omits them', () => {
    const d = toSimulationDiagnostics({ result: { retval: 1 } });
    expect(d.minResourceFee).toBeNull();
    expect(d.events).toEqual([]);
    expect(d.returnValue).toBe(1);
  });

  it('keeps a null return value as null, not undefined', () => {
    expect(toSimulationDiagnostics({ result: {} }).returnValue).toBeNull();
  });
});
