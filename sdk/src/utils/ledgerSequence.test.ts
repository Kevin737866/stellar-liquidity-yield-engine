import {
  MAX_LEDGER_SEQUENCE,
  MIN_LEDGER_SEQUENCE,
  LedgerSequenceError,
  isLedgerSequence,
  parseLedgerSequence,
  tryParseLedgerSequence,
} from './ledgerSequence';

describe('parseLedgerSequence', () => {
  it('accepts integer numbers', () => {
    expect(parseLedgerSequence(1)).toBe(1);
    expect(parseLedgerSequence(123_456)).toBe(123_456);
  });

  it('accepts the documented boundaries', () => {
    expect(MIN_LEDGER_SEQUENCE).toBe(0);
    expect(MAX_LEDGER_SEQUENCE).toBe(4_294_967_295);
    expect(parseLedgerSequence(0)).toBe(0);
    expect(parseLedgerSequence(MAX_LEDGER_SEQUENCE)).toBe(MAX_LEDGER_SEQUENCE);
  });

  it('accepts decimal strings, including surrounding whitespace', () => {
    expect(parseLedgerSequence('42')).toBe(42);
    expect(parseLedgerSequence(' 42 ')).toBe(42);
    expect(parseLedgerSequence('0042')).toBe(42);
  });

  it('accepts bigints', () => {
    expect(parseLedgerSequence(42n)).toBe(42);
    expect(parseLedgerSequence(BigInt(MAX_LEDGER_SEQUENCE))).toBe(MAX_LEDGER_SEQUENCE);
  });

  it('rejects missing values as invalid types', () => {
    for (const value of [null, undefined, true, {}, [], Symbol('ledger')]) {
      expect(() => parseLedgerSequence(value)).toThrow(LedgerSequenceError);
      expect(() => parseLedgerSequence(value)).toThrow(/number, decimal string, or bigint/);
    }
  });

  it('rejects non-finite numbers instead of returning NaN', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      try {
        parseLedgerSequence(value);
        throw new Error('expected parseLedgerSequence to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(LedgerSequenceError);
        expect((err as LedgerSequenceError).code).toBe('not_finite');
      }
    }
  });

  it('rejects fractional numbers instead of rounding them', () => {
    try {
      parseLedgerSequence(12.5);
      throw new Error('expected parseLedgerSequence to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerSequenceError);
      expect((err as LedgerSequenceError).code).toBe('not_integer');
    }
  });

  it('rejects negative sequences', () => {
    try {
      parseLedgerSequence(-1);
      throw new Error('expected parseLedgerSequence to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerSequenceError);
      expect((err as LedgerSequenceError).code).toBe('out_of_range');
    }
  });

  it('rejects values above the u32 ledger ceiling', () => {
    expect(() => parseLedgerSequence(MAX_LEDGER_SEQUENCE + 1)).toThrow(/outside the accepted range/);
    expect(() => parseLedgerSequence(BigInt(MAX_LEDGER_SEQUENCE) + 1n)).toThrow(/outside the accepted range/);
    expect(() => parseLedgerSequence(String(MAX_LEDGER_SEQUENCE + 1))).toThrow(/outside the accepted range/);
  });

  it('rejects precision-losing numeric strings without truncating them', () => {
    try {
      parseLedgerSequence('9007199254740993');
      throw new Error('expected parseLedgerSequence to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(LedgerSequenceError);
      expect((err as LedgerSequenceError).code).toBe('out_of_range');
    }
  });

  it('rejects empty and non-numeric strings', () => {
    const cases: Array<[string, string]> = [
      ['', 'empty'],
      ['   ', 'empty'],
      ['12abc', 'not_numeric'],
      ['1.5', 'not_numeric'],
      ['-1', 'not_numeric'],
      ['+1', 'not_numeric'],
      ['0x10', 'not_numeric'],
      ['1e3', 'not_numeric'],
    ];

    for (const [input, code] of cases) {
      try {
        parseLedgerSequence(input);
        throw new Error(`expected parseLedgerSequence(${JSON.stringify(input)}) to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(LedgerSequenceError);
        expect((err as LedgerSequenceError).code).toBe(code);
      }
    }
  });

  it('honours custom min and max bounds', () => {
    expect(parseLedgerSequence(10, { min: 10, max: 20 })).toBe(10);
    expect(parseLedgerSequence('20', { min: 10, max: 20 })).toBe(20);
    expect(() => parseLedgerSequence(9, { min: 10, max: 20 })).toThrow(/outside the accepted range 10\.\.20/);
    expect(() => parseLedgerSequence(21, { min: 10, max: 20 })).toThrow(/outside the accepted range 10\.\.20/);
  });

  it('rejects invalid option bounds', () => {
    expect(() => parseLedgerSequence(1, { min: 10, max: 5 })).toThrow(RangeError);
    expect(() => parseLedgerSequence(1, { min: -1 })).toThrow(RangeError);
    expect(() => parseLedgerSequence(1, { max: 1.5 })).toThrow(RangeError);
  });
});

describe('tryParseLedgerSequence', () => {
  it('returns a success result for valid values', () => {
    expect(tryParseLedgerSequence('123')).toEqual({ ok: true, value: 123 });
  });

  it('returns the structured error for invalid values', () => {
    const result = tryParseLedgerSequence('nope');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(LedgerSequenceError);
    expect(result.error.code).toBe('not_numeric');
    expect(result.error.value).toBe('nope');
  });

  it('rethrows programmer errors in the options', () => {
    expect(() => tryParseLedgerSequence(1, { min: 5, max: 1 })).toThrow(RangeError);
  });
});

describe('isLedgerSequence', () => {
  it('reports whether a value is a valid ledger sequence', () => {
    expect(isLedgerSequence(1)).toBe(true);
    expect(isLedgerSequence('1')).toBe(true);
    expect(isLedgerSequence(1n)).toBe(true);
    expect(isLedgerSequence('1.0')).toBe(false);
    expect(isLedgerSequence(null)).toBe(false);
    expect(isLedgerSequence(MAX_LEDGER_SEQUENCE + 1)).toBe(false);
  });
});
