/**
 * Soroban canonical transaction status helpers (#420).
 *
 * These helpers are deliberately read-only. They can ask the canonical Soroban
 * RPC for an existing transaction's status, but they cannot sign or submit a
 * replacement transaction. That separation is what makes resuming an interrupted
 * payment attempt safe: a resume path has no capability to request a second
 * payment automatically.
 */

export type CanonicalTransactionStatus = 'SUCCESS' | 'FAILED' | 'NOT_FOUND';

export const DEFAULT_STATUS_TIMEOUT_MS = 10_000;

export interface CanonicalStatusResult {
  status: CanonicalTransactionStatus;
  hash: string;
  resultXdr?: string;
}

/**
 * Minimal read-only RPC surface needed to resume an attempt. `SorobanRpc.Server`
 * from `stellar-sdk` can be adapted with `createCanonicalStatusClient`.
 */
export interface CanonicalStatusClient {
  getTransaction(hash: string): Promise<{
    status: CanonicalTransactionStatus;
    resultXdr?: string;
  }>;
}

/** Loose shape accepted from a `SorobanRpc.Server`-like object. */
export interface SorobanRpcLike {
  getTransaction(
    hash: string
  ): Promise<{ status?: unknown; resultXdr?: unknown } | null | undefined>;
}

export type SorobanTxErrorCode =
  | 'INVALID_TX_HASH'
  | 'INVALID_TIMEOUT'
  | 'STATUS_TIMEOUT'
  | 'STATUS_PROVIDER_ERROR'
  | 'STATUS_UNAVAILABLE';

export class SorobanTxError extends Error {
  readonly code: SorobanTxErrorCode;
  readonly cause?: unknown;

  constructor(code: SorobanTxErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'SorobanTxError';
    this.code = code;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

const TX_HASH_PATTERN = /^[0-9a-f]{64}$/;
const CANONICAL_STATUSES: readonly CanonicalTransactionStatus[] = [
  'SUCCESS',
  'FAILED',
  'NOT_FOUND',
];

/**
 * Validate and normalise a transaction hash. Stellar transaction hashes are
 * 32-byte values encoded as 64 hexadecimal characters.
 */
export function normalizeTransactionHash(hash: string): string {
  if (typeof hash !== 'string') {
    throw new SorobanTxError(
      'INVALID_TX_HASH',
      'Transaction hash must be a 64-character hexadecimal string.'
    );
  }
  const normalized = hash.trim().toLowerCase();
  if (!TX_HASH_PATTERN.test(normalized)) {
    throw new SorobanTxError(
      'INVALID_TX_HASH',
      'Transaction hash must be a 64-character hexadecimal string.'
    );
  }
  return normalized;
}

/**
 * Adapt a `SorobanRpc.Server` (or deterministic test double) to the small
 * read-only status interface used by the attempt lifecycle.
 *
 * Unknown RPC statuses fail closed: they raise `STATUS_UNAVAILABLE` instead of
 * being guessed as confirmed or failed.
 */
export function createCanonicalStatusClient(server: SorobanRpcLike): CanonicalStatusClient {
  if (!server || typeof server.getTransaction !== 'function') {
    throw new SorobanTxError(
      'STATUS_UNAVAILABLE',
      'A Soroban RPC client with getTransaction is required.'
    );
  }

  return {
    async getTransaction(hash: string) {
      const result = await server.getTransaction(hash);
      if (result === null || result === undefined) {
        return { status: 'NOT_FOUND' };
      }

      const rawStatus = result.status;
      if (!CANONICAL_STATUSES.includes(rawStatus as CanonicalTransactionStatus)) {
        throw new SorobanTxError(
          'STATUS_UNAVAILABLE',
          `Unsupported Soroban RPC transaction status: ${String(rawStatus)}`
        );
      }

      const rawXdr = result.resultXdr;
      let resultXdr: string | undefined;
      if (typeof rawXdr === 'string') {
        resultXdr = rawXdr;
      } else if (
        rawXdr &&
        typeof rawXdr === 'object' &&
        typeof (rawXdr as { toXDR?: unknown }).toXDR === 'function'
      ) {
        try {
          resultXdr = (rawXdr as { toXDR: (format: string) => string }).toXDR('base64');
        } catch {
          resultXdr = undefined;
        }
      }

      return { status: rawStatus as CanonicalTransactionStatus, resultXdr };
    },
  };
}

/**
 * Resolve or reject `operation` within `timeoutMs`, clearing the timer on either
 * outcome. No background request is left holding the event loop open.
 */
export function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  onTimeout: () => Error
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(
      new SorobanTxError('INVALID_TIMEOUT', 'Timeout must be a positive number of milliseconds.')
    );
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(onTimeout());
    }, timeoutMs);

    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Perform one canonical status lookup for `hash`.
 *
 * This function never signs, simulates or submits a transaction. RPC failures,
 * timeouts and unexpected statuses are surfaced as typed errors so the caller
 * can move the attempt to `unknown` and fail closed.
 */
export async function checkCanonicalTransactionStatus(
  client: CanonicalStatusClient,
  hash: string,
  options: { timeoutMs?: number } = {}
): Promise<CanonicalStatusResult> {
  const normalizedHash = normalizeTransactionHash(hash);
  const timeoutMs = options.timeoutMs ?? DEFAULT_STATUS_TIMEOUT_MS;

  if (!client || typeof client.getTransaction !== 'function') {
    throw new SorobanTxError(
      'STATUS_UNAVAILABLE',
      'A canonical status client with getTransaction is required.'
    );
  }

  try {
    const response = await withTimeout(
      Promise.resolve().then(() => client.getTransaction(normalizedHash)),
      timeoutMs,
      () =>
        new SorobanTxError(
          'STATUS_TIMEOUT',
          `Canonical status check timed out after ${timeoutMs} ms.`
        )
    );

    if (!response || typeof response !== 'object') {
      throw new SorobanTxError(
        'STATUS_UNAVAILABLE',
        'Canonical status provider returned an empty response.'
      );
    }

    if (!CANONICAL_STATUSES.includes(response.status)) {
      throw new SorobanTxError(
        'STATUS_UNAVAILABLE',
        `Unsupported canonical transaction status: ${String(response.status)}`
      );
    }

    return {
      status: response.status,
      hash: normalizedHash,
      resultXdr: response.resultXdr,
    };
  } catch (error) {
    if (error instanceof SorobanTxError) {
      throw error;
    }
    throw new SorobanTxError(
      'STATUS_PROVIDER_ERROR',
      'Canonical status provider failed.',
      error
    );
  }
}
