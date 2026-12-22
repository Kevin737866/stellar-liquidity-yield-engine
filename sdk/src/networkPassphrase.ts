/**
 * Check that the configured network passphrase matches the network the RPC reports (#400).
 *
 * A mismatch means transactions built with the wrong passphrase would be signed for a different
 * network, so callers should stop rather than sign. The check never guesses: an RPC failure or an
 * unusable response is an error, not a pass.
 */

export type NetworkPassphraseErrorCode =
  | 'NETWORK_PASSPHRASE_MISMATCH'
  | 'NETWORK_UNAVAILABLE'
  | 'NETWORK_RESPONSE_INVALID';

export class NetworkPassphraseError extends Error {
  constructor(
    message: string,
    public readonly code: NetworkPassphraseErrorCode,
    public readonly expected?: string,
    public readonly actual?: string,
  ) {
    super(message);
    this.name = 'NetworkPassphraseError';
  }
}

/** The part of the Soroban RPC server this check needs. `SorobanRpc.Server` satisfies it. */
export interface NetworkInfoSource {
  getNetwork(): Promise<{ passphrase?: unknown }>;
}

/**
 * Resolve with the RPC's passphrase when it equals `expected`.
 * Throws NetworkPassphraseError with code NETWORK_PASSPHRASE_MISMATCH, NETWORK_UNAVAILABLE
 * (the RPC call failed) or NETWORK_RESPONSE_INVALID (no usable passphrase in the response).
 */
export async function checkNetworkPassphrase(source: NetworkInfoSource, expected: string): Promise<string> {
  if (!expected) {
    throw new TypeError('expected network passphrase is required');
  }
  let info: { passphrase?: unknown };
  try {
    info = await source.getNetwork();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new NetworkPassphraseError(`RPC network lookup failed: ${reason}`, 'NETWORK_UNAVAILABLE');
  }
  const actual = info?.passphrase;
  if (typeof actual !== 'string' || actual.length === 0) {
    throw new NetworkPassphraseError('RPC response has no network passphrase', 'NETWORK_RESPONSE_INVALID');
  }
  if (actual !== expected) {
    throw new NetworkPassphraseError(
      `Network passphrase mismatch: configured for "${expected}", RPC reports "${actual}"`,
      'NETWORK_PASSPHRASE_MISMATCH',
      expected,
      actual,
    );
  }
  return actual;
}
