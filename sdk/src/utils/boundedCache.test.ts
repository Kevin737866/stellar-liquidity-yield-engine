import {
  BoundedCache,
  DEFAULT_CACHE_CAPACITY,
  type BoundedCacheEviction,
} from './boundedCache';

describe('BoundedCache', () => {
  it('stores and retrieves values', () => {
    const cache = new BoundedCache<string, number>({ capacity: 3 });
    cache.set('a', 1);
    cache.set('b', 2);

    expect(cache.get('a')).toBe(1);
    expect(cache.get('b')).toBe(2);
    expect(cache.get('missing')).toBeUndefined();
    expect(cache.size).toBe(2);
  });

  it('defaults to a documented capacity', () => {
    const cache = new BoundedCache<string, number>();
    expect(cache.capacity).toBe(DEFAULT_CACHE_CAPACITY);
    expect(DEFAULT_CACHE_CAPACITY).toBe(1000);
  });

  it('rejects non-positive or fractional capacities', () => {
    for (const capacity of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new BoundedCache({ capacity })).toThrow(RangeError);
    }
  });

  it('evicts the least-recently-used entry when capacity is exceeded', () => {
    const cache = new BoundedCache<string, number>({ capacity: 2 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    expect(cache.has('a')).toBe(false);
    expect(cache.keys()).toEqual(['b', 'c']);
    expect(cache.stats.evictions).toBe(1);
  });

  it('refreshes recency on read so hot entries survive', () => {
    const cache = new BoundedCache<string, number>({ capacity: 2 });
    cache.set('a', 1);
    cache.set('b', 2);

    expect(cache.get('a')).toBe(1);
    cache.set('c', 3);

    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('c')).toBe(true);
  });

  it('replacing an existing key does not grow the cache', () => {
    const cache = new BoundedCache<string, number>({ capacity: 1 });
    cache.set('a', 1);
    cache.set('a', 2);

    expect(cache.size).toBe(1);
    expect(cache.get('a')).toBe(2);
    expect(cache.stats.evictions).toBe(0);
  });

  it('expires entries after the configured TTL', () => {
    let now = 1_000;
    const cache = new BoundedCache<string, number>({
      capacity: 10,
      ttlMs: 100,
      now: () => now,
    });

    cache.set('a', 1);
    expect(cache.get('a')).toBe(1);

    now += 99;
    expect(cache.get('a')).toBe(1);

    now += 1;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats.expirations).toBe(1);
    expect(cache.stats.misses).toBe(1);
  });

  it('treats ttlMs: 0 as no expiry', () => {
    let now = 1_000;
    const cache = new BoundedCache<string, number>({
      capacity: 2,
      ttlMs: 0,
      now: () => now,
    });

    cache.set('a', 1);
    now += 1_000_000;

    expect(cache.get('a')).toBe(1);
    expect(cache.stats.expirations).toBe(0);
  });

  it('rejects invalid TTLs', () => {
    expect(() => new BoundedCache({ ttlMs: -1 })).toThrow(RangeError);
    expect(() => new BoundedCache({ ttlMs: 1.5 })).toThrow(RangeError);
  });

  it('prunes expired entries without a lookup', () => {
    let now = 0;
    const cache = new BoundedCache<string, number>({
      capacity: 10,
      ttlMs: 50,
      now: () => now,
    });
    cache.set('a', 1);
    cache.set('b', 2);

    now = 50;
    expect(cache.pruneExpired()).toBe(2);
    expect(cache.size).toBe(0);
  });

  it('counts hits and misses', () => {
    const cache = new BoundedCache<string, number>({ capacity: 2 });
    cache.set('a', 1);

    cache.get('a');
    cache.get('a');
    cache.get('b');

    expect(cache.stats).toMatchObject({ hits: 2, misses: 1 });
  });

  it('supports deleting and clearing entries', () => {
    const cache = new BoundedCache<string, number>({ capacity: 2 });
    cache.set('a', 1);
    cache.set('b', 2);

    expect(cache.delete('a')).toBe(true);
    expect(cache.delete('a')).toBe(false);
    expect(cache.size).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
  });

  it('shrinking capacity evicts immediately', () => {
    const cache = new BoundedCache<string, number>({ capacity: 3 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('c', 3);

    cache.setCapacity(1);

    expect(cache.keys()).toEqual(['c']);
    expect(cache.stats.evictions).toBe(2);
    expect(() => cache.setCapacity(0)).toThrow(RangeError);
  });

  it('reports eviction reasons through onEvict', () => {
    let now = 0;
    const events: BoundedCacheEviction<string, number>[] = [];
    const cache = new BoundedCache<string, number>({
      capacity: 1,
      ttlMs: 10,
      now: () => now,
      onEvict: (event) => events.push(event),
    });

    cache.set('a', 1);
    cache.set('b', 2); // capacity
    now = 20;
    cache.pruneExpired(); // expired
    cache.set('c', 3);
    cache.delete('c'); // deleted
    cache.set('d', 4);
    cache.clear(); // cleared

    expect(events.map((event) => event.reason)).toEqual([
      'capacity',
      'expired',
      'deleted',
      'cleared',
    ]);
  });

  it('ignores a throwing onEvict observer', () => {
    const cache = new BoundedCache<string, number>({
      capacity: 1,
      onEvict: () => {
        throw new Error('observer failed');
      },
    });

    cache.set('a', 1);
    expect(() => cache.set('b', 2)).not.toThrow();
    expect(cache.keys()).toEqual(['b']);
  });

  it('iterates live entries oldest first', () => {
    const cache = new BoundedCache<string, number>({ capacity: 3 });
    cache.set('a', 1);
    cache.set('b', 2);

    expect(cache.entries()).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    expect([...cache]).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });
});
