# Safe ledger sequence parsing

`sdk/src/utils/ledgerSequence.ts` provides one validated entry point for ledger
sequence values. Use it anywhere a ledger number comes from JSON, environment
configuration, or a caller instead of relying on `Number()` or `parseInt()`.

## API

| Export | Purpose |
| --- | --- |
| `parseLedgerSequence(value, options?)` | Returns a `number` or throws `LedgerSequenceError`. |
| `tryParseLedgerSequence(value, options?)` | Returns `{ ok: true, value }` or `{ ok: false, error }`. |
| `isLedgerSequence(value, options?)` | Boolean convenience wrapper. |
| `MIN_LEDGER_SEQUENCE` / `MAX_LEDGER_SEQUENCE` | Default accepted range (`0` to `4294967295`). |
| `LedgerSequenceError` | Carries a `code`, the rejected `value`, and the `min`/`max` bounds. |

```ts
import { parseLedgerSequence } from 'stellar-liquidity-yield-engine-sdk';

parseLedgerSequence('123456');   // 123456
parseLedgerSequence(123456n);    // 123456
parseLedgerSequence(' 42 ');     // 42
parseLedgerSequence(10, { min: 10, max: 20 });
```

## Behaviour

Normal input:

- integer `number`, decimal `string`, or `bigint`
- surrounding whitespace on strings is ignored
- leading zeros are accepted (`'0042'` → `42`)

Boundary input:

- `0` and `4294967295` are accepted by default
- pass `{ min: 1 }` when a real closed ledger is required
- custom bounds must be safe, non-negative integers with `min <= max`

Failure input:

| Code | Meaning |
| --- | --- |
| `invalid_type` | `null`, `undefined`, boolean, object, symbol |
| `empty` | empty or whitespace-only string |
| `not_numeric` | string with anything other than decimal digits (`'1.5'`, `'-1'`, `'0x10'`, `'1e3'`) |
| `not_finite` | `NaN`, `Infinity`, `-Infinity` |
| `not_integer` | fractional number such as `12.5` |
| `out_of_range` | negative, above the u32 ceiling, or outside custom bounds |

Invalid options throw `RangeError` (a programmer error) rather than a
`LedgerSequenceError` (bad input).

The parser never rounds and never returns `NaN`: a fractional or
precision-losing value is rejected instead of being silently changed.

## Operational notes

- Horizon and some indexers return ledger values as strings; parse them rather
  than letting arithmetic coerce them.
- `Number.MAX_SAFE_INTEGER` is far above the Stellar ledger range, so a
  numeric string that large is rejected as `out_of_range` instead of losing
  precision.
- `tryParseLedgerSequence` is intended for validation paths that should report
  a configuration error without an exception.
