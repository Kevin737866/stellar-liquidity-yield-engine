# Design Document: vault-treasury-rotation-event

## Overview

The `YieldVault` contract currently emits a loosely typed `("treasury_updated", (previous, new))` tuple event when a queued treasury rotation commits. This is structurally inconsistent with the other analytics events (`DepositAnalyticsEvent`, `FeeCollectedEvent`, etc.), which carry a `#[contracttype]` struct payload that SDK consumers can decode with `TryFromVal`. This feature replaces the ad-hoc tuple with a named, typed `TreasuryRotatedEvent` struct and adds a contract test that asserts the event's exact field values.

The change is entirely contained within the Soroban contract layer. No backend, frontend, or off-chain indexer code is modified; those consumers are expected to migrate from the old `treasury_updated` subscription to the new `treasury_rotated` one.

## Architecture

The feature touches three files:

```
src/yield_vault.rs          ← struct definition + apply_action change
src/lib.rs                  ← no change needed (glob re-export already covers it)
tests/vault_treasury_rotation_event_tests.rs  ← new test file
```

The existing `#[cfg(feature = "yield-vault")] pub use yield_vault::*;` glob in `lib.rs` automatically exports every `pub` item from `yield_vault.rs`, so `TreasuryRotatedEvent` becomes part of the crate's public API the moment it is declared `pub` in that module. No manual re-export line is required.

```mermaid
flowchart TD
    A[propose_set_treasury\nadmin + new_treasury] -->|queues PendingAdminAction::Treasury| B[pending_actions map]
    B -->|timelock elapses| C[execute_pending_action\nadmin + action_id]
    C --> D[apply_action]
    D -->|reads prior treasury| E[get_treasury]
    D -->|writes new treasury| F[storage.instance.set treasury]
    D -->|emits| G["env.events().publish\n(treasury_rotated,)\nTreasuryRotatedEvent { prior, new, timestamp }"]
```

## Components and Interfaces

### 1. `TreasuryRotatedEvent` struct (`src/yield_vault.rs`)

Follows the exact same pattern as `DepositAnalyticsEvent` and `FeeCollectedEvent`:

```rust
/// Typed event emitted when a queued treasury rotation is committed.
///
/// Topic:   `("treasury_rotated",)`
/// Payload: `TreasuryRotatedEvent`
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryRotatedEvent {
    /// Treasury address that was active immediately before the rotation.
    pub prior_treasury: Address,
    /// Treasury address that becomes active after the rotation.
    pub new_treasury: Address,
    /// Ledger timestamp (`env.ledger().timestamp()`) at the moment of commit.
    pub timestamp: u64,
}
```

`#[contracttype]` registers the struct with the Soroban host's XDR codec, enabling `TryFromVal<Env, Val>` for off-chain decoding.

### 2. `apply_action` → `PendingAdminAction::Treasury` branch (`src/yield_vault.rs`)

Replace the existing branch:

```rust
// BEFORE
PendingAdminAction::Treasury(treasury) => {
    let previous = Self::get_treasury(env.clone());
    env.storage()
        .instance()
        .set(&Symbol::new(env, "treasury"), &treasury);
    env.events().publish(
        (Symbol::new(env, "treasury_updated"),),
        (previous, treasury),
    );
}
```

With the typed version:

```rust
// AFTER
PendingAdminAction::Treasury(new_treasury) => {
    let prior_treasury = Self::get_treasury(env.clone());
    env.storage()
        .instance()
        .set(&Symbol::new(env, "treasury"), &new_treasury);
    env.events().publish(
        (Symbol::new(env, "treasury_rotated"),),
        TreasuryRotatedEvent {
            prior_treasury,
            new_treasury,
            timestamp: env.ledger().timestamp(),
        },
    );
}
```

The old `treasury_updated` publish call is removed entirely.

### 3. Test file (`tests/vault_treasury_rotation_event_tests.rs`)

A new test file following the same structure as `vault_analytics_events_tests.rs`. It imports `TreasuryRotatedEvent` from the crate public API and walks the full propose-then-execute lifecycle.

## Data Models

### `TreasuryRotatedEvent` field types

| Field | Type | Source |
|---|---|---|
| `prior_treasury` | `Address` | `Self::get_treasury(env.clone())` read before the write |
| `new_treasury` | `Address` | The `treasury` value from `PendingAdminAction::Treasury(treasury)` |
| `timestamp` | `u64` | `env.ledger().timestamp()` at the moment `apply_action` runs |

All three types are natively supported by `#[contracttype]` and roundtrip through Soroban XDR without additional configuration.

### Event envelope

| Dimension | Value |
|---|---|
| Topics tuple | `(Symbol::new(env, "treasury_rotated"),)` |
| Data | `TreasuryRotatedEvent` |
| Emitted by | `apply_action` only, once per `PendingAdminAction::Treasury` execution |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The prework analysis identified one consolidated property from requirements 1.2, 1.3, 2.3, 2.4, 2.5, and 2.6. Those six acceptance criteria all describe different facets of the same invariant: that executing any treasury rotation produces exactly one correctly-populated `treasury_rotated` event and no legacy `treasury_updated` event. They are tested together as a single property.

Requirements 1.1 and 1.4 are verified at compile time (struct existence and visibility). Requirements 2.1 and 2.2 are test-setup constraints with no input variation.

---

### Property 1: Treasury rotation event correctness

*For any* pair of distinct treasury addresses (`prior_treasury`, `new_treasury`) and any ledger timestamp at execution time, committing a `PendingAdminAction::Treasury` rotation SHALL emit exactly one Soroban event with topic `("treasury_rotated",)` whose `TreasuryRotatedEvent` payload has `prior_treasury` equal to the address stored before the write, `new_treasury` equal to the incoming address, and `timestamp` equal to `env.ledger().timestamp()` at the moment of execution. No event with topic `("treasury_updated",)` SHALL appear in the vault's event log.

**Validates: Requirements 1.2, 1.3, 2.3, 2.4, 2.5, 2.6**

---

## Error Handling

This feature introduces no new error paths. The Treasury branch of `apply_action` is only reached after `execute_pending_action` has already:

1. verified the caller is the admin,
2. located the action by ID in the pending queue,
3. confirmed the timelock delay has elapsed.

A panic inside `apply_action` would roll back the transaction (Soroban's atomic-execution guarantee), so the rotation and event publish are always atomic — either both happen or neither does.

The only observable failure mode relevant to this change is if `get_treasury` panics because the treasury key is absent from storage. That can only happen if the vault was never initialized, which is guarded by a pre-existing `NotInitialized` check in the entrypoints that call `apply_action`.

## Testing Strategy

### Unit / example-based tests

The existing integration test suite (`tests/yield_vault_integration_tests.rs`) already exercises the propose-and-execute lifecycle for treasury changes. Those tests will continue to pass once the event topic is renamed from `treasury_updated` to `treasury_rotated`, since they do not assert on event topics.

### Property-based test

This feature has one testable property (Property 1 above). The Soroban test environment (`soroban_sdk::Env::default()`) runs entirely in memory at negligible cost, so the full propose-execute cycle can be run across many generated input combinations without hitting real infrastructure.

**PBT library**: [`proptest`](https://docs.rs/proptest) (the standard property-testing crate for Rust; `quickcheck` is an alternative but `proptest` has richer shrinkers and is widely used in Soroban ecosystem tests).

**Test configuration**:
- Minimum 100 iterations per property test
- Each test tagged: `// Feature: vault-treasury-rotation-event, Property 1: treasury rotation event correctness`

**What varies across iterations**:
- `prior_treasury` — randomly generated `Address` values (using `Address::generate(&env)` per Soroban test conventions; wrapping in a proptest strategy that generates fresh `Env` instances or reuses a single one with distinct generated addresses)
- `new_treasury` — independently generated, distinct from `prior_treasury`
- `execution_timestamp` — `u64` values in a realistic ledger range (e.g., 172_800..u64::MAX / 2)

**What is asserted**:
1. Exactly one event in the vault's log has topic `("treasury_rotated",)`.
2. That event deserializes to `TreasuryRotatedEvent` without error.
3. `ev.prior_treasury == initial_treasury` (address set at initialization).
4. `ev.new_treasury == proposed_treasury` (address passed to `propose_set_treasury`).
5. `ev.timestamp == execution_timestamp` (ledger time set before `execute_pending_action`).
6. No event in the vault's log has topic `("treasury_updated",)`.

**Test file**: `tests/vault_treasury_rotation_event_tests.rs`

The dedicated test `test_treasury_rotation_event` is a focused example-based test (not proptest-driven) that satisfies requirement 2.1 by name. The property-based coverage supplements it with randomized address and timestamp combinations. Both live in the same test file.
