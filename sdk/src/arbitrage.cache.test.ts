import { ArbitrageScanner, DEFAULT_POOL_CACHE_CAPACITY, type VolatilitySource } from './arbitrage';

const volatilitySource: VolatilitySource = {
  async getVolatility() {
    return {
      volatility_24h: 10,
      volatility_7d: 20,
      sampleSize_24h: 5,
      sampleSize_7d: 10,
    };
  },
};

function stubPools(scanner: ArbitrageScanner, ids: string[]): void {
  (scanner as unknown as { horizonServer: unknown }).horizonServer = {
    liquidityPools: () => ({
      limit: () => ({
        call: async () => ({
          records: ids.map((id) => ({
            id,
            reserves: [{ amount: '1000' }, { amount: '2000' }],
          })),
        }),
      }),
    }),
  };
}

describe('ArbitrageScanner pool cache bounds', () => {
  it('defaults to the documented capacity', () => {
    const scanner = new ArbitrageScanner('https://horizon.example', { volatilitySource });
    expect(DEFAULT_POOL_CACHE_CAPACITY).toBe(500);
    expect(scanner.cacheStats.capacity).toBe(DEFAULT_POOL_CACHE_CAPACITY);
  });

  it('rejects an invalid capacity at construction time', () => {
    expect(
      () =>
        new ArbitrageScanner('https://horizon.example', {
          volatilitySource,
          cacheCapacity: 0,
        }),
    ).toThrow(RangeError);
  });

  it('evicts the oldest pools instead of growing without bound', async () => {
    const scanner = new ArbitrageScanner('https://horizon.example', {
      volatilitySource,
      cacheCapacity: 2,
    });
    stubPools(scanner, ['pool-a', 'pool-b', 'pool-c']);

    const metrics = await scanner.scanAllPools();

    expect(metrics.map((pool) => pool.pool_id)).toEqual(['pool-a', 'pool-b', 'pool-c']);
    expect(scanner.cacheStats).toMatchObject({ size: 2, capacity: 2, evictions: 1 });

    // A follow-up scan inside the freshness window serves the bounded cache.
    const cached = await scanner.scanAllPools();
    expect(cached.map((pool) => pool.pool_id)).toEqual(['pool-b', 'pool-c']);
  });
});
