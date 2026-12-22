import {
  FEE_WARNING,
  MIN_SHARES_WARNING,
  buildDepositReview,
  formatUnits,
  parseDepositAmount,
  type DepositReviewInput,
} from '@/lib/depositReview';

const I128_MAX = 2n ** 127n - 1n;

const base = (overrides: Partial<DepositReviewInput> = {}): DepositReviewInput => ({
  amountA: '100',
  amountB: '50',
  isPaused: false,
  hasSigner: true,
  signerAddress: 'GSIGNERADDRESS0000000000000000000000000000000000000001',
  vaultLabel: 'USDC/XLM Vault',
  vaultAddress: 'CVAULTADDRESS',
  network: 'testnet',
  tokenA: 'CTOKENA',
  tokenB: 'CTOKENB',
  metrics: { totalShares: 0n, totalAmountA: 0n, totalAmountB: 0n },
  ...overrides,
});

describe('parseDepositAmount', () => {
  it('accepts whole numbers', () => {
    expect(parseDepositAmount('42')).toEqual({ ok: true, value: 42n });
    expect(parseDepositAmount('0')).toEqual({ ok: true, value: 0n });
  });

  it('trims surrounding whitespace and accepts leading zeros', () => {
    expect(parseDepositAmount('  7 ')).toEqual({ ok: true, value: 7n });
    expect(parseDepositAmount('007')).toEqual({ ok: true, value: 7n });
  });

  it('rejects empty input', () => {
    expect(parseDepositAmount('')).toEqual({ ok: false, error: 'Enter an amount.' });
    expect(parseDepositAmount('   ')).toEqual({ ok: false, error: 'Enter an amount.' });
  });

  it.each(['1 000', '1.5', '-1', '+1', '1e3', 'abc', '0x10'])(
    'rejects %p as not a whole number',
    (raw) => {
      const result = parseDepositAmount(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/whole number/);
    },
  );

  it('accepts exactly the i128 maximum', () => {
    expect(parseDepositAmount(I128_MAX.toString())).toEqual({ ok: true, value: I128_MAX });
  });

  it('rejects values above the i128 maximum', () => {
    const result = parseDepositAmount((I128_MAX + 1n).toString());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/maximum/);
  });
});

describe('formatUnits', () => {
  it('formats with thousands separators', () => {
    expect(formatUnits(0n)).toBe('0');
    expect(formatUnits(999n)).toBe('999');
    expect(formatUnits(1000n)).toBe('1,000');
    expect(formatUnits(I128_MAX)).toBe('170,141,183,460,469,231,731,687,303,715,884,105,727');
  });
});

describe('buildDepositReview', () => {
  it('rejects two legs whose sum is above the i128 maximum', () => {
    const result = buildDepositReview(base({ amountA: I128_MAX.toString(), amountB: '1' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toMatch(/together are above the maximum/);
  });

  it('accepts two legs whose sum is exactly the i128 maximum', () => {
    const result = buildDepositReview(
      base({ amountA: (I128_MAX - 1n).toString(), amountB: '1', metrics: null }),
    );
    expect(result.ok).toBe(true);
  });

  it('estimates shares as the sum of the legs on a first deposit', () => {
    const result = buildDepositReview(base());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.review.amountA).toBe(100n);
      expect(result.review.amountB).toBe(50n);
      expect(result.review.estimatedShares).toBe(150n);
      expect(result.review.minShares).toBe(0n);
      expect(result.review.vaultLabel).toBe('USDC/XLM Vault');
      expect(result.review.vaultAddress).toBe('CVAULTADDRESS');
      expect(result.review.network).toBe('testnet');
      expect(result.review.tokenA).toBe('CTOKENA');
      expect(result.review.tokenB).toBe('CTOKENB');
    }
  });

  it('estimates proportionally and rounds down', () => {
    // 10 * 1000 / 3000 = 3.33 -> 3
    const result = buildDepositReview(
      base({
        amountA: '10',
        amountB: '0',
        metrics: { totalShares: 1000n, totalAmountA: 2000n, totalAmountB: 1000n },
      }),
    );
    expect(result.ok && result.review.estimatedShares).toBe(3n);
  });

  it('allows a single-leg deposit', () => {
    expect(buildDepositReview(base({ amountA: '0', amountB: '5' })).ok).toBe(true);
    expect(buildDepositReview(base({ amountA: '5', amountB: '0' })).ok).toBe(true);
  });

  it('rejects a zero total', () => {
    const result = buildDepositReview(base({ amountA: '0', amountB: '0' }));
    expect(result).toEqual({
      ok: false,
      errors: ['Enter an amount above zero in at least one field.'],
    });
  });

  it('reports a parse error for each invalid leg', () => {
    const result = buildDepositReview(base({ amountA: '1.5', amountB: '' }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toHaveLength(2);
      expect(result.errors[0]).toMatch(/^Token A amount:/);
      expect(result.errors[1]).toMatch(/^Token B amount:/);
    }
  });

  it('rejects a paused vault', () => {
    const result = buildDepositReview(base({ isPaused: true }));
    expect(!result.ok && result.errors.join(' ')).toMatch(/paused/);
  });

  it('rejects when there is no signer', () => {
    const result = buildDepositReview(base({ hasSigner: false, signerAddress: null }));
    expect(!result.ok && result.errors.join(' ')).toMatch(/wallet or configure a keypair/);
  });

  it('errors when the vault has shares but zero total value', () => {
    const result = buildDepositReview(
      base({ metrics: { totalShares: 100n, totalAmountA: 0n, totalAmountB: 0n } }),
    );
    expect(!result.ok && result.errors.join(' ')).toMatch(/too small|cannot price/);
  });

  it('errors when the estimate rounds down to zero shares', () => {
    const result = buildDepositReview(
      base({
        amountA: '1',
        amountB: '0',
        metrics: { totalShares: 1n, totalAmountA: 1000n, totalAmountB: 0n },
      }),
    );
    expect(!result.ok && result.errors.join(' ')).toMatch(/0 shares/);
  });

  it('gives a null estimate and no error when metrics are missing', () => {
    const result = buildDepositReview(base({ metrics: null }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.review.estimatedShares).toBeNull();
  });

  it('always includes the fee and minimum shares warnings', () => {
    const result = buildDepositReview(base());
    expect(result.ok && result.review.warnings).toEqual([FEE_WARNING, MIN_SHARES_WARNING]);
  });

  it('handles amounts at the i128 maximum without precision loss', () => {
    const result = buildDepositReview(
      base({ amountA: I128_MAX.toString(), amountB: '0', metrics: null }),
    );
    expect(result.ok && result.review.amountA).toBe(I128_MAX);
  });
});
