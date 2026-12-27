#![no_std]
// Contract entrypoints are part of the on-chain ABI: their argument lists are
// fixed by the deployed interface (the SDK, UI and tests call them
// positionally), so bundling parameters into structs just to satisfy the lint
// would break every caller. Several entrypoints legitimately take more than the
// lint's threshold.
#![allow(clippy::too_many_arguments)]
// Two contracts in this crate share entrypoint names (`update_strategy`,
// `get_strategy`, ...). Their `#[contractimpl]`-generated `__*` spec symbols
// therefore collide when every feature is compiled at once (host builds and
// tests). Those symbols are macro internals, not part of the public API: a
// deployed wasm enables exactly one contract feature, so the collision cannot
// occur on-chain.
#![allow(ambiguous_glob_reexports)]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, Env, String, Symbol, Vec,
};

/// Maximum number of operator-defined pause reasons retained on-chain.
pub const MAX_PAUSE_REASON_CATALOG_ENTRIES: u32 = 16;
/// Maximum UTF-8 byte length of a pause reason label.
pub const MAX_PAUSE_REASON_LABEL_LENGTH: u32 = 64;

/// A stable, operator-defined category for a pause event.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseReason {
    pub code: u32,
    pub label: String,
}

/// Typed failures of the umbrella engine contract.
///
/// Every expected invalid input fails with one of these instead of an opaque
/// string panic, so a caller can tell the cases apart and react to them.
#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EngineError {
    /// The caller is not the stored admin.
    Unauthorized = 1,
    /// The contract is paused and refuses the operation.
    Paused = 2,
    /// The contract has not been initialized yet.
    NotInitialized = 3,
    /// A pause reason code is not present in the configured catalog.
    InvalidPauseReason = 4,
    /// A pause reason label is empty.
    PauseReasonLabelRequired = 5,
    /// A pause reason label exceeds the bounded catalog limit.
    PauseReasonLabelTooLong = 6,
    /// The catalog exceeds the bounded number of entries.
    PauseReasonCatalogTooLarge = 7,
    /// A catalog contains the same code more than once.
    DuplicatePauseReason = 8,
}

/// Fails with a typed contract error when `$cond` is false.
///
/// The typed form takes the `Env` first because that is what turns the failure
/// into a distinguishable contract error code rather than an opaque panic:
///
/// ```ignore
/// require!(env, amount > 0, VaultError::InvalidAmount);
/// ```
///
/// The two-argument form is retained for callers that only have a message; it
/// still panics opaquely and should not be used for new code.
#[allow(unused_macros)]
macro_rules! require {
    ($env:expr, $cond:expr, $err:expr) => {
        if !$cond {
            $env.panic_with_error($err)
        }
    };
    ($cond:expr, $err:expr) => {
        if !$cond {
            panic!("{:?}", $err)
        }
    };
}

// Each contract is behind its own feature: a wasm binary can export only one
// contract's entrypoints, because Soroban exports them under their plain
// function names. See the `[features]` section of `Cargo.toml`.
pub mod upgrade;

// The vault module is also compiled for a rebalance-engine build, which needs
// `VaultInfo` for its vault client but must not export the vault's entrypoints.
#[cfg(feature = "actuary")]
mod actuary;
#[cfg(feature = "il-insurance")]
mod il_insurance;
#[cfg(feature = "oracle-registry")]
mod oracle_registry;
#[cfg(feature = "rebalance-engine")]
mod rebalance_engine;
#[cfg(feature = "reward-distributor")]
mod reward_distributor;
#[cfg(feature = "risk-engine")]
mod risk_engine;
#[cfg(feature = "strategy-registry")]
mod strategy_registry;
#[cfg(any(feature = "yield-vault", feature = "rebalance-engine"))]
mod yield_vault;

#[cfg(feature = "actuary")]
pub use actuary::*;
#[cfg(feature = "il-insurance")]
pub use il_insurance::*;
#[cfg(feature = "oracle-registry")]
pub use oracle_registry::*;
#[cfg(feature = "rebalance-engine")]
pub use rebalance_engine::*;
#[cfg(feature = "reward-distributor")]
pub use reward_distributor::*;
#[cfg(feature = "risk-engine")]
pub use risk_engine::*;
#[cfg(feature = "strategy-registry")]
pub use strategy_registry::*;
#[cfg(feature = "yield-vault")]
pub use yield_vault::*;

#[cfg(feature = "engine")]
#[contract]
pub struct StellarLiquidityYieldEngine;

/// Emergency audit-history keys.
///
/// The history is append-only: every emergency intervention is appended to a
/// monotonically increasing list and neither the entries nor their order can be
/// rewritten. The length is a separate counter that only ever grows.
#[cfg(feature = "engine")]
fn emergency_history_len_key(env: &Env) -> Symbol {
    Symbol::new(env, "emergency_history_len")
}

#[cfg(feature = "engine")]
fn emergency_history_item_key(env: &Env) -> Symbol {
    Symbol::new(env, "emergency_history_item")
}

/// A single append-only emergency audit record.
///
/// Each record is stored under its own index (0, 1, 2, ...) and is never
/// modified after being written. The index is also recorded in the entry so the
/// order can be verified independently of storage iteration ordering.
#[cfg(feature = "engine")]
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmergencyRecord {
    /// Zero-based position in the append-only history.
    pub index: u32,
    /// Action that was taken (e.g. `pause` / `unpause`).
    pub action: Symbol,
    /// Admin that performed the intervention.
    pub admin: Address,
    /// Ledger timestamp at which the intervention was recorded.
    pub timestamp: u64,
}

#[cfg(feature = "engine")]
#[contractimpl]
impl StellarLiquidityYieldEngine {
    /// Initialize the yield engine with admin and registry
    pub fn initialize(
        env: Env,
        admin: Address,
        strategy_registry: Address,
        reward_distributor: Address,
    ) {
        // Set admin
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "admin"), &admin);

        // Set contract references
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "strategy_registry"), &strategy_registry);
        env.storage().instance().set(
            &Symbol::new(&env, "reward_distributor"),
            &reward_distributor,
        );

        // Initialize paused state to false
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.storage().instance().set(
            &Symbol::new(&env, "pause_reason_catalog"),
            &Vec::<PauseReason>::new(&env),
        );
        // Record the storage schema version of this build; `migrate` moves it
        // forward after an upgrade swaps the code.
        crate::upgrade::set_storage_version(&env, crate::upgrade::STORAGE_VERSION);
    }

    /// Replace this contract's code in place, keeping its address and storage
    /// (admin only). See [crate::upgrade] and `docs/UPGRADING.md`.
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) {
        Self::require_admin(&env, admin.clone());
        crate::upgrade::update_wasm(&env, &admin, new_wasm_hash);
    }

    /// Return whether this contract has been initialized.
    pub fn is_initialized(env: Env) -> bool {
        crate::upgrade::is_initialized(&env)
    }

    /// Storage schema version of this contract's stored data.
    pub fn get_storage_version(env: Env) -> u32 {
        crate::upgrade::storage_version(&env)
    }

    /// Return the deployment and upgrade metadata for this contract.
    pub fn get_instance_configuration(env: Env) -> crate::upgrade::InstanceConfiguration {
        crate::upgrade::instance_configuration(&env)
    }

    /// Adopt the storage schema version of this build (admin only, idempotent).
    /// Returns the version that was replaced.
    pub fn migrate(env: Env, admin: Address) -> u32 {
        Self::require_admin(&env, admin.clone());
        crate::upgrade::mark_migrated(&env, &admin)
    }

    /// Record the checksum and provenance of the release artifact this
    /// contract runs (admin only). See [crate::upgrade::ReleaseRecord].
    pub fn record_release(
        env: Env,
        admin: Address,
        wasm_hash: soroban_sdk::BytesN<32>,
        artifact_checksum: soroban_sdk::BytesN<32>,
        release_version: soroban_sdk::String,
        source_commit: soroban_sdk::String,
    ) -> crate::upgrade::ReleaseRecord {
        Self::require_admin(&env, admin.clone());
        crate::upgrade::record_release(
            &env,
            &admin,
            wasm_hash,
            artifact_checksum,
            release_version,
            source_commit,
        )
    }

    /// The release record written by `record_release`, if one exists.
    pub fn get_release_record(env: Env) -> Option<crate::upgrade::ReleaseRecord> {
        crate::upgrade::release_record(&env)
    }

    /// Check if contract is paused
    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "paused"))
            .unwrap_or(false)
    }

    /// Return the complete operator-configured pause reason catalog.
    pub fn get_pause_reason_catalog(env: Env) -> Vec<PauseReason> {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "pause_reason_catalog"))
            .unwrap_or(Vec::new(&env))
    }

    /// Replace the pause reason catalog (admin only).
    ///
    /// Codes must be unique, labels must be non-empty, and the catalog is
    /// bounded so a malformed operator configuration cannot exhaust ledger
    /// resources. Replacing the catalog does not change the current pause
    /// state.
    pub fn set_pause_reason_catalog(env: Env, admin: Address, catalog: Vec<PauseReason>) {
        Self::require_admin(&env, admin.clone());
        if catalog.len() > MAX_PAUSE_REASON_CATALOG_ENTRIES {
            env.panic_with_error(EngineError::PauseReasonCatalogTooLarge);
        }
        for (index, entry) in catalog.iter().enumerate() {
            if entry.label.is_empty() {
                env.panic_with_error(EngineError::PauseReasonLabelRequired);
            }
            if entry.label.len() > MAX_PAUSE_REASON_LABEL_LENGTH {
                env.panic_with_error(EngineError::PauseReasonLabelTooLong);
            }
            for prior in 0..(index as u32) {
                if catalog.get(prior).unwrap().code == entry.code {
                    env.panic_with_error(EngineError::DuplicatePauseReason);
                }
            }
        }
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pause_reason_catalog"), &catalog);
        env.events().publish(
            (Symbol::new(&env, "pause_reason_catalog_updated"),),
            (admin, catalog.len()),
        );
    }

    /// Return the reason attached to the current pause, if one was supplied.
    pub fn get_pause_reason(env: Env) -> Option<PauseReason> {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "pause_reason"))
    }

    fn pause_with_catalog_reason(env: Env, admin: Address, code: u32) {
        let catalog = Self::get_pause_reason_catalog(env.clone());
        let reason = catalog
            .iter()
            .find(|entry| entry.code == code)
            .unwrap_or_else(|| env.panic_with_error(EngineError::InvalidPauseReason));
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pause_reason"), &reason);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
        env.events().publish(
            (Symbol::new(&env, "engine_paused"),),
            (admin.clone(), reason.code, reason.label),
        );
        Self::append_emergency_record(&env, Symbol::new(&env, "pause"), admin);
    }

    /// Emergency pause functionality
    pub fn pause(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
        env.storage()
            .instance()
            .remove(&Symbol::new(&env, "pause_reason"));
        Self::append_emergency_record(&env, Symbol::new(&env, "pause"), admin);
    }

    /// Pause the engine with an operator-configured reason category.
    pub fn pause_with_reason(env: Env, admin: Address, reason_code: u32) {
        Self::require_admin(&env, admin.clone());
        Self::pause_with_catalog_reason(env, admin, reason_code);
    }

    /// Unpause contract
    pub fn unpause(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.storage()
            .instance()
            .remove(&Symbol::new(&env, "pause_reason"));
        Self::append_emergency_record(&env, Symbol::new(&env, "unpause"), admin);
    }

    /// Return true if the circuit breaker has tripped.
    pub fn is_circuit_breaker_tripped(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "circuit_tripped"))
            .unwrap_or(false)
    }

    /// Trip the circuit breaker and halt operations (admin only).
    ///
    /// This is the automatic-halt path: once tripped, operations are halted
    /// until an admin explicitly resets the breaker.
    pub fn trip_circuit_breaker(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "circuit_tripped"), &true);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);

        env.events().publish(("circuit_breaker_tripped",), (admin,));
    }

    /// Manually reset the circuit breaker and unpause the contract (admin
    /// only). This is the recovery path after an automatic halt, allowing the
    /// system to resume without redeployment.
    pub fn reset_circuit_breaker(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "circuit_tripped"), &false);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);

        env.events().publish(("circuit_breaker_reset",), (admin,));
    }

    /// Get admin address
    ///
    /// Fails with [`EngineError::NotInitialized`] when the contract has not
    /// been initialized, instead of an opaque storage panic.
    ///
    /// Role rotation: `update_admin` replaces the admin in a single step and
    /// requires the current admin to authorize it. Rotations are not paused
    /// by the emergency switch, so a compromised admin can always be replaced.
    pub fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "admin"))
            .unwrap_or_else(|| env.panic_with_error(EngineError::NotInitialized))
    }

    /// Update admin
    pub fn update_admin(env: Env, current_admin: Address, new_admin: Address) {
        Self::require_admin(&env, current_admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "admin"), &new_admin);
    }

    /// Get strategy registry address
    ///
    /// Fails with [`EngineError::NotInitialized`] when unset.
    pub fn get_strategy_registry(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "strategy_registry"))
            .unwrap_or_else(|| env.panic_with_error(EngineError::NotInitialized))
    }

    /// Get reward distributor address
    ///
    /// Fails with [`EngineError::NotInitialized`] when unset.
    pub fn get_reward_distributor(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "reward_distributor"))
            .unwrap_or_else(|| env.panic_with_error(EngineError::NotInitialized))
    }

    /// Update the strategy registry contract address (admin only)
    pub fn update_strategy_registry(env: Env, admin: Address, new_strategy_registry: Address) {
        Self::require_admin(&env, admin.clone());
        Self::require_not_paused(&env);
        env.storage().instance().set(
            &Symbol::new(&env, "strategy_registry"),
            &new_strategy_registry,
        );

        env.events().publish(
            ("strategy_registry_updated",),
            (admin, new_strategy_registry),
        );
    }

    /// Update the reward distributor contract address (admin only)
    pub fn update_reward_distributor(env: Env, admin: Address, new_reward_distributor: Address) {
        Self::require_admin(&env, admin.clone());
        Self::require_not_paused(&env);
        env.storage().instance().set(
            &Symbol::new(&env, "reward_distributor"),
            &new_reward_distributor,
        );

        env.events().publish(
            ("reward_distributor_updated",),
            (admin, new_reward_distributor),
        );
    }

    /// Number of emergency interventions recorded so far.
    ///
    /// This counter only ever increases; there is no entrypoint that shrinks or
    /// rewrites the history.
    pub fn get_emergency_history_len(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&emergency_history_len_key(&env))
            .unwrap_or(0)
    }

    /// Return the emergency audit record at `index` in append order.
    ///
    /// Panics if the index is out of bounds.
    pub fn get_emergency_record(env: Env, index: u32) -> EmergencyRecord {
        let len: u32 = env
            .storage()
            .instance()
            .get(&emergency_history_len_key(&env))
            .unwrap_or(0);
        if index >= len {
            panic!("emergency history index out of bounds")
        }
        env.storage()
            .persistent()
            .get(&(emergency_history_item_key(&env), index))
            .unwrap()
    }

    /// Append a new emergency audit record.
    ///
    /// Records are written once to a fresh, monotonically increasing index and are
    /// never overwritten, so the history is append-only and keeps its order.
    fn append_emergency_record(env: &Env, action: Symbol, admin: Address) {
        let index: u32 = env
            .storage()
            .instance()
            .get(&emergency_history_len_key(env))
            .unwrap_or(0);

        let record = EmergencyRecord {
            index,
            action: action.clone(),
            admin: admin.clone(),
            timestamp: env.ledger().timestamp(),
        };

        // Write the immutable entry at the next free slot.
        env.storage()
            .persistent()
            .set(&(emergency_history_item_key(env), index), &record);

        // Advance the append-only counter only after the entry is stored.
        env.storage()
            .instance()
            .set(&emergency_history_len_key(env), &(index + 1));

        env.events()
            .publish(("emergency_record_appended",), (index, action, admin));
    }

    /// Panic unless the contract is unpaused.
    fn require_not_paused(env: &Env) {
        if Self::is_paused(env.clone()) {
            env.panic_with_error(EngineError::Paused);
        }
    }

    /// Require admin authorization
    fn require_admin(env: &Env, caller: Address) {
        let admin = Self::get_admin(env.clone());
        if caller != admin {
            env.panic_with_error(EngineError::Unauthorized);
        }
    }
}
