import React from 'react';
import { render, screen } from '@testing-library/react';
import { InsuranceHistory } from '@/components/InsuranceHistory';
import { buildInsuranceHistoryRows, summarizeInsuranceHistory } from '@/lib/insuranceHistory';
import type { InsurancePolicy } from '../../sdk/src/insurance';

const policy = (id: bigint, startTime: number, claimed = false): InsurancePolicy => ({
  policyId: id,
  owner: 'GABC',
  coverageAmount: id * 1_000n,
  premiumPaid: id * 10n,
  startPriceRatio: 1_000_000n,
  startTime,
  expiry: startTime + 30 * 86400,
  claimed,
  autoRenew: false,
});

describe('InsuranceHistory', () => {
  it('sorts newest policies first and summarizes coverage and premiums', () => {
    const rows = buildInsuranceHistoryRows([policy(1n, 100), policy(2n, 200)], 30 * 86400 + 101);
    expect(rows.map((row) => row.policy.policyId)).toEqual([2n, 1n]);
    expect(summarizeInsuranceHistory(rows)).toMatchObject({
      totalCoverage: 3_000n,
      totalPremiums: 30n,
      activeCoverage: 2_000n,
    });
  });

  it('labels claimed and expired policies distinctly', () => {
    const rows = buildInsuranceHistoryRows([policy(1n, 0, true), policy(2n, 0)], 31 * 86400);
    expect(rows.map((row) => row.status)).toEqual(['expired', 'claimed']);
  });

  it('renders an explicit empty state', () => {
    render(<InsuranceHistory policies={[]} />);
    expect(screen.getByRole('status')).toHaveTextContent('No coverage or premium history');
  });
});
