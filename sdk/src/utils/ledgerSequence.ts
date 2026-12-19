/**
 * Safe parsing for Stellar ledger sequence numbers.
 *
 * Ledger sequences arrive from several places with different JS types: Soroban
 * RPC JSON responses use numbers, Horizon pagination tokens and configuration
 * files use strings, and callers occasionally pass bigints. Feeding any of
 * those straight into arithmetic is risky:
 *
 * - `Number('12abc')` is `NaN`, and `NaN` silently propagates through every
 *   comparison and lag calculation.
 * - `Number('9007199254740993')` loses precision above `Number.MAX_SAFE_INTEGER`.
 * - A fractional value (`12.5`) is not a valid ledger and would be rounded by
 *   `Math.floor`, hiding a caller bug.
 * - Negative values and values beyond the u32 range Soroban uses cannot be
 *   valid ledgers.
 *
 * `parseLedgerSequence` validates all of that and returns a plain integer in
 * the inclusive range `[0, 4294967295]` (configurable), throwing a
 * {@link LedgerSequenceError} with a machine-readable `code` otherwise.
 *
 * ```ts
 * parseLedgerSequence('123456');        // 123456
 * parseLedgerSequence(123456n);         // 123456
 * parseLedgerSequence(' 42 ');          // 42
 * parseLedgerSequence('12abc');         // throws LedgerSequenceError ('not_numeric')
 * parseLedgerSequence(12.5);            // throws LedgerSequenceError ('not_integer')
 * parseLedgerSequence(-1);              // throws LedgerSequenceError ('out_of_range')
 * ```
 */

/** Highest ledger sequence representable in Soroban's u32 ledger field. */
export const MAX_LEDGER_SEQUENCE = 0xffff_ffff;

/**
 * Lowest ledger sequence accepted by default.
 *
 * `0` is the sentinel used by `ContractEventListener.startLedger` and by
 * operators asking the RPC to replay from the beginning of retention. Real
 * closed ledgers start at 1; pass `{ min: 1 }` when a closed ledger is
 * required.
 */
export const MIN_LEDGER_SEQUENCE = 0;

/** Reason a ledger sequence value was rejected. */
export type LedgerSequenceErrorCode =
  | 'invalid_type'
  | 'empty'
  | 'not_numeric'
  | 'not_finite'
  | 'not_integer'
  | 'out_of_range';

/** Options controlling the accepted range. */
export interface ParseLedgerSequenceOptions {
  /** Lowest accepted sequence (inclusive). Default {@link MIN_LEDGER_SEQUENCE}. */
  min?: number;
  /** Highest accepted sequence (inclusive). Default {@link MAX_LEDGER_SEQUENCE}. */
  max?: number;
}

/** Thrown when a value cannot be interpreted as a valid ledger sequence. */
export class LedgerSequenceError extends Error {
  readonly code: LedgerSequenceErrorCode;
  readonly value: unknown;
  readonly min: number;
  readonly max: number;

  constructor(
    code: LedgerSequenceErrorCode,
    value: unknown,
    message: string,
    min: number,
    max: number,
  ) {
    super(message);
    this.name = 'LedgerSequenceError';
    this.code = code;
    this.value = value;
    this.min = min;
    this.max = max;
  }
}

/** Discriminated result returned by {@link tryParseLedgerSequence}. */
export type LedgerSequenceParseResult =
  | { ok: true; value: number }
  | { ok: false; error: LedgerSequenceError };

function formatValue(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
  return String(value);
}

function resolveBounds(options: ParseLedgerSequenceOptions): { min: number; max: number } {
  const min = options.min ?? MIN_LEDGER_SEQUENCE;
  const max = options.max ?? MAX_LEDGER_SEQUENCE;

  if (!Number.isSafeInteger(min)) {
    throw new RangeError('min ledger sequence must be a safe integer');
  }
  if (!Number.isSafeInteger(max)) {
    throw new RangeError('max ledger sequence must be a safe integer');
  }
  if (min < 0) {
    throw new RangeError('min ledger sequence must not be negative');
  }
  if (max < min) {
    throw new RangeError('max ledger sequence must be greater than or equal to min');
  }

  return { min, max };
}

function outOfRange(
  value: unknown,
  min: number,
  max: number,
): LedgerSequenceError {
  return new LedgerSequenceError(
    'out_of_range',
    value,
    `ledger sequence ${formatValue(value)} is outside the accepted range ${min}..${max}`,
    min,
    max,
  );
}

/**
 * Parse a ledger sequence from a number, decimal string, or bigint.
 *
 * @throws {LedgerSequenceError} when the value is missing, not an integer,
 *   not finite, or outside the configured range.
 * @throws {RangeError} when the options themselves are invalid.
 */
export function parseLedgerSequence(
  value: unknown,
  options: ParseLedgerSequenceOptions = {},
): number {
  const { min, max } = resolveBounds(options);

  if (value === null || value === undefined) {
    throw new LedgerSequenceError(
      'invalid_type',
      value,
      `ledger sequence must be a number, decimal string, or bigint; received ${formatValue(value)}`,
      min,
      max,
    );
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LedgerSequenceError(
        'not_finite',
        value,
        `ledger sequence must be finite; received ${formatValue(value)}`,
        min,
        max,
      );
    }
    if (!Number.isInteger(value)) {
      throw new LedgerSequenceError(
        'not_integer',
        value,
        `ledger sequence must be an integer; received ${formatValue(value)}`,
        min,
        max,
      );
    }
    if (value < min || value > max) {
      throw outOfRange(value, min, max);
    }
    return value;
  }

  if (typeof value === 'bigint') {
    if (value < BigInt(min) || value > BigInt(max)) {
      throw outOfRange(value, min, max);
    }
    return Number(value);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw new LedgerSequenceError(
        'empty',
        value,
        'ledger sequence string must not be empty',
        min,
        max,
      );
    }
    if (!/^\d+$/.test(trimmed)) {
      throw new LedgerSequenceError(
        'not_numeric',
        value,
        `ledger sequence string must contain only decimal digits; received ${formatValue(value)}`,
        min,
        max,
      );
    }

    const parsed = BigInt(trimmed);
    if (parsed < BigInt(min) || parsed > BigInt(max)) {
      throw outOfRange(value, min, max);
    }
    return Number(parsed);
  }

  throw new LedgerSequenceError(
    'invalid_type',
    value,
    `ledger sequence must be a number, decimal string, or bigint; received ${typeof value}`,
    min,
    max,
  );
}

/**
 * Non-throwing variant of {@link parseLedgerSequence}. Useful when validating
 * untrusted input (configuration files, RPC payloads) without a try/catch.
 */
export function tryParseLedgerSequence(
  value: unknown,
  options: ParseLedgerSequenceOptions = {},
): LedgerSequenceParseResult {
  try {
    return { ok: true, value: parseLedgerSequence(value, options) };
  } catch (err) {
    if (err instanceof LedgerSequenceError) {
      return { ok: false, error: err };
    }
    throw err;
  }
}

/** Type guard for a value accepted by {@link parseLedgerSequence}. */
export function isLedgerSequence(
  value: unknown,
  options: ParseLedgerSequenceOptions = {},
): boolean {
  return tryParseLedgerSequence(value, options).ok;
}
