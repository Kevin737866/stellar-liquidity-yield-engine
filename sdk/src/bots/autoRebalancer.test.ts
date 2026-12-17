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
// Issue #277 – selection reason is attached to the chosen vault / opportunity
// ---------------------------------------------------------------------------
describe('AutoRebalancer vault selection reason (Issue #277)', () => {
  it('attaches a selectionReason string to the best opportunity on a successful run', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 0 }));

    const fakeOpportunity = {
      pool_id: 'pool-XYZ',
      current_apy: 1500,
      projected_apy: 2500,
      il_risk: 50,
      net_profit: BigInt(1_000),
      apy_delta: 1000,
      recommended: true,
    };

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(0),
      netProfit: BigInt(500),
      profitable: true,
    });
    jest.spyOn((keeper as any).executor, 'executeArbitrage').mockResolvedValue({
      success: true,
      transactionHash: 'TX123',
    });

    const results = await keeper.run();

    const successful = results.find((r) => r.success);
    expect(successful).toBeDefined();
    expect((successful!.opportunity as any).selectionReason).toBeDefined();
    expect((successful!.opportunity as any).selectionReason).toContain('pool-XYZ');
    expect((successful!.opportunity as any).selectionReason).toContain('1000 bps');
  });

  it('selectionReason mentions current and projected APY', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 0 }));

    const fakeOpportunity = {
      pool_id: 'pool-ABC',
      current_apy: 1200,
      projected_apy: 3000,
      il_risk: 30,
      net_profit: BigInt(2_000),
      apy_delta: 1800,
      recommended: true,
    };

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(0),
      netProfit: BigInt(1_000),
      profitable: true,
    });
    jest.spyOn((keeper as any).executor, 'executeArbitrage').mockResolvedValue({
      success: true,
      transactionHash: 'TX_ABC',
    });

    const results = await keeper.run();
    const successful = results.find((r) => r.success);
    const reason = (successful!.opportunity as any).selectionReason as string;

    expect(reason).toContain('1200');  // current APY
    expect(reason).toContain('3000');  // projected APY
    expect(reason).toContain('1800 bps'); // APY delta
  });
});
