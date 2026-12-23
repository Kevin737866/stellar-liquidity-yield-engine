# Requirements Document

## Introduction

The `YieldVault` contract already emits a basic `treasury_updated` event (a tuple of `(previous, new)` addresses) when a queued treasury rotation is executed via `execute_action`. That event is untyped and structurally inconsistent with the other analytics events in the contract (e.g., `DepositAnalyticsEvent`, `FeeCollectedEvent`), which carry a typed `#[contracttype]` payload. This feature replaces the ad-hoc tuple with a named, typed `TreasuryRotatedEvent` struct and adds a contract test that asserts the event's exact contents after a rotation is executed.

## Glossary

- **Vault**: The `YieldVault` Soroban smart contract defined in `src/yield_vault.rs`.
- **Admin**: The privileged address stored under the `"admin"` key in vault instance storage; the only caller permitted to propose and execute admin actions.
- **Treasury**: The fee-recipient address stored under the `"treasury"` key in vault instance storage. All protocol fees (deposit, harvest, withdrawal, performance) are routed to this address.
- **Treasury Rotation**: The two-step process of queuing a treasury change via `propose_set_treasury` and committing it via `execute_action` after the timelock elapses.
- **TreasuryRotatedEvent**: The new typed `#[contracttype]` struct emitted at the moment a treasury rotation is committed. Contains `prior_treasury`, `new_treasury`, and `timestamp`.
- **Timelock**: The configurable delay (default 48 h) between proposing and executing any economic-parameter change.
- **Soroban Event**: An entry appended to the transaction's event log via `env.events().publish(topics, data)`. Off-chain indexers and clients read these to reconstruct contract history.

## Requirements

### Requirement 1: Typed Treasury-Rotation Event

**User Story:** As an operator or auditor, I want every treasury rotation to emit a typed event containing both the prior and new treasury address, so that fee-routing changes are fully auditable from the on-chain event log without inspecting storage diffs.

#### Acceptance Criteria

1. THE Vault SHALL define a `#[contracttype]` struct named `TreasuryRotatedEvent` with fields `prior_treasury: Address`, `new_treasury: Address`, and `timestamp: u64`.
2. WHEN `execute_action` processes a `PendingAdminAction::Treasury` variant, THE Vault SHALL read the current treasury address from storage before overwriting it, then emit exactly one Soroban event with topic `("treasury_rotated",)` and a `TreasuryRotatedEvent` payload containing: the address read before the write as `prior_treasury`, the incoming address as `new_treasury`, and `env.ledger().timestamp()` as `timestamp`.
3. WHEN `execute_action` processes a `PendingAdminAction::Treasury` variant, THE Vault SHALL no longer emit the previous untyped `("treasury_updated",)` tuple event.
4. THE `TreasuryRotatedEvent` struct SHALL be declared `pub` and exported from the crate's public API, so SDK consumers can decode it.

### Requirement 2: Treasury-Rotation Event Test

**User Story:** As a contract developer, I want an automated test that asserts the full contents of the `TreasuryRotatedEvent` after a rotation, so that regressions in event structure or field values are caught by CI.

#### Acceptance Criteria

1. THE test suite SHALL contain exactly one test named `test_treasury_rotation_event` that exercises the full propose-then-execute cycle for a treasury change, including the timelock advance.
2. BEFORE calling `execute_pending_action`, THE test SHALL advance the ledger time by at least `DEFAULT_TIMELOCK_DELAY` (172,800 seconds) to satisfy the timelock precondition.
3. WHEN the test calls `execute_pending_action`, THE test SHALL assert that the vault contract's event log contains exactly one event with topic `("treasury_rotated",)`.
4. THE test SHALL assert that the `prior_treasury` field of the emitted `TreasuryRotatedEvent` equals the treasury address set at vault initialization.
5. THE test SHALL assert that the `new_treasury` field of the emitted `TreasuryRotatedEvent` equals the address passed to `propose_set_treasury`.
6. THE test SHALL assert that the `timestamp` field of the emitted `TreasuryRotatedEvent` equals the ledger timestamp set immediately before `execute_pending_action` is called.
