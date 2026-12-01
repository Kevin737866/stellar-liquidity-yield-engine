/**
 * Deposit review model (#454).
 *
 * The dashboard used to submit a vault deposit as soon as the user pressed the
 * button: the amounts were converted with `BigInt(...)` inline and no summary
 * was shown. This module builds the review shown before that submission, and
 * validates the amounts explicitly so a malformed value is reported instead of
 * throwing out of the click handler.
 */

/** Basis points in 100%. */
const BPS_DENOMINATOR = 10_000;
/** Default Stellar Asset Contract decimals (stroops). */
export const DEFAULT_TOKEN_DECIMALS = 7;

export interface DepositReviewInput {
  /** Display name of the destination vault. */
  vaultName: string;
  /** Symbol of the first deposited token. */
  tokenA: string;
  /** Symbol of the second deposited token. */
  tokenB: string;
  /** Amount of token A as typed, in base units (e.g. stroops). */
  amountA: string;
  /** Amount of token B as typed, in base units. */
  amountB: string;
  /** Vault fee in basis points (0-10000). Defaults to 0. */
  feeRateBps?: number;
  /** Decimals used to format the amounts for display. Defaults to 7. */
  decimals?: number;
}

export interface DepositReviewLine {
  token: string;
  /** Parsed base-unit amount. Zero when the input is invalid. */
  raw: bigint;
  /** Human-readable amount, e.g. "1.2500000". */
  formatted: string;
  /** Fee charged on this amount, in base units. */
  fee: bigint;
  /** Human-readable fee. */
  feeFormatted: string;
}

export interface DepositReview {
  /** True when the amounts are valid and the deposit may be submitted. */
  valid: boolean;
  /** Blocking problems; empty when `valid` is true. */
  errors: string[];
  /** Non-blocking notes, e.g. an invalid fee configuration. */
  warnings: string[];
  vaultName: string;
  lines: DepositReviewLine[];
  /** Fee rate applied to the review, clamped to a sane range. */
  feeRateBps: number;
}

/** Parse a base-unit integer string, or return null when it is not one. */
export function parseBaseUnits(value: string): bigint | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  try {
    return BigInt(trimmed);
  } catch {
    return null;
  }
}

/** Format a base-unit amount with `decimals` fractional digits. */
export function formatBaseUnits(value: bigint, decimals: number = DEFAULT_TOKEN_DECIMALS): string {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new RangeError('decimals must be a non-negative integer');
  }
  const negative = value < 0n;
  const absolute = negative ? -value : value;

  if (decimals === 0) {
    return `${negative ? '-' : ''}${absolute.toString()}`;
  }

  const divisor = 10n ** BigInt(decimals);
  const whole = absolute / divisor;
  const fraction = absolute % divisor;
  const fractionText = fraction.toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}${whole.toString()}.${fractionText}`;
}

/** Fee in base units, rounded down. */
export function calculateFee(amount: bigint, feeRateBps: number): bigint {
  if (feeRateBps <= 0) return 0n;
  return (amount * BigInt(feeRateBps)) / BigInt(BPS_DENOMINATOR);
}

/**
 * Build the review for a vault deposit.
 *
 * Boundary behavior: zero amounts and non-integer input are rejected rather
 * than truncated; a fee rate outside 0-10000 bps is clamped with a warning so
 * a misconfigured vault cannot make the review throw. Failure behavior: the
 * review is always returned, with `valid: false` and the reasons in `errors`.
 */
export function buildDepositReview(input: DepositReviewInput): DepositReview {
  const errors: string[] = [];
  const warnings: string[] = [];
  const decimals = input.decimals ?? DEFAULT_TOKEN_DECIMALS;

  let feeRateBps = input.feeRateBps ?? 0;
  if (!Number.isFinite(feeRateBps) || !Number.isInteger(feeRateBps)) {
    warnings.push('Vault fee rate is invalid; it was treated as 0%.');
    feeRateBps = 0;
  } else if (feeRateBps < 0 || feeRateBps > BPS_DENOMINATOR) {
    warnings.push('Vault fee rate is out of range; it was clamped to 0-100%.');
    feeRateBps = Math.min(Math.max(feeRateBps, 0), BPS_DENOMINATOR);
  }

  const vaultName = typeof input.vaultName === 'string' ? input.vaultName.trim() : '';
  if (vaultName.length === 0) {
    errors.push('Select a vault before depositing.');
  }

  const line = (token: string, rawValue: string): DepositReviewLine => {
    const parsed = parseBaseUnits(rawValue);
    if (parsed === null) {
      errors.push(`${token} amount must be a whole number of base units.`);
      return { token, raw: 0n, formatted: '0', fee: 0n, feeFormatted: '0' };
    }
    if (parsed === 0n) {
      errors.push(`${token} amount must be greater than zero.`);
    }
    let formatted: string;
    try {
      formatted = formatBaseUnits(parsed, decimals);
    } catch {
      formatted = parsed.toString();
    }
    const fee = calculateFee(parsed, feeRateBps);
    return {
      token,
      raw: parsed,
      formatted,
      fee,
      feeFormatted: formatBaseUnits(fee, decimals),
    };
  };

  const lines = [
    line(input.tokenA || 'Token A', input.amountA),
    line(input.tokenB || 'Token B', input.amountB),
  ];

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    vaultName,
    lines,
    feeRateBps,
  };
}
