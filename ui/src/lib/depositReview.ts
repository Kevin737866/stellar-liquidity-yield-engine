/**
 * Pure helpers for the deposit review step. No React or SDK imports: the
 * types below are structural so the SDK's `VaultMetrics` fits without a
 * dependency on it.
 */

/** Largest value the vault contract accepts for an amount (i128 max). */
export const MAX_DEPOSIT_AMOUNT = 2n ** 127n - 1n;

export type ParsedAmount = { ok: true; value: bigint } | { ok: false; error: string };

/** Parses one amount field. Only whole, non-negative numbers are accepted. */
export function parseDepositAmount(raw: string): ParsedAmount {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') {
    return { ok: false, error: 'Enter an amount.' };
  }
  if (!/^\d+$/.test(text)) {
    return {
      ok: false,
      error:
        'Enter a whole number using digits only (no decimals, signs, exponents or spaces).',
    };
  }
  const value = BigInt(text);
  if (value > MAX_DEPOSIT_AMOUNT) {
    return {
      ok: false,
      error: `Amount is above the maximum of ${formatUnits(MAX_DEPOSIT_AMOUNT)}.`,
    };
  }
  return { ok: true, value };
}

/** Formats a bigint with thousands separators, without converting to a float. */
export function formatUnits(value: bigint): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString();
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return negative ? `-${grouped}` : grouped;
}

export interface DepositReviewMetrics {
  totalShares: bigint;
  totalAmountA: bigint;
  totalAmountB: bigint;
}

export interface DepositReviewInput {
  amountA: string;
  amountB: string;
  isPaused: boolean;
  /** True when a wallet is connected or a keypair is configured. */
  hasSigner: boolean;
  signerAddress: string | null;
  vaultLabel: string;
  vaultAddress: string;
  network: string;
  tokenA: string | null;
  tokenB: string | null;
  /** Null when vault metrics have not loaded. */
  metrics: DepositReviewMetrics | null;
}

export interface DepositReview {
  amountA: bigint;
  amountB: bigint;
  /** Null when vault metrics are missing and no estimate can be made. */
  estimatedShares: bigint | null;
  minShares: bigint;
  vaultLabel: string;
  vaultAddress: string;
  signerAddress: string | null;
  network: string;
  tokenA: string | null;
  tokenB: string | null;
  warnings: string[];
}

export type DepositReviewResult =
  | { ok: false; errors: string[] }
  | { ok: true; review: DepositReview };

export const FEE_WARNING =
  'The share estimate is before any deposit fee set on-chain. The shares you receive can be lower.';
export const MIN_SHARES_WARNING =
  'Minimum shares is 0, so this deposit is not protected against a change in share price before it lands.';

/** Mirrors the vault contract's share formula at a zero deposit fee. */
export function estimateShares(
  amountA: bigint,
  amountB: bigint,
  metrics: DepositReviewMetrics,
): bigint {
  const net = amountA + amountB;
  if (metrics.totalShares === 0n) return net;
  const total = metrics.totalAmountA + metrics.totalAmountB;
  if (total <= 0n) return 0n;
  return (net * metrics.totalShares) / total;
}

export function buildDepositReview(input: DepositReviewInput): DepositReviewResult {
  const errors: string[] = [];

  const a = parseDepositAmount(input.amountA);
  const b = parseDepositAmount(input.amountB);
  if (!a.ok) errors.push(`Token A amount: ${a.error}`);
  if (!b.ok) errors.push(`Token B amount: ${b.error}`);
  if (a.ok && b.ok) {
    const total = a.value + b.value;
    if (total <= 0n) {
      errors.push('Enter an amount above zero in at least one field.');
    } else if (total > MAX_DEPOSIT_AMOUNT) {
      // The contract adds the two legs as i128, so their sum must fit too.
      errors.push(
        `The two amounts together are above the maximum of ${formatUnits(MAX_DEPOSIT_AMOUNT)}.`,
      );
    }
  }
  if (input.isPaused) {
    errors.push('The vault is paused. Deposits are not accepted right now.');
  }
  if (!input.hasSigner) {
    errors.push('Connect a wallet or configure a keypair to deposit.');
  }

  let estimatedShares: bigint | null = null;
  if (a.ok && b.ok && input.metrics) {
    estimatedShares = estimateShares(a.value, b.value, input.metrics);
    if (estimatedShares === 0n && a.value + b.value > 0n) {
      errors.push(
        'This deposit is too small, or the vault cannot price shares right now. It would receive 0 shares and the vault would reject it.',
      );
    }
  }

  if (errors.length > 0 || !a.ok || !b.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    review: {
      amountA: a.value,
      amountB: b.value,
      estimatedShares,
      minShares: 0n,
      vaultLabel: input.vaultLabel,
      vaultAddress: input.vaultAddress,
      signerAddress: input.signerAddress,
      network: input.network,
      tokenA: input.tokenA,
      tokenB: input.tokenB,
      warnings: [FEE_WARNING, MIN_SHARES_WARNING],
    },
  };
}
