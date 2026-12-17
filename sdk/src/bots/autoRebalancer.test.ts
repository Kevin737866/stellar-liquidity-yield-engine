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
// Issue #275 – rejection reasons are recorded on every failed run
// ---------------------------------------------------------------------------
describe('AutoRebalancer rejection reasons (Issue #275)', () => {
  it('populates rejectionReason when the cooldown is active', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 999_999 }));
    (keeper as any).lastExecutionTime = Date.now();

    const results = await keeper.run();

    expect(results[0].success).toBe(false);
    expect(results[0].rejectionReason).toBeDefined();
    expect(typeof results[0].rejectionReason).toBe('string');
    expect(results[0].rejectionReason!.length).toBeGreaterThan(0);
  });

  it('populates rejectionReason when no opportunities are found', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 0 }));
    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([]);

    const results = await keeper.run();

    const noOpp = results.find((r) => !r.success && r.rejectionReason?.includes('No profitable'));
    expect(noOpp).toBeDefined();
    expect(noOpp!.rejectionReason).toMatch(/No profitable opportunities/);
  });

  it('populates rejectionReason when simulation shows negative profit', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 0 }));

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([{
      pool_id: 'pool-neg',
      current_apy: 1500,
      projected_apy: 2000,
      il_risk: 50,
      net_profit: BigInt(1_000),
      apy_delta: 500,
      recommended: true,
    }]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(99_999_999),
      netProfit: BigInt(-1),
      profitable: false,
    });

    const results = await keeper.run();

    const failed = results.find((r) => !r.success && r.rejectionReason?.includes('Simulation'));
    expect(failed).toBeDefined();
    expect(failed!.rejectionReason).toMatch(/Simulation shows negative profit/);
  });
});
