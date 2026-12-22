/**
 * Cache invalidation hooks for SDK write operations.
 *
 * Read caches in long-running keepers and dashboards can become stale after a
 * transaction is included on chain. Clients notify these hooks only after a
 * successful write, and isolate hook failures so a consumer's cache bug never
 * turns a successful on-chain transaction into an SDK error.
 */

export type CacheInvalidationClient =
  | 'sdk'
  | 'vault'
  | 'rebalancer'
  | 'governance'
  | 'rewards'
  | 'arbitrage';

export interface CacheInvalidationEvent {
  /** SDK client that completed the write. */
  client: CacheInvalidationClient;
  /** Contract method or high-level SDK operation that completed. */
  operation: string;
  /** Contract targeted by the write, when known. */
  contractId?: string;
  /** Transaction hash returned by the RPC submission. */
  transactionHash?: string;
  /** Inclusion ledger, when confirmation returned one. */
  ledger?: number;
  /** ISO timestamp when the write completed. */
  timestamp: string;
  /** Additional operation-specific context (amounts, IDs, etc.). */
  metadata?: Readonly<Record<string, unknown>>;
}

export type CacheInvalidationHook = (
  event: CacheInvalidationEvent,
) => void | Promise<void>;

export interface CacheInvalidationOptions {
  /** Called after a successful write so consumers can invalidate cached data. */
  onInvalidate?: CacheInvalidationHook;
}

/** Run every hook, swallowing individual failures so writes remain unaffected. */
export async function notifyCacheInvalidation(
  hooks: Iterable<CacheInvalidationHook>,
  event: CacheInvalidationEvent,
): Promise<void> {
  await Promise.all(
    Array.from(hooks).map(async (hook) => {
      try {
        await hook(event);
      } catch {
        // A broken observer must not break an already-confirmed write.
      }
    }),
  );
}

/**
 * Small subscription registry shared by SDK clients that expose write-time
 * invalidation hooks.
 */
export class CacheInvalidationHub {
  private readonly hooks = new Set<CacheInvalidationHook>();

  constructor(initial?: CacheInvalidationHook) {
    if (initial) this.hooks.add(initial);
  }

  /** Register a hook and return an unsubscribe function. */
  onInvalidate(hook: CacheInvalidationHook): () => void {
    this.hooks.add(hook);
    return () => {
      this.hooks.delete(hook);
    };
  }

  /** Number of currently registered hooks. */
  get size(): number {
    return this.hooks.size;
  }

  async notify(event: CacheInvalidationEvent): Promise<void> {
    await notifyCacheInvalidation(this.hooks, event);
  }
}

export function createCacheInvalidationEvent(
  client: CacheInvalidationClient,
  operation: string,
  details: Omit<CacheInvalidationEvent, 'client' | 'operation' | 'timestamp'> = {},
): CacheInvalidationEvent {
  return {
    client,
    operation,
    timestamp: new Date().toISOString(),
    ...details,
  };
}
