# Implementation Plan: vault-treasury-rotation-event

## Overview

Two files change. `src/yield_vault.rs` gains the `TreasuryRotatedEvent` struct and
replaces the untyped `("treasury_updated",)` publish with a typed
`("treasury_rotated",)` + `TreasuryRotatedEvent` emit inside `apply_action`.
A new test file `tests/vault_treasury_rotation_event_tests.rs` adds one
example-based test and one proptest covering Property 1. `src/lib.rs` requires
no edits because the existing `pub use yield_vault::*;` glob re-export
automatically surfaces every `pub` item from that module.

## Tasks

- [ ] 1. Add `TreasuryRotatedEvent` struct to `src/yield_vault.rs`
  - [ ] 1.1 Declare the struct in `src/yield_vault.rs` alongside the other analytics event structs (`DepositAnalyticsEvent`, `FeeCollectedEvent`, etc.)
    - Annotate with `#[contracttype]` and `#[derive(Clone, Debug, Eq, PartialEq)]`
    - Declare `pub` so the glob re-export in `lib.rs` surfaces it automatically
    - Fields: `pub prior_treasury: Address`, `pub new_treasury: Address`, `pub timestamp: u64`
    - Add a doc-comment that states the topic (`("treasury_rotated",)`) and payload type
    - _Requirements: 1.1, 1.4_

- [ ] 2. Replace the untyped treasury event in `apply_action` (`src/yield_vault.rs`)
  - [ ] 2.1 In the `PendingAdminAction::Treasury(treasury)` match arm of `apply_action`, remove the existing `env.events().publish((Symbol::new(env, "treasury_updated"),), (previous, treasury))` call
    - Read the current treasury into `prior_treasury` via `Self::get_treasury(env.clone())` before the storage write
    - Rename the incoming binding to `new_treasury` for clarity
    - Replace the removed publish with `env.events().publish((Symbol::new(env, "treasury_rotated"),), TreasuryRotatedEvent { prior_treasury, new_treasury, timestamp: env.ledger().timestamp() })`
    - The storage write (`env.storage().instance().set(...)`) is unchanged
    - _Requirements: 1.2, 1.3_

- [ ] 3. Checkpoint — compile and confirm no regressions
  - Run `cargo test --features yield-vault` (or the project's standard test command) and ensure all existing tests pass. Ask the user if any unexpected failures arise.

- [ ] 4. Add `proptest` dev-dependency to `Cargo.toml`
  - [ ] 4.1 Add `proptest = "1"` under `[dev-dependencies]` in `Cargo.toml`
    - The PBT library used in this feature is `proptest` (see design § Testing Strategy)
    - _Requirements: 2.1_

- [ ] 5. Create `tests/vault_treasury_rotation_event_tests.rs`
  - [ ] 5.1 Write the example-based test `test_treasury_rotation_event`
    - Import `stellar_liquidity_yield_engine::{TreasuryRotatedEvent, YieldVault, YieldVaultClient}` and the standard Soroban test utilities
    - Set up an `Env::default()` with `mock_all_auths_allowing_non_root_auth`; register two distinct token contracts, a vault, and three addresses (`admin`, `initial_treasury`, `new_treasury`)
    - Call `vault.initialize(...)` using `initial_treasury` as the treasury address
    - Call `vault.propose_set_treasury(&admin, &new_treasury)` and capture the returned `action_id`
    - Advance ledger time by `DEFAULT_TIMELOCK_DELAY` (172 800 s) using `env.ledger().with_mut(|li| li.timestamp += DEFAULT_TIMELOCK_DELAY)` and record the resulting timestamp
    - Call `vault.execute_pending_action(&admin, &action_id)`
    - Filter `env.events().all()` to vault contract events whose first topic symbol equals `"treasury_rotated"` — assert exactly one such event exists
    - Deserialize the event data via `TreasuryRotatedEvent::try_from_val(&env, &data).unwrap()`
    - Assert `ev.prior_treasury == initial_treasury`
    - Assert `ev.new_treasury == new_treasury`
    - Assert `ev.timestamp` equals the ledger timestamp set before `execute_pending_action`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [ ]* 5.2 Write the proptest for Property 1: treasury rotation event correctness
    - Tag with comment: `// Feature: vault-treasury-rotation-event, Property 1: treasury rotation event correctness`
    - Use `proptest!` macro; configure at least 100 cases with `ProptestConfig::with_cases(100)`
    - Strategy for `execution_timestamp`: `172_800u64..u64::MAX / 2`
    - Inside each iteration: create a fresh `Env::default()` with `mock_all_auths_allowing_non_root_auth`; use `Address::generate(&env)` for `admin`, `initial_treasury`, and `proposed_treasury` (the Soroban test environment generates valid contract addresses without needing external randomness)
    - Run the full propose-then-execute cycle with the generated timestamp set via `env.ledger().with_mut(|li| li.timestamp = execution_timestamp)` immediately before `execute_pending_action`
    - Assert: exactly one event with topic `"treasury_rotated"` exists; it deserializes without error; `ev.prior_treasury == initial_treasury`; `ev.new_treasury == proposed_treasury`; `ev.timestamp == execution_timestamp`
    - Assert: no event in the vault log has topic `"treasury_updated"`
    - **Property 1: Treasury rotation event correctness**
    - **Validates: Requirements 1.2, 1.3, 2.3, 2.4, 2.5, 2.6**

- [ ] 6. Final checkpoint — ensure all tests pass
  - Run `cargo test --features yield-vault` (or the full default-features suite). Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP; the example-based test (5.1) is mandatory and satisfies requirement 2.1 by name.
- `src/lib.rs` is **not** modified; the `#[cfg(feature = "yield-vault")] pub use yield_vault::*;` glob already exports `TreasuryRotatedEvent` once it is declared `pub` in `yield_vault.rs`.
- The `DEFAULT_TIMELOCK_DELAY` constant (`172_800` seconds = 48 h) is already defined in `src/yield_vault.rs` and is re-exported through the glob, so tests import it from `stellar_liquidity_yield_engine::DEFAULT_TIMELOCK_DELAY`.
- Proptest runs entirely in memory against the Soroban mock environment; no network or ledger infrastructure is required.
- Each checkpoint references property tests and unit tests together — the goal is a green `cargo test` run before moving on.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "4.1"] },
    { "id": 2, "tasks": ["5.1"] },
    { "id": 3, "tasks": ["5.2"] }
  ]
}
```
