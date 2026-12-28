use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token::TokenClient,
    Address, Env, Map, String, Symbol, Vec,
};

/// Maximum length of an emergency action reason, in bytes.
///
/// The reason is published in the event payload, so an unbounded string would
/// let a signer inflate the event size (and the ledger fee) arbitrarily. 256
/// bytes is enough for a short incident reference.
pub const MAX_EMERGENCY_REASON_LENGTH: u32 = 256;

/// Canonical Stellar zero-key Ed25519 account address (32 zero bytes).
/// Rejected as a placeholder `pool_id` during vault initialization.
pub const ZERO_ACCOUNT_ADDRESS: &str = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/// Canonical Stellar zero-hash contract address (32 zero bytes).
/// Rejected as a placeholder `pool_id` during vault initialization.
pub const ZERO_CONTRACT_ADDRESS: &str = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";

/// Maximum allowed vault performance fee rate in basis points (20% = 2,000 bps).
pub const MAX_FEE_RATE_BPS: u32 = 2_000;

/// Maximum allowed harvest fee in basis points (10% = 1,000 bps).
pub const MAX_HARVEST_FEE_BPS: u32 = 1_000;

/// Maximum allowed withdrawal fee in basis points (5% = 500 bps).
pub const MAX_WITHDRAWAL_FEE_BPS: u32 = 500;

/// Maximum allowed deposit fee in basis points (5% = 500 bps).
///
/// The deposit fee is a front-end load taken from the deposit notional before
/// shares are minted. Capping it at the same level as the withdrawal fee keeps
/// the two entry/exit charges symmetric and prevents a configuration that would
/// confiscate most of a deposit.
pub const MAX_DEPOSIT_FEE_BPS: u32 = 500;

/// Typed failures of the yield vault.
///
/// Anticipated invalid inputs - a caller who is not the admin, a deposit below
/// the configured minimum, a withdrawal that would redeem nothing - fail with
/// one of these codes instead of an opaque string panic. A caller (or an
/// off-chain client) can therefore tell the cases apart and handle them.
#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VaultError {
    /// The caller is not the stored admin.
    Unauthorized = 1,
    /// The vault is paused and refuses state-changing operations.
    Paused = 2,
    /// The vault has not been initialized, so its configuration is missing.
    NotInitialized = 3,
    /// A deposit leg is below the configured minimum.
    AmountBelowMinimum = 4,
    /// Both deposit legs are zero.
    DepositMustBePositive = 5,
    /// The deposit is too small: it would mint zero shares.
    DepositTooSmall = 6,
    /// The deposit minted fewer shares than the caller's `min_shares`.
    InsufficientSharesReceived = 7,
    /// The requested share amount is not positive.
    SharesMustBePositive = 8,
    /// The requested withdrawal is below the configured minimum shares.
    WithdrawalBelowMinimum = 9,
    /// The caller holds fewer shares than the withdrawal asks for.
    InsufficientShares = 10,
    /// The vault has no shares outstanding, so there is nothing to price against.
    NoSharesOutstanding = 11,
    /// A partial withdrawal would redeem zero tokens.
    WithdrawalTooSmall = 12,
    /// The redeemed token A is below the caller's `min_amount_a`.
    InsufficientAmountA = 13,
    /// The redeemed token B is below the caller's `min_amount_b`.
    InsufficientAmountB = 14,
    /// A configured minimum deposit amount is negative.
    NegativeMinimumDeposit = 15,
    /// The configured minimum withdrawal must be positive.
    MinSharesMustBePositive = 16,
    /// A configured token price is negative.
    NegativePrice = 17,
    /// The emergency multisig threshold must be at least 1.
    ThresholdMustBePositive = 18,
    /// Fewer authorized emergency signers than the threshold were supplied.
    InsufficientEmergencySignatures = 19,
    /// The emergency action did not include a reason.
    EmergencyReasonRequired = 20,
    /// The emergency action reason exceeds [`MAX_EMERGENCY_REASON_LENGTH`].
    EmergencyReasonTooLong = 21,
    /// `token_a` and `token_b` must refer to distinct token contracts.
    IdenticalTokens = 22,
    /// `pool_id` cannot be a zero/placeholder Stellar address.
    InvalidPoolId = 23,
    /// `fee_rate` exceeds [`MAX_FEE_RATE_BPS`].
    FeeRateTooHigh = 24,
    /// `harvest_fee` exceeds [`MAX_HARVEST_FEE_BPS`].
    HarvestFeeTooHigh = 25,
    /// `withdrawal_fee` exceeds [`MAX_WITHDRAWAL_FEE_BPS`].
    WithdrawalFeeTooHigh = 26,
    /// A harvest was attempted before the configured interval had elapsed.
    HarvestTooEarly = 27,
    /// A configured deposit fee exceeds [`MAX_DEPOSIT_FEE_BPS`].
    DepositFeeTooHigh = 28,
    /// The requested operation class is paused.
    OperationPaused = 29,
    /// A deposit leg exceeds the configured per-leg maximum.
    AmountAboveMaximum = 30,
    /// A configured maximum deposit amount is negative.
    NegativeMaximumDeposit = 31,
    /// Claiming rewards from the pool during a harvest failed, or reported a
    /// negative amount that cannot be reinvested.
    HarvestClaimFailed = 32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInfo {
    pub name: Symbol,
    pub token_a: Address,
    pub token_b: Address,
    pub pool_id: Address,
    pub strategy_id: u32,
    pub fee_rate: u32, // Basis points (100 = 1%) - performance fee on realized gains
    pub harvest_fee: u32, // Basis points
    pub withdrawal_fee: u32, // Basis points
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UserPosition {
    pub shares: i128,
    pub last_harvest: u64,
    pub deposited_amount_a: i128,
    pub deposited_amount_b: i128,
}

/// How the cost basis of the shares being redeemed is derived when the
/// performance fee (`fee_rate`) is charged on a realized gain.
///
/// The vault applies one method to every user. Both methods are computed from
/// data the vault already stores, so switching the method never requires a
/// migration:
/// - `AverageCost` prices shares from the position's running deposit totals
///   (`UserPosition::deposited_amount_a/b`), which every vault has recorded
///   since the first release.
/// - `Fifo` prices shares from the per-user deposit lots
///   (`DepositLot`), which this build records on every deposit. A position
///   created before lots were recorded falls back to `AverageCost` for the
///   shares the lots do not cover.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CostBasisMethod {
    /// Prorate the user's remaining deposits across the redeemed shares. This
    /// is the historical behaviour and the default.
    AverageCost = 0,
    /// Redeem the oldest deposit lots first, at their original cost.
    Fifo = 1,
}

/// One deposit's contribution to a user's cost basis.
///
/// Lots are recorded on every deposit, whatever the active cost-basis method,
/// so switching methods applies to existing positions. At most
/// [`MAX_COST_BASIS_LOTS`] lots are kept per user; older lots are merged into
/// their weighted average when the cap is reached.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositLot {
    pub shares: i128,
    pub amount_a: i128,
    pub amount_b: i128,
}

/// Pacing limits applied to withdrawals, expressed in basis points of the
/// shares held when the current window opened.
///
/// Both dimensions are off by default (zero), which preserves the historical
/// behaviour; an operator enables pacing for a vault that must not be drained
/// in a single ledger window. Pacing is active when `window_seconds` is
/// positive and at least one of the two limits is non-zero.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawPacing {
    /// Maximum share of one user's position (bps) withdrawable per window.
    pub user_max_bps: u32,
    /// Maximum share of the vault's total shares (bps) withdrawable per window.
    pub vault_max_bps: u32,
    /// Length of the pacing window, in seconds.
    pub window_seconds: u64,
}

/// Withdrawal consumption inside one pacing window.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawWindow {
    /// Ledger timestamp that opened the window; 0 means no window yet.
    pub window_started_at: u64,
    /// Shares already withdrawn inside this window.
    pub shares_withdrawn: i128,
    /// Shares the measured party held when the window opened.
    pub window_start_shares: i128,
}

/// An economic-parameter change waiting out its time lock.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PendingAdminAction {
    Prices(i128, i128),
    MinDepositAmounts(i128, i128),
    MaxDepositAmounts(i128, i128),
    MinWithdrawShares(i128),
    Treasury(Address),
    TimelockDelay(u64),
    CostBasis(CostBasisMethod),
    DepositFee(u32),
}

/// A queued change with the timestamp at which it becomes executable.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingAction {
    pub id: u64,
    pub action: PendingAdminAction,
    pub proposer: Address,
    pub executable_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultMetrics {
    pub total_shares: i128,
    pub total_amount_a: i128,
    pub total_amount_b: i128,
    pub apy: u32,  // Basis points
    pub tvl: i128, // Total Value Locked in USD (scaled)
    pub last_harvest: u64,
}

/// The most recent annualized yield observation captured at a harvest event.
/// This lets a vault report a defensible APY even when no new rewards have been
/// harvested since the last snapshot, while still keeping the value scoped to
/// the actual harvest history rather than a continuously guessed rate.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarvestSnapshot {
    pub timestamp: u64,
    pub tvl: i128,
    pub apy: u32,
}

/// Discriminator for vault fee events so off-chain consumers can attribute
/// every fee transfer to its exact source operation.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FeeKind {
    Deposit = 0,
    Withdraw = 1,
    Performance = 2,
    Harvest = 3,
}

/// Structured analytics event emitted on every successful deposit.
///
/// Topic: `("vault_deposit",)`
/// Payload: `DepositAnalyticsEvent` (fixed-size, bounded fields).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositAnalyticsEvent {
    pub user: Address,
    pub gross_a: i128,
    pub gross_b: i128,
    pub net_a: i128,
    pub net_b: i128,
    pub shares: i128,
    pub total_shares: i128,
    pub tvl: i128,
    pub timestamp: u64,
}

/// Structured analytics event emitted on every successful withdrawal.
///
/// Topic: `("vault_withdraw",)`
/// Payload: `WithdrawAnalyticsEvent` (fixed-size, bounded fields).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawAnalyticsEvent {
    pub user: Address,
    pub shares: i128,
    pub gross_a: i128,
    pub gross_b: i128,
    pub net_a: i128,
    pub net_b: i128,
    pub total_shares: i128,
    pub tvl: i128,
    pub timestamp: u64,
}

/// Structured analytics event emitted on every harvest that compounds rewards.
///
/// Topic: `("vault_harvest",)`
/// Payload: `HarvestAnalyticsEvent` (fixed-size, bounded fields).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarvestAnalyticsEvent {
    pub caller: Address,
    pub net_rewards_a: i128,
    pub net_rewards_b: i128,
    pub fee_a: i128,
    pub fee_b: i128,
    pub total_shares: i128,
    pub tvl: i128,
    pub apy: u32,
    pub timestamp: u64,
}

/// Structured fee event emitted whenever a non-zero fee is transferred to the treasury.
///
/// Topic: `("vault_fee", fee_kind)`
/// Payload: `FeeCollectedEvent` (fixed-size, bounded fields).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeCollectedEvent {
    pub fee_kind: FeeKind,
    pub payer: Address,
    pub treasury: Address,
    pub fee_a: i128,
    pub fee_b: i128,
    pub timestamp: u64,
}

/// Structured event emitted when a queued treasury rotation is committed.
///
/// Topic: `("treasury_rotated",)`
/// Payload: `TreasuryRotatedEvent` (fixed-size, bounded fields).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TreasuryRotatedEvent {
    pub prior_treasury: Address,
    pub new_treasury: Address,
    pub timestamp: u64,
}

/// Operations that can be paused independently of one another.
///
/// The global `pause` flag still halts every operation; these flags narrow the
/// blast radius of an emergency response (for example, pause withdrawals while
/// deposits and harvests keep working).
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VaultOperation {
    Deposit = 0,
    Withdraw = 1,
    Harvest = 2,
}

#[contract]
pub struct YieldVault;

/// Seconds in a common (non-leap) year, used to annualize APY.
const SECONDS_PER_YEAR: u128 = 31_536_000;

/// Minimum elapsed time (1 hour) between harvests required before updating APY.
///
/// Annualizing a very short harvest interval amplifies small reward fluctuations
/// by up to millions of times. Harvests with `elapsed < MIN_APY_ELAPSED_SECS`
/// still compound rewards and update TVL, but leave the reported APY unchanged.
pub const MIN_APY_ELAPSED_SECS: u64 = 3_600;

/// Maximum annualized APY (in basis points) accepted for a single harvest
/// observation: 100,000 bps = 1,000% APY.
///
/// Clamping individual observations prevents a single anomalous reward spike or
/// temporary TVL dip from producing a runaway APY.
pub const MAX_VAULT_APY_BPS: u32 = 100_000;

/// Weight (in basis points, out of 10,000) given to each new clamped harvest
/// observation in the exponentially weighted moving average (EWMA): 25%.
///
/// Blending the new observation with the prior APY (`75% previous + 25% new`)
/// dampens single-harvest outliers while still converging to genuine yield
/// changes over subsequent harvests. The very first valid observation seeds the
/// APY directly without attenuation.
pub const APY_SMOOTHING_WEIGHT_BPS: u128 = 2_500;

/// Default minimum deposit per leg: 0, because a single-leg deposit is a valid
/// operation. The combined deposit must still be positive, and an admin can
/// raise either leg through the timelocked `propose_set_min_deposit_amounts`.
pub const DEFAULT_MIN_DEPOSIT: i128 = 0;

/// Default maximum deposit per leg: 0, meaning "no cap". This preserves the
/// historical behaviour; an admin can set a per-leg ceiling through the
/// timelocked `propose_set_max_deposit_amounts`.
pub const DEFAULT_MAX_DEPOSIT: i128 = 0;

/// Most deposit lots kept per user for FIFO cost basis.
///
/// A lot costs one storage slot inside the per-user vector, and a user can
/// deposit an unbounded number of times, so the list is capped: when it is
/// full the two oldest lots are merged into their weighted average. FIFO then
/// stays exact for every lot except the merged pair, and per-user storage stays
/// bounded.
pub const MAX_COST_BASIS_LOTS: u32 = 8;

/// Smallest accepted withdrawal, in shares, when the admin has not configured a
/// minimum: one share.
pub const DEFAULT_MIN_WITHDRAW_SHARES: i128 = 1;

/// A tracked balance at or below this is dust. It is swept into a full exit
/// instead of being stranded in the vault forever.
pub const DUST_THRESHOLD: i128 = 1;

/// Default delay applied to admin changes of economic parameters: 48 hours.
///
/// This gives depositors and integrators a window to see a pending change - and
/// to exit - before it takes effect. The admin can change the delay, but only
/// through the timelock itself, so it cannot be shortened instantly.
pub const DEFAULT_TIMELOCK_DELAY: u64 = 48 * 60 * 60;

/// Minimum seconds between two vault harvests. Zero keeps the legacy behaviour
/// (no on-chain cadence), so existing vaults and keepers keep working; an admin
/// can opt in to a per-vault cadence with `set_harvest_interval` (Issue #261).
pub const DEFAULT_HARVEST_INTERVAL: u64 = 0;

// The contract's entrypoints are exported only when the vault itself is the
// contract being deployed. The rebalance engine depends on this module's types
// (and on nothing else here), and a wasm binary cannot export two contracts.
#[cfg(feature = "yield-vault")]
#[contractimpl]
impl YieldVault {
    /// Initialize a new yield vault.
    ///
    /// # Invariants
    /// - `token_a` and `token_b` must be distinct addresses (`VaultError::IdenticalTokens`).
    /// - `pool_id` must not be a zero/placeholder address (`VaultError::InvalidPoolId`).
    /// - Fee parameters (in basis points) must stay within their documented ceilings:
    ///   `fee_rate <= MAX_FEE_RATE_BPS`, `harvest_fee <= MAX_HARVEST_FEE_BPS`,
    ///   and `withdrawal_fee <= MAX_WITHDRAWAL_FEE_BPS`.
    pub fn initialize(
        env: Env,
        admin: Address,
        name: Symbol,
        token_a: Address,
        token_b: Address,
        pool_id: Address,
        strategy_id: u32,
        fee_rate: u32,
        harvest_fee: u32,
        withdrawal_fee: u32,
        treasury: Address,
    ) {
        if token_a == token_b {
            panic_with_error!(&env, VaultError::IdenticalTokens);
        }

        let zero_account = Address::from_string(&String::from_str(&env, ZERO_ACCOUNT_ADDRESS));
        let zero_contract = Address::from_string(&String::from_str(&env, ZERO_CONTRACT_ADDRESS));
        if pool_id == zero_account || pool_id == zero_contract {
            panic_with_error!(&env, VaultError::InvalidPoolId);
        }

        if fee_rate > MAX_FEE_RATE_BPS {
            panic_with_error!(&env, VaultError::FeeRateTooHigh);
        }
        if harvest_fee > MAX_HARVEST_FEE_BPS {
            panic_with_error!(&env, VaultError::HarvestFeeTooHigh);
        }
        if withdrawal_fee > MAX_WITHDRAWAL_FEE_BPS {
            panic_with_error!(&env, VaultError::WithdrawalFeeTooHigh);
        }

        let vault_info = VaultInfo {
            name: name.clone(),
            token_a: token_a.clone(),
            token_b: token_b.clone(),
            pool_id,
            strategy_id,
            fee_rate,
            harvest_fee,
            withdrawal_fee,
        };

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "vault_info"), &vault_info);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "admin"), &admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "treasury"), &treasury);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);

        // The deposit fee is a front-end load and starts disabled. It is an
        // economic parameter, so later changes go through the timelock via
        // `propose_set_deposit_fee`.
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "deposit_fee"), &0u32);

        // Time lock for economic-parameter changes, and the queue of changes
        // waiting out that delay.
        env.storage().instance().set(
            &Symbol::new(&env, "timelock_delay"),
            &DEFAULT_TIMELOCK_DELAY,
        );
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "next_action_id"), &1u64);

        // Emergency multisig state: the emergency signer set starts empty and
        // must be configured by the admin; threshold defaults to 3 approvals.
        env.storage().instance().set(
            &Symbol::new(&env, "emergency_signers"),
            &Vec::<Address>::new(&env),
        );
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "emergency_threshold"), &3u32);

        // Initialize metrics
        let metrics = VaultMetrics {
            total_shares: 0,
            total_amount_a: 0,
            total_amount_b: 0,
            apy: 0,
            tvl: 0,
            last_harvest: env.ledger().timestamp(),
        };
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "metrics"), &metrics);

        env.events().publish(
            (Symbol::new(&env, "vault_initialized"),),
            (admin, name, token_a, token_b, treasury),
        );
        // Record the storage schema version of this build; `migrate` moves it
        // forward after an upgrade swaps the code.
        crate::upgrade::set_storage_version(&env, crate::upgrade::STORAGE_VERSION);
    }

    /// Replace this contract's code in place, keeping its address and storage
    /// (admin only). See [crate::upgrade] and `docs/UPGRADING.md`.
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: soroban_sdk::BytesN<32>) {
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

    /// Deposit tokens into the vault in exchange for vault shares.
    ///
    /// # Share Calculation & Rounding Semantics
    /// - **Deposit fee**:
    ///   A configured `deposit_fee` (basis points) is taken off each leg before
    ///   shares are priced and routed to the treasury, so the math below uses the
    ///   net notional that actually enters the vault (`net_a + net_b`).
    /// - **First Deposit (`total_shares == 0`)**:
    ///   Mints shares 1:1 with the combined net deposited token value
    ///   (`net_a + net_b`).
    /// - **Subsequent Deposits (`total_shares > 0`)**:
    ///   Mints shares proportionally to the combined pool assets:
    ///   `shares = (net_a + net_b) * total_shares / total_value`
    ///   where `total_value = total_amount_a + total_amount_b`.
    /// - **Rounding Semantics**:
    ///   Integer arithmetic performs floor truncation (rounds down towards zero).
    ///   When a deposit's combined on-chain value is too small relative to `total_value`,
    ///   integer division truncates to zero shares (`shares == 0`). Rather than silently
    ///   crediting zero shares and absorbing the user's tokens as an uncredited donation,
    ///   an explicit pre-transfer guard rejects the transaction before any tokens move
    ///   with the panic message: `"deposit too small: mints zero shares"`.
    /// - **Truncation Direction**:
    ///   Minting always rounds down, so the depositor can never receive more shares
    ///   than their deposit is worth at the current share price. The value lost to
    ///   truncation (less than one share's worth) stays in the vault and accrues to
    ///   existing holders. Combined with the downward rounding on redemption, this
    ///   means a deposit/withdraw cycle can only ever move value *towards* the vault,
    ///   never away from it: repeated cycles cannot mint shares or value out of
    ///   nothing. See [`Self::shares_for_deposit`] for the formula and
    ///   `tests/vault_rounding_policy_tests.rs` for the bounded-drift proof.
    /// - **Slippage Protection**:
    ///   The depositor can specify `min_shares`. If `shares < min_shares`, the transaction
    ///   aborts with panic `"insufficient shares received"`.
    ///
    /// # Panics
    /// - If the vault is globally paused, or deposits are paused selectively
    ///   (`VaultError::OperationPaused`).
    /// - If `amount_a` is below the configured minimum deposit (`"amount_a below minimum deposit"`).
    /// - If `amount_b` is below the configured minimum deposit (`"amount_b below minimum deposit"`).
    /// - If `amount_a` or `amount_b` exceeds the configured per-leg maximum
    ///   (`VaultError::AmountAboveMaximum`).
    /// - If the combined deposit amount is not positive (`"deposit must be positive"`).
    /// - If the deposit would mint zero shares (`"deposit too small: mints zero shares"`).
    /// - If the minted shares are less than `min_shares` (`"insufficient shares received"`).
    pub fn deposit(
        env: Env,
        user: Address,
        amount_a: i128,
        amount_b: i128,
        min_shares: i128,
    ) -> i128 {
        Self::require_operation_allowed(&env, VaultOperation::Deposit);

        // Reject sub-unit and zero deposits before any tokens move, so a dust
        // deposit can never be used to grief the vault or other depositors.
        let (min_a, min_b) = Self::get_min_deposit_amounts(env.clone());
        require!(&env, amount_a >= min_a, VaultError::AmountBelowMinimum);
        require!(&env, amount_b >= min_b, VaultError::AmountBelowMinimum);

        // Concentration control: a configured ceiling caps each leg. Zero means
        // "no cap", so vaults that never configure one keep the old behaviour.
        let (max_a, max_b) = Self::get_max_deposit_amounts(env.clone());
        if max_a != 0 && amount_a > max_a {
            panic_with_error!(&env, VaultError::AmountAboveMaximum);
        }
        if max_b != 0 && amount_b > max_b {
            panic_with_error!(&env, VaultError::AmountAboveMaximum);
        }

        require!(
            &env,
            amount_a + amount_b > 0,
            VaultError::DepositMustBePositive
        );

        let vault_info = Self::get_vault_info(env.clone());
        let mut metrics = Self::get_metrics(env.clone());

        // The deposit fee is taken off the transferred notional before shares
        // are minted. Shares are priced on the net amount that actually enters
        // the vault, so the fee cannot dilute existing holders, and it is routed
        // to the treasury exactly like the harvest and withdrawal fees.
        let deposit_fee = Self::get_deposit_fee(env.clone());
        let fee_a = amount_a * deposit_fee as i128 / 10000;
        let fee_b = amount_b * deposit_fee as i128 / 10000;
        let net_a = amount_a - fee_a;
        let net_b = amount_b - fee_b;

        // Calculate shares based on the combined value of both tokens before
        // transferring tokens, using the net amount that actually enters the
        // vault.
        let shares = Self::shares_for_deposit(
            net_a + net_b,
            metrics.total_shares,
            metrics.total_amount_a + metrics.total_amount_b,
        );

        // A deposit that rounds down to nothing would be a pure donation, so it
        // is rejected instead of silently credited to existing holders.
        require!(&env, shares > 0, VaultError::DepositTooSmall);

        if shares < min_shares {
            panic_with_error!(&env, VaultError::InsufficientSharesReceived);
        }

        // Transfer tokens from user to vault
        let token_a_client = TokenClient::new(&env, &vault_info.token_a);
        let token_b_client = TokenClient::new(&env, &vault_info.token_b);

        token_a_client.transfer(&user, &env.current_contract_address(), &amount_a);
        token_b_client.transfer(&user, &env.current_contract_address(), &amount_b);

        if fee_a > 0 || fee_b > 0 {
            let treasury = Self::get_treasury(env.clone());
            if fee_a > 0 {
                token_a_client.transfer(&env.current_contract_address(), &treasury, &fee_a);
            }
            if fee_b > 0 {
                token_b_client.transfer(&env.current_contract_address(), &treasury, &fee_b);
            }
            env.events().publish(
                (Symbol::new(&env, "deposit_fee"),),
                (user.clone(), fee_a, fee_b),
            );
            Self::publish_fee_event(&env, FeeKind::Deposit, &user, &treasury, fee_a, fee_b);
        }

        // Update user position. The cost basis is the net contribution, which is
        // what the vault received and what the minted shares represent.
        let mut position = Self::get_user_position(env.clone(), user.clone());
        position.shares += shares;
        position.deposited_amount_a += net_a;
        position.deposited_amount_b += net_b;
        position.last_harvest = env.ledger().timestamp();

        env.storage().instance().set(&user, &position);

        // Record the lot FIFO pricing needs, whatever the active method, so the
        // method can be switched later without a migration. The lot carries the
        // net contribution, matching the cost basis stored on the position.
        Self::record_deposit_lot(&env, &user, shares, net_a, net_b);

        // Update vault metrics and recompute TVL from the new balances.
        metrics.total_shares += shares;
        metrics.total_amount_a += net_a;
        metrics.total_amount_b += net_b;
        metrics.tvl = Self::value_in_usd(&env, metrics.total_amount_a, metrics.total_amount_b);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "metrics"), &metrics);

        env.events().publish(
            (Symbol::new(&env, "deposit"),),
            (user.clone(), amount_a, amount_b, shares),
        );
        env.events().publish(
            (Symbol::new(&env, "vault_deposit"),),
            DepositAnalyticsEvent {
                user,
                gross_a: amount_a,
                gross_b: amount_b,
                net_a,
                net_b,
                shares,
                total_shares: metrics.total_shares,
                tvl: metrics.tvl,
                timestamp: env.ledger().timestamp(),
            },
        );

        shares
    }

    /// Withdraw tokens from the vault
    pub fn withdraw(
        env: Env,
        user: Address,
        shares: i128,
        min_amount_a: i128,
        min_amount_b: i128,
    ) -> (i128, i128) {
        Self::require_operation_allowed(&env, VaultOperation::Withdraw);

        let vault_info = Self::get_vault_info(env.clone());
        let mut metrics = Self::get_metrics(env.clone());
        let mut position = Self::get_user_position(env.clone(), user.clone());

        // Reject zero-share and sub-unit withdrawals before any arithmetic, which
        // also removes the divide-by-zero path when no shares are outstanding.
        // The admin-configured floor stops dust exits, but a full exit is always
        // allowed: otherwise a position smaller than the floor could never be
        // closed and its tokens would be locked in the vault.
        let min_withdraw_shares = Self::get_min_withdraw_shares(env.clone());
        require!(&env, shares > 0, VaultError::SharesMustBePositive);
        let is_full_exit = shares == position.shares;
        if !is_full_exit {
            require!(
                &env,
                shares >= min_withdraw_shares,
                VaultError::WithdrawalBelowMinimum
            );
        }

        if position.shares < shares {
            panic_with_error!(&env, VaultError::InsufficientShares);
        }

        require!(
            &env,
            metrics.total_shares > 0,
            VaultError::NoSharesOutstanding
        );

        // Calculate withdrawal amounts. Like deposits, redemptions are
        // denominated in token units rather than USD prices, so a partially
        // configured price feed never blocks a withdrawal; it only affects the
        // reported TVL (see `value_in_usd`).
        let (mut withdraw_amount_a, mut withdraw_amount_b) = Self::amounts_for_withdraw(
            shares,
            metrics.total_shares,
            metrics.total_amount_a,
            metrics.total_amount_b,
        );

        if is_full_exit {
            // Sweep a dust remainder into the exit so a rounding leftover can
            // never be stranded in the vault and can never block a full exit.
            let leftover_a = metrics.total_amount_a - withdraw_amount_a;
            if leftover_a <= DUST_THRESHOLD {
                withdraw_amount_a += leftover_a;
            }
            let leftover_b = metrics.total_amount_b - withdraw_amount_b;
            if leftover_b <= DUST_THRESHOLD {
                withdraw_amount_b += leftover_b;
            }
        } else {
            // A partial exit has to redeem something, otherwise the shares would
            // round-trip to dust.
            require!(
                &env,
                withdraw_amount_a > 0 || withdraw_amount_b > 0,
                VaultError::WithdrawalTooSmall
            );
        }

        // Apply withdrawal fee
        let fee_amount_a = withdraw_amount_a * vault_info.withdrawal_fee as i128 / 10000;
        let fee_amount_b = withdraw_amount_b * vault_info.withdrawal_fee as i128 / 10000;

        // Apply performance fee (fee_rate) on the realized gain, split
        // proportionally between the two tokens
        let cost_basis_method = Self::get_cost_basis_method(env.clone());
        let perf_fee = Self::calculate_performance_fee(
            &env,
            &vault_info,
            &cost_basis_method,
            &user,
            &position,
            withdraw_amount_a,
            withdraw_amount_b,
            shares,
        );
        let perf_fee_a = if withdraw_amount_a + withdraw_amount_b > 0 {
            perf_fee * withdraw_amount_a / (withdraw_amount_a + withdraw_amount_b)
        } else {
            0
        };
        let perf_fee_b = perf_fee - perf_fee_a;

        let final_amount_a = withdraw_amount_a - fee_amount_a - perf_fee_a;
        let final_amount_b = withdraw_amount_b - fee_amount_b - perf_fee_b;

        if final_amount_a < min_amount_a {
            panic_with_error!(&env, VaultError::InsufficientAmountA);
        }
        if final_amount_b < min_amount_b {
            panic_with_error!(&env, VaultError::InsufficientAmountB);
        }

        // Pace large exits before any tokens move: a failure here rolls the
        // whole call back, including the window charge.
        Self::consume_withdraw_pacing(&env, &user, shares, position.shares, metrics.total_shares);

        // Update user position. Withdrawing retires the part of the user's
        // position that was outstanding, so it is also the moment their pending
        // reward window restarts; record it so the UI can show pending rewards
        // from the user's own last harvest rather than the vault-wide one.
        position.shares -= shares;
        position.deposited_amount_a -= withdraw_amount_a;
        position.deposited_amount_b -= withdraw_amount_b;
        position.last_harvest = env.ledger().timestamp();
        env.storage().instance().set(&user, &position);

        // Retire the redeemed lots so the FIFO bookkeeping keeps tracking the
        // position (and so a later switch to `CostBasisMethod::Fifo` prices only
        // the shares that are still held).
        Self::consume_deposit_lots(&env, &user, shares);

        // Update vault metrics and recompute TVL from the remaining balances.
        metrics.total_shares -= shares;
        metrics.total_amount_a -= withdraw_amount_a;
        metrics.total_amount_b -= withdraw_amount_b;
        metrics.tvl = Self::value_in_usd(&env, metrics.total_amount_a, metrics.total_amount_b);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "metrics"), &metrics);

        // Transfer tokens to user
        let token_a_client = TokenClient::new(&env, &vault_info.token_a);
        let token_b_client = TokenClient::new(&env, &vault_info.token_b);

        token_a_client.transfer(&env.current_contract_address(), &user, &final_amount_a);
        token_b_client.transfer(&env.current_contract_address(), &user, &final_amount_b);

        // Route the performance fee to the treasury
        if perf_fee_a > 0 || perf_fee_b > 0 {
            let treasury = Self::get_treasury(env.clone());
            if perf_fee_a > 0 {
                token_a_client.transfer(&env.current_contract_address(), &treasury, &perf_fee_a);
            }
            if perf_fee_b > 0 {
                token_b_client.transfer(&env.current_contract_address(), &treasury, &perf_fee_b);
            }
            Self::publish_fee_event(
                &env,
                FeeKind::Performance,
                &user,
                &treasury,
                perf_fee_a,
                perf_fee_b,
            );
        }

        // Route the withdrawal fee to the treasury as well, so every fee the
        // vault collects ends up in the fee-sharing system instead of being
        // stranded in the vault's own balance.
        if fee_amount_a > 0 || fee_amount_b > 0 {
            let treasury = Self::get_treasury(env.clone());
            if fee_amount_a > 0 {
                token_a_client.transfer(&env.current_contract_address(), &treasury, &fee_amount_a);
            }
            if fee_amount_b > 0 {
                token_b_client.transfer(&env.current_contract_address(), &treasury, &fee_amount_b);
            }
            Self::publish_fee_event(
                &env,
                FeeKind::Withdraw,
                &user,
                &treasury,
                fee_amount_a,
                fee_amount_b,
            );
        }

        env.events().publish(
            (Symbol::new(&env, "withdraw"),),
            (user.clone(), shares, final_amount_a, final_amount_b),
        );
        env.events().publish(
            (Symbol::new(&env, "vault_withdraw"),),
            WithdrawAnalyticsEvent {
                user,
                shares,
                gross_a: withdraw_amount_a,
                gross_b: withdraw_amount_b,
                net_a: final_amount_a,
                net_b: final_amount_b,
                total_shares: metrics.total_shares,
                tvl: metrics.tvl,
                timestamp: env.ledger().timestamp(),
            },
        );

        (final_amount_a, final_amount_b)
    }

    /// Auto-compound harvest and reinvestment.
    ///
    /// Harvesting compounds rewards into the vault's balances, which changes the
    /// value backing every share. The vault-wide `metrics.last_harvest` records
    /// the last time that happened; the caller's own `last_harvest` is recorded
    /// too, so a user's pending-reward state is measured from the last harvest
    /// they participated in instead of a timestamp shared by the whole vault.
    ///
    /// Harvesting is idempotent within a ledger (Issue #269): keepers commonly
    /// retry a submission, and several keepers may race for the same slot. Only
    /// the first harvest of a ledger compounds rewards; any further call in the
    /// same ledger returns without error and without touching vault accounting,
    /// fees or the APY snapshot, and emits `harvest_skipped` so the retry is
    /// still visible to monitoring.
    pub fn harvest(env: Env, caller: Address) {
        Self::require_operation_allowed(&env, VaultOperation::Harvest);

        if Self::harvested_this_ledger(env.clone()) {
            env.events().publish(
                (Symbol::new(&env, "harvest_skipped"),),
                (caller, env.ledger().sequence(), env.ledger().timestamp()),
            );
            return;
        }

        let vault_info = Self::get_vault_info(env.clone());
        let mut metrics = Self::get_metrics(env.clone());

        let interval = Self::get_harvest_interval(env.clone());
        let elapsed = env
            .ledger()
            .timestamp()
            .saturating_sub(metrics.last_harvest);
        require!(
            &env,
            interval == 0 || elapsed >= interval,
            VaultError::HarvestTooEarly
        );

        // Claim rewards from AMM pool (simplified - would call AMM contract)
        // This is a placeholder for actual reward claiming logic
        let rewards_a = Self::calculate_pending_rewards(&env, &vault_info.pool_id)
            .unwrap_or_else(|e| panic_with_error!(&env, e));
        let rewards_b = Self::calculate_pending_rewards(&env, &vault_info.pool_id)
            .unwrap_or_else(|e| panic_with_error!(&env, e));

        if rewards_a < 0 || rewards_b < 0 {
            panic_with_error!(&env, VaultError::HarvestClaimFailed);
        }

        if rewards_a > 0 || rewards_b > 0 {
            // Apply harvest fee
            let fee_a = rewards_a * vault_info.harvest_fee as i128 / 10000;
            let fee_b = rewards_b * vault_info.harvest_fee as i128 / 10000;

            let net_rewards_a = rewards_a - fee_a;
            let net_rewards_b = rewards_b - fee_b;

            // Derive a clamped, EWMA-smoothed annualized APY from this harvest's
            // yield (net rewards vs pre-reinvestment TVL) over the elapsed time.
            // APY is only meaningful when both legs are priced: with a partial
            // price feed the missing leg would be valued at zero and understate
            // the yield, so the previous APY is left untouched instead.
            let prev_value = metrics.tvl;
            let reward_value = Self::value_in_usd(&env, net_rewards_a, net_rewards_b);
            if Self::is_fully_priced(&env) {
                metrics.apy =
                    Self::compute_clamped_apy(metrics.apy, reward_value, prev_value, elapsed);
            }

            // Reinvest rewards
            metrics.total_amount_a += net_rewards_a;
            metrics.total_amount_b += net_rewards_b;
            metrics.last_harvest = env.ledger().timestamp();

            // Recompute TVL from the reinvested balances.
            metrics.tvl = Self::value_in_usd(&env, metrics.total_amount_a, metrics.total_amount_b);
            let snapshot = HarvestSnapshot {
                timestamp: metrics.last_harvest,
                tvl: metrics.tvl,
                apy: metrics.apy,
            };
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "harvest_snapshot"), &snapshot);

            env.storage()
                .instance()
                .set(&Symbol::new(&env, "metrics"), &metrics);
            Self::record_harvest_ledger(&env);

            // Transfer fees to treasury
            if fee_a > 0 || fee_b > 0 {
                let treasury = Self::get_treasury(env.clone());
                let token_a_client = TokenClient::new(&env, &vault_info.token_a);
                let token_b_client = TokenClient::new(&env, &vault_info.token_b);

                if fee_a > 0 {
                    token_a_client.transfer(&env.current_contract_address(), &treasury, &fee_a);
                }
                if fee_b > 0 {
                    token_b_client.transfer(&env.current_contract_address(), &treasury, &fee_b);
                }
                Self::publish_fee_event(&env, FeeKind::Harvest, &caller, &treasury, fee_a, fee_b);
            }

            env.events().publish(
                (Symbol::new(&env, "harvest"),),
                (caller.clone(), net_rewards_a, net_rewards_b, fee_a, fee_b),
            );
        } else {
            env.events()
                .publish((Symbol::new(&env, "harvest_empty"),), (caller.clone(),));
        }

        // Per-user harvest bookkeeping. Only an address that already holds a
        // position is stamped: writing a position for a caller that has none
        // would let anyone create instance-storage entries for arbitrary
        // addresses, and there is no pending reward to reset for them anyway.
        let mut position = Self::get_user_position(env.clone(), caller.clone());
        if position.shares > 0 {
            position.last_harvest = env.ledger().timestamp();
            env.storage().instance().set(&caller, &position);

            env.events().publish(
                (Symbol::new(&env, "user_harvest"),),
                (caller, position.last_harvest),
            );
        }
    }

    /// Minimum accepted deposit amounts as `(min_amount_a, min_amount_b)`
    pub fn get_min_deposit_amounts(env: Env) -> (i128, i128) {
        (
            env.storage()
                .instance()
                .get(&Symbol::new(&env, "min_deposit_a"))
                .unwrap_or(DEFAULT_MIN_DEPOSIT),
            env.storage()
                .instance()
                .get(&Symbol::new(&env, "min_deposit_b"))
                .unwrap_or(DEFAULT_MIN_DEPOSIT),
        )
    }

    /// Queue a change to the minimum accepted deposit per leg (admin only).
    ///
    /// The change is queued rather than applied: it becomes executable once the
    /// timelock delay has elapsed. A minimum of 0 keeps single-leg deposits
    /// open; the combined deposit must be positive either way.
    ///
    /// Returns the id of the queued action.
    pub fn propose_set_min_deposit_amounts(
        env: Env,
        admin: Address,
        min_a: i128,
        min_b: i128,
    ) -> u64 {
        Self::require_admin(&env, admin.clone());
        require!(&env, min_a >= 0, VaultError::NegativeMinimumDeposit);
        require!(&env, min_b >= 0, VaultError::NegativeMinimumDeposit);

        Self::enqueue(
            env,
            admin,
            PendingAdminAction::MinDepositAmounts(min_a, min_b),
        )
    }

    /// Maximum accepted deposit amounts as `(max_amount_a, max_amount_b)`.
    ///
    /// Zero means "no cap" on that leg, which is the default. The cap is a
    /// concentration control: a deposit above it is rejected with
    /// [`VaultError::AmountAboveMaximum`] before any tokens move.
    pub fn get_max_deposit_amounts(env: Env) -> (i128, i128) {
        (
            env.storage()
                .instance()
                .get(&Symbol::new(&env, "max_deposit_a"))
                .unwrap_or(DEFAULT_MAX_DEPOSIT),
            env.storage()
                .instance()
                .get(&Symbol::new(&env, "max_deposit_b"))
                .unwrap_or(DEFAULT_MAX_DEPOSIT),
        )
    }

    /// Queue a change to the maximum accepted deposit per leg (admin only).
    ///
    /// Like every other economic parameter the change waits out the timelock,
    /// so depositors can see a limit before it binds. A value of 0 removes the
    /// cap on that leg; a cap below the configured minimum blocks deposits on
    /// that leg entirely, which is the admin's explicit choice.
    ///
    /// Returns the id of the queued action.
    pub fn propose_set_max_deposit_amounts(
        env: Env,
        admin: Address,
        max_a: i128,
        max_b: i128,
    ) -> u64 {
        Self::require_admin(&env, admin.clone());
        if max_a < 0 || max_b < 0 {
            panic_with_error!(&env, VaultError::NegativeMaximumDeposit);
        }

        Self::enqueue(
            env,
            admin,
            PendingAdminAction::MaxDepositAmounts(max_a, max_b),
        )
    }

    /// Cost-basis method the performance fee uses for withdrawals.
    ///
    /// Defaults to [`CostBasisMethod::AverageCost`], which is the historical
    /// behaviour, so a vault that never configures a method is unaffected.
    pub fn get_cost_basis_method(env: Env) -> CostBasisMethod {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "cost_basis_method"))
            .unwrap_or(CostBasisMethod::AverageCost)
    }

    /// Queue a change to the cost-basis method used for the performance fee
    /// (admin only).
    ///
    /// The method decides how much of a redemption is treated as realized gain,
    /// so it is an economic parameter: the change waits out the timelock and
    /// then applies to every withdrawal made after it executes. Existing
    /// positions need no migration, because deposit lots are recorded for every
    /// deposit whatever the active method (see [`DepositLot`]).
    ///
    /// Returns the id of the queued action.
    pub fn propose_set_cost_basis_method(env: Env, admin: Address, method: CostBasisMethod) -> u64 {
        Self::require_admin(&env, admin.clone());

        Self::enqueue(env, admin, PendingAdminAction::CostBasis(method))
    }

    /// Smallest accepted withdrawal, in shares
    pub fn get_min_withdraw_shares(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "min_withdraw_shares"))
            .unwrap_or(DEFAULT_MIN_WITHDRAW_SHARES)
    }

    /// Queue a change to the smallest accepted withdrawal in shares (admin
    /// only). Must be positive so a zero-share withdrawal is always rejected.
    ///
    /// Returns the id of the queued action.
    pub fn propose_set_min_withdraw_shares(env: Env, admin: Address, min_shares: i128) -> u64 {
        Self::require_admin(&env, admin.clone());
        require!(&env, min_shares > 0, VaultError::MinSharesMustBePositive);

        Self::enqueue(
            env,
            admin,
            PendingAdminAction::MinWithdrawShares(min_shares),
        )
    }

    /// Deposit fee currently charged on new deposits, in basis points.
    ///
    /// Zero means deposits are free; the fee starts disabled at initialization.
    pub fn get_deposit_fee(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "deposit_fee"))
            .unwrap_or(0u32)
    }

    /// Queue a change to the deposit fee in basis points (admin only).
    ///
    /// The fee is charged on the deposit notional and routed to the treasury, so
    /// it follows the same accounting as the harvest and withdrawal fees. It is
    /// an economic parameter and therefore subject to the timelock. The cap
    /// keeps a deposit from being confiscated: see [`MAX_DEPOSIT_FEE_BPS`].
    ///
    /// Returns the id of the queued action.
    pub fn propose_set_deposit_fee(env: Env, admin: Address, deposit_fee: u32) -> u64 {
        Self::require_admin(&env, admin.clone());
        require!(
            &env,
            deposit_fee <= MAX_DEPOSIT_FEE_BPS,
            VaultError::DepositFeeTooHigh
        );

        Self::enqueue(env, admin, PendingAdminAction::DepositFee(deposit_fee))
    }

    /// Current withdrawal pacing limits (all zero when pacing is disabled).
    pub fn get_withdraw_pacing(env: Env) -> WithdrawPacing {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "withdraw_pacing"))
            .unwrap_or(WithdrawPacing {
                user_max_bps: 0,
                vault_max_bps: 0,
                window_seconds: 0,
            })
    }

    /// Set withdrawal pacing limits (admin only). A zero window, or zero limits,
    /// disables pacing entirely.
    ///
    /// A withdrawal is measured against the position held when the current
    /// window opened, so lowering the limit cannot strand shares that were
    /// withdrawable when the window began.
    pub fn set_withdraw_pacing(
        env: Env,
        admin: Address,
        user_max_bps: u32,
        vault_max_bps: u32,
        window_seconds: u64,
    ) {
        Self::require_admin(&env, admin.clone());

        require!(
            user_max_bps <= 10000,
            "user_max_bps must not exceed 10000 bps"
        );
        require!(
            vault_max_bps <= 10000,
            "vault_max_bps must not exceed 10000 bps"
        );
        let enabled = user_max_bps > 0 || vault_max_bps > 0;
        require!(
            !enabled || window_seconds > 0,
            "window_seconds must be positive when pacing is enabled"
        );

        let pacing = WithdrawPacing {
            user_max_bps,
            vault_max_bps,
            window_seconds,
        };
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "withdraw_pacing"), &pacing);

        env.events().publish(
            (Symbol::new(&env, "withdraw_pacing_updated"),),
            (admin, user_max_bps, vault_max_bps, window_seconds),
        );
    }

    // ============ HARVEST CADENCE (Issue #261) ============

    /// Minimum seconds between harvests for this vault. Zero means no cadence.
    pub fn get_harvest_interval(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "harvest_interval"))
            .unwrap_or(DEFAULT_HARVEST_INTERVAL)
    }

    /// Set this vault's harvest interval in seconds (admin only). Zero restores
    /// the legacy behaviour of unlimited permissionless harvests.
    pub fn set_harvest_interval(env: Env, admin: Address, interval_seconds: u64) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "harvest_interval"), &interval_seconds);

        env.events().publish(
            (Symbol::new(&env, "harvest_interval_updated"),),
            (admin, interval_seconds),
        );
    }

    /// Seconds remaining before the next harvest is allowed; zero when it is.
    pub fn get_seconds_until_next_harvest(env: Env) -> u64 {
        let interval = Self::get_harvest_interval(env.clone());
        if interval == 0 {
            return 0;
        }

        let last = Self::get_metrics(env.clone()).last_harvest;
        interval.saturating_sub(env.ledger().timestamp().saturating_sub(last))
    }

    /// Whether a harvest would compound right now: the vault's cadence allows
    /// it and no harvest has already compounded in the current ledger.
    pub fn can_harvest(env: Env) -> bool {
        !Self::harvested_this_ledger(env.clone()) && Self::get_seconds_until_next_harvest(env) == 0
    }

    /// Whether a harvest already compounded rewards in the current ledger, in
    /// which case another `harvest` call is a no-op (Issue #269).
    ///
    /// A ledger is identified by its sequence number and close time together,
    /// so a ledger can never be mistaken for another one that only shares one
    /// of the two values.
    pub fn harvested_this_ledger(env: Env) -> bool {
        let last: Option<(u32, u64)> = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "harvest_ledger"));
        last == Some((env.ledger().sequence(), env.ledger().timestamp()))
    }

    /// Remember the ledger in which rewards were last compounded.
    fn record_harvest_ledger(env: &Env) {
        env.storage().instance().set(
            &Symbol::new(env, "harvest_ledger"),
            &(env.ledger().sequence(), env.ledger().timestamp()),
        );
    }

    /// One user's withdrawal consumption in the current window.
    pub fn get_user_withdraw_window(env: Env, user: Address) -> WithdrawWindow {
        Self::get_withdraw_windows(env.clone())
            .get(user)
            .unwrap_or(Self::default_withdraw_window())
    }

    /// Vault-wide withdrawal consumption in the current window.
    pub fn get_vault_withdraw_window(env: Env) -> WithdrawWindow {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "vault_withdraw_window"))
            .unwrap_or(Self::default_withdraw_window())
    }

    /// Get vault information
    ///
    /// Fails with [`VaultError::NotInitialized`] before `initialize` has run.
    pub fn get_vault_info(env: Env) -> VaultInfo {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "vault_info"))
            .unwrap_or_else(|| env.panic_with_error(VaultError::NotInitialized))
    }

    /// Get vault metrics, recomputing TVL on the fly from the current balances
    /// and the configured token prices so it can never get stuck at 0 once
    /// prices are provided. APY is derived from the last stored harvest snapshot
    /// when no new harvest has run yet.
    ///
    /// # Cold start
    ///
    /// Before `initialize` has run there is no stored state at all, and before
    /// the first deposit the vault has nothing backing any share. Both cases
    /// return a fully zeroed [`VaultMetrics`] (`total_shares == 0`,
    /// `total_amount_a/b == 0`, `apy == 0`, `tvl == 0`, `last_harvest == 0`)
    /// instead of panicking, so read-only clients can poll a freshly deployed
    /// vault and render an empty state. Use [`Self::is_initialized`] to tell the
    /// two apart, and [`Self::get_vault_info`] when the configuration itself is
    /// required.
    pub fn get_metrics(env: Env) -> VaultMetrics {
        let mut metrics = Self::stored_metrics(&env);
        metrics.tvl = Self::value_in_usd(&env, metrics.total_amount_a, metrics.total_amount_b);
        if metrics.apy == 0 {
            if let Some(snapshot) = Self::get_harvest_snapshot(&env) {
                if snapshot.apy > 0 {
                    metrics.apy = snapshot.apy;
                }
            }
        }
        metrics
    }

    /// Get user position
    ///
    /// # Cold start
    ///
    /// An address that has never deposited - or any address at all, before the
    /// vault is initialized - reads back a zeroed [`UserPosition`] (`shares == 0`,
    /// `deposited_amount_a/b == 0`, `last_harvest == 0`) rather than panicking.
    /// That is the same shape a position has after a full exit, so callers can
    /// treat "no position" and "cold start" identically.
    pub fn get_user_position(env: Env, user: Address) -> UserPosition {
        env.storage().instance().get(&user).unwrap_or(UserPosition {
            shares: 0,
            last_harvest: 0,
            deposited_amount_a: 0,
            deposited_amount_b: 0,
        })
    }

    /// Get APY for the vault (in basis points).
    ///
    /// This uses the last persisted harvest snapshot as a fallback when no fresh
    /// harvest has run since the most recent annualized observation. That keeps
    /// APY reporting stable between harvests while still reflecting real
    /// historical yield rather than silently collapsing to zero.
    pub fn get_apy(env: Env) -> u32 {
        let metrics = Self::get_metrics(env.clone());
        if metrics.apy > 0 {
            return metrics.apy;
        }

        match Self::get_harvest_snapshot(&env) {
            Some(snapshot) if snapshot.apy > 0 => snapshot.apy,
            _ => 0,
        }
    }

    /// Get TVL for the vault (USD, scaled by the configured token price scale)
    pub fn get_tvl(env: Env) -> i128 {
        Self::get_metrics(env).tvl
    }

    /// Set USD prices (scaled) for token_a and token_b (admin only). TVL is
    /// recomputed immediately so get_tvl reflects the new prices.
    pub fn set_prices(env: Env, admin: Address, price_a: i128, price_b: i128) {
        let current_admin = Self::get_admin(env.clone());
        if admin != current_admin {
            panic_with_error!(&env, VaultError::Unauthorized);
        }
        if price_a < 0 || price_b < 0 {
            panic_with_error!(&env, VaultError::NegativePrice);
        }

        env.storage()
            .instance()
            .set(&Symbol::new(&env, "price_a"), &price_a);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "price_b"), &price_b);

        let metrics = Self::get_metrics(env.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "metrics"), &metrics);
    }

    /// Queue a change to the USD prices (scaled) used for TVL (admin only).
    ///
    /// Prices are an economic parameter: they change the value backing every
    /// share, so the change is queued behind the timelock. Returns the id of the
    /// queued action.
    pub fn propose_set_prices(env: Env, admin: Address, price_a: i128, price_b: i128) -> u64 {
        Self::require_admin(&env, admin.clone());
        require!(price_a >= 0 && price_b >= 0, "price must not be negative");

        Self::enqueue(env, admin, PendingAdminAction::Prices(price_a, price_b))
    }

    /// Get the currently configured token prices as (price_a, price_b).
    pub fn get_prices(env: Env) -> (i128, i128) {
        (Self::get_price_a(&env), Self::get_price_b(&env))
    }

    /// Get treasury address that receives protocol fees
    ///
    /// Fails with [`VaultError::NotInitialized`] before `initialize` has run.
    pub fn get_treasury(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "treasury"))
            .unwrap_or_else(|| env.panic_with_error(VaultError::NotInitialized))
    }

    /// Queue a change to the treasury/DAO address that receives protocol fees
    /// (admin only).
    ///
    /// The treasury is set at initialization like `reward_distributor` does, but
    /// it can be rotated so a DAO can move its own treasury without redeploying
    /// the vault. Because fee routing is an economic parameter, the rotation is
    /// queued behind the timelock and only affects fees collected after it is
    /// executed. Returns the id of the queued action.
    pub fn propose_set_treasury(env: Env, admin: Address, treasury: Address) -> u64 {
        Self::require_admin(&env, admin.clone());

        Self::enqueue(env, admin, PendingAdminAction::Treasury(treasury))
    }

    /// Queue a change to the timelock delay itself (admin only).
    ///
    /// The delay can only be changed through the timelock, so a compromised or
    /// impatient admin cannot shorten the notice window and then act on it in
    /// the same ledger. Returns the id of the queued action.
    pub fn propose_set_timelock_delay(env: Env, admin: Address, delay: u64) -> u64 {
        Self::require_admin(&env, admin.clone());
        Self::enqueue(env, admin, PendingAdminAction::TimelockDelay(delay))
    }

    /// Execute a queued action once its timelock has elapsed (admin only).
    ///
    /// Executing early is rejected; the action stays queued, so it can still be
    /// executed after the delay. Executing removes it, so it cannot be replayed.
    pub fn execute_pending_action(env: Env, admin: Address, action_id: u64) {
        Self::require_admin(&env, admin.clone());

        let mut pending = Self::get_pending_actions(env.clone());
        let action = match pending.get(action_id) {
            Some(action) => action,
            None => panic!("no pending action with that id"),
        };
        require!(
            env.ledger().timestamp() >= action.executable_at,
            "action is still timelocked"
        );

        pending.remove(action_id);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pending_actions"), &pending);

        Self::apply_action(&env, &action.action);

        env.events().publish(
            (Symbol::new(&env, "action_executed"), action_id),
            (admin, action.executable_at),
        );
    }

    /// Cancel a queued action (admin only), discarding it without effect.
    pub fn cancel_pending_action(env: Env, admin: Address, action_id: u64) {
        Self::require_admin(&env, admin.clone());

        let mut pending = Self::get_pending_actions(env.clone());
        require!(
            pending.contains_key(action_id),
            "no pending action with that id"
        );
        pending.remove(action_id);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pending_actions"), &pending);

        env.events()
            .publish((Symbol::new(&env, "action_cancelled"), action_id), (admin,));
    }

    /// A queued action by id, if it is still pending.
    pub fn get_pending_action(env: Env, action_id: u64) -> Option<PendingAction> {
        Self::get_pending_actions(env).get(action_id)
    }

    /// The delay applied to economic-parameter changes, in seconds.
    pub fn get_timelock_delay(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "timelock_delay"))
            .unwrap_or(DEFAULT_TIMELOCK_DELAY)
    }

    /// Read the raw stored metrics without recomputing TVL
    fn stored_metrics(env: &Env) -> VaultMetrics {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "metrics"))
            .unwrap_or(VaultMetrics {
                total_shares: 0,
                total_amount_a: 0,
                total_amount_b: 0,
                apy: 0,
                tvl: 0,
                last_harvest: 0,
            })
    }

    /// Most recent harvest-level APY snapshot, if any has been recorded.
    fn get_harvest_snapshot(env: &Env) -> Option<HarvestSnapshot> {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "harvest_snapshot"))
    }

    /// Configured USD price of token_a. Zero means "not configured"; see
    /// `value_in_usd` for how a missing leg is valued.
    fn get_price_a(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "price_a"))
            .unwrap_or(0i128)
    }

    /// Configured USD price of token_b. Zero means "not configured"; see
    /// `value_in_usd` for how a missing leg is valued.
    fn get_price_b(env: &Env) -> i128 {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "price_b"))
            .unwrap_or(0i128)
    }

    /// Whether a price is configured for each leg as `(has_price_a, has_price_b)`.
    ///
    /// Pricing is optional because a vault can be deployed before an oracle feed
    /// is available. Operators can use this to detect a partial configuration
    /// instead of inferring it from a zero TVL.
    pub fn get_pricing_status(env: Env) -> (bool, bool) {
        (Self::get_price_a(&env) > 0, Self::get_price_b(&env) > 0)
    }

    /// Whether both legs have a configured price
    fn is_fully_priced(env: &Env) -> bool {
        Self::get_price_a(env) > 0 && Self::get_price_b(env) > 0
    }

    /// Combined USD value of a token_a/token_b position at the configured prices.
    ///
    /// Partial pricing is deliberate: a leg with no configured price contributes
    /// zero instead of reverting, so the vault stays usable while price
    /// configuration is incomplete. Deposits and withdrawals never use this
    /// function for share math - shares are token-denominated - so a missing
    /// price cannot block a user's funds. It only makes `tvl`, and the APY that
    /// `harvest` derives from it, conservative until both prices are set.
    fn value_in_usd(env: &Env, amount_a: i128, amount_b: i128) -> i128 {
        amount_a * Self::get_price_a(env) + amount_b * Self::get_price_b(env)
    }

    /// Annualise the yield one harvest produced, clamp it, and blend it into the
    /// vault's previously published APY.
    ///
    /// # Arguments
    ///
    /// * `previous_apy` - the currently published APY, in basis points.
    /// * `reward_value` - USD value of the net rewards this harvest reinvested.
    /// * `previous_value` - TVL immediately *before* the reinvestment, which is
    ///   what those rewards were earned on.
    /// * `elapsed` - seconds since the previous harvest.
    ///
    /// # Derivation
    ///
    /// The observed window is annualised into basis points
    /// (`reward_value * SECONDS_PER_YEAR * 10_000 / (previous_value * elapsed)`)
    /// and clamped to [`MAX_VAULT_APY_BPS`].
    ///
    /// Below [`MIN_APY_ELAPSED_SECS`] the window is too short to annualise - it
    /// amplifies small reward fluctuations by up to millions of times - so the
    /// previously published APY is returned untouched. The caller still
    /// compounds rewards and updates TVL; only the reported rate is held.
    ///
    /// The very first observation has no baseline to smooth against, so the
    /// clamped value is published directly. Every later observation is blended
    /// by [`APY_SMOOTHING_WEIGHT_BPS`], which lets a single atypical interval
    /// move the reported APY without redefining it.
    ///
    /// All arithmetic is unsigned and truncating, so the vault never publishes
    /// an APY above what the observed window justifies.
    fn compute_clamped_apy(
        previous_apy: u32,
        reward_value: i128,
        previous_value: i128,
        elapsed: u64,
    ) -> u32 {
        if elapsed < MIN_APY_ELAPSED_SECS || previous_value <= 0 || reward_value <= 0 {
            return previous_apy;
        }

        let raw = (reward_value as u128)
            .saturating_mul(SECONDS_PER_YEAR)
            .saturating_mul(10_000u128)
            / (previous_value as u128).saturating_mul(elapsed as u128);
        let clamped = raw.min(MAX_VAULT_APY_BPS as u128);

        if previous_apy == 0 {
            return clamped as u32;
        }
        let smoothed = (previous_apy as u128) * (10_000u128 - APY_SMOOTHING_WEIGHT_BPS)
            + clamped * APY_SMOOTHING_WEIGHT_BPS;
        (smoothed / 10_000u128) as u32
    }

    /// Shares minted for a deposit worth `amount` at the vault's current share
    /// price.
    ///
    /// The first deposit (`total_shares == 0`) mints one share per unit of
    /// combined value. Later deposits mint
    /// `amount * total_shares / total_value`.
    ///
    /// # Rounding policy
    ///
    /// Integer division truncates towards zero, so the depositor can never be
    /// minted more shares than the deposit is worth. The truncated remainder
    /// (always less than one share's worth of value) stays in the vault and
    /// accrues to existing holders. Minting never rounds up and never credits
    /// shares that are not backed by transferred tokens, so no sequence of
    /// deposits can create value. A deposit that truncates to zero shares is
    /// rejected by the caller instead of being donated.
    fn shares_for_deposit(amount: i128, total_shares: i128, total_value: i128) -> i128 {
        if total_shares == 0 {
            amount
        } else if total_value <= 0 {
            0
        } else {
            amount * total_shares / total_value
        }
    }

    /// Token amounts redeemed by burning `shares` at the vault's current
    /// balances: `shares * total_amount / total_shares` per leg.
    ///
    /// # Rounding policy
    ///
    /// Each leg truncates towards zero, so a redemption can never pay out more
    /// than the proportional share of the vault's balance. The truncated dust
    /// stays in the vault and accrues to the remaining holders; the caller
    /// sweeps a `<= DUST_THRESHOLD` remainder into a full exit so it can never
    /// be stranded.
    ///
    /// Because minting and redemption both round down, a deposit/withdraw cycle
    /// can only move value towards the vault: the value a user recovers is at
    /// most what they deposited at the same share price, and `total_shares` is
    /// conserved exactly. Drift is therefore bounded by one share's worth of
    /// value per cycle and never compounds into created shares or drained
    /// vault balances.
    fn amounts_for_withdraw(
        shares: i128,
        total_shares: i128,
        total_amount_a: i128,
        total_amount_b: i128,
    ) -> (i128, i128) {
        (
            shares * total_amount_a / total_shares,
            shares * total_amount_b / total_shares,
        )
    }

    /// Calculate the performance fee (`fee_rate`, in basis points) on the
    /// realized gain of a withdrawal. The gain is the redeemed value minus the
    /// cost basis of the redeemed shares, as priced by `method`. Only gains are
    /// charged; a withdrawal at or below cost pays no performance fee.
    ///
    /// - `AverageCost` prorates the user's remaining deposits across the
    ///   redeemed shares (the historical formula).
    /// - `Fifo` prices the oldest deposit lots first. Shares that no lot covers
    ///   (a position created before lots were recorded) fall back to the
    ///   average-cost formula, so an upgraded position is never treated as
    ///   zero-cost.
    fn calculate_performance_fee(
        env: &Env,
        vault_info: &VaultInfo,
        method: &CostBasisMethod,
        user: &Address,
        position: &UserPosition,
        withdraw_amount_a: i128,
        withdraw_amount_b: i128,
        shares: i128,
    ) -> i128 {
        if vault_info.fee_rate == 0 || position.shares <= 0 {
            return 0;
        }

        let (cost_a, cost_b) = match method {
            CostBasisMethod::AverageCost => (
                position.deposited_amount_a * shares / position.shares,
                position.deposited_amount_b * shares / position.shares,
            ),
            CostBasisMethod::Fifo => {
                let (mut cost_a, mut cost_b, covered) = Self::fifo_cost_basis(env, user, shares);
                let uncovered = shares - covered;
                if uncovered > 0 {
                    cost_a += position.deposited_amount_a * uncovered / position.shares;
                    cost_b += position.deposited_amount_b * uncovered / position.shares;
                }
                (cost_a, cost_b)
            }
        };

        let gain = (withdraw_amount_a + withdraw_amount_b) - (cost_a + cost_b);
        if gain > 0 {
            gain * vault_info.fee_rate as i128 / 10000
        } else {
            0
        }
    }

    /// Cost basis of redeeming `shares` from the user's deposit lots, oldest
    /// first, plus the number of shares the lots covered. Read-only:
    /// [`Self::consume_deposit_lots`] performs the same walk and retires the
    /// lots.
    ///
    /// A partially consumed lot contributes its cost proportionally, truncated
    /// towards zero, so the cost charged over the life of the position never
    /// exceeds what was deposited.
    fn fifo_cost_basis(env: &Env, user: &Address, shares: i128) -> (i128, i128, i128) {
        let mut remaining = shares;
        let mut cost_a = 0i128;
        let mut cost_b = 0i128;
        let mut covered = 0i128;

        for lot in Self::get_deposit_lots(env, user).iter() {
            if remaining <= 0 {
                break;
            }
            if lot.shares <= 0 {
                continue;
            }
            let taken = remaining.min(lot.shares);
            cost_a += lot.amount_a * taken / lot.shares;
            cost_b += lot.amount_b * taken / lot.shares;
            covered += taken;
            remaining -= taken;
        }

        (cost_a, cost_b, covered)
    }

    /// Retire `shares` from the user's deposit lots, oldest first, so the lots
    /// keep tracking the position that FIFO prices. Returns the retired cost as
    /// `(amount_a, amount_b)`.
    ///
    /// A partly consumed lot keeps its remaining shares and the cost that was
    /// not retired; fully consumed lots are dropped.
    fn consume_deposit_lots(env: &Env, user: &Address, shares: i128) -> (i128, i128) {
        let mut remaining = shares;
        let mut cost_a = 0i128;
        let mut cost_b = 0i128;
        let mut kept = Vec::new(env);

        for lot in Self::get_deposit_lots(env, user).iter() {
            if remaining <= 0 {
                kept.push_back(lot);
                continue;
            }
            if lot.shares <= 0 {
                continue;
            }
            let taken = remaining.min(lot.shares);
            let take_a = lot.amount_a * taken / lot.shares;
            let take_b = lot.amount_b * taken / lot.shares;
            cost_a += take_a;
            cost_b += take_b;
            remaining -= taken;

            if taken < lot.shares {
                kept.push_back(DepositLot {
                    shares: lot.shares - taken,
                    amount_a: lot.amount_a - take_a,
                    amount_b: lot.amount_b - take_b,
                });
            }
        }

        Self::set_deposit_lots(env, user, &kept);
        (cost_a, cost_b)
    }

    /// Record a deposit as a cost-basis lot, keeping at most
    /// [`MAX_COST_BASIS_LOTS`] lots per user. When the cap is reached the two
    /// oldest lots are merged into their weighted average, which bounds
    /// per-user storage while keeping FIFO exact for the remaining lots.
    fn record_deposit_lot(env: &Env, user: &Address, shares: i128, amount_a: i128, amount_b: i128) {
        if shares <= 0 {
            return;
        }

        let mut lots = Self::get_deposit_lots(env, user);
        if lots.len() >= MAX_COST_BASIS_LOTS {
            let oldest = lots.get_unchecked(0);
            let next = lots.get_unchecked(1);
            let mut rebuilt = Vec::new(env);
            rebuilt.push_back(DepositLot {
                shares: oldest.shares + next.shares,
                amount_a: oldest.amount_a + next.amount_a,
                amount_b: oldest.amount_b + next.amount_b,
            });
            for lot in lots.iter().skip(2) {
                rebuilt.push_back(lot);
            }
            lots = rebuilt;
        }

        lots.push_back(DepositLot {
            shares,
            amount_a,
            amount_b,
        });
        Self::set_deposit_lots(env, user, &lots);
    }

    /// Per-user deposit lots, empty when none have been recorded.
    fn get_deposit_lots(env: &Env, user: &Address) -> Vec<DepositLot> {
        env.storage()
            .instance()
            .get(&(Symbol::new(env, "cost_basis_lots"), user.clone()))
            .unwrap_or_else(|| Vec::new(env))
    }

    /// Store the per-user deposit lots, removing the entry when it is empty.
    fn set_deposit_lots(env: &Env, user: &Address, lots: &Vec<DepositLot>) {
        let key = (Symbol::new(env, "cost_basis_lots"), user.clone());
        if lots.is_empty() {
            env.storage().instance().remove(&key);
        } else {
            env.storage().instance().set(&key, lots);
        }
    }

    /// Calculate pending rewards (placeholder)
    fn calculate_pending_rewards(env: &Env, _pool_id: &Address) -> Result<i128, VaultError> {
        #[cfg(test)]
        if let Some(override_val) = env
            .storage()
            .instance()
            .get::<Symbol, i128>(&Symbol::new(env, "test_reward_override"))
        {
            if override_val < 0 {
                return Err(VaultError::HarvestClaimFailed);
            }
            return Ok(override_val);
        }

        // This would integrate with Stellar AMM to calculate actual rewards
        // For now, return a simulated value
        let _ = env;
        Ok(1000i128)
    }

    /// A zeroed withdrawal window, used when none has been recorded yet.
    fn default_withdraw_window() -> WithdrawWindow {
        WithdrawWindow {
            window_started_at: 0,
            shares_withdrawn: 0,
            window_start_shares: 0,
        }
    }

    /// Per-user withdrawal windows, keyed by user address.
    fn get_withdraw_windows(env: Env) -> Map<Address, WithdrawWindow> {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "withdraw_windows"))
            .unwrap_or(Map::new(&env))
    }

    /// Enforce withdrawal pacing and, if the withdrawal is allowed, charge it
    /// against both the user's and the vault's current window.
    ///
    /// `position_shares` and `total_shares` are the balances *before* this
    /// withdrawal; they size the allowances when a window opens. When pacing is
    /// disabled (the default) this is a no-op, so unpaced vaults keep their
    /// previous behaviour.
    fn consume_withdraw_pacing(
        env: &Env,
        user: &Address,
        shares: i128,
        position_shares: i128,
        total_shares: i128,
    ) {
        let pacing = Self::get_withdraw_pacing(env.clone());
        if pacing.window_seconds == 0 || (pacing.user_max_bps == 0 && pacing.vault_max_bps == 0) {
            return;
        }

        let now = env.ledger().timestamp();
        // `window_start_shares` is the "is a window open" flag: it is always
        // positive when one opened (both parties hold shares here), which keeps
        // a window opened at ledger timestamp 0 distinct from "no window yet".
        let window_expired = |window: &WithdrawWindow| {
            window.window_start_shares == 0
                || now.saturating_sub(window.window_started_at) >= pacing.window_seconds
        };

        let mut windows = Self::get_withdraw_windows(env.clone());
        let mut user_window = windows
            .get(user.clone())
            .unwrap_or(Self::default_withdraw_window());
        if window_expired(&user_window) {
            user_window.window_started_at = now;
            user_window.shares_withdrawn = 0;
            user_window.window_start_shares = position_shares;
        }

        let mut vault_window = Self::get_vault_withdraw_window(env.clone());
        if window_expired(&vault_window) {
            vault_window.window_started_at = now;
            vault_window.shares_withdrawn = 0;
            vault_window.window_start_shares = total_shares;
        }

        // Round the allowance up: a limit expressed in bps must never make a
        // positive position completely unwithdrawable at small share counts.
        if pacing.user_max_bps > 0 {
            let allowance =
                (user_window.window_start_shares * pacing.user_max_bps as i128 + 9999) / 10000;
            require!(
                user_window.shares_withdrawn + shares <= allowance,
                "withdrawal exceeds per-user pacing limit"
            );
        }
        if pacing.vault_max_bps > 0 {
            let allowance =
                (vault_window.window_start_shares * pacing.vault_max_bps as i128 + 9999) / 10000;
            require!(
                vault_window.shares_withdrawn + shares <= allowance,
                "withdrawal exceeds vault pacing limit"
            );
        }

        user_window.shares_withdrawn += shares;
        vault_window.shares_withdrawn += shares;
        windows.set(user.clone(), user_window);
        env.storage()
            .instance()
            .set(&Symbol::new(env, "withdraw_windows"), &windows);
        env.storage()
            .instance()
            .set(&Symbol::new(env, "vault_withdraw_window"), &vault_window);
    }

    /// The queued timelocked actions, keyed by action id.
    fn get_pending_actions(env: Env) -> Map<u64, PendingAction> {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "pending_actions"))
            .unwrap_or(Map::new(&env))
    }

    /// Allocate the next action id.
    fn next_action_id(env: &Env) -> u64 {
        let id: u64 = env
            .storage()
            .instance()
            .get(&Symbol::new(env, "next_action_id"))
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&Symbol::new(env, "next_action_id"), &(id + 1));
        id
    }

    /// Queue `action` so it becomes executable after the current timelock delay.
    fn enqueue(env: Env, proposer: Address, action: PendingAdminAction) -> u64 {
        let id = Self::next_action_id(&env);
        let executable_at = env
            .ledger()
            .timestamp()
            .saturating_add(Self::get_timelock_delay(env.clone()));

        let mut pending = Self::get_pending_actions(env.clone());
        pending.set(
            id,
            PendingAction {
                id,
                action,
                proposer: proposer.clone(),
                executable_at,
            },
        );
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pending_actions"), &pending);

        env.events().publish(
            (Symbol::new(&env, "action_proposed"), id),
            (proposer, executable_at),
        );

        id
    }

    /// Apply a matured action to storage. Only `execute_pending_action` calls
    /// this, after checking the delay and removing the action from the queue.
    fn apply_action(env: &Env, action: &PendingAdminAction) {
        match action.clone() {
            PendingAdminAction::Prices(price_a, price_b) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "price_a"), &price_a);
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "price_b"), &price_b);

                // Recompute TVL so the new prices are reflected immediately.
                let metrics = Self::get_metrics(env.clone());
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "metrics"), &metrics);

                env.events()
                    .publish((Symbol::new(env, "prices_updated"),), (price_a, price_b));
            }
            PendingAdminAction::MinDepositAmounts(min_a, min_b) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "min_deposit_a"), &min_a);
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "min_deposit_b"), &min_b);

                env.events()
                    .publish((Symbol::new(env, "min_deposit_updated"),), (min_a, min_b));
            }
            PendingAdminAction::MaxDepositAmounts(max_a, max_b) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "max_deposit_a"), &max_a);
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "max_deposit_b"), &max_b);

                env.events()
                    .publish((Symbol::new(env, "max_deposit_updated"),), (max_a, max_b));
            }
            PendingAdminAction::CostBasis(method) => {
                let previous = Self::get_cost_basis_method(env.clone());
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "cost_basis_method"), &method);

                env.events().publish(
                    (Symbol::new(env, "cost_basis_method_updated"),),
                    (previous, method),
                );
            }
            PendingAdminAction::MinWithdrawShares(min_shares) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "min_withdraw_shares"), &min_shares);

                env.events().publish(
                    (Symbol::new(env, "min_withdraw_shares_updated"),),
                    (min_shares,),
                );
            }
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
            PendingAdminAction::TimelockDelay(delay) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "timelock_delay"), &delay);

                env.events()
                    .publish((Symbol::new(env, "timelock_delay_updated"),), (delay,));
            }
            PendingAdminAction::DepositFee(deposit_fee) => {
                env.storage()
                    .instance()
                    .set(&Symbol::new(env, "deposit_fee"), &deposit_fee);

                env.events()
                    .publish((Symbol::new(env, "deposit_fee_updated"),), (deposit_fee,));
            }
        }
    }

    /// Get admin address
    ///
    /// Fails with [`VaultError::NotInitialized`] before `initialize` has run.
    fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "admin"))
            .unwrap_or_else(|| env.panic_with_error(VaultError::NotInitialized))
    }

    /// Check if the whole vault is paused
    pub fn is_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "paused"))
            .unwrap_or(false)
    }

    /// Storage key for a single operation's pause flag
    fn operation_pause_key(env: &Env, operation: VaultOperation) -> Symbol {
        match operation {
            VaultOperation::Deposit => Symbol::new(env, "paused_deposit"),
            VaultOperation::Withdraw => Symbol::new(env, "paused_withdraw"),
            VaultOperation::Harvest => Symbol::new(env, "paused_harvest"),
        }
    }

    /// Whether a single operation class is paused. The global pause flag is not
    /// consulted here; use `is_paused` for that.
    pub fn is_operation_paused(env: Env, operation: VaultOperation) -> bool {
        env.storage()
            .instance()
            .get(&Self::operation_pause_key(&env, operation))
            .unwrap_or(false)
    }

    /// Pause or unpause a single operation class (admin only).
    ///
    /// This narrows an emergency response: for example, withdrawals can be
    /// halted while deposits and harvests continue. `pause` still overrides every
    /// operation, so a global emergency stop remains available.
    pub fn set_operation_paused(env: Env, admin: Address, operation: VaultOperation, paused: bool) {
        Self::require_admin(&env, admin.clone());

        env.storage()
            .instance()
            .set(&Self::operation_pause_key(&env, operation), &paused);

        env.events().publish(
            (Symbol::new(&env, "operation_pause_updated"),),
            (admin, operation, paused),
        );
    }

    /// Require that an operation is currently allowed. The global pause flag
    /// applies to every operation; the per-operation flag applies to one class.
    fn require_operation_allowed(env: &Env, operation: VaultOperation) {
        if Self::is_paused(env.clone()) {
            env.panic_with_error(VaultError::Paused);
        }
        if Self::is_operation_paused(env.clone(), operation) {
            env.panic_with_error(VaultError::OperationPaused);
        }
    }

    /// Pause vault (admin only)
    pub fn pause(env: Env, admin: Address) {
        let current_admin = Self::get_admin(env.clone());
        if admin != current_admin {
            panic_with_error!(&env, VaultError::Unauthorized);
        }
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
        env.events()
            .publish((Symbol::new(&env, "vault_paused"),), (admin,));
    }

    /// Unpause vault (admin only)
    pub fn unpause(env: Env, admin: Address) {
        let current_admin = Self::get_admin(env.clone());
        if admin != current_admin {
            panic_with_error!(&env, VaultError::Unauthorized);
        }
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
        env.events()
            .publish((Symbol::new(&env, "vault_unpaused"),), (admin,));
    }

    /// Publish a typed [`FeeCollectedEvent`] for off-chain analytics and keeper attribution.
    fn publish_fee_event(
        env: &Env,
        fee_kind: FeeKind,
        payer: &Address,
        treasury: &Address,
        fee_a: i128,
        fee_b: i128,
    ) {
        env.events().publish(
            (Symbol::new(env, "vault_fee"), fee_kind),
            FeeCollectedEvent {
                fee_kind,
                payer: payer.clone(),
                treasury: treasury.clone(),
                fee_a,
                fee_b,
                timestamp: env.ledger().timestamp(),
            },
        );
    }

    /// Require the caller to be the vault admin
    fn require_admin(env: &Env, caller: Address) {
        let admin = Self::get_admin(env.clone());
        if caller != admin {
            env.panic_with_error(VaultError::Unauthorized);
        }
    }

    /// Configure the emergency multisig signer set (admin only).
    ///
    /// The caller must be the vault admin. Replaces the entire signer set,
    /// so a fresh `emergency_pause`/`emergency_unpause` requires the new set.
    pub fn set_emergency_signers(env: Env, admin: Address, signers: Vec<Address>) {
        Self::require_admin(&env, admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "emergency_signers"), &signers);
    }

    /// Set the number of approvals required to execute an emergency action
    /// (admin only). Must be at least 1.
    pub fn set_emergency_threshold(env: Env, admin: Address, threshold: u32) {
        Self::require_admin(&env, admin);
        if threshold == 0 {
            panic_with_error!(&env, VaultError::ThresholdMustBePositive);
        }
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "emergency_threshold"), &threshold);
    }

    /// Get the emergency multisig signer set
    pub fn get_emergency_signers(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "emergency_signers"))
            .unwrap_or(Vec::new(&env))
    }

    /// Get the emergency multisig approval threshold
    pub fn get_emergency_threshold(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "emergency_threshold"))
            .unwrap_or(3u32)
    }

    /// Require `threshold` distinct signers from the authorized set have been
    /// provided. Enforces the 3-of-N (configurable) emergency multisig pattern.
    fn require_multisig(env: &Env, signers: Vec<Address>) {
        let threshold = Self::get_emergency_threshold(env.clone());
        let authorized = Self::get_emergency_signers(env.clone());

        let mut valid = 0u32;
        for signer in signers.iter() {
            for candidate in authorized.iter() {
                if signer == candidate {
                    valid += 1;
                    break;
                }
            }
        }

        if valid < threshold {
            env.panic_with_error(VaultError::InsufficientEmergencySignatures);
        }
    }

    /// Reject an emergency reason that is empty or too long.
    fn require_valid_emergency_reason(env: &Env, reason: &String) {
        if reason.is_empty() {
            env.panic_with_error(VaultError::EmergencyReasonRequired);
        }
        if reason.len() > MAX_EMERGENCY_REASON_LENGTH {
            env.panic_with_error(VaultError::EmergencyReasonTooLong);
        }
    }

    /// Emergency pause (multisig required).
    ///
    /// `reason` is published with the event so an off-chain monitor can tell
    /// why the vault was paused without reconstructing the multisig session.
    pub fn emergency_pause(env: Env, signers: Vec<Address>, reason: String) {
        Self::require_multisig(&env, signers);
        Self::require_valid_emergency_reason(&env, &reason);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);

        env.events().publish(
            ("emergency_pause",),
            (env.current_contract_address(), reason),
        );
    }

    /// Emergency unpause (multisig required).
    ///
    /// `reason` is published with the event for the same auditability reason as
    /// [`Self::emergency_pause`].
    pub fn emergency_unpause(env: Env, signers: Vec<Address>, reason: String) {
        Self::require_multisig(&env, signers);
        Self::require_valid_emergency_reason(&env, &reason);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);

        env.events().publish(
            ("emergency_unpause",),
            (env.current_contract_address(), reason),
        );
    }
}

#[cfg(test)]
mod tests {
    extern crate std;

    use super::*;
    use soroban_sdk::testutils::{Address as _, Events, Ledger as _};
    use soroban_sdk::{
        token::{StellarAssetClient, TokenClient},
        Env, Symbol, TryFromVal, Val,
    };

    fn setup(
        env: &Env,
        fee_rate: u32,
        harvest_fee: u32,
        withdrawal_fee: u32,
    ) -> (
        YieldVaultClient<'_>,
        TokenClient<'_>,
        TokenClient<'_>,
        StellarAssetClient<'_>,
        StellarAssetClient<'_>,
        Address,
        Address,
        Address,
    ) {
        let admin = Address::generate(env);
        let user = Address::generate(env);
        let treasury = Address::generate(env);
        let token_a = env.register_stellar_asset_contract_v2(admin.clone());
        let token_b = env.register_stellar_asset_contract_v2(admin.clone());
        let token_a_client = TokenClient::new(env, &token_a.address());
        let token_b_client = TokenClient::new(env, &token_b.address());
        let token_a_admin = StellarAssetClient::new(env, &token_a.address());
        let token_b_admin = StellarAssetClient::new(env, &token_b.address());
        let pool_id = Address::generate(env);

        let vault_id = env.register(YieldVault, ());
        let vault = YieldVaultClient::new(env, &vault_id);

        vault.initialize(
            &admin,
            &Symbol::new(env, "TestVault"),
            &token_a.address(),
            &token_b.address(),
            &pool_id,
            &1,
            &fee_rate,
            &harvest_fee,
            &withdrawal_fee,
            &treasury,
        );

        (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        )
    }

    fn mint_pair(
        _token_a_client: &TokenClient,
        _token_b_client: &TokenClient,
        token_a_admin: &StellarAssetClient,
        token_b_admin: &StellarAssetClient,
        to: &Address,
        amount_a: i128,
        amount_b: i128,
    ) {
        token_a_admin.mint(to, &amount_a);
        token_b_admin.mint(to, &amount_b);
    }

    #[test]
    fn test_first_deposit_uses_combined_value() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        // Token-B-only first deposit must still mint shares
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            0,
            100,
        );
        let shares = vault.deposit(&user, &0, &100, &0);

        assert_eq!(shares, 100);
        assert_eq!(vault.get_user_position(&user).shares, 100);
    }

    #[test]
    fn test_subsequent_deposit_pricing_uses_combined_value() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user1, _, _) =
            setup(&env, 0, 0, 0);
        let user2 = Address::generate(&env);
        let user3 = Address::generate(&env);

        // First deposit: 100 A + 100 B -> 200 shares (1:1 combined value)
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user1,
            100,
            100,
        );
        let shares1 = vault.deposit(&user1, &100, &100, &0);
        assert_eq!(shares1, 200);

        // Token-B-only deposit: 100 B out of 200 total value -> 100 shares
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user2,
            0,
            100,
        );
        let shares2 = vault.deposit(&user2, &0, &100, &0);
        assert_eq!(shares2, 100);

        // Mixed deposit: 50 A + 50 B out of 200 total value -> 100 shares
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user3,
            50,
            50,
        );
        let shares3 = vault.deposit(&user3, &50, &50, &0);
        assert_eq!(shares3, 100);

        // Vault state reflects both tokens
        let metrics = vault.get_metrics();
        assert_eq!(metrics.total_shares, 400);
        assert_eq!(metrics.total_amount_a, 150);
        assert_eq!(metrics.total_amount_b, 250);
    }

    #[test]
    fn test_deposit_enforces_min_shares() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            10,
            10,
        );
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.deposit(&user, &10, &10, &100);
        }));

        assert!(result.is_err(), "deposit below min_shares must panic");
    }

    #[test]
    fn test_first_deposit_balanced_mints_combined_value_shares() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _token_a_client, _token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);

        // The shipped share math mints the combined value of both legs, which is
        // what the other deposit tests in this module assert.
        let shares = vault.deposit(&user, &1000, &1000, &0);
        assert_eq!(shares, 2000);
    }

    #[test]
    fn test_first_deposit_unbalanced_uses_nonzero_amount() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _token_a_client, _token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &2000);
        token_b_admin.mint(&user, &500);

        let shares = vault.deposit(&user, &2000, &500, &0);
        assert_eq!(shares, 2500);
    }

    #[test]
    fn test_subsequent_deposit_mints_proportional_shares() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _token_a_client, _token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        let first_shares = vault.deposit(&user, &1000, &1000, &0);

        token_a_admin.mint(&user, &500);
        token_b_admin.mint(&user, &500);
        let second_shares = vault.deposit(&user, &500, &500, &0);

        assert_eq!(first_shares, 2000);
        assert_eq!(second_shares, 1000);
    }

    /// A deposit that rounds down to zero shares due to integer truncation
    /// is rejected with a clear panic rather than silently crediting nothing.
    #[test]
    fn test_deposit_that_would_mint_zero_shares_is_rejected() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, _, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);
        let dust_user = Address::generate(&env);

        // A large first position makes every later share expensive.
        token_a_admin.mint(&user, &1_000_000);
        token_b_admin.mint(&user, &1_000_000);
        vault.deposit(&user, &1_000_000, &1_000_000, &0);

        // Harvesting raises the value per share above 1, so a 1 unit deposit
        // now mints 2_000_000 * 1 / 2_002_000 == 0 shares due to integer truncation.
        vault.harvest(&admin);

        token_a_admin.mint(&dust_user, &1);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.deposit(&dust_user, &1, &0, &0);
        }));

        assert!(result.is_err(), "a zero-share deposit must be rejected");
        assert_eq!(vault.get_user_position(&dust_user).shares, 0);
        // The dust deposit was rejected before transfer, so the balance is untouched.
        assert_eq!(token_a_client.balance(&dust_user), 1);
    }

    /// A marginal-but-valid deposit whose share calculation truncates to at least 1 share
    /// still succeeds and mints the expected non-zero shares.
    #[test]
    fn test_marginal_valid_deposit_succeeds() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, _, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);
        let marginal_user = Address::generate(&env);

        // Establish the same pool state:
        // total_shares = 2_000_000, total_amount_a = 1_000_000, total_amount_b = 1_000_000
        token_a_admin.mint(&user, &1_000_000);
        token_b_admin.mint(&user, &1_000_000);
        vault.deposit(&user, &1_000_000, &1_000_000, &0);

        // Harvesting raises total_value to 2_002_000 while total_shares remains 2_000_000.
        vault.harvest(&admin);

        // A marginal deposit of 2 units:
        // (2 + 0) * 2_000_000 / 2_002_000 = 4_000_000 / 2_002_000 = 1 share.
        // 1 unit was rejected, but 2 units marginally succeeds with 1 share.
        token_a_admin.mint(&marginal_user, &2);

        let shares = vault.deposit(&marginal_user, &2, &0, &0);
        assert_eq!(shares, 1, "marginal deposit of 2 units must mint 1 share");
        assert_eq!(vault.get_user_position(&marginal_user).shares, 1);
        assert_eq!(token_a_client.balance(&marginal_user), 0);
    }

    #[test]
    fn test_withdraw_returns_tokens_and_burns_shares() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _token_a_client, _token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        let (amount_a, amount_b) = vault.withdraw(&user, &2000, &0, &0);
        assert_eq!(amount_a, 1000);
        assert_eq!(amount_b, 1000);
        assert_eq!(vault.get_user_position(&user).shares, 0);
    }

    #[test]
    fn test_withdrawal_fee_is_applied() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            _,
            treasury,
        ) = setup(&env, 0, 0, 100);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        // 1000 + 1000 mints 2000 combined-value shares, so the whole position is
        // 2000 shares and the 1% fee is 10 per token.
        vault.deposit(&user, &1000, &1000, &0);

        let (amount_a, amount_b) = vault.withdraw(&user, &2000, &0, &0);
        assert_eq!(amount_a, 990);
        assert_eq!(amount_b, 990);
        assert_eq!(token_a_client.balance(&treasury), 10);
        assert_eq!(token_b_client.balance(&treasury), 10);
    }

    // ============ TREASURY FEE ROUTING TESTS (Issue #110) ============

    #[test]
    fn test_treasury_is_recorded_at_initialize() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, treasury) = setup(&env, 0, 0, 0);

        assert_eq!(vault.get_treasury(), treasury);
    }

    #[test]
    fn test_harvest_fee_routed_to_treasury_not_admin() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        // 1% harvest fee, no withdrawal or performance fee
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 100, 0);

        // The vault needs a balance to pay the fee out of.
        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        vault.harvest(&admin);

        // calculate_pending_rewards returns 1000 per token, so the 1% fee is 10.
        assert_eq!(token_a_client.balance(&treasury), 10);
        assert_eq!(token_b_client.balance(&treasury), 10);
        assert_eq!(token_a_client.balance(&admin), 0);
        assert_eq!(token_b_client.balance(&admin), 0);
    }

    // ============ HARVEST IDEMPOTENCY TESTS (Issue #269) ============

    #[test]
    fn test_duplicate_harvest_in_same_ledger_is_a_no_op() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        env.ledger().set_timestamp(1_000);
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 100, 0);
        vault.set_prices(&admin, &1, &1);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        env.ledger().set_timestamp(1_000 + 86_400);
        assert!(!vault.harvested_this_ledger());
        vault.harvest(&user);
        assert!(vault.harvested_this_ledger());
        assert!(
            !vault.can_harvest(),
            "a keeper should see nothing left to do"
        );

        let metrics_after_first = vault.get_metrics();
        let apy_after_first = vault.get_apy();

        // A keeper retry and a racing second keeper in the same ledger.
        vault.try_harvest(&user).unwrap().unwrap();
        vault.harvest(&admin);

        assert_eq!(
            vault.get_metrics(),
            metrics_after_first,
            "duplicate harvests must not compound rewards again"
        );
        assert_eq!(vault.get_apy(), apy_after_first);
        // The 1% fee on 1,000 rewards is charged exactly once.
        assert_eq!(token_a_client.balance(&treasury), 10);
        assert_eq!(token_b_client.balance(&treasury), 10);
    }

    #[test]
    fn test_duplicate_harvest_emits_skip_event() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, token_a_admin, token_b_admin, user, _, _) = setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        vault.harvest(&user);
        vault.harvest(&user);

        let (_, topics, _) = env.events().all().last().unwrap();
        let topic = Symbol::try_from_val(&env, &topics.get(0).unwrap()).unwrap();
        assert_eq!(topic, Symbol::new(&env, "harvest_skipped"));
    }

    #[test]
    fn test_harvest_in_a_later_ledger_compounds_again() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        env.ledger().set_timestamp(1_000);
        env.ledger().set_sequence_number(10);
        let (vault, _, _, token_a_admin, token_b_admin, user, _, _) = setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        vault.harvest(&user);
        let first = vault.get_metrics();

        // Next ledger: a legitimate harvest must still compound.
        env.ledger().set_sequence_number(11);
        env.ledger().set_timestamp(1_005);
        assert!(!vault.harvested_this_ledger());
        assert!(vault.can_harvest());
        vault.harvest(&user);

        let second = vault.get_metrics();
        assert_eq!(second.total_amount_a, first.total_amount_a + 1000);
        assert_eq!(second.total_amount_b, first.total_amount_b + 1000);
        assert_eq!(second.last_harvest, 1_005);
    }

    #[test]
    fn test_duplicate_harvest_respects_pause() {
        // The idempotency short-circuit must not bypass the pause check.
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, token_a_admin, token_b_admin, user, admin, _) = setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);

        vault.harvest(&user);
        vault.set_operation_paused(&admin, &VaultOperation::Harvest, &true);
        assert!(vault.try_harvest(&user).is_err());
    }

    // ============ HARVEST CADENCE TESTS (Issue #261) ============

    #[test]
    fn test_harvest_interval_defaults_to_zero() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, _) = setup(&env, 0, 0, 0);

        assert_eq!(vault.get_harvest_interval(), DEFAULT_HARVEST_INTERVAL);
        assert!(vault.can_harvest());
        assert_eq!(vault.get_seconds_until_next_harvest(), 0);
    }

    #[test]
    fn test_set_harvest_interval_is_admin_only() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.set_harvest_interval(&stranger, &3_600);
        }));
        assert!(result.is_err());
        assert_eq!(vault.get_harvest_interval(), DEFAULT_HARVEST_INTERVAL);

        vault.set_harvest_interval(&admin, &3_600);
        assert_eq!(vault.get_harvest_interval(), 3_600);
    }

    #[test]
    fn test_harvest_interval_blocks_early_harvests() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        env.ledger().set_timestamp(1_000);
        let (
            vault,
            _token_a_client,
            _token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            _treasury,
        ) = setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1_000);
        token_b_admin.mint(&user, &1_000);
        vault.deposit(&user, &1_000, &1_000, &0);
        vault.set_harvest_interval(&admin, &3_600);

        assert_eq!(vault.get_seconds_until_next_harvest(), 3_600);
        assert!(!vault.can_harvest());

        let err = vault.try_harvest(&user).unwrap_err().unwrap();
        assert_eq!(err, VaultError::HarvestTooEarly.into());

        env.ledger().set_timestamp(1_000 + 3_600);
        assert!(vault.can_harvest());
        assert_eq!(vault.get_seconds_until_next_harvest(), 0);
        vault.harvest(&user);

        assert_eq!(vault.get_metrics().last_harvest, 4_600);
        assert_eq!(vault.get_seconds_until_next_harvest(), 3_600);
    }

    #[test]
    fn test_harvest_interval_can_be_tuned_and_disabled() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        env.ledger().set_timestamp(1_000);
        let (
            vault,
            _token_a_client,
            _token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            _treasury,
        ) = setup(&env, 0, 0, 0);

        token_a_admin.mint(&user, &1_000);
        token_b_admin.mint(&user, &1_000);
        vault.deposit(&user, &1_000, &1_000, &0);

        vault.set_harvest_interval(&admin, &3_600);
        env.ledger().set_timestamp(4_600);
        vault.harvest(&user);

        env.ledger().set_timestamp(4_700);
        assert_eq!(vault.get_seconds_until_next_harvest(), 3_500);
        vault.set_harvest_interval(&admin, &0);

        assert!(vault.can_harvest());
        vault.harvest(&user);
    }

    #[test]
    fn test_harvest_interval_is_per_vault() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault_a, _, _, _, _, _, admin_a, _) = setup(&env, 0, 0, 0);
        let (vault_b, _, _, _, _, _, admin_b, _) = setup(&env, 0, 0, 0);

        vault_a.set_harvest_interval(&admin_a, &3_600);
        vault_b.set_harvest_interval(&admin_b, &86_400);

        assert_eq!(vault_a.get_harvest_interval(), 3_600);
        assert_eq!(vault_b.get_harvest_interval(), 86_400);
    }

    #[test]
    fn test_withdrawal_fee_does_not_reach_the_admin() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 0, 100);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        // 2000 combined-value shares are minted, so the full exit is 2000 shares.
        vault.deposit(&user, &1000, &1000, &0);
        vault.withdraw(&user, &2000, &0, &0);

        assert_eq!(token_a_client.balance(&treasury), 10);
        assert_eq!(token_b_client.balance(&treasury), 10);
        assert_eq!(token_a_client.balance(&admin), 0);
        assert_eq!(token_b_client.balance(&admin), 0);
    }

    // ============ WITHDRAWAL PACING TESTS (Issue #302) ============

    #[test]
    fn test_withdraw_pacing_is_disabled_by_default() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        let pacing = vault.get_withdraw_pacing();
        assert_eq!(pacing.user_max_bps, 0);
        assert_eq!(pacing.vault_max_bps, 0);
        assert_eq!(pacing.window_seconds, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        // With pacing off the historical behaviour is unchanged: one call can
        // still close the whole position.
        vault.withdraw(&user, &2000, &0, &0);
        assert_eq!(vault.get_user_position(&user).shares, 0);
    }

    #[test]
    fn test_user_pacing_limits_an_abrupt_exit() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        env.ledger().set_timestamp(1_000);
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        // At most half of the position may leave per one-hour window.
        vault.set_withdraw_pacing(&admin, &5000, &0, &3600);

        vault.withdraw(&user, &1000, &0, &0);
        assert_eq!(vault.get_user_withdraw_window(&user).shares_withdrawn, 1000);

        let blocked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.withdraw(&user, &1000, &0, &0);
        }));
        assert!(
            blocked.is_err(),
            "a second 50% exit in the same window must be rejected"
        );
        assert_eq!(vault.get_user_position(&user).shares, 1000);

        // A fresh window resets the budget: 50% of the remaining 1000 shares.
        env.ledger().set_timestamp(1_000 + 3601);
        vault.withdraw(&user, &500, &0, &0);
        assert_eq!(vault.get_user_position(&user).shares, 500);
    }

    #[test]
    fn test_vault_pacing_caps_a_mass_exit() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);
        let other = Address::generate(&env);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &other,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0); // 2000 shares
        vault.deposit(&other, &1000, &1000, &0); // 4000 shares total

        // At most 30% of the vault's shares may leave per one-hour window.
        vault.set_withdraw_pacing(&admin, &0, &3000, &3600);

        // 25% of the vault leaves with the first user.
        vault.withdraw(&user, &1000, &0, &0);
        assert_eq!(vault.get_vault_withdraw_window().shares_withdrawn, 1000);

        // A second 25% would take the window to 50%: constrained to the 30%.
        let blocked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.withdraw(&other, &1000, &0, &0);
        }));
        assert!(blocked.is_err(), "the vault-wide cap must bound mass exits");

        // 5% more fits exactly inside the remaining 5% of the allowance.
        vault.withdraw(&other, &200, &0, &0);
        assert_eq!(vault.get_vault_withdraw_window().shares_withdrawn, 1200);
    }

    #[test]
    fn test_set_withdraw_pacing_is_admin_only() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, ..) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.set_withdraw_pacing(&stranger, &5000, &0, &3600);
        }));

        assert!(result.is_err(), "pacing limits must be admin only");
        assert_eq!(vault.get_withdraw_pacing().user_max_bps, 0);
    }

    #[test]
    fn test_set_withdraw_pacing_validates_limits() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);

        // Above 100% is not a meaningful limit.
        let too_high = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.set_withdraw_pacing(&admin, &10001, &0, &3600);
        }));
        assert!(too_high.is_err());

        // An enabled limit needs a window to apply over.
        let no_window = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.set_withdraw_pacing(&admin, &0, &5000, &0);
        }));
        assert!(no_window.is_err());
    }

    #[test]
    fn test_set_treasury_requires_admin() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, treasury) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);
        let new_treasury = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_treasury(&stranger, &new_treasury);
        }));

        assert!(result.is_err(), "treasury rotation must be admin only");
        assert_eq!(vault.get_treasury(), treasury);
    }

    #[test]
    fn test_set_treasury_redirects_fees() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 0, 100);
        let new_treasury = Address::generate(&env);

        // Rotation is timelocked: propose, wait out the delay, then execute.
        let action = vault.propose_set_treasury(&admin, &new_treasury);
        env.ledger().set_timestamp(vault.get_timelock_delay() + 1);
        vault.execute_pending_action(&admin, &action);
        assert_eq!(vault.get_treasury(), new_treasury);

        token_a_admin.mint(&user, &1000);
        token_b_admin.mint(&user, &1000);
        vault.deposit(&user, &1000, &1000, &0);
        vault.withdraw(&user, &2000, &0, &0);

        // Fees collected after the rotation go to the new treasury only.
        assert_eq!(token_a_client.balance(&new_treasury), 10);
        assert_eq!(token_b_client.balance(&new_treasury), 10);
        assert_eq!(token_a_client.balance(&treasury), 0);
    }

    // ============ ADMIN TIMELOCK TESTS (Issue #301) ============

    #[test]
    fn test_default_timelock_delay_is_applied_at_initialize() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, ..) = setup(&env, 0, 0, 0);
        assert_eq!(vault.get_timelock_delay(), DEFAULT_TIMELOCK_DELAY);
    }

    #[test]
    fn test_economic_param_change_requires_the_timelock_to_elapse() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);

        let action = vault.propose_set_prices(&admin, &11, &22);

        // Queued, not applied.
        assert_eq!(vault.get_prices(), (0, 0));
        assert_eq!(vault.get_pending_action(&action).unwrap().id, action);

        // Executing early is rejected and leaves the action queued.
        let early = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&admin, &action);
        }));
        assert!(early.is_err(), "an unexpired change must be rejected");
        assert_eq!(vault.get_prices(), (0, 0));
        assert!(vault.get_pending_action(&action).is_some());

        // Once the delay has elapsed it applies, and cannot be replayed.
        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(&admin, &action);
        assert_eq!(vault.get_prices(), (11, 22));
        assert!(vault.get_pending_action(&action).is_none());

        let replay = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&admin, &action);
        }));
        assert!(replay.is_err(), "an executed action must not be replayable");
    }

    #[test]
    fn test_pending_action_can_be_cancelled() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);

        let action = vault.propose_set_min_deposit_amounts(&admin, &5, &5);
        assert!(vault.get_pending_action(&action).is_some());

        vault.cancel_pending_action(&admin, &action);
        assert!(vault.get_pending_action(&action).is_none());

        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        let executed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&admin, &action);
        }));
        assert!(executed.is_err(), "a cancelled action must not apply");

        // The previous minimum is untouched.
        assert_eq!(
            vault.get_min_deposit_amounts(),
            (DEFAULT_MIN_DEPOSIT, DEFAULT_MIN_DEPOSIT)
        );
    }

    #[test]
    fn test_each_economic_action_takes_effect_after_the_delay() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let new_treasury = Address::generate(&env);

        let deposits = vault.propose_set_min_deposit_amounts(&admin, &11, &22);
        let withdrawals = vault.propose_set_min_withdraw_shares(&admin, &33);
        let prices = vault.propose_set_prices(&admin, &44, &55);
        let treasury = vault.propose_set_treasury(&admin, &new_treasury);

        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(&admin, &deposits);
        vault.execute_pending_action(&admin, &withdrawals);
        vault.execute_pending_action(&admin, &prices);
        vault.execute_pending_action(&admin, &treasury);

        assert_eq!(vault.get_min_deposit_amounts(), (11, 22));
        assert_eq!(vault.get_min_withdraw_shares(), 33);
        assert_eq!(vault.get_prices(), (44, 55));
        assert_eq!(vault.get_treasury(), new_treasury);
    }

    #[test]
    fn test_timelock_delay_can_only_be_changed_through_the_timelock() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);

        // Even setting the delay to zero has to wait out the current delay.
        let change = vault.propose_set_timelock_delay(&admin, &0);
        let early = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&admin, &change);
        }));
        assert!(early.is_err());
        assert_eq!(vault.get_timelock_delay(), DEFAULT_TIMELOCK_DELAY);

        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(&admin, &change);
        assert_eq!(vault.get_timelock_delay(), 0);

        // With a zero delay, propose and execute happen in the same ledger.
        let action = vault.propose_set_prices(&admin, &7, &9);
        vault.execute_pending_action(&admin, &action);
        assert_eq!(vault.get_prices(), (7, 9));
    }

    #[test]
    fn test_timelock_operations_are_admin_only() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let proposed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_prices(&stranger, &1, &1);
        }));
        assert!(proposed.is_err(), "only the admin may queue changes");

        let action = vault.propose_set_prices(&admin, &1, &1);

        let executed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&stranger, &action);
        }));
        assert!(executed.is_err(), "only the admin may execute changes");

        let cancelled = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.cancel_pending_action(&stranger, &action);
        }));
        assert!(cancelled.is_err(), "only the admin may cancel changes");
    }

    #[test]
    fn test_invalid_values_are_rejected_when_the_action_is_proposed() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);

        let negative_price = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_prices(&admin, &-1, &1);
        }));
        assert!(negative_price.is_err());

        let negative_minimum = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_min_deposit_amounts(&admin, &-1, &0);
        }));
        assert!(negative_minimum.is_err());

        let zero_withdraw_minimum = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_min_withdraw_shares(&admin, &0);
        }));
        assert!(zero_withdraw_minimum.is_err());
    }

    // ─── Per-user harvest tracking (Issue #116) ───────────────────────────────

    #[test]
    fn test_withdraw_stamps_user_last_harvest() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        env.ledger().set_timestamp(1_000);
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);
        assert_eq!(vault.get_user_position(&user).last_harvest, 1_000);

        env.ledger().set_timestamp(5_500);
        vault.withdraw(&user, &500, &0, &0);

        let position = vault.get_user_position(&user);
        assert_eq!(
            position.last_harvest, 5_500,
            "withdraw must stamp the withdrawing user's last harvest"
        );
        assert_eq!(
            position.shares, 1500,
            "partial exit keeps the remaining shares"
        );
    }

    #[test]
    fn test_full_exit_stamps_user_last_harvest() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, _, _) =
            setup(&env, 0, 0, 0);

        env.ledger().set_timestamp(1_000);
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        env.ledger().set_timestamp(9_000);
        vault.withdraw(&user, &2000, &0, &0);

        let position = vault.get_user_position(&user);
        assert_eq!(position.shares, 0);
        assert_eq!(position.last_harvest, 9_000);
    }

    #[test]
    fn test_harvest_stamps_only_the_caller() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        // No harvest fee, so the vault needs no token balance to reinvest.
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);
        let other = Address::generate(&env);

        env.ledger().set_timestamp(1_000);
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &other,
            100,
            100,
        );
        vault.deposit(&user, &1000, &1000, &0);
        vault.deposit(&other, &100, &100, &0);

        env.ledger().set_timestamp(4_000);
        vault.harvest(&user);

        assert_eq!(
            vault.get_user_position(&user).last_harvest,
            4_000,
            "harvest must stamp the caller's last harvest"
        );
        assert_eq!(
            vault.get_user_position(&other).last_harvest,
            1_000,
            "another holder's last harvest is untouched by someone else's harvest"
        );
        assert_eq!(
            vault.get_metrics().last_harvest,
            4_000,
            "the vault-wide harvest timestamp still advances"
        );
        // The admin never deposited, so harvesting on their behalf must not
        // create a position record for them.
        assert_eq!(vault.get_user_position(&admin).last_harvest, 0);
    }

    #[test]
    fn test_harvest_does_not_create_position_for_non_holder() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        env.ledger().set_timestamp(7_000);
        vault.harvest(&stranger);

        let position = vault.get_user_position(&stranger);
        assert_eq!(position.shares, 0);
        assert_eq!(
            position.last_harvest, 0,
            "a caller with no position must not get a harvest timestamp written"
        );
    }

    #[test]
    fn test_get_apy_uses_last_harvest_snapshot_when_no_new_harvest_runs() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, _) = setup(&env, 0, 0, 0);
        let snapshot = HarvestSnapshot {
            timestamp: 1_000,
            tvl: 10_000,
            apy: 2_500,
        };

        // The snapshot and metrics live in the vault's own storage, so they can
        // only be written from inside its contract context.
        env.as_contract(&vault.address, || {
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "harvest_snapshot"), &snapshot);
            env.storage().instance().set(
                &Symbol::new(&env, "metrics"),
                &VaultMetrics {
                    total_shares: 10,
                    total_amount_a: 5_000,
                    total_amount_b: 5_000,
                    apy: 0,
                    tvl: 10_000,
                    last_harvest: 1_000,
                },
            );
        });

        env.ledger().set_timestamp(20_000);

        assert_eq!(vault.get_apy(), 2_500);
        assert_eq!(vault.get_metrics().apy, 2_500);
    }

    // ============ DEPOSIT FEE TESTS (Issue #225) ============

    fn enable_deposit_fee(env: &Env, vault: &YieldVaultClient<'_>, admin: &Address, fee: u32) {
        let action = vault.propose_set_deposit_fee(admin, &fee);
        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(admin, &action);
        assert_eq!(vault.get_deposit_fee(), fee);
    }

    #[test]
    fn test_deposit_fee_defaults_to_zero() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            _,
            treasury,
        ) = setup(&env, 0, 0, 0);

        assert_eq!(vault.get_deposit_fee(), 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        let shares = vault.deposit(&user, &1000, &1000, &0);

        assert_eq!(
            shares, 2000,
            "a zero deposit fee must not change share math"
        );
        assert_eq!(token_a_client.balance(&treasury), 0);
        assert_eq!(token_b_client.balance(&treasury), 0);
    }

    #[test]
    fn test_deposit_fee_is_charged_and_routed_to_treasury() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 0, 0);

        enable_deposit_fee(&env, &vault, &admin, 100);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        let shares = vault.deposit(&user, &1000, &1000, &0);

        // 1% of each leg is taken before shares are priced: 990 + 990.
        assert_eq!(shares, 1980);
        assert_eq!(token_a_client.balance(&treasury), 10);
        assert_eq!(token_b_client.balance(&treasury), 10);

        let metrics = vault.get_metrics();
        assert_eq!(metrics.total_shares, 1980);
        assert_eq!(metrics.total_amount_a, 990);
        assert_eq!(metrics.total_amount_b, 990);

        // The cost basis is the net contribution, not the gross transfer.
        let position = vault.get_user_position(&user);
        assert_eq!(position.deposited_amount_a, 990);
        assert_eq!(position.deposited_amount_b, 990);
    }

    #[test]
    fn test_deposit_fee_accounting_on_subsequent_deposit() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (
            vault,
            token_a_client,
            token_b_client,
            token_a_admin,
            token_b_admin,
            user,
            admin,
            treasury,
        ) = setup(&env, 0, 0, 0);

        enable_deposit_fee(&env, &vault, &admin, 100);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        let first_shares = vault.deposit(&user, &1000, &1000, &0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            500,
            500,
        );
        let second_shares = vault.deposit(&user, &500, &500, &0);

        assert_eq!(first_shares, 1980);
        assert_eq!(second_shares, 990);
        assert_eq!(token_a_client.balance(&treasury), 15);
        assert_eq!(token_b_client.balance(&treasury), 15);

        let metrics = vault.get_metrics();
        assert_eq!(metrics.total_shares, 2970);
        assert_eq!(metrics.total_amount_a, 1485);
        assert_eq!(metrics.total_amount_b, 1485);
    }

    #[test]
    fn test_set_deposit_fee_requires_admin_and_respects_the_cap() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_deposit_fee(&stranger, &100);
        }));
        assert!(result.is_err(), "deposit fee rotation must be admin only");
        assert_eq!(vault.get_deposit_fee(), 0);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_deposit_fee(&admin, &(MAX_DEPOSIT_FEE_BPS + 1));
        }));
        assert!(
            result.is_err(),
            "a deposit fee above the cap must be rejected"
        );
        assert_eq!(vault.get_deposit_fee(), 0);

        // The change is economic, so it only applies after the timelock.
        let action = vault.propose_set_deposit_fee(&admin, &MAX_DEPOSIT_FEE_BPS);
        let early = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.execute_pending_action(&admin, &action);
        }));
        assert!(early.is_err(), "the deposit fee change must be timelocked");
        assert_eq!(vault.get_deposit_fee(), 0);

        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(&admin, &action);
        assert_eq!(vault.get_deposit_fee(), MAX_DEPOSIT_FEE_BPS);
    }

    // ============ MINIMUM WITHDRAW SHARES TESTS (Issue #223) ============

    fn set_min_withdraw_shares(
        env: &Env,
        vault: &YieldVaultClient<'_>,
        admin: &Address,
        min_shares: i128,
    ) {
        let action = vault.propose_set_min_withdraw_shares(admin, &min_shares);
        env.ledger().set_timestamp(DEFAULT_TIMELOCK_DELAY + 1);
        vault.execute_pending_action(admin, &action);
        assert_eq!(vault.get_min_withdraw_shares(), min_shares);
    }

    #[test]
    fn test_min_withdraw_shares_floor_at_zero_and_one() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        assert_eq!(vault.get_min_withdraw_shares(), DEFAULT_MIN_WITHDRAW_SHARES);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        vault.deposit(&user, &100, &100, &0);
        // Harvest first so one share redeems a non-zero amount.
        vault.harvest(&user);

        // Zero shares are always rejected, regardless of the floor.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.withdraw(&user, &0, &0, &0);
        }));
        assert!(result.is_err(), "zero-share withdrawal must be rejected");

        // The default floor of one share allows a single-share exit.
        let (amount_a, amount_b) = vault.withdraw(&user, &1, &0, &0);
        assert!(amount_a > 0 || amount_b > 0);

        // A zero floor would defeat the purpose, so it cannot be configured.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_min_withdraw_shares(&admin, &0);
        }));
        assert!(result.is_err(), "a zero minimum must be rejected");
        assert_eq!(vault.get_min_withdraw_shares(), DEFAULT_MIN_WITHDRAW_SHARES);
    }

    #[test]
    fn test_higher_min_withdraw_shares_rejects_dust() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        set_min_withdraw_shares(&env, &vault, &admin, 100);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.withdraw(&user, &99, &0, &0);
        }));
        assert!(
            result.is_err(),
            "a partial exit below the floor must be rejected"
        );

        let (amount_a, amount_b) = vault.withdraw(&user, &100, &0, &0);
        assert_eq!(amount_a, 50);
        assert_eq!(amount_b, 50);
    }

    #[test]
    fn test_full_exit_below_configured_floor_is_allowed() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            10,
            10,
        );
        let shares = vault.deposit(&user, &10, &10, &0);
        assert_eq!(shares, 20);

        set_min_withdraw_shares(&env, &vault, &admin, 1000);

        // A floor must never lock a smaller position in the vault.
        let (amount_a, amount_b) = vault.withdraw(&user, &shares, &0, &0);
        assert_eq!(amount_a, 10);
        assert_eq!(amount_b, 10);
        assert_eq!(vault.get_user_position(&user).shares, 0);
    }

    #[test]
    fn test_set_min_withdraw_shares_requires_admin() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.propose_set_min_withdraw_shares(&stranger, &10);
        }));
        assert!(result.is_err(), "the withdrawal floor must be admin only");
        assert_eq!(vault.get_min_withdraw_shares(), DEFAULT_MIN_WITHDRAW_SHARES);
    }

    // ============ SELECTIVE PAUSE TESTS (Issue #224) ============

    #[test]
    fn test_pausing_deposits_keeps_withdrawals_and_harvests_available() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        vault.set_operation_paused(&admin, &VaultOperation::Deposit, &true);
        assert!(vault.is_operation_paused(&VaultOperation::Deposit));
        assert!(!vault.is_operation_paused(&VaultOperation::Withdraw));
        assert!(!vault.is_operation_paused(&VaultOperation::Harvest));
        assert!(!vault.is_paused());

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.deposit(&user, &100, &100, &0);
        }));
        assert!(result.is_err(), "paused deposits must be rejected");

        let (amount_a, amount_b) = vault.withdraw(&user, &100, &0, &0);
        assert!(amount_a > 0 && amount_b > 0);
        vault.harvest(&user);
    }

    #[test]
    fn test_pausing_withdrawals_keeps_deposits_available() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        vault.set_operation_paused(&admin, &VaultOperation::Withdraw, &true);
        assert!(vault.is_operation_paused(&VaultOperation::Withdraw));

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.withdraw(&user, &100, &0, &0);
        }));
        assert!(result.is_err(), "paused withdrawals must be rejected");

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        let shares = vault.deposit(&user, &100, &100, &0);
        assert!(
            shares > 0,
            "deposits must keep working while withdrawals are paused"
        );
    }

    #[test]
    fn test_pausing_harvests_keeps_user_operations_available() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        vault.set_operation_paused(&admin, &VaultOperation::Harvest, &true);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.harvest(&user);
        }));
        assert!(result.is_err(), "paused harvests must be rejected");

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        let shares = vault.deposit(&user, &100, &100, &0);
        assert!(shares > 0);
        let (amount_a, amount_b) = vault.withdraw(&user, &100, &0, &0);
        assert!(amount_a > 0 && amount_b > 0);
    }

    #[test]
    fn test_global_pause_overrides_selective_pause_state() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        vault.set_operation_paused(&admin, &VaultOperation::Deposit, &true);
        vault.pause(&admin);
        // Clearing the per-operation flag must not bypass the global pause.
        vault.set_operation_paused(&admin, &VaultOperation::Deposit, &false);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.deposit(&user, &100, &100, &0);
        }));
        assert!(
            result.is_err(),
            "global pause must override the operation flag"
        );

        vault.unpause(&admin);
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        let shares = vault.deposit(&user, &100, &100, &0);
        assert!(shares > 0);
    }

    #[test]
    fn test_set_operation_paused_requires_admin() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, _, _) = setup(&env, 0, 0, 0);
        let stranger = Address::generate(&env);

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            vault.set_operation_paused(&stranger, &VaultOperation::Deposit, &true);
        }));
        assert!(result.is_err(), "operation pause must be admin only");
        assert!(!vault.is_operation_paused(&VaultOperation::Deposit));
    }

    // ============ PARTIAL PRICE CONFIGURATION TESTS (Issue #222) ============

    #[test]
    fn test_partial_pricing_values_only_the_configured_leg() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        vault.deposit(&user, &100, &100, &0);

        vault.set_prices(&admin, &2, &0);

        assert_eq!(vault.get_pricing_status(), (true, false));
        // Only token A is priced: 100 A at 2, and the unpriced B leg is valued at 0.
        assert_eq!(vault.get_tvl(), 200);

        // Pricing the missing leg completes the valuation immediately.
        vault.set_prices(&admin, &2, &3);
        assert_eq!(vault.get_pricing_status(), (true, true));
        assert_eq!(vault.get_tvl(), 500);
    }

    #[test]
    fn test_deposit_and_withdraw_with_one_missing_price() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        // Token B has no configured price for the whole round trip.
        vault.set_prices(&admin, &1, &0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            100,
            100,
        );
        let shares = vault.deposit(&user, &100, &100, &0);
        assert_eq!(
            shares, 200,
            "share math is token-denominated, not price-dependent"
        );
        assert_eq!(vault.get_tvl(), 100);

        let (amount_a, amount_b) = vault.withdraw(&user, &200, &0, &0);
        assert_eq!(amount_a, 100);
        assert_eq!(amount_b, 100);
    }

    #[test]
    fn test_harvest_skips_apy_when_pricing_is_incomplete() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1000,
            1000,
        );
        vault.deposit(&user, &1000, &1000, &0);

        vault.set_prices(&admin, &1, &0);
        env.ledger().set_timestamp(86_400);
        vault.harvest(&user);
        assert_eq!(
            vault.get_apy(),
            0,
            "APY must stay unset while a leg is unpriced"
        );

        // Once both legs are priced, the next harvest can derive an APY.
        vault.set_prices(&admin, &1, &1);
        env.ledger().set_timestamp(2 * 86_400);
        vault.harvest(&user);
        assert!(vault.get_apy() > 0);
    }

    #[test]
    fn test_harvest_skips_apy_when_elapsed_below_minimum() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            10_000_000,
            10_000_000,
        );
        vault.deposit(&user, &10_000_000, &10_000_000, &0);
        vault.set_prices(&admin, &1, &1);

        // Baseline 30-day harvest establishes a normal APY.
        let thirty_days: u64 = 30 * 86_400;
        env.ledger().set_timestamp(thirty_days);
        vault.harvest(&user);
        let baseline_apy = vault.get_apy();
        assert!(baseline_apy > 0);
        assert!(baseline_apy < MAX_VAULT_APY_BPS);

        // A very short outlier harvest (below MIN_APY_ELAPSED_SECS) must not
        // distort the reported APY.
        env.ledger()
            .set_timestamp(thirty_days + MIN_APY_ELAPSED_SECS - 1);
        vault.harvest(&user);
        assert_eq!(
            vault.get_apy(),
            baseline_apy,
            "APY must remain unchanged when elapsed < MIN_APY_ELAPSED_SECS"
        );
    }

    #[test]
    fn test_harvest_clamps_extreme_apy_observation() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        // Small TVL relative to fixed placeholder rewards produces an extreme
        // raw annualized APY over a 1-hour interval.
        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            1_000,
            1_000,
        );
        vault.deposit(&user, &1_000, &1_000, &0);
        vault.set_prices(&admin, &1, &1);

        env.ledger().set_timestamp(MIN_APY_ELAPSED_SECS);
        vault.harvest(&user);
        assert_eq!(
            vault.get_apy(),
            MAX_VAULT_APY_BPS,
            "Extreme single-harvest APY must be clamped to MAX_VAULT_APY_BPS"
        );
    }

    #[test]
    fn test_harvest_smooths_single_atypical_interval_with_ewma() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, token_a_client, token_b_client, token_a_admin, token_b_admin, user, admin, _) =
            setup(&env, 0, 0, 0);

        mint_pair(
            &token_a_client,
            &token_b_client,
            &token_a_admin,
            &token_b_admin,
            &user,
            10_000_000,
            10_000_000,
        );
        vault.deposit(&user, &10_000_000, &10_000_000, &0);
        vault.set_prices(&admin, &1, &1);

        // 1. Normal 30-day harvest seeds the baseline APY (~121 bps).
        let thirty_days: u64 = 30 * 86_400;
        env.ledger().set_timestamp(thirty_days);
        vault.harvest(&user);
        let baseline_apy = vault.get_apy();
        assert!(baseline_apy > 0 && baseline_apy < 500);

        // 2. Single atypical short harvest (exactly MIN_APY_ELAPSED_SECS = 1h):
        //    raw annualized APY would spike ~720x (~87,591 bps), but EWMA
        //    smoothing limits the jump to 25% of the delta.
        let prev_tvl = vault.get_tvl() as u128;
        let expected_raw =
            (2_000u128 * SECONDS_PER_YEAR * 10_000u128) / (prev_tvl * MIN_APY_ELAPSED_SECS as u128);
        let expected_clamped = expected_raw.min(MAX_VAULT_APY_BPS as u128);
        let expected_smoothed = ((baseline_apy as u128 * (10_000u128 - APY_SMOOTHING_WEIGHT_BPS)
            + expected_clamped * APY_SMOOTHING_WEIGHT_BPS)
            / 10_000u128) as u32;

        env.ledger()
            .set_timestamp(thirty_days + MIN_APY_ELAPSED_SECS);
        vault.harvest(&user);
        let after_spike_apy = vault.get_apy();
        assert_eq!(after_spike_apy, expected_smoothed);
        assert!(
            (after_spike_apy as u128) < expected_clamped / 2,
            "EWMA smoothing must dampen a single outlier harvest spike"
        );

        // 3. Single atypical very long harvest (10 years): raw annualized APY is
        //    ~0 bps, but EWMA retains 75% of the prior APY instead of collapsing.
        let ten_years: u64 = 10 * 365 * 86_400;
        env.ledger()
            .set_timestamp(thirty_days + MIN_APY_ELAPSED_SECS + ten_years);
        vault.harvest(&user);
        let after_lull_apy = vault.get_apy();
        let min_retained = ((after_spike_apy as u128 * (10_000u128 - APY_SMOOTHING_WEIGHT_BPS))
            / 10_000u128) as u32;
        assert!(
            after_lull_apy >= min_retained,
            "EWMA smoothing must prevent a single long lull from collapsing APY"
        );
    }

    // ─── Insurance Integration ────────────────────────────────────────────────
    //
    // These helpers were written as if they lived inside the contract's
    // `impl YieldVault` block but were placed in the test module, where `Self`
    // does not resolve. Wrapping them in an inherent impl keeps them compiled
    // and callable from tests without exposing them as contract entrypoints.
    impl YieldVault {
        /// One-click deposit + insurance purchase.
        ///
        /// Deposits tokens into the vault and simultaneously purchases an insurance
        /// policy covering the deposit against impermanent loss.
        /// Returns (shares_minted, policy_id).
        pub fn deposit_with_insurance(
            env: Env,
            user: Address,
            amount_a: i128,
            amount_b: i128,
            min_shares: i128,
            coverage_period: u64,
            current_price_ratio_scaled: i128,
            historical_volatility_bps: u32,
            pool_correlation_bps: u32,
            auto_renew: bool,
            _insurance_contract: Address,
            reserve_token: Address,
        ) -> (i128, u64) {
            Self::require_operation_allowed(&env, VaultOperation::Deposit);

            // Step 1: Standard deposit
            let shares = Self::deposit(env.clone(), user.clone(), amount_a, amount_b, min_shares);

            // Step 2: Purchase insurance covering deposit amount_a as proxy for coverage
            // The coverage amount is the value of token_a deposited (simplified)
            use crate::il_insurance::ILInsurance;
            let policy_id = ILInsurance::purchase_insurance(
                env.clone(),
                user.clone(),
                amount_a,
                coverage_period,
                current_price_ratio_scaled,
                historical_volatility_bps,
                pool_correlation_bps,
                auto_renew,
                reserve_token,
            );

            env.events().publish(
                (Symbol::new(&env, "insured_deposit"), user),
                (shares, policy_id, amount_a, coverage_period),
            );

            (shares, policy_id)
        }

        /// Returns the effective APY net of insurance premium cost.
        ///
        /// insured_apy = vault_apy - annualised_premium_cost_bps
        /// where annualised_premium_cost = (premium_bps / coverage_days) * 365
        pub fn get_insured_apy(env: Env, coverage_period_days: u32, premium_bps: u32) -> i32 {
            let metrics = Self::get_metrics(env);
            let vault_apy = metrics.apy as i32;

            if coverage_period_days == 0 {
                return vault_apy;
            }

            // Annualise the premium: (premium_bps / coverage_days) * 365
            let annualised_premium_bps = (premium_bps as i32 * 365) / coverage_period_days as i32;

            vault_apy - annualised_premium_bps
        }

        /// Check if a policy is eligible for auto-renewal and return the renewal premium.
        /// Auto-renewal extends coverage using harvested yield from the user's position.
        /// Returns (eligible, estimated_premium) – both zero if not eligible.
        pub fn check_auto_renewal_eligibility(
            env: Env,
            user: Address,
            min_yield_threshold: i128,
        ) -> (bool, i128) {
            let position = Self::get_user_position(env.clone(), user.clone());
            let metrics = Self::get_metrics(env);

            // Estimate accrued yield for the user's share of the vault
            if metrics.total_shares == 0 {
                return (false, 0);
            }
            let user_share_of_total = position.shares * 10000 / metrics.total_shares;
            let estimated_yield_a =
                metrics.total_amount_a * user_share_of_total / 10000 - position.deposited_amount_a;

            if estimated_yield_a >= min_yield_threshold {
                // Estimated premium for 30-day renewal at base rate (0.5%)
                let renewal_premium = position.deposited_amount_a * 50 / 10000;
                (true, renewal_premium)
            } else {
                (false, 0)
            }
        }
    }

    // ==================== Emergency action audit trail (#239) ====================

    fn configure_emergency_multisig(
        env: &Env,
        vault: &YieldVaultClient,
        admin: &Address,
    ) -> Vec<Address> {
        let mut signers = Vec::new(env);
        signers.push_back(Address::generate(env));
        signers.push_back(Address::generate(env));
        signers.push_back(Address::generate(env));
        vault.set_emergency_signers(admin, &signers);
        vault.set_emergency_threshold(admin, &3u32);
        signers
    }

    fn last_event_data(env: &Env) -> Val {
        let events = env.events().all();
        let (_, _, data) = events.last().unwrap();
        data
    }

    #[test]
    fn test_emergency_pause_publishes_reason() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let signers = configure_emergency_multisig(&env, &vault, &admin);
        let reason = String::from_str(&env, "oracle deviation above 5%");

        vault.emergency_pause(&signers, &reason);

        let (contract, published_reason): (Address, String) =
            <(Address, String)>::try_from_val(&env, &last_event_data(&env)).unwrap();
        assert_eq!(contract, vault.address);
        assert_eq!(published_reason, reason);
        assert!(env.as_contract(&vault.address, || YieldVault::is_paused(env.clone())));
    }

    #[test]
    fn test_emergency_unpause_publishes_reason() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let signers = configure_emergency_multisig(&env, &vault, &admin);
        vault.emergency_pause(&signers, &String::from_str(&env, "incident 42"));

        let unpause_reason = String::from_str(&env, "incident 42 resolved");
        vault.emergency_unpause(&signers, &unpause_reason);

        let (_, published_reason): (Address, String) =
            <(Address, String)>::try_from_val(&env, &last_event_data(&env)).unwrap();
        assert_eq!(published_reason, unpause_reason);
        assert!(!env.as_contract(&vault.address, || YieldVault::is_paused(env.clone())));
    }

    #[test]
    fn test_emergency_pause_rejects_empty_reason() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let signers = configure_emergency_multisig(&env, &vault, &admin);
        let empty = String::from_str(&env, "");

        let err = vault
            .try_emergency_pause(&signers, &empty)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, VaultError::EmergencyReasonRequired.into());
        assert!(!env.as_contract(&vault.address, || YieldVault::is_paused(env.clone())));
    }

    #[test]
    fn test_emergency_pause_rejects_reason_over_limit() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let signers = configure_emergency_multisig(&env, &vault, &admin);
        let bytes = [b'a'; (MAX_EMERGENCY_REASON_LENGTH + 1) as usize];
        let long_reason = String::from_bytes(&env, &bytes);

        let err = vault
            .try_emergency_pause(&signers, &long_reason)
            .unwrap_err()
            .unwrap();
        assert_eq!(err, VaultError::EmergencyReasonTooLong.into());
        assert!(!env.as_contract(&vault.address, || YieldVault::is_paused(env.clone())));
    }

    #[test]
    fn test_emergency_pause_accepts_reason_at_limit() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let (vault, _, _, _, _, _, admin, _) = setup(&env, 0, 0, 0);
        let signers = configure_emergency_multisig(&env, &vault, &admin);
        let bytes = [b'a'; MAX_EMERGENCY_REASON_LENGTH as usize];
        let reason = String::from_bytes(&env, &bytes);

        vault.emergency_pause(&signers, &reason);

        let (_, published_reason): (Address, String) =
            <(Address, String)>::try_from_val(&env, &last_event_data(&env)).unwrap();
        assert_eq!(published_reason, reason);
        assert!(env.as_contract(&vault.address, || YieldVault::is_paused(env.clone())));
    }

    // ==================== Initialization validation (#219 / #220 / #221) ====================

    #[test]
    fn test_initialize_rejects_identical_tokens() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let vault_id = env.register(YieldVault, ());
        let vault = YieldVaultClient::new(&env, &vault_id);

        let admin = Address::generate(&env);
        let token = Address::generate(&env);
        let pool_id = Address::generate(&env);
        let treasury = Address::generate(&env);

        let err = vault
            .try_initialize(
                &admin,
                &Symbol::new(&env, "DupTokenVault"),
                &token,
                &token,
                &pool_id,
                &1,
                &100,
                &50,
                &25,
                &treasury,
            )
            .unwrap_err()
            .unwrap();
        assert_eq!(err, VaultError::IdenticalTokens.into());
    }

    #[test]
    fn test_initialize_rejects_zero_placeholder_pool_ids() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();

        let admin = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let treasury = Address::generate(&env);

        for zero_str in [ZERO_ACCOUNT_ADDRESS, ZERO_CONTRACT_ADDRESS] {
            let vault_id = env.register(YieldVault, ());
            let vault = YieldVaultClient::new(&env, &vault_id);
            let zero_pool = Address::from_string(&String::from_str(&env, zero_str));

            let err = vault
                .try_initialize(
                    &admin,
                    &Symbol::new(&env, "ZeroPoolVault"),
                    &token_a,
                    &token_b,
                    &zero_pool,
                    &1,
                    &100,
                    &50,
                    &25,
                    &treasury,
                )
                .unwrap_err()
                .unwrap();
            assert_eq!(err, VaultError::InvalidPoolId.into());
        }
    }

    #[test]
    fn test_initialize_accepts_fees_at_documented_ceilings() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        let vault_id = env.register(YieldVault, ());
        let vault = YieldVaultClient::new(&env, &vault_id);

        let admin = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let pool_id = Address::generate(&env);
        let treasury = Address::generate(&env);

        vault.initialize(
            &admin,
            &Symbol::new(&env, "MaxFeeVault"),
            &token_a,
            &token_b,
            &pool_id,
            &1,
            &MAX_FEE_RATE_BPS,
            &MAX_HARVEST_FEE_BPS,
            &MAX_WITHDRAWAL_FEE_BPS,
            &treasury,
        );

        let info = vault.get_vault_info();
        assert_eq!(info.fee_rate, MAX_FEE_RATE_BPS);
        assert_eq!(info.harvest_fee, MAX_HARVEST_FEE_BPS);
        assert_eq!(info.withdrawal_fee, MAX_WITHDRAWAL_FEE_BPS);
    }

    #[test]
    fn test_initialize_rejects_fees_above_documented_ceilings() {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();

        let admin = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let pool_id = Address::generate(&env);
        let treasury = Address::generate(&env);

        let cases = [
            (MAX_FEE_RATE_BPS + 1, 0, 0, VaultError::FeeRateTooHigh),
            (0, MAX_HARVEST_FEE_BPS + 1, 0, VaultError::HarvestFeeTooHigh),
            (
                0,
                0,
                MAX_WITHDRAWAL_FEE_BPS + 1,
                VaultError::WithdrawalFeeTooHigh,
            ),
        ];

        for (fee_rate, harvest_fee, withdrawal_fee, expected_err) in cases {
            let vault_id = env.register(YieldVault, ());
            let vault = YieldVaultClient::new(&env, &vault_id);

            let err = vault
                .try_initialize(
                    &admin,
                    &Symbol::new(&env, "BadFeeVault"),
                    &token_a,
                    &token_b,
                    &pool_id,
                    &1,
                    &fee_rate,
                    &harvest_fee,
                    &withdrawal_fee,
                    &treasury,
                )
                .unwrap_err()
                .unwrap();
            assert_eq!(err, expected_err.into());
        }
    }
}
