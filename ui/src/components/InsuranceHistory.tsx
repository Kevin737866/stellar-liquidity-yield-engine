import React, { useMemo } from 'react';
import type { InsurancePolicy } from '../../../sdk/src/insurance';
import {
  buildInsuranceHistoryRows,
  summarizeInsuranceHistory,
  type InsuranceHistoryStatus,
} from '@/lib/insuranceHistory';

interface InsuranceHistoryProps {
  policies: readonly InsurancePolicy[];
  nowSeconds?: number;
  decimals?: number;
}

function formatAmount(value: bigint, decimals: number): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = value / divisor;
  const fraction = (value % divisor).toString().padStart(decimals, '0').slice(0, 2);
  return `${whole.toLocaleString()}.${fraction}`;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleDateString();
}

function statusLabel(status: InsuranceHistoryStatus): string {
  return status[0].toUpperCase() + status.slice(1);
}

export function InsuranceHistory({ policies, nowSeconds, decimals = 7 }: InsuranceHistoryProps) {
  const rows = useMemo(
    () => buildInsuranceHistoryRows(policies, nowSeconds),
    [policies, nowSeconds],
  );
  const summary = useMemo(() => summarizeInsuranceHistory(rows), [rows]);

  return (
    <section aria-labelledby="insurance-history-title" className="insurance-card insurance-history">
      <h3 id="insurance-history-title" className="insurance-card__title">
        📈 Coverage &amp; Premium History
      </h3>
      <div className="insurance-history__summary" aria-label="Insurance history summary">
        <span>Total coverage: <strong>{formatAmount(summary.totalCoverage, decimals)} XLM</strong></span>
        <span>Premiums paid: <strong>{formatAmount(summary.totalPremiums, decimals)} XLM</strong></span>
        <span>Active coverage: <strong>{formatAmount(summary.activeCoverage, decimals)} XLM</strong></span>
      </div>
      {rows.length === 0 ? (
        <p className="insurance-history__empty" role="status">
          No coverage or premium history is available yet.
        </p>
      ) : (
        <div className="insurance-history__table-wrap">
          <table aria-label="Insurance coverage and premium history">
            <thead>
              <tr>
                <th>Policy</th>
                <th>Started</th>
                <th>Coverage</th>
                <th>Premium</th>
                <th>Term</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ policy, status, coveragePeriodDays }) => (
                <tr key={policy.policyId.toString()}>
                  <td>#{policy.policyId.toString()}</td>
                  <td>{formatDate(policy.startTime)}</td>
                  <td>{formatAmount(policy.coverageAmount, decimals)} XLM</td>
                  <td>{formatAmount(policy.premiumPaid, decimals)} XLM</td>
                  <td>{coveragePeriodDays}d</td>
                  <td><span className={`insurance-history__status insurance-history__status--${status}`}>{statusLabel(status)}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
