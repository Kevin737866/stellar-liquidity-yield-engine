import type { InsurancePolicy } from '../../../sdk/src/insurance';

export type InsuranceHistoryStatus = 'active' | 'expired' | 'claimed';

export interface InsuranceHistoryRow {
  policy: InsurancePolicy;
  status: InsuranceHistoryStatus;
  coveragePeriodDays: number;
}

export interface InsuranceHistorySummary {
  totalCoverage: bigint;
  totalPremiums: bigint;
  activeCoverage: bigint;
  claimedCount: number;
}

export function getInsuranceHistoryStatus(
  policy: InsurancePolicy,
  nowSeconds = Math.floor(Date.now() / 1000),
): InsuranceHistoryStatus {
  if (policy.claimed) return 'claimed';
  return policy.expiry <= nowSeconds ? 'expired' : 'active';
}

export function buildInsuranceHistoryRows(
  policies: readonly InsurancePolicy[],
  nowSeconds = Math.floor(Date.now() / 1000),
): InsuranceHistoryRow[] {
  return [...policies]
    .sort((a, b) => b.startTime - a.startTime || Number(b.policyId - a.policyId))
    .map((policy) => ({
      policy,
      status: getInsuranceHistoryStatus(policy, nowSeconds),
      coveragePeriodDays: Math.max(0, Math.ceil((policy.expiry - policy.startTime) / 86400)),
    }));
}

export function summarizeInsuranceHistory(
  rows: readonly InsuranceHistoryRow[],
): InsuranceHistorySummary {
  return rows.reduce(
    (summary, row) => ({
      totalCoverage: summary.totalCoverage + row.policy.coverageAmount,
      totalPremiums: summary.totalPremiums + row.policy.premiumPaid,
      activeCoverage:
        summary.activeCoverage +
        (row.status === 'active' ? row.policy.coverageAmount : 0n),
      claimedCount: summary.claimedCount + (row.status === 'claimed' ? 1 : 0),
    }),
    { totalCoverage: 0n, totalPremiums: 0n, activeCoverage: 0n, claimedCount: 0 },
  );
}
