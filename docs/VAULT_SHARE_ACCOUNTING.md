# Vault Share Accounting: Rounding, Cost Basis, and Cold Starts

This document covers the integer accounting rules of the yield vault
(`src/yield_vault.rs`). The normative policy lives in the code, next to the math
it governs; this page is the integration-facing summary.

## Rounding policy

Every share and amount calculation uses `i128` integer arithmetic that truncates
towards zero. Both directions round in favour of the vault, never the user:

| Operation | Formula | Rounding | Beneficiary of the remainder |
| --- | --- | --- | --- |
| First deposit | `shares = net_a + net_b` (after the deposit fee) | exact | - |
| Later deposit | `shares = net_amount * total_shares / total_value` | down | existing holders |
| Redemption | `amount = shares * total_amount / total_shares` per leg | down | remaining holders |

Consequences:

- A deposit can never mint shares that the transferred tokens do not back. A
  deposit that truncates to zero shares is rejected (`VaultError::DepositTooSmall`)
  instead of being silently donated.
- A redemption can never pay out more than the proportional share of the vault's
  balance.
- A deposit followed by a withdrawal of the minted shares returns at most what
  was deposited at the same share price. Repeated cycles therefore cannot create
  value or shares; each cycle can lose the user at most one unit per leg to the
  vault.
- A full exit sweeps a remainder of at most `DUST_THRESHOLD` (1 unit) per leg, so
  rounding leftovers are never stranded in the vault.

`tests/vault_rounding_policy_tests.rs` asserts the bound over repeated cycles and
that a full exit of every holder leaves no shares and no balances behind.

## Performance-fee cost basis

The performance fee (`fee_rate`, basis points) is charged on
`redeemed value - cost basis of the redeemed shares`. The vault selects the cost
basis method with `get_cost_basis_method`, and changes it through the timelock
with `propose_set_cost_basis_method`.

| Method | Cost basis of redeemed shares | Extra storage | Notes |
| --- | --- | --- | --- |
| `AverageCost` (default) | `deposited_amount * shares / position.shares` | none | Historical behaviour; uses the position totals every vault already stores. |
| `Fifo` | original cost of the oldest deposit lots, consumed first | up to `MAX_COST_BASIS_LOTS` (8) lots per user | Higher fee than average cost while older shares are the cheapest. |

Implementation notes:

- A `DepositLot { shares, amount_a, amount_b }` is recorded on **every** deposit,
  whatever the active method, so switching methods needs no migration. The lot
  carries the net contribution (after any deposit fee), which is the same cost
  basis the position stores. Lots live in instance storage under a per-user key
  and are retired oldest-first on every withdrawal.
- The lot list is capped at `MAX_COST_BASIS_LOTS`. When it is full, the two
  oldest lots are merged into their weighted average, so per-user storage stays
  bounded and FIFO remains exact for every lot except the merged pair.
- A position created before this build recorded lots has no lots. FIFO falls back
  to `AverageCost` for the shares the lots do not cover, so an upgraded position
  is never treated as zero-cost.
- A partially consumed lot keeps its remaining shares and the cost that was not
  retired, truncated down, so the cost charged over the life of a position never
  exceeds what was deposited.

Both methods are end-to-end tested in `tests/vault_cost_basis_tests.rs`.

## Per-leg deposit caps

`get_max_deposit_amounts` returns `(max_amount_a, max_amount_b)`. Zero means "no
cap" and is the default, so vaults that never configure a cap behave as before.
A configured cap is enforced before any tokens move
(`VaultError::AmountAboveMaximum`). Caps are economic parameters, so they are
changed through the timelock with `propose_set_max_deposit_amounts`. A cap below
the configured minimum blocks deposits on that leg; the admin lifts it with a cap
of `0`. See `tests/vault_deposit_limit_tests.rs`.

## Cold-start reads

`get_metrics` and `get_user_position` are safe to call before the vault is
initialized and before the first deposit:

- Before `initialize`: `get_metrics` returns a fully zeroed `VaultMetrics` and
  `get_user_position` returns a zeroed `UserPosition`. Use `is_initialized` to
  distinguish this from a live but empty vault.
- Between `initialize` and the first deposit: the same zeroed values, except
  `metrics.last_harvest` is the initialization timestamp because the vault's
  harvest clock starts then.
- Configuration reads that cannot have a sensible default still fail with
  `VaultError::NotInitialized`: `get_vault_info`, `get_treasury`, `get_admin`.

`tests/vault_cold_start_tests.rs` covers all three states.
