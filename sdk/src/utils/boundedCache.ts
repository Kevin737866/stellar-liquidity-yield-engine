/**
 * A bounded, optionally expiring in-memory cache.
 *
 * SDK clients keep small in-memory caches (scanned pool metrics, per-vault
 * client instances) to avoid repeating expensive work. A plain `Map` for
 * those grows without limit: a long-running keeper that sees new pools or
 * vaults over time slowly leaks memory, and there is no way for an operator to
 * cap it.
 *
 * `BoundedCache` adds a hard capacity with least-recently-used eviction, an
 * optional time-to-live, and counters for hits/misses/evictions so the cache
 * can be inspected at runtime. `get` refreshes an entry's recency, so a hot
 * key survives while a stale one is evicted first.
 *
 * ```ts
 * const cache = new BoundedCache<string, PoolMetrics>({ capacity: 500 });
 * cache.set('pool-a', metrics);   // evicts the oldest entry when full
 * cache.get('pool-a');            // counts as a hit and refreshes recency
 * cache.stats;                    // { size, capacity, hits, misses, ... }
 * ```
 */

/** Default number of entries retained when no capacity is configured. */
export const DEFAULT_CACHE_CAPACITY = 1000;

/** Why an entry left the cache. */
export type BoundedCacheEvictionReason = 'capacity' | 'expired' | 'deleted' | 'cleared';

/** Payload passed to `onEvict`. */
export interface BoundedCacheEviction<K, V> {
  key: K;
  value: V;
  reason: BoundedCacheEvictionReason;
}

export interface BoundedCacheOptions<K, V> {
  /**
   * Maximum number of entries retained. Must be a positive integer.
   * Defaults to {@link DEFAULT_CACHE_CAPACITY}.
   */
  capacity?: number;
  /**
   * Entry lifetime in milliseconds. `0` or omitted disables expiry.
   * Must be a non-negative integer.
   */
  ttlMs?: number;
  /** Clock, injectable for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Called for every entry removed from the cache. */
  onEvict?: (event: BoundedCacheEviction<K, V>) => void;
}

/** Runtime counters for a {@link BoundedCache}. */
export interface BoundedCacheStats {
  /** Entries currently retained (expired entries are pruned first). */
  size: number;
  /** Configured maximum. */
  capacity: number;
  /** `get` calls that found a live entry. */
  hits: number;
  /** `get` calls that found nothing (missing or expired). */
  misses: number;
  /** Entries removed because the capacity was exceeded. */
  evictions: number;
  /** Entries discarded because their TTL elapsed. */
  expirations: number;
}

interface CacheEntry<V> {
  value: V;
  /** Absolute expiry timestamp in ms, or `null` when the entry never expires. */
  expiresAt: number | null;
}

function validateCapacity(capacity: number): number {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) {
    throw new RangeError(`cache capacity must be a positive integer; received ${capacity}`);
  }
  return capacity;
}

function validateTtl(ttlMs: number | undefined): number {
  if (ttlMs === undefined || ttlMs === 0) return 0;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 0) {
    throw new RangeError(`cache ttlMs must be a non-negative integer; received ${ttlMs}`);
  }
  return ttlMs;
}

export class BoundedCache<K, V> {
  private readonly store = new Map<K, CacheEntry<V>>();
  private readonly now: () => number;
  private readonly onEvict?: (event: BoundedCacheEviction<K, V>) => void;
  private capacityValue: number;
  private ttlMs: number;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expirations = 0;

  constructor(options: BoundedCacheOptions<K, V> = {}) {
    this.capacityValue = validateCapacity(options.capacity ?? DEFAULT_CACHE_CAPACITY);
    this.ttlMs = validateTtl(options.ttlMs);
    this.now = options.now ?? Date.now;
    this.onEvict = options.onEvict;
  }

  /** Maximum number of entries retained. */
  get capacity(): number {
    return this.capacityValue;
  }

  /** Current number of entries, after pruning expired entries. */
  get size(): number {
    this.pruneExpired();
    return this.store.size;
  }

  /** Configured TTL in milliseconds (`0` means entries never expire). */
  get ttl(): number {
    return this.ttlMs;
  }

  /** Snapshot of the cache counters. */
  get stats(): BoundedCacheStats {
    this.pruneExpired();
    return {
      size: this.store.size,
      capacity: this.capacityValue,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      expirations: this.expirations,
    };
  }

  /** Read an entry, refreshing its recency. */
  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    if (this.isExpired(entry)) {
      this.remove(key, entry.value, 'expired');
      this.expirations += 1;
      this.misses += 1;
      return undefined;
    }

    // Re-insert so Map iteration order tracks recency (oldest first).
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  /** Whether a live entry exists for `key` (does not refresh recency). */
  has(key: K): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (this.isExpired(entry)) {
      this.remove(key, entry.value, 'expired');
      this.expirations += 1;
      return false;
    }
    return true;
  }

  /** Insert or replace an entry, evicting the least-recently-used one if full. */
  set(key: K, value: V): this {
    const existing = this.store.get(key);
    if (existing) {
      this.store.delete(key);
    }

    this.store.set(key, {
      value,
      expiresAt: this.ttlMs > 0 ? this.now() + this.ttlMs : null,
    });

    this.evictOverflow();
    return this;
  }

  /** Remove an entry. Returns `true` when one was present. */
  delete(key: K): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    this.remove(key, entry.value, 'deleted');
    return true;
  }

  /** Remove every entry. */
  clear(): void {
    for (const [key, entry] of this.store) {
      this.emitEvict({ key, value: entry.value, reason: 'cleared' });
    }
    this.store.clear();
  }

  /**
   * Change the capacity. Lowering it evicts the least-recently-used entries
   * immediately.
   */
  setCapacity(capacity: number): this {
    this.capacityValue = validateCapacity(capacity);
    this.evictOverflow();
    return this;
  }

  /** Change the TTL. Existing entries keep the expiry they were written with. */
  setTtl(ttlMs: number): this {
    this.ttlMs = validateTtl(ttlMs);
    return this;
  }

  /** Drop every expired entry and return how many were removed. */
  pruneExpired(): number {
    if (this.ttlMs === 0) return 0;

    let removed = 0;
    for (const [key, entry] of this.store) {
      if (this.isExpired(entry)) {
        this.remove(key, entry.value, 'expired');
        this.expirations += 1;
        removed += 1;
      }
    }
    return removed;
  }

  /** Keys of live entries, oldest first. */
  keys(): K[] {
    this.pruneExpired();
    return [...this.store.keys()];
  }

  /** Values of live entries, oldest first. */
  values(): V[] {
    this.pruneExpired();
    return [...this.store.values()].map((entry) => entry.value);
  }

  /** Entries of live entries, oldest first. */
  entries(): Array<[K, V]> {
    this.pruneExpired();
    return [...this.store.entries()].map(([key, entry]): [K, V] => [key, entry.value]);
  }

  /** Iterate live entries, oldest first. */
  *[Symbol.iterator](): IterableIterator<[K, V]> {
    this.pruneExpired();
    for (const [key, entry] of this.store) {
      yield [key, entry.value];
    }
  }

  private isExpired(entry: CacheEntry<V>): boolean {
    return entry.expiresAt !== null && this.now() >= entry.expiresAt;
  }

  private evictOverflow(): void {
    this.pruneExpired();

    while (this.store.size > this.capacityValue) {
      const oldest = this.store.keys().next();
      if (oldest.done) return;
      const key = oldest.value;
      const entry = this.store.get(key);
      if (!entry) continue;
      this.remove(key, entry.value, 'capacity');
      this.evictions += 1;
    }
  }

  private remove(key: K, value: V, reason: BoundedCacheEvictionReason): void {
    this.store.delete(key);
    this.emitEvict({ key, value, reason });
  }

  private emitEvict(event: BoundedCacheEviction<K, V>): void {
    if (!this.onEvict) return;
    try {
      this.onEvict(event);
    } catch {
      // A broken observer must not corrupt cache state.
    }
  }
}
