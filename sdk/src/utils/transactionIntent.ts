/**
 * Client-scoped coordination for duplicate transaction submissions.
 *
 * Two concurrent calls that describe the same contract, operation, signer and
 * arguments share one in-flight submission instead of racing to submit the
 * same intent twice. Independent intents run concurrently.
 */

export interface TransactionIntent {
  /** Contract or program the operation targets, when applicable. */
  contractId?: string;
  /** Stable operation name (for example `deposit` or `execute_rebalance`). */
  operation: string;
  /** Public key or address of the signer. */
  signer?: string;
  /** Semantic arguments that make otherwise identical operations distinct. */
  args?: unknown;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function canonicalizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return { $number: 'NaN' };
    if (!Number.isFinite(value)) return { $number: value > 0 ? 'Infinity' : '-Infinity' };
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (typeof value === 'undefined') return { $undefined: true };
  if (typeof value === 'function') return { $function: value.name || 'anonymous' };
  if (typeof value === 'symbol') return { $symbol: value.toString() };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Uint8Array) {
    return { $bytes: Buffer.from(value).toString('base64') };
  }
  if (!isObject(value)) return String(value);

  if (seen.has(value)) return { $circular: true };
  seen.add(value);
  try {
    const maybeXdr = value as { toXDR?: (format?: string) => string };
    if (typeof maybeXdr.toXDR === 'function') {
      try {
        return { $xdr: maybeXdr.toXDR('base64') };
      } catch {
        // Fall through to structural serialization for XDR-like objects that
        // cannot encode themselves.
      }
    }

    const ctorName = (value as { constructor?: { name?: string } }).constructor?.name;
    if (ctorName === 'Address' && typeof (value as any).toString === 'function') {
      return { $address: (value as any).toString() };
    }

    if (Array.isArray(value)) {
      return value.map((item) => canonicalizeValue(item, seen));
    }
    if (value instanceof Map) {
      return {
        $map: Array.from(value.entries())
          .map(([key, item]) => [canonicalizeValue(key, seen), canonicalizeValue(item, seen)])
          .sort((a, b) => JSON.stringify(a[0]).localeCompare(JSON.stringify(b[0]))),
      };
    }
    if (value instanceof Set) {
      return {
        $set: Array.from(value.values())
          .map((item) => canonicalizeValue(item, seen))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      };
    }

    const entries = Object.keys(value)
      .sort()
      .map((key) => [key, canonicalizeValue(value[key], seen)]);
    return { $object: entries };
  } finally {
    seen.delete(value);
  }
}

/** Canonicalize an arbitrary transaction argument for stable key creation. */
export function canonicalizeTransactionIntentValue(value: unknown): unknown {
  return canonicalizeValue(value, new WeakSet<object>());
}

/** Build a deterministic key for a semantic transaction intent. */
export function createTransactionIntentKey(intent: TransactionIntent): string {
  return JSON.stringify(
    canonicalizeTransactionIntentValue({
      contractId: intent.contractId,
      operation: intent.operation,
      signer: intent.signer,
      args: intent.args,
    }),
  );
}

/**
 * Derive a semantic intent key from an already-built transaction.
 *
 * Operation XDR is stable across independently built transactions with the
 * same contract call, even when their account sequence numbers or timebounds
 * differ, which makes it suitable for GovernanceSDK.submitTransaction.
 */
export function createTransactionIntentFromTransaction(
  transaction: unknown,
  operation = 'submit_transaction',
): TransactionIntent {
  const rec = isObject(transaction) ? transaction : {};
  const source = typeof rec.source === 'string' ? rec.source : undefined;
  const operations = Array.isArray(rec.operations) ? rec.operations : [];
  const encodedOperations = operations.map((item) => {
    if (item && typeof (item as any).toXDR === 'function') {
      try {
        return { $xdr: (item as any).toXDR('base64') };
      } catch {
        // Fall back to structural serialization below.
      }
    }
    return canonicalizeTransactionIntentValue(item);
  });

  return {
    operation,
    signer: source,
    args: encodedOperations,
  };
}

/** Coordinates in-flight submissions so identical intents are not duplicated. */
export class TransactionIntentCoordinator {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  run<T>(intent: TransactionIntent | string, task: () => Promise<T>): Promise<T> {
    const key = typeof intent === 'string' ? intent : createTransactionIntentKey(intent);
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const started = (async () => task())();
    let tracked: Promise<T>;
    tracked = started.finally(() => {
      if (this.inFlight.get(key) === tracked) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, tracked);
    return tracked;
  }

  has(intent: TransactionIntent | string): boolean {
    const key = typeof intent === 'string' ? intent : createTransactionIntentKey(intent);
    return this.inFlight.has(key);
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  clear(): void {
    this.inFlight.clear();
  }
}
