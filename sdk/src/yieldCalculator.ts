import { Address } from 'stellar-sdk';
import {
  ImpermanentLossData,
  RealizedImpermanentLossData,
  ImpermanentLossBreakdown,
  ApyProjection,
  FeeRevenue,
  PoolInfo,
  TokenInfo,
  PriceData,
  TimeInterval,
  PerformanceSnapshot,
  HarvestEvent,
  HarvestEfficiencyMetrics
} from './types';

export class YieldCalculator {
  private static isValidRatio(value: number): boolean {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
  }
  /**
   * Calculate impermanent loss for a liquidity position
   */
  static calculateImpermanentLoss(
    initialPriceRatio: number,
    currentPriceRatio: number,
    timeElapsed: number
  ): ImpermanentLossData {
    // A non-positive baseline is undefined for the IL formula; return a
    // zero-damage result instead of NaN/Infinity so callers can render.
    if (!this.isValidRatio(initialPriceRatio) || !this.isValidRatio(currentPriceRatio)) {
      return {
        currentPriceRatio,
        initialPriceRatio,
        ilPercent: 0,
        timeElapsed
      };
    }

    // IL formula: 2 * sqrt(price_ratio) / (1 + price_ratio) - 1
    const priceRatio = currentPriceRatio / initialPriceRatio;
    const sqrtRatio = Math.sqrt(priceRatio);
    const ilPercent = (2 * sqrtRatio / (1 + priceRatio) - 1) * 100;

    return {
      currentPriceRatio,
      initialPriceRatio,
      ilPercent,
      timeElapsed
    };
  }

  static calculateRealizedImpermanentLoss(
    initialPriceRatio: number,
    exitPriceRatio: number,
    timeElapsed: number = 0,
  ): RealizedImpermanentLossData {
    const result = this.calculateImpermanentLoss(initialPriceRatio, exitPriceRatio, timeElapsed);
    return {
      initialPriceRatio: result.initialPriceRatio,
      exitPriceRatio: result.currentPriceRatio,
      ilPercent: result.ilPercent,
      timeElapsed: Number.isFinite(timeElapsed) ? timeElapsed : 0,
    };
  }

  /** Separate IL locked in by closed positions from the mark-to-market IL. */
  static calculateImpermanentLossBreakdown(
    initialPriceRatio: number,
    currentPriceRatio: number,
    closedPriceRatios: number[] = [],
    timeElapsed: number = 0,
  ): ImpermanentLossBreakdown {
    const exits = Array.isArray(closedPriceRatios) ? closedPriceRatios : [];
    const skippedPriceRatios: number[] = [];
    const elapsed = Number.isFinite(timeElapsed) ? timeElapsed : 0;
    if (!this.isValidRatio(initialPriceRatio)) {
      skippedPriceRatios.push(initialPriceRatio, ...exits);
      if (!this.isValidRatio(currentPriceRatio)) skippedPriceRatios.push(currentPriceRatio);
      return { initialPriceRatio, currentPriceRatio, openPriceRatio: initialPriceRatio, realizedIlPercent: 0, unrealizedIlPercent: 0, totalIlPercent: 0, closedPriceRatios: [], skippedPriceRatios, timeElapsed: elapsed };
    }
    let openPriceRatio = initialPriceRatio;
    let realizedIlPercent = 0;
    const acceptedRatios: number[] = [];
    for (const exitRatio of exits) {
      if (!this.isValidRatio(exitRatio)) { skippedPriceRatios.push(exitRatio); continue; }
      realizedIlPercent += this.calculateImpermanentLoss(openPriceRatio, exitRatio, 0).ilPercent;
      acceptedRatios.push(exitRatio);
      openPriceRatio = exitRatio;
    }
    if (!this.isValidRatio(currentPriceRatio)) skippedPriceRatios.push(currentPriceRatio);
    const unrealizedIlPercent = this.isValidRatio(currentPriceRatio)
      ? this.calculateImpermanentLoss(openPriceRatio, currentPriceRatio, 0).ilPercent
      : 0;
    return { initialPriceRatio, currentPriceRatio, openPriceRatio, realizedIlPercent, unrealizedIlPercent, totalIlPercent: realizedIlPercent + unrealizedIlPercent, closedPriceRatios: acceptedRatios, skippedPriceRatios, timeElapsed: elapsed };
  }

  /**
   * Project APY based on historical data and market conditions
   */
  static projectApy(
    historicalApy: number[],
    marketConditions: {
      volatility: number;
      trend: 'bullish' | 'bearish' | 'neutral';
      volume: number;
    },
    timeHorizon: number
  ): ApyProjection {
    // No historical data to project from — report a zero projection with no
    // confidence rather than producing NaN averages.
    if (historicalApy.length === 0) {
      return {
        projectedApy: 0,
        confidence: 0,
        timeHorizon,
        factors: ['Historical APY: no data available']
      };
    }

    // Calculate average historical APY
    const avgHistoricalApy = historicalApy.reduce((sum, apy) => sum + apy, 0) / historicalApy.length;
    
    // Calculate volatility
    const variance = historicalApy.reduce((sum, apy) => {
      return sum + Math.pow(apy - avgHistoricalApy, 2);
    }, 0) / historicalApy.length;
    const volatility = Math.sqrt(variance);
    
    // Adjust based on market conditions
    let projectedApy = avgHistoricalApy;
    let confidence = 85; // Base confidence
    
    switch (marketConditions.trend) {
      case 'bullish':
        projectedApy *= 1.2; // 20% boost
        confidence += 10;
        break;
      case 'bearish':
        projectedApy *= 0.8; // 20% reduction
        confidence -= 15;
        break;
      case 'neutral':
        // No adjustment
        break;
    }
    
    // Factor in volume
    if (marketConditions.volume > 1000000) { // High volume
      projectedApy *= 1.1; // 10% boost
      confidence += 5;
    } else if (marketConditions.volume < 100000) { // Low volume
      projectedApy *= 0.9; // 10% reduction
      confidence -= 10;
    }
    
    // Factor in volatility
    if (volatility > 50) { // High volatility
      confidence -= 20;
    } else if (volatility < 10) { // Low volatility
      confidence += 10;
    }
    
    // Ensure confidence stays within bounds
    confidence = Math.max(0, Math.min(100, confidence));
    
    // Generate factors for the projection
    const factors = [
      `Historical APY: ${avgHistoricalApy.toFixed(2)}%`,
      `Market trend: ${marketConditions.trend}`,
      `Volume: $${marketConditions.volume.toLocaleString()}`,
      `Volatility: ${volatility.toFixed(2)}%`,
      `Time horizon: ${timeHorizon} days`
    ];
    
    return {
      projectedApy,
      confidence,
      timeHorizon,
      factors
    };
  }

  /**
   * Estimate fee revenue for a vault
   */
  static estimateFeeRevenue(
    totalValueLocked: bigint,
    harvestFeeRate: number, // Basis points
    withdrawalFeeRate: number, // Basis points
    managementFeeRate: number, // Annual basis points
    performanceFeeRate: number, // Basis points
    apy: number, // Basis points
    period: TimeInterval
  ): FeeRevenue {
    const periodDays = (period.end - period.start) / (24 * 60 * 60 * 1000);
    const periodYears = periodDays / 365.25;
    
    // Calculate harvest fees (based on yield generated)
    const yieldGenerated = (totalValueLocked * BigInt(apy) / 10000n) * BigInt(Math.floor(periodYears * 10000)) / 10000n;
    const harvestFees = yieldGenerated * BigInt(harvestFeeRate) / 10000n;
    
    // Estimate withdrawal fees (assume 10% of TVL is withdrawn per period)
    const estimatedWithdrawals = totalValueLocked * 10n / 100n;
    const withdrawalFees = estimatedWithdrawals * BigInt(withdrawalFeeRate) / 10000n;
    
    // Calculate management fees
    const managementFees = totalValueLocked * BigInt(managementFeeRate) * BigInt(Math.floor(periodYears * 10000)) / 10000n / 10000n;
    
    // Calculate performance fees (if APY exceeds threshold, assume 20%)
    const performanceThreshold = 1000; // 10% APY threshold
    let performanceFees = 0n;
    if (apy > performanceThreshold) {
      const excessApy = apy - performanceThreshold;
      const excessYield = (totalValueLocked * BigInt(excessApy) / 10000n) * BigInt(Math.floor(periodYears * 10000)) / 10000n;
      performanceFees = excessYield * BigInt(performanceFeeRate) / 10000n;
    }
    
    const totalFees = harvestFees + withdrawalFees + managementFees + performanceFees;
    
    return {
      harvestFees,
      withdrawalFees,
      managementFees,
      performanceFees,
      totalFees
    };
  }

  /**
   * Calculate optimal deposit amounts for balanced liquidity
   */
  static calculateOptimalDeposit(
    poolInfo: PoolInfo,
    targetValue: bigint,
    slippageTolerance: number // Basis points
  ): { amountA: bigint; amountB: bigint; expectedLpTokens: bigint } {
    // Calculate the current ratio
    const currentRatio = Number(poolInfo.reserveA) / Number(poolInfo.reserveB);
    
    // Calculate optimal amounts based on current pool ratio
    let amountA: bigint;
    let amountB: bigint;
    
    if (currentRatio > 1) {
      // Token A is more valuable, need less of it
      amountA = targetValue * 10000n / BigInt(Math.floor(currentRatio * 10000));
      amountB = targetValue;
    } else {
      // Token B is more valuable, need less of it
      amountA = targetValue;
      amountB = targetValue * BigInt(Math.floor(currentRatio * 10000)) / 10000n;
    }
    
    // Calculate expected LP tokens (simplified)
    const totalLiquidity = poolInfo.totalLiquidity;
    const expectedLpTokens = (amountA + amountB) * 10000n / (totalLiquidity + 10000n);
    
    return {
      amountA,
      amountB,
      expectedLpTokens
    };
  }

  /**
   * Calculate compound interest with auto-compounding
   */
  static calculateCompoundInterest(
    principal: bigint,
    apy: number, // Basis points
    compoundingFrequency: number, // Times per year
    timeYears: number
  ): { finalAmount: bigint; totalInterest: bigint; effectiveApy: number } {
    // APY arrives in basis points (10000 = 100%); convert to a decimal
    // fraction for the compounding formula.
    const rate = apy / 10000;
    const n = compoundingFrequency;
    const t = timeYears;

    // Compound interest formula: A = P(1 + r/n)^(nt)
    const compoundFactor = Math.pow(1 + rate / n, n * t);
    const finalAmount = principal * BigInt(Math.floor(compoundFactor * 1000000)) / 1000000n;
    const totalInterest = finalAmount - principal;

    // Effective APY is undefined for a zero/negative horizon; report 0 so
    // consumers don't receive NaN from `Math.pow(1, 1/t)`.
    const effectiveApy = t > 0
      ? (Math.pow(compoundFactor, 1 / t) - 1) * 10000
      : 0;

    return {
      finalAmount,
      totalInterest,
      effectiveApy
    };
  }

  /**
   * Calculate risk-adjusted returns (Sharpe ratio)
   */
  static calculateSharpeRatio(
    returns: number[],
    riskFreeRate: number // Annual risk-free rate in basis points
  ): number {
    if (returns.length === 0) return 0;
    
    const avgReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / returns.length;
    const volatility = Math.sqrt(variance);
    
    if (volatility === 0) return 0;
    
    // Sharpe ratio = (avg_return - risk_free_rate) / volatility
    const excessReturn = avgReturn - riskFreeRate;
    return excessReturn / volatility;
  }

  /**
   * Calculate maximum drawdown
   */
  static calculateMaxDrawdown(values: number[]): { maxDrawdown: number; maxDrawdownPeriod: TimeInterval } {
    if (values.length === 0) return { maxDrawdown: 0, maxDrawdownPeriod: { start: 0, end: 0 } };
    
    let maxDrawdown = 0;
    let peak = values[0];
    let trough = values[0];
    let maxDrawdownStart = 0;
    let maxDrawdownEnd = 0;
    
    for (let i = 1; i < values.length; i++) {
      if (values[i] > peak) {
        peak = values[i];
        trough = values[i];
      } else if (values[i] < trough) {
        trough = values[i];
        const drawdown = (peak - trough) / peak;
        
        if (drawdown > maxDrawdown) {
          maxDrawdown = drawdown;
          maxDrawdownStart = i - 1; // Approximate
          maxDrawdownEnd = i;
        }
      }
    }
    
    return {
      maxDrawdown: maxDrawdown * 100, // Convert to percentage
      maxDrawdownPeriod: {
        start: maxDrawdownStart,
        end: maxDrawdownEnd
      }
    };
  }

  /**
   * Calculate liquidity depth impact
   */
  static calculateLiquidityDepthImpact(
    poolInfo: PoolInfo,
    tradeAmount: bigint
  ): { priceImpact: number; effectivePrice: number } {
    // Simplified constant product formula impact calculation
    const reserveA = Number(poolInfo.reserveA);
    const reserveB = Number(poolInfo.reserveB);
    const tradeAmountNum = Number(tradeAmount);
    
    // Calculate price impact using x*y=k formula
    const newReserveA = reserveA + tradeAmountNum;
    const newReserveB = (reserveA * reserveB) / newReserveA;
    
    const priceImpact = (reserveB - newReserveB) / reserveB;
    const effectivePrice = newReserveB / newReserveA;
    
    return {
      priceImpact: priceImpact * 100, // Convert to percentage
      effectivePrice
    };
  }

  /**
   * Calculate yield farming metrics
   */
  static calculateYieldFarmingMetrics(
    poolInfo: PoolInfo,
    userLiquidity: bigint,
    rewardTokens: TokenInfo[],
    rewardRates: Map<Address, bigint>,
    period: TimeInterval
  ): {
    baseApy: number;
    rewardApy: number;
    totalApy: number;
    dailyRewards: Map<Address, bigint>;
  } {
    const periodDays = (period.end - period.start) / (24 * 60 * 60 * 1000);
    
    // Calculate base APY from trading fees
    const dailyVolume = Number(poolInfo.volume24h);
    const dailyFees = dailyVolume * poolInfo.feeRate / 10000;
    const yearlyFees = dailyFees * 365;
    const totalLiquidity = Number(poolInfo.totalLiquidity);
    const baseApy = (yearlyFees / totalLiquidity) * 10000; // Basis points
    
    // Calculate reward APY
    let totalRewardValue = 0;
    const dailyRewards = new Map<Address, bigint>();
    
    for (const [tokenAddress, rate] of rewardRates.entries()) {
      const tokenInfo = rewardTokens.find(t => t.address === tokenAddress);
      if (tokenInfo) {
        const dailyReward = rate * BigInt(86400) / 1000000n; // Convert to daily
        dailyRewards.set(tokenAddress, dailyReward);
        
        const yearlyReward = Number(dailyReward) * 365 * tokenInfo.price;
        totalRewardValue += yearlyReward;
      }
    }
    
    const rewardApy = (totalRewardValue / totalLiquidity) * 10000; // Basis points
    const totalApy = baseApy + rewardApy;
    
    return {
      baseApy,
      rewardApy,
      totalApy,
      dailyRewards
    };
  }

  /**
   * Simulate impermanent loss over time
   */
  static simulateImpermanentLoss(
    initialPriceRatio: number,
    volatility: number,
    timePeriod: number, // Days
    simulations: number = 1000
  ): {
    averageIl: number;
    worstCaseIl: number;
    bestCaseIl: number;
    ilDistribution: number[];
  } {
    const ilResults: number[] = [];
    
    for (let i = 0; i < simulations; i++) {
      // Simulate random walk for price ratio
      let currentRatio = initialPriceRatio;
      
      for (let day = 0; day < timePeriod; day++) {
        const randomShock = (Math.random() - 0.5) * 2 * volatility / 100;
        currentRatio *= (1 + randomShock);
      }
      
      // Calculate IL for this simulation
      const il = this.calculateImpermanentLoss(initialPriceRatio, currentRatio, timePeriod);
      ilResults.push(il.ilPercent);
    }
    
    // Calculate statistics
    ilResults.sort((a, b) => a - b);
    const averageIl = ilResults.reduce((sum, il) => sum + il, 0) / ilResults.length;
    const worstCaseIl = ilResults[0];
    const bestCaseIl = ilResults[ilResults.length - 1];
    
    return {
      averageIl,
      worstCaseIl,
      bestCaseIl,
      ilDistribution: ilResults
    };
  }

  /**
   * Compute the compound APY from a series of `PerformanceSnapshot` records.
   *
   * Each snapshot contributes its `apy` (in basis points) weighted by the
   * elapsed time between consecutive snapshots. If fewer than two snapshots
   * are provided the raw APY of the single snapshot is returned; an empty
   * array returns 0.
   *
   * Issue #128.
   */
  static calculateHistoricalAPY(snapshots: PerformanceSnapshot[]): number {
    if (snapshots.length === 0) return 0;
    if (snapshots.length === 1) return snapshots[0].apy;

    // Sort ascending by timestamp so time-weighting is correct.
    const sorted = [...snapshots].sort((a, b) => a.timestamp - b.timestamp);

    const totalPeriodSeconds =
      sorted[sorted.length - 1].timestamp - sorted[0].timestamp;

    if (totalPeriodSeconds <= 0) {
      // All snapshots at the same timestamp — plain average.
      const avg =
        sorted.reduce((sum, s) => sum + s.apy, 0) / sorted.length;
      return Math.round(avg);
    }

    // Time-weighted compound APY.
    // For each interval [i, i+1] compute the per-second rate from the
    // average APY of the two bounding snapshots, then chain-multiply.
    let compoundFactor = 1;
    for (let i = 0; i < sorted.length - 1; i++) {
      const intervalSeconds = sorted[i + 1].timestamp - sorted[i].timestamp;
      const avgApyBps = (sorted[i].apy + sorted[i + 1].apy) / 2;
      const annualRate = avgApyBps / 10000; // convert basis points → fraction
      const intervalYears = intervalSeconds / (365.25 * 24 * 3600);
      compoundFactor *= Math.pow(1 + annualRate, intervalYears);
    }

    // Back-convert to annual basis points.
    const annualisedDecimal = Math.pow(compoundFactor, 1 / (totalPeriodSeconds / (365.25 * 24 * 3600))) - 1;
    return Math.round(annualisedDecimal * 10000);
  }

  /**
   * Compute aggregate harvest efficiency metrics from a list of
   * `HarvestEvent` records.
   *
   * Returns zeros for all fields when the list is empty so callers don't
   * need to guard against undefined.
   *
   * Issue #128.
   */
  static calculateHarvestEfficiency(harvests: HarvestEvent[]): HarvestEfficiencyMetrics {
    if (harvests.length === 0) {
      return {
        totalRewards: 0n,
        totalGas: 0,
        efficiencyRatio: 0,
        avgGasPerHarvest: 0
      };
    }

    const totalRewards = harvests.reduce(
      (sum, h) => sum + h.rewardsHarvested,
      0n
    );
    const totalGas = harvests.reduce((sum, h) => sum + h.gasUsed, 0);
    const efficiencyRatio =
      totalGas > 0 ? Number(totalRewards) / totalGas : 0;
    const avgGasPerHarvest = totalGas / harvests.length;

    return {
      totalRewards,
      totalGas,
      efficiencyRatio,
      avgGasPerHarvest
    };
  }

  /**
   * Decide whether auto-compound should skip a harvest because executing it
   * would push the vault's projected impermanent loss past its tolerance limit.
   *
   * The harvest itself does not change the price ratio, but re-investing the
   * rewards increases the vault's exposure to the pool. This method checks
   * whether the IL at the current price ratio already exceeds `ilToleranceBps`
   * (basis points). When it does, compounding would deepen the loss in
   * absolute terms, so the harvest should be skipped.
   *
   * Returns `{ skip: true, reason }` when the tolerance would be breached and
   * `{ skip: false }` otherwise. `reason` is a human-readable string callers
   * can surface in logs or a UI.
   *
   * Issue #273.
   */
  static shouldSkipHarvestForIL(
    initialPriceRatio: number,
    currentPriceRatio: number,
    ilToleranceBps: number
  ): { skip: boolean; reason?: string } {
    const il = this.calculateImpermanentLoss(initialPriceRatio, currentPriceRatio, 0);
    // ilPercent is negative (a loss), so we compare the absolute value.
    const ilBps = Math.abs(il.ilPercent) * 100; // convert percent → basis points
    if (ilBps > ilToleranceBps) {
      return {
        skip: true,
        reason:
          `Harvest skipped: projected IL of ${ilBps.toFixed(0)} bps exceeds tolerance ` +
          `of ${ilToleranceBps} bps (price ratio moved from ${initialPriceRatio} to ${currentPriceRatio}).`
      };
    }
    return { skip: false };
  }

  /**
   * Decide whether auto-compound should skip a harvest because the expected
   * reward does not justify the estimated execution cost.
   *
   * Returns `{ skip: true, netGain, reason }` when the harvest is
   * uneconomical (`netGain <= minNetGain`, or invalid/negative inputs), and
   * `{ skip: false, netGain }` when the harvest is profitable.
   */
  static shouldSkipHarvestForCost(
    expectedReward: number,
    estimatedCost: number,
    minNetGain: number = 0
  ): { skip: boolean; netGain: number; reason?: string } {
    if (
      !Number.isFinite(expectedReward) ||
      !Number.isFinite(estimatedCost) ||
      !Number.isFinite(minNetGain) ||
      expectedReward < 0 ||
      estimatedCost < 0 ||
      minNetGain < 0
    ) {
      return {
        skip: true,
        netGain: 0,
        reason: 'Harvest skipped: invalid reward, cost, or minimum net gain input.',
      };
    }

    const netGain = expectedReward - estimatedCost;
    if (netGain <= minNetGain) {
      return {
        skip: true,
        netGain,
        reason:
          `Harvest skipped: expected reward (${expectedReward}) minus estimated cost ` +
          `(${estimatedCost}) yields net gain (${netGain}), which does not exceed ` +
          `minimum required net gain (${minNetGain}).`,
      };
    }

    return { skip: false, netGain };
  }

  /**
   * Compute historical impermanent loss from a series of price ratios.
   *
   * Issue #133: replaces simulated projection with actual indexed history
   * when available.
   */
  static computeHistoricalImpermanentLoss(
    initialPriceRatio: number,
    priceHistory: Array<{ timestamp: number; priceRatio: number }>
  ): Array<{ timestamp: number; priceRatio: number; ilPercent: number }> {
    return priceHistory.map((point) => {
      const il = this.calculateImpermanentLoss(initialPriceRatio, point.priceRatio, 0);
      return {
        timestamp: point.timestamp,
        priceRatio: point.priceRatio,
        ilPercent: il.ilPercent,
      };
    });
  }
}
