import { AutoRebalancer, RebalancerConfig } from './autoRebalancer';

function baseConfig(overrides: Partial<RebalancerConfig> = {}): RebalancerConfig {
  return {
    vaultAddress: 'VAULT',
    currentPoolId: 'POOL',
    currentVaultApy: 1500,
    minApyDelta: 200,
    maxIlTolerance: 100,
    cooldownHours: 24,
    riskTolerance: 5,
    maxPositionSize: BigInt(1_000_000_000),
    ...overrides,
  };
}

describe('AutoRebalancer RPC lag wiring', () => {
  it('reports no lag when no head source is configured', async () => {
    const keeper = new AutoRebalancer(baseConfig());

    expect(await keeper.checkRpcLag()).toBeUndefined();
    expect(keeper.getLastLagReport()).toBeUndefined();
  });

  it('detects and records a lagging node through the configured head source', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({
        rpcHeadSource: { getLatestLedger: async () => ({ sequence: 2000 }) },
        lagOptions: { warningLedgers: 5, criticalLedgers: 20 },
      }),
    );

    const report = await keeper.checkRpcLag();

    expect(report).toBeDefined();
    expect(report!.lagLedgers).toBe(2000); // processed marker still 0
    expect(report!.severity).toBe('critical');
    expect(report!.message).toMatch(/critically behind/);
    expect(keeper.getLastLagReport()).toEqual(report);
  });

  it('reports ok when the node head is current', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({ rpcHeadSource: { getLatestLedger: async () => ({ sequence: 0 }) } }),
    );

    const report = await keeper.checkRpcLag();

    expect(report!.severity).toBe('ok');
    expect(report!.lagLedgers).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Issue #273 – auto-compound skips harvests that would breach IL tolerance
// ---------------------------------------------------------------------------
describe('AutoRebalancer IL tolerance check (Issue #273)', () => {
  it('skips the harvest cycle when IL exceeds the configured tolerance', async () => {
    // 1→4 price ratio produces ~20% IL = 2000 bps; tolerance is 500 bps.
    const keeper = new AutoRebalancer(
      baseConfig({
        initialPriceRatio: 1,
        currentPriceRatio: 4,
        maxIlTolerance: 500,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/Harvest skipped/);
    expect(results[0].message).toMatch(/500 bps/);
  });

  it('does not skip when IL is within tolerance', async () => {
    // Price ratio unchanged (1→1) → 0% IL; tolerance is 500 bps.
    const keeper = new AutoRebalancer(
      baseConfig({
        initialPriceRatio: 1,
        currentPriceRatio: 1,
        maxIlTolerance: 500,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    // If a failure is returned it must NOT be an IL-tolerance rejection.
    for (const r of results) {
      if (!r.success) {
        expect(r.message).not.toMatch(/Harvest skipped/);
      }
    }
  });

  it('skips when price ratio halves (symmetric IL)', async () => {
    // 1→0.25 also gives ~20% IL = 2000 bps.
    const keeper = new AutoRebalancer(
      baseConfig({
        initialPriceRatio: 1,
        currentPriceRatio: 0.25,
        maxIlTolerance: 500,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/Harvest skipped/);
  });
});
