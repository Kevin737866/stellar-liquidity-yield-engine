/**
 * Typed diagnostics for a contract invocation simulation (issues #395 and #396).
 *
 * This module has no Stellar SDK import. `VaultClient.simulateInvocation` extracts the
 * fields from the RPC response and passes them here, so the mapping can be tested alone.
 */

export type SimulationErrorCode = 'SIMULATION_FAILED' | 'MALFORMED_RESPONSE';

export interface SimulationDiagnostics {
  /** True when the simulation succeeded and returned a value. */
  ok: boolean;
  /** Raw return value (an XDR ScVal from the RPC), or null when the call failed. */
  returnValue: unknown | null;
  /** Minimum resource fee in stroops, as a decimal string, or null if the RPC gave none. */
  minResourceFee: string | null;
  /** Contract event payloads, as strings, in the order the RPC returned them. */
  events: string[];
  error: { code: SimulationErrorCode; message: string } | null;
}

/** Fields the RPC simulation response can carry. Anything else is ignored. */
export interface RawSimulation {
  error?: unknown;
  result?: { retval?: unknown } | null;
  minResourceFee?: unknown;
  events?: unknown;
}

/**
 * Map a raw simulation response to typed diagnostics. Never throws.
 * - An `error` field means the simulation failed (`SIMULATION_FAILED`), even when it is empty.
 * - Neither `error` nor `result` present means the response is unusable (`MALFORMED_RESPONSE`).
 */
export function toSimulationDiagnostics(raw: unknown): SimulationDiagnostics {
  const events = Array.isArray((raw as RawSimulation | null)?.events)
    ? ((raw as RawSimulation).events as unknown[]).map((event) => String(event))
    : [];
  const fee = (raw as RawSimulation | null)?.minResourceFee;
  const minResourceFee = typeof fee === 'string' || typeof fee === 'number' ? String(fee) : null;

  if (!raw || typeof raw !== 'object') {
    return failure('MALFORMED_RESPONSE', 'Simulation returned no response', minResourceFee, events);
  }

  const response = raw as RawSimulation;
  if (response.error !== undefined) {
    const message =
      typeof response.error === 'string' && response.error.trim() !== ''
        ? response.error
        : 'Simulation failed without a message';
    return failure('SIMULATION_FAILED', message, minResourceFee, events);
  }

  if (!response.result || typeof response.result !== 'object') {
    return failure('MALFORMED_RESPONSE', 'Simulation response has no result', minResourceFee, events);
  }

  return {
    ok: true,
    returnValue: response.result.retval ?? null,
    minResourceFee,
    events,
    error: null,
  };
}

function failure(
  code: SimulationErrorCode,
  message: string,
  minResourceFee: string | null,
  events: string[],
): SimulationDiagnostics {
  return { ok: false, returnValue: null, minResourceFee, events, error: { code, message } };
}
