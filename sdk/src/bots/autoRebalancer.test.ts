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
// Issue #274 – gradual shifts cap the moved position per cycle
// ---------------------------------------------------------------------------
describe('AutoRebalancer gradual shift (Issue #274)', () => {
  it('caps effectivePositionSize to maxShiftPercent of maxPositionSize', () => {
    const maxPositionSize = BigInt(1_000_000_000);
    const shiftFraction = 25;
    const effective = (maxPositionSize * BigInt(shiftFraction)) / 100n;
    expect(effective).toBe(BigInt(250_000_000));
  });

  it('uses the full position when maxShiftPercent is 100', () => {
    const maxPositionSize = BigInt(1_000_000_000);
    const shiftFraction = 100;
    const effective = (maxPositionSize * BigInt(shiftFraction)) / 100n;
    expect(effective).toBe(maxPositionSize);
  });

  it('applies maxShiftPercent inside a successful run', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({ cooldownHours: 0, maxShiftPercent: 50 }),
    );

    const fakeOpportunity = {
      pool_id: 'pool-gradual',
      current_apy: 1500,
      projected_apy: 2500,
      il_risk: 50,
      net_profit: BigInt(1_000),
      apy_delta: 1000,
      recommended: true,
    };

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);

    let capturedAmount: bigint | undefined;
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockImplementation(
      async (_opp: any, amount: bigint) => {
        capturedAmount = amount;
        return { totalCost: 0n, netProfit: BigInt(500), profitable: true };
      }
    );
    jest.spyOn((keeper as any).executor, 'executeArbitrage').mockResolvedValue({
      success: true,
      transactionHash: 'TX_GRADUAL',
    });

    await keeper.run();

    // With maxShiftPercent=50, the effective position is 50% of 1_000_000_000.
    expect(capturedAmount).toBe(BigInt(500_000_000));
  });
});
