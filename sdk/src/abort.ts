/**
 * AbortSignal helpers for SDK waits (#398).
 *
 * Cancelling stops the SDK from waiting or polling. It does not cancel a transaction that has
 * already been submitted to the network.
 */

/** Error thrown when an operation is cancelled through an AbortSignal. `name` is 'AbortError'. */
export function abortError(reason?: unknown): Error {
  const error = new Error(
    reason instanceof Error ? reason.message : 'operation aborted',
  );
  error.name = 'AbortError';
  return error;
}

/** Throw an AbortError if `signal` has already been aborted. No-op when there is no signal. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortError(signal.reason);
  }
}

/**
 * Resolve after `ms` milliseconds, or reject with an AbortError as soon as `signal` aborts.
 * A timer left behind by an abort is cleared.
 */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal.reason));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal?.reason));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
