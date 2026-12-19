# Bounded SDK caches

Long-running keepers keep small in-memory caches to avoid repeating expensive
work. A plain `Map` grows forever when new pools or vaults appear over time.
`sdk/src/utils/boundedCache.ts` provides a capacity-bounded, least-recently-used
cache with optional TTL and runtime counters.

## API

```ts
import { BoundedCache } from 'stellar-liquidity-yield-engine-sdk';

const cache = new BoundedCache<string, PoolMetrics>({
  capacity: 500,   // required to be a positive integer
  ttlMs: 60_000,   // optional; omit or 0 for no expiry
});

cache.set('pool-a', metrics);
cache.get('pool-a');        // hit, refreshes recency
cache.stats;                // { size, capacity, hits, misses, evictions, expirations }
cache.setCapacity(100);     // evicts down immediately
cache.pruneExpired();       // returns the number of expired entries removed
```

## Behaviour

Normal operation:

- `set` inserts or replaces an entry; replacing does not grow the cache
- `get` returns the value and marks the entry as most recently used
- iteration (`keys`, `values`, `entries`, `for...of`) returns live entries
  oldest first

Boundaries:

- capacity defaults to `DEFAULT_CACHE_CAPACITY` (1000)
- `capacity` must be a positive safe integer; `0`, negative, fractional, `NaN`,
  and `Infinity` throw `RangeError`
- `ttlMs` must be a non-negative safe integer; `0` disables expiry
- `setCapacity` below the current size evicts least-recently-used entries

Failure handling:

- expired entries are removed on access, during `pruneExpired`, and when
  `size`/`stats`/iteration is read
- an `onEvict` observer receives `{ key, value, reason }` with one of
  `capacity`, `expired`, `deleted`, `cleared`
- an observer that throws is ignored so cache state cannot be corrupted

## Where it is used

| Surface | Option | Default |
| --- | --- | --- |
| `ArbitrageScanner` pool metrics | `cacheCapacity`, `cacheTtlMs` | 500 entries, no per-entry TTL |
| `RewardsSDK` per-vault clients | `vaultClientCacheCapacity` | 100 entries |

Both surfaces expose counters through `cacheStats` /
`vaultClientCacheStats`, so keepers can export cache size and eviction counts
to their metrics endpoint.

The scanner still keeps its 60-second whole-scan freshness window; the bounded
cache only limits how many pools are retained, it does not change when a scan
is considered fresh.
