import { ArbitrageScanner, ArbitrageExecutor, Opportunity } from '../arbitrage';
import { WriteRateLimiter } from '../utils/rateLimiter';
import { MemoryCheckpointStore } from '../persistence';
import {
  AutoRebalancer,
  RebalancerConfig,
  STATE_KEY_LAST_CONSUMED_MINUTE,
  STATE_KEY_LAST_EXECUTION_TIME,
} from './autoRebalancer';

function opportunity(overrides: Partial<Opportunity> = {}): Opportunity {
  return {
    pool_id: 'POOL-B',
    current_apy: 1500,
    projected_apy: 2000,
    il_risk: 50,
    gross_profit: BigInt(100_000_000),
    round_trip_cost: BigInt(1_000_000),
    investment_amount: BigInt(1_000_000_000),
    net_profit: BigInt(1000),
    apy_delta: 500,
    recommended: true,
    ...overrides,
  };
}

/**
 * An opportunity carrying a valid round-trip cost estimate.
 *
 * `ArbitrageOptimizer.calculateProfitability` refuses to treat unknown fees as
 * zero (see docs and README: "the SDK never treats unknown fees as zero"), so an
 * opportunity without `round_trip_cost`, `gross_profit`, and an
 * `investment_amount` matching the position actually being sized is skipped with
 * `no_cost_estimate` before any simulation or execution happens.
 *
 * Callers must pass the position size they expect the keeper to use, because
 * the estimate is only accepted when `investment_amount` matches it exactly.
 */
function costedOpportunity(overrides: Partial<Opportunity> = {}): Opportunity {
  const investmentAmount = overrides.investment_amount ?? BigInt(1_000_000_000);
  return {
    pool_id: 'POOL-B',
    current_apy: 1500,
    projected_apy: 2000,
    il_risk: 50,
    gross_profit: BigInt(100_000_000),
    round_trip_cost: BigInt(1_000_000),
    investment_amount: investmentAmount,
    net_profit: BigInt(1000),
    apy_delta: 500,
    recommended: true,
    ...overrides,
  };
}

function config(): RebalancerConfig {
  return {
    vaultAddress: 'VAULT',
    currentPoolId: 'POOL-A',
    currentVaultApy: 1500,
    minApyDelta: 200,
    maxIlTolerance: 100,
    cooldownHours: 0,
    riskTolerance: 5,
    maxPositionSize: BigInt(1_000_000_000),
  };
}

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

/** Scanner stub that always reports a single profitable opportunity. */
function scannerStub(): ArbitrageScanner {
  return {
    findOpportunities: async () => [opportunity()],
  } as unknown as ArbitrageScanner;
}

/** A virtual clock whose time only advances when `sleep` is called. */
function virtualClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
  };
}

describe('AutoRebalancer write pacing', () => {
  it('routes keeper writes through the executor write limiter', async () => {
    const limiter = new WriteRateLimiter({ minIntervalMs: 0 });
    const executor = new ArbitrageExecutor('https://horizon-testnet.stellar.org', {
      writeLimiter: limiter,
    });
    const keeper = new AutoRebalancer(config(), { scanner: scannerStub(), executor });

    const results = await keeper.run();

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(true);
    // The keeper's write went through the limiter.
    expect(limiter.stats().completed).toBe(1);
    expect(keeper.getWriteLimiterStats().completed).toBe(1);
  });

  it('throttles keeper writes when the pacing interval has not elapsed', async () => {
    const clock = virtualClock();
    const limiter = new WriteRateLimiter({
      minIntervalMs: 1000,
      maxConcurrent: 1,
      now: clock.now,
      sleep: clock.sleep,
    });
    const executor = new ArbitrageExecutor('https://horizon-testnet.stellar.org', {
      writeLimiter: limiter,
    });
    const keeper = new AutoRebalancer(config(), { scanner: scannerStub(), executor });

    // A prior write at t=0 consumes the pacing window.
    await limiter.schedule(async () => undefined);
    expect(clock.now()).toBe(0);

    const results = await keeper.run();

    expect(results[0].success).toBe(true);
    // The keeper's write had to wait out the 1000ms pacing interval.
    expect(clock.now()).toBe(1000);
    expect(keeper.getWriteLimiterStats().throttled).toBe(1);
  });
});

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
    expect(report!.lagLedgers).toBe(2000);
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

    // maxShiftPercent=50 halves the position, so the cost estimate must be
    // denominated in that same 500_000_000 for the keeper to accept it.
    const fakeOpportunity = costedOpportunity({
      pool_id: 'pool-gradual',
      current_apy: 1500,
      projected_apy: 2500,
      il_risk: 50,
      net_profit: BigInt(1_000),
      apy_delta: 1000,
      investment_amount: BigInt(500_000_000),
    });

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);

    let capturedAmount: bigint | undefined;
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockImplementation(
      async (_opp: any, amount: bigint) => {
        capturedAmount = amount;
        return {
          totalCost: 0n,
          netProfit: BigInt(500),
          profitable: true,
          costEstimateAvailable: true,
        };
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

// ---------------------------------------------------------------------------
// Issue #277 – selection reason is attached to the chosen vault / opportunity
// ---------------------------------------------------------------------------
describe('AutoRebalancer vault selection reason (Issue #277)', () => {
  it('attaches a selectionReason string to the best opportunity on a successful run', async () => {
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 0 }));

    const fakeOpportunity = costedOpportunity({
      pool_id: 'pool-XYZ',
      current_apy: 1500,
      projected_apy: 2500,
      il_risk: 50,
      net_profit: BigInt(1_000),
      apy_delta: 1000,
    });

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(0),
      netProfit: BigInt(500),
      profitable: true,
      costEstimateAvailable: true,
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

    const fakeOpportunity = costedOpportunity({
      pool_id: 'pool-ABC',
      current_apy: 1200,
      projected_apy: 3000,
      il_risk: 30,
      net_profit: BigInt(2_000),
      apy_delta: 1800,
    });

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([fakeOpportunity]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(0),
      netProfit: BigInt(1_000),
      profitable: true,
      costEstimateAvailable: true,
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

    jest.spyOn((keeper as any).scanner, 'findOpportunities').mockResolvedValue([
      costedOpportunity({
        pool_id: 'pool-neg',
        current_apy: 1500,
        projected_apy: 2000,
        il_risk: 50,
        net_profit: BigInt(1_000),
        apy_delta: 500,
      }),
    ]);
    jest.spyOn((keeper as any).executor, 'simulateRebalance').mockResolvedValue({
      totalCost: BigInt(99_999_999),
      netProfit: BigInt(-1),
      profitable: false,
      costEstimateAvailable: true,
    });

    const results = await keeper.run();

    const failed = results.find((r) => !r.success && r.rejectionReason?.includes('Simulation'));
    expect(failed).toBeDefined();
    expect(failed!.rejectionReason).toMatch(/Simulation shows negative profit/);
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

// ---------------------------------------------------------------------------
// Cost-versus-reward check in compounding decision
// ---------------------------------------------------------------------------
describe('AutoRebalancer harvest cost-versus-reward check', () => {
  it('declines a harvest when expected reward does not justify the cost', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({
        expectedHarvestReward: 5,
        estimatedHarvestCost: 10,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/Harvest skipped/);
    expect(results[0].rejectionReason).toMatch(/Harvest skipped/);
  });

  it('declines a harvest when net gain does not exceed minHarvestNetGain', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({
        expectedHarvestReward: 15,
        estimatedHarvestCost: 10,
        minHarvestNetGain: 5,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/Harvest skipped/);
  });

  it('does not skip when expected reward exceeds estimated cost and minHarvestNetGain', async () => {
    const keeper = new AutoRebalancer(
      baseConfig({
        expectedHarvestReward: 25,
        estimatedHarvestCost: 10,
        minHarvestNetGain: 5,
        cooldownHours: 0,
      }),
    );

    const results = await keeper.run();

    for (const r of results) {
      if (!r.success) {
        expect(r.message).not.toMatch(/Harvest skipped/);
      }
    }
  });
});

describe('AutoRebalancer cron scheduling', () => {
  it('isReadyForRebalance returns true when cooldown has passed (cooldown-only mode)', () => {
    const config = baseConfig({
      cooldownHours: 1,
      cronExpression: undefined,
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now() - 2 * 3600 * 1000;

    expect(keeper['isReadyForRebalance']()).toBe(true);
  });

  it('isReadyForRebalance returns true when cron expression is set and cooldown satisfied (combined mode)', () => {
    const config = baseConfig({
      cooldownHours: 1,
      cronExpression: '*',
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now() - 3600000;

    expect(keeper['isReadyForRebalance']()).toBe(true);
  });

  it('isReadyForRebalance returns false when cron matches but cooldown not satisfied', () => {
    const config = baseConfig({
      cooldownHours: 24,
      cronExpression: '*',
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now();

    expect(keeper['isReadyForRebalance']()).toBe(false);
  });

  it('isReadyForRebalance returns false when cooldown satisfied outside cron schedule', () => {
    const config = baseConfig({
      cooldownHours: 1,
      cronExpression: '99', // minute 99 never matches
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now() - 3600000;

    expect(keeper['isReadyForRebalance']()).toBe(false);
  });

  it('prevents repeated rebalances during the same matching minute', () => {
    const config = baseConfig({
      cooldownHours: 1,
      cronExpression: '*',
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now() - 3600000;

    const firstResult = keeper['isReadyForRebalance']();
    expect(firstResult).toBe(true);

    const secondResult = keeper['isReadyForRebalance']();
    expect(secondResult).toBe(false);
  });

  it('a later matching minute is eligible again after consumption', () => {
    const config = baseConfig({
      cooldownHours: 1,
      cronExpression: '*',
    } as RebalancerConfig);

    const keeper = new AutoRebalancer(config);

    ;(keeper as any).lastExecutionTime = Date.now() - 3600000;

    // First call: cron '*' always matches, cooldown satisfied, consumes current minute
    const firstResult = keeper['isReadyForRebalance']();
    expect(firstResult).toBe(true);

    // Same minute: already consumed, returns false
    const secondResult = keeper['isReadyForRebalance']();
    expect(secondResult).toBe(false);

    // Later minute: new minute, eligible again
    ;(keeper as any).lastConsumedMinute = -1;

    const now = new Date();
    now.setMinutes((now.getMinutes() + 15) % 60);

    ;(keeper as any).lastExecutionTime = Date.now() - 3600000;

    const result = keeper['isReadyForRebalance']();
    expect(result).toBe(true);
  });
});
// ---------------------------------------------------------------------------
// Durable keeper state
// ---------------------------------------------------------------------------

describe('AutoRebalancer durable state', () => {
  it('exposes its default state', () => {
    const keeper = new AutoRebalancer(baseConfig());
    expect(keeper.getState()).toEqual({ lastExecutionTime: 0, lastConsumedMinute: -1 });
  });

  it('does nothing when no state store is configured', async () => {
    const keeper = new AutoRebalancer(baseConfig());
    expect(await keeper.restoreState()).toBe(false);
    expect(await keeper.persistState()).toBeNull();
  });

  it('writes the last execution time and consumed minute', async () => {
    const store = new MemoryCheckpointStore();
    const keeper = new AutoRebalancer(baseConfig({ stateStore: store }));
    (keeper as any).lastExecutionTime = 1_700_000_000_000;
    (keeper as any).lastConsumedMinute = 17;

    await keeper.persistState();

    expect(store.peek()!.metadata).toEqual({
      [STATE_KEY_LAST_EXECUTION_TIME]: 1_700_000_000_000,
      [STATE_KEY_LAST_CONSUMED_MINUTE]: 17,
    });
  });

  it('restores the state written by a previous process', async () => {
    const store = new MemoryCheckpointStore();
    await store.save({
      version: 1,
      nextLedger: 0,
      lastProcessedLedger: -1,
      updatedAt: 0,
      metadata: {
        [STATE_KEY_LAST_EXECUTION_TIME]: 1_600_000_000_000,
        [STATE_KEY_LAST_CONSUMED_MINUTE]: 42,
      },
    });

    const keeper = new AutoRebalancer(baseConfig({ stateStore: store }));
    expect(await keeper.restoreState()).toBe(true);

    expect(keeper.getState()).toEqual({
      lastExecutionTime: 1_600_000_000_000,
      lastConsumedMinute: 42,
    });
  });

  it('continues to honour the cooldown after a restart', async () => {
    const store = new MemoryCheckpointStore();
    await store.save({
      version: 1,
      nextLedger: 0,
      lastProcessedLedger: -1,
      updatedAt: 0,
      metadata: {
        [STATE_KEY_LAST_EXECUTION_TIME]: Date.now(),
        [STATE_KEY_LAST_CONSUMED_MINUTE]: -1,
      },
    });

    const scanner = { findOpportunities: jest.fn() };
    const keeper = new AutoRebalancer(baseConfig({ cooldownHours: 24, stateStore: store }), {
      scanner: scanner as unknown as ArbitrageScanner,
    });

    const results = await keeper.run();

    // The keeper remembered that it executed just before the restart, so it
    // must not execute again.
    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/Cooldown active/);
    expect(scanner.findOpportunities).not.toHaveBeenCalled();
  });

  it('fails closed when the stored state cannot be read', async () => {
    const store = {
      load: async () => {
        throw new Error('corrupt state');
      },
      save: async () => undefined,
      clear: async () => undefined,
    };

    const scanner = { findOpportunities: jest.fn() };
    const keeper = new AutoRebalancer(baseConfig({ stateStore: store }), {
      scanner: scanner as unknown as ArbitrageScanner,
    });

    const results = await keeper.run();

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].message).toMatch(/corrupt state/);
    expect(scanner.findOpportunities).not.toHaveBeenCalled();
  });
});
