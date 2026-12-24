import { sleepWithSignal, throwIfAborted } from '../abort';
import { SorobanRpc } from 'stellar-sdk';
import { sdkLogger } from '../logRedaction';

export const DEFAULT_CONFIRMATION_TIMEOUT_MS = 30_000;
export const DEFAULT_CONFIRMATION_POLL_INTERVAL_MS = 1_000;

export interface RpcHealthCheckOptions {
  /** Maximum time (ms) to wait for the endpoint health response. Defaults to 5s. */
  timeoutMs?: number;
}

export interface RpcHealthCheckReport {
  endpoint: string;
  status: 'healthy';
  latencyMs: number;
  checkedAt: number;
}

export class RpcHealthCheckError extends Error {
  constructor(
    message: string,
    public readonly endpoint: string,
  ) {
    super(message);
    this.name = 'RpcHealthCheckError';
  }
}

/**
 * Check the configured Soroban RPC endpoint before submitting a transaction.
 * The check is opt-in at transaction call sites so existing integrations do
 * not incur an extra RPC request unless they configure it.
 */
export async function checkRpcHealth(
  server: Pick<SorobanRpc.Server, 'getHealth' | 'serverURL'>,
  options: RpcHealthCheckOptions = {},
): Promise<RpcHealthCheckReport> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('RPC health check timeoutMs must be a positive finite number');
  }

  const endpoint = server.serverURL.toString();
  const startedAt = Date.now();
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    const health = await Promise.race([
      server.getHealth(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`health check timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);

    if (health.status !== 'healthy') {
      throw new RpcHealthCheckError(
        `RPC health check failed for ${endpoint}: endpoint reported status "${health.status}"`,
        endpoint,
      );
    }

    const checkedAt = Date.now();
    return {
      endpoint,
      status: health.status,
      latencyMs: checkedAt - startedAt,
      checkedAt,
    };
  } catch (error) {
    if (error instanceof RpcHealthCheckError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new RpcHealthCheckError(
      `RPC health check failed for ${endpoint}: ${detail}`,
      endpoint,
    );
  } finally {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
  }
}

export interface WaitForTransactionOptions {
  /** Maximum time (ms) to keep polling before giving up. Defaults to 30,000 ms. */
  timeoutMs?: number;
  /** Delay (ms) between `getTransaction` polls. Defaults to 1,000 ms. */
  intervalMs?: number;
  /** Stops polling when aborted; the wait rejects with an AbortError. Does not cancel the transaction. */
  signal?: AbortSignal;
}

/** Typed error raised when bounded confirmation polling reaches its deadline. */
export class ConfirmationTimeoutError extends Error {
  readonly code = 'CONFIRMATION_TIMEOUT' as const;
  readonly timedOut = true as const;

  constructor(
    public readonly hash: string,
    public readonly timeoutMs: number,
    message = `Timed out after ${timeoutMs}ms waiting for transaction ${hash}`,
  ) {
    super(message);
    this.name = 'ConfirmationTimeoutError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface TransactionConfirmationResult {
  confirmed: boolean;
  timedOut: boolean;
  hash: string;
  timeoutMs: number;
  intervalMs: number;
  code?: 'CONFIRMATION_TIMEOUT';
  response?: SorobanRpc.Api.GetTransactionResponse;
}

/**
 * Validate confirmation timeout and poll interval values.
 * Rejects non-finite or non-positive values so callers fail fast on invalid config.
 */
export function validateConfirmationTiming(timeoutMs: number, intervalMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`Invalid confirmation timeoutMs: ${timeoutMs}. Must be a positive finite number.`);
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new Error(`Invalid confirmation poll intervalMs: ${intervalMs}. Must be a positive finite number.`);
  }
}

function isConfirmationTimeoutError(error: unknown): error is ConfirmationTimeoutError {
  return (
    error instanceof ConfirmationTimeoutError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === 'CONFIRMATION_TIMEOUT')
  );
}

export { isConfirmationTimeoutError };

async function pollTransaction(
  server: SorobanRpc.Server,
  hash: string,
  timeoutMs: number,
  intervalMs: number,
  signal?: AbortSignal,
): Promise<SorobanRpc.Api.GetTransactionResponse | null> {
  validateConfirmationTiming(timeoutMs, intervalMs);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    throwIfAborted(signal);
    try {
      const result = await server.getTransaction(hash);
      if (result && (result as any).status !== 'NOT_FOUND') {
        return result;
      }
    } catch {
      // Transaction not yet found; keep polling until the bounded deadline.
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepWithSignal(Math.min(intervalMs, remaining), signal);
  }

  throwIfAborted(signal);
  return null;
}

/**
 * Structured log emitted when a contract call is attempted but not submitted
 * (e.g. skipped due to guards, aborted before send, or timed out waiting for
 * confirmation). The shape is stable so it can be filtered and alerted on.
 */
export interface SkippedContractCallLog {
  /** Discriminator for filtering in log aggregators. */
  event: 'contract_call_skipped';
  /** Machine-readable reason code for the skip/abort. */
  reason:
    | 'precondition_failed'
    | 'simulation_failed'
    | 'send_failed'
    | 'timeout'
    | 'already_submitted'
    | 'unknown';
  /** Contract method that was attempted (e.g. 'transfer'). */
  method?: string;
  /** Contract ID the call targeted. */
  contractId?: string;
  /** Additional context for debugging (args, guard results, error messages). */
  context?: Record<string, unknown>;
  /** ISO timestamp of when the skip was observed. */
  timestamp: string;
}

/**
 * Emit a structured log for a contract call that was attempted but not
 * submitted. Uses console.info so it is visible by default and can be
 * collected by log aggregators via the `contract_call_skipped` event field.
 */
export function logSkippedContractCall(
  log: Omit<SkippedContractCallLog, 'event' | 'timestamp'> &
    Partial<Pick<SkippedContractCallLog, 'event' | 'timestamp'>>,
): SkippedContractCallLog {
  const entry: SkippedContractCallLog = {
    event: 'contract_call_skipped',
    timestamp: new Date().toISOString(),
    ...log,
  };
  sdkLogger.info(JSON.stringify(entry));
  return entry;
}

export async function waitForTransaction(
  server: SorobanRpc.Server,
  hash: string,
  options: WaitForTransactionOptions = {},
): Promise<SorobanRpc.Api.GetTransactionResponse> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
  const result = await pollTransaction(server, hash, timeoutMs, intervalMs, options.signal);
  if (result) return result;

  logSkippedContractCall({
    reason: 'timeout',
    context: { hash, timeoutMs, intervalMs },
  });
  throw new ConfirmationTimeoutError(hash, timeoutMs);
}

/**
 * Bounded confirmation polling that returns an explicit timeout result instead
 * of throwing. Callers that need throw semantics should use
 * {@link waitForTransaction}.
 */
export async function confirmTransactionWithResult(
  server: SorobanRpc.Server,
  hash: string,
  options: WaitForTransactionOptions = {},
): Promise<TransactionConfirmationResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
  const response = await pollTransaction(server, hash, timeoutMs, intervalMs, options.signal);
  if (response) {
    return {
      confirmed: true,
      timedOut: false,
      hash,
      timeoutMs,
      intervalMs,
      response,
    };
  }

  logSkippedContractCall({
    reason: 'timeout',
    context: { hash, timeoutMs, intervalMs },
  });
  return {
    confirmed: false,
    timedOut: true,
    code: 'CONFIRMATION_TIMEOUT',
    hash,
    timeoutMs,
    intervalMs,
  };
}
