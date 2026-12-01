import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  buildDepositReview,
  calculateFee,
  formatBaseUnits,
  parseBaseUnits,
} from '@/lib/depositReview';
import { DepositReviewPanel } from '@/components/DepositReviewPanel';

describe('parseBaseUnits', () => {
  it('accepts whole base-unit amounts', () => {
    expect(parseBaseUnits('10000000')).toBe(10_000_000n);
    expect(parseBaseUnits(' 42 ')).toBe(42n);
  });

  it('rejects decimals, negatives, blanks, and non-numeric input', () => {
    expect(parseBaseUnits('1.5')).toBeNull();
    expect(parseBaseUnits('-1')).toBeNull();
    expect(parseBaseUnits('')).toBeNull();
    expect(parseBaseUnits('abc')).toBeNull();
  });
});

describe('formatBaseUnits', () => {
  it('formats stroops with the requested precision', () => {
    expect(formatBaseUnits(12_345_678n, 7)).toBe('1.2345678');
    expect(formatBaseUnits(1n, 7)).toBe('0.0000001');
    expect(formatBaseUnits(5n, 0)).toBe('5');
  });

  it('rejects invalid precision', () => {
    expect(() => formatBaseUnits(1n, -1)).toThrow(RangeError);
    expect(() => formatBaseUnits(1n, 1.5)).toThrow(RangeError);
  });
});

describe('calculateFee', () => {
  it('rounds down and treats missing rates as zero', () => {
    expect(calculateFee(10_000n, 100)).toBe(100n);
    expect(calculateFee(9_999n, 100)).toBe(99n);
    expect(calculateFee(10_000n, 0)).toBe(0n);
  });
});

describe('buildDepositReview', () => {
  const base = {
    vaultName: 'Stable Growth Vault',
    tokenA: 'XLM',
    tokenB: 'USDC',
    amountA: '10000000',
    amountB: '20000000',
    feeRateBps: 50,
    decimals: 7,
  };

  it('builds a valid review with formatted amounts and fees', () => {
    const review = buildDepositReview(base);

    expect(review.valid).toBe(true);
    expect(review.errors).toEqual([]);
    expect(review.vaultName).toBe('Stable Growth Vault');
    expect(review.lines).toEqual([
      {
        token: 'XLM',
        raw: 10_000_000n,
        formatted: '1.0000000',
        fee: 50_000n,
        feeFormatted: '0.0050000',
      },
      {
        token: 'USDC',
        raw: 20_000_000n,
        formatted: '2.0000000',
        fee: 100_000n,
        feeFormatted: '0.0100000',
      },
    ]);
  });

  it('reports zero and malformed amounts instead of throwing', () => {
    const review = buildDepositReview({ ...base, amountA: '0', amountB: '1.5' });

    expect(review.valid).toBe(false);
    expect(review.errors).toContain('XLM amount must be greater than zero.');
    expect(review.errors).toContain('USDC amount must be a whole number of base units.');
    expect(review.lines[0].raw).toBe(0n);
    expect(review.lines[1].raw).toBe(0n);
  });

  it('requires a vault name', () => {
    const review = buildDepositReview({ ...base, vaultName: '   ' });

    expect(review.valid).toBe(false);
    expect(review.errors).toContain('Select a vault before depositing.');
  });

  it('clamps an out-of-range fee rate and warns', () => {
    const review = buildDepositReview({ ...base, feeRateBps: 20_000 });

    expect(review.feeRateBps).toBe(10_000);
    expect(review.warnings[0]).toContain('clamped');
    expect(review.lines[0].fee).toBe(10_000_000n);
  });

  it('treats a non-integer fee rate as zero with a warning', () => {
    const review = buildDepositReview({ ...base, feeRateBps: 1.5 });

    expect(review.feeRateBps).toBe(0);
    expect(review.warnings[0]).toContain('treated as 0%');
  });
});

describe('DepositReviewPanel', () => {
  const review = buildDepositReview({
    vaultName: 'Stable Growth Vault',
    tokenA: 'XLM',
    tokenB: 'USDC',
    amountA: '10000000',
    amountB: '20000000',
    feeRateBps: 50,
  });

  it('summarizes the vault, amounts, and fees before confirming', () => {
    render(
      <DepositReviewPanel review={review} onConfirm={jest.fn()} onCancel={jest.fn()} />,
    );

    expect(screen.getByRole('heading', { name: 'Review your deposit' })).toBeInTheDocument();
    expect(screen.getByText('Stable Growth Vault')).toBeInTheDocument();
    expect(screen.getByText('1.0000000')).toBeInTheDocument();
    expect(screen.getByText('2.0000000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /confirm deposit/i })).toBeEnabled();
  });

  it('blocks confirmation for an invalid review', () => {
    const invalid = buildDepositReview({
      vaultName: 'Vault',
      tokenA: 'XLM',
      tokenB: 'USDC',
      amountA: 'abc',
      amountB: '1',
    });

    render(
      <DepositReviewPanel review={invalid} onConfirm={jest.fn()} onCancel={jest.fn()} />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('base units');
    expect(screen.getByRole('button', { name: /confirm deposit/i })).toBeDisabled();
  });

  it('lets the user go back without depositing', async () => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();
    render(
      <DepositReviewPanel review={review} onConfirm={onConfirm} onCancel={onCancel} />,
    );

    await userEvent.click(screen.getByRole('button', { name: /back to amounts/i }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
