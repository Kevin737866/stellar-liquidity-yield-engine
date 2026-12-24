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

/** RPC server methods that start network work. Calls to these are refused once the signal aborts. */
const RPC_METHODS = new Set([
  'simulateTransaction',
  'sendTransaction',
  'getTransaction',
  'getAccount',
  'getLedgerEntries',
  'getEvents',
  'getLatestLedger',
  'getHealth',
  'getNetwork',
]);

/**
 * Settle with `pending`, or reject with an AbortError as soon as `signal` aborts.
 * The caller stops waiting at once. The underlying HTTP request is not cancelled,
 * because the RPC client does not accept a signal; its result is discarded.
 */
export function raceWithSignal<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    pending.catch(() => undefined);
    return Promise.reject(abortError(signal.reason));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      pending.catch(() => undefined);
      reject(abortError(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Wrap an RPC server so that each network method throws an AbortError once `signal` has aborted.
 * A call in flight rejects as soon as the signal aborts (see raceWithSignal); the request itself
 * is not cancelled.
 */
export function guardRpcServer<T extends object>(server: T, signal?: AbortSignal): T {
  if (!signal) return server;
  return new Proxy(server, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string' || !RPC_METHODS.has(prop)) {
        return value;
      }
      return (...args: unknown[]) => {
        if (signal.aborted) return Promise.reject(abortError(signal.reason));
        // `Promise.resolve` normalises a method that returns a plain value, so
        // the abort race below can always call `.then` on the result.
        const pending = Promise.resolve(
          (value as (...a: unknown[]) => unknown).apply(target, args),
        );
        return raceWithSignal(pending, signal);
      };
    },
  });
}
