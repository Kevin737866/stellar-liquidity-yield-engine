/**
 * Structured telemetry hooks for Soroban RPC calls (#415).
 *
 * Pass `telemetry` to VaultClient to receive one event per RPC call. Hook
 * errors are swallowed, so telemetry can never change the result of a call.
 */

export interface RpcCallEvent {
  /** RPC method name, for example `simulateTransaction`. */
  operation: string;
  durationMs: number;
  outcome: 'ok' | 'error';
  /** Error class name when `outcome` is `error`. The message is not included. */
  errorName?: string;
}

export type RpcTelemetryHook = (event: RpcCallEvent) => void;

/**
 * Wrap every method of an RPC server object so each call is timed and reported.
 * Returns the server unchanged when no hook is given.
 */
export function instrumentRpcServer<T extends object>(
  server: T,
  hook: RpcTelemetryHook | undefined,
  now: () => number = () => Date.now(),
): T {
  if (!hook) return server;

  const emit = (event: RpcCallEvent) => {
    try {
      hook(event);
    } catch {
      // Telemetry must not affect SDK behaviour.
    }
  };

  return new Proxy(server, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function' || typeof prop !== 'string') return value;
      return async (...args: unknown[]) => {
        const started = now();
        try {
          const result = await value.apply(target, args);
          emit({ operation: prop, durationMs: now() - started, outcome: 'ok' });
          return result;
        } catch (error) {
          emit({
            operation: prop,
            durationMs: now() - started,
            outcome: 'error',
            errorName: error instanceof Error ? error.name : typeof error,
          });
          throw error;
        }
      };
    },
  });
}
