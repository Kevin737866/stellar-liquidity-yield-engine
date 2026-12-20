//! Cold-start read-path tests for `YieldVault` (Issue #229).
//!
//! `get_metrics` and `get_user_position` are read by dashboards, keepers and
//! the UI before anyone has deposited. They must answer with sensible defaults
//! rather than panicking, both before `initialize` and between `initialize` and
//! the first deposit. These tests pin that behaviour down.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, Env, Symbol};
use stellar_liquidity_yield_engine::{
    VaultError, YieldVault, YieldVaultClient, DEFAULT_HARVEST_INTERVAL, DEFAULT_MAX_DEPOSIT,
    DEFAULT_MIN_DEPOSIT, DEFAULT_MIN_WITHDRAW_SHARES, DEFAULT_TIMELOCK_DELAY,
};

const INITIAL_TIMESTAMP: u64 = 5_000;

fn deploy<'a>(env: &'a Env) -> (YieldVaultClient<'a>, Address) {
    let vault_addr = env.register(YieldVault, ());
    (YieldVaultClient::new(env, &vault_addr), vault_addr)
}

fn initialize<'a>(env: &'a Env, vault: &YieldVaultClient<'a>) -> (Address, Address, Address) {
    let admin = Address::generate(env);
    let treasury = Address::generate(env);
    let token_a = env.register_stellar_asset_contract_v2(admin.clone());
    let token_b = env.register_stellar_asset_contract_v2(admin.clone());

    env.ledger().set_timestamp(INITIAL_TIMESTAMP);
    vault.initialize(
        &admin,
        &Symbol::new(env, "ColdVault"),
        &token_a.address(),
        &token_b.address(),
        &Address::generate(env),
        &1,
        &0,
        &0,
        &0,
        &treasury,
    );

    (admin, token_a.address(), token_b.address())
}

#[test]
fn reads_before_initialize_return_zeroed_defaults() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let (vault, _) = deploy(&env);
    let stranger = Address::generate(&env);

    assert!(!vault.is_initialized());

    let metrics = vault.get_metrics();
    assert_eq!(metrics.total_shares, 0);
    assert_eq!(metrics.total_amount_a, 0);
    assert_eq!(metrics.total_amount_b, 0);
    assert_eq!(metrics.apy, 0);
    assert_eq!(metrics.tvl, 0);
    assert_eq!(metrics.last_harvest, 0);

    let position = vault.get_user_position(&stranger);
    assert_eq!(position.shares, 0);
    assert_eq!(position.deposited_amount_a, 0);
    assert_eq!(position.deposited_amount_b, 0);
    assert_eq!(position.last_harvest, 0);

    assert_eq!(vault.get_tvl(), 0);
    assert_eq!(vault.get_apy(), 0);

    // The configuration itself is still required to exist, so that read fails
    // with a typed error instead of returning a placeholder.
    assert_eq!(
        vault.try_get_vault_info().unwrap_err().unwrap(),
        VaultError::NotInitialized.into()
    );
    assert_eq!(
        vault.try_get_treasury().unwrap_err().unwrap(),
        VaultError::NotInitialized.into()
    );
}

#[test]
fn reads_between_initialize_and_first_deposit_are_empty_but_configured() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let (vault, _) = deploy(&env);
    let _ = initialize(&env, &vault);
    let stranger = Address::generate(&env);

    assert!(vault.is_initialized());

    let metrics = vault.get_metrics();
    assert_eq!(metrics.total_shares, 0);
    assert_eq!(metrics.total_amount_a, 0);
    assert_eq!(metrics.total_amount_b, 0);
    assert_eq!(metrics.apy, 0);
    assert_eq!(metrics.tvl, 0);
    // The vault is live: its harvest clock starts at initialization.
    assert_eq!(metrics.last_harvest, INITIAL_TIMESTAMP);

    assert_eq!(vault.get_user_position(&stranger).shares, 0);
    assert_eq!(vault.get_tvl(), 0);
    assert_eq!(vault.get_apy(), 0);
    assert_eq!(vault.get_prices(), (0, 0));
    assert_eq!(
        vault.get_min_deposit_amounts(),
        (DEFAULT_MIN_DEPOSIT, DEFAULT_MIN_DEPOSIT)
    );
    assert_eq!(
        vault.get_max_deposit_amounts(),
        (DEFAULT_MAX_DEPOSIT, DEFAULT_MAX_DEPOSIT)
    );
    assert_eq!(vault.get_min_withdraw_shares(), DEFAULT_MIN_WITHDRAW_SHARES);
    assert_eq!(vault.get_harvest_interval(), DEFAULT_HARVEST_INTERVAL);
    assert_eq!(vault.get_timelock_delay(), DEFAULT_TIMELOCK_DELAY);
    assert_eq!(vault.get_seconds_until_next_harvest(), 0);
    assert!(vault.can_harvest());

    let user_window = vault.get_user_withdraw_window(&stranger);
    assert_eq!(user_window.window_started_at, 0);
    assert_eq!(user_window.shares_withdrawn, 0);
    let vault_window = vault.get_vault_withdraw_window();
    assert_eq!(vault_window.window_started_at, 0);
    assert_eq!(vault_window.shares_withdrawn, 0);
}

#[test]
fn first_deposit_activates_the_read_path() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let (vault, _) = deploy(&env);
    let (_, token_a, token_b) = initialize(&env, &vault);
    let depositor = Address::generate(&env);
    let stranger = Address::generate(&env);

    StellarAssetClient::new(&env, &token_a).mint(&depositor, &1_000);
    StellarAssetClient::new(&env, &token_b).mint(&depositor, &1_000);

    let shares = vault.deposit(&depositor, &1_000, &1_000, &0);
    assert_eq!(shares, 2_000);

    let metrics = vault.get_metrics();
    assert_eq!(metrics.total_shares, 2_000);
    assert_eq!(metrics.total_amount_a, 1_000);
    assert_eq!(metrics.total_amount_b, 1_000);

    let position = vault.get_user_position(&depositor);
    assert_eq!(position.shares, 2_000);
    assert_eq!(position.deposited_amount_a, 1_000);
    assert_eq!(position.deposited_amount_b, 1_000);
    assert_eq!(position.last_harvest, INITIAL_TIMESTAMP);

    // An address that never deposited still reads the cold-start defaults.
    let untouched = vault.get_user_position(&stranger);
    assert_eq!(untouched.shares, 0);
    assert_eq!(untouched.deposited_amount_a, 0);
    assert_eq!(untouched.deposited_amount_b, 0);
}

#[test]
fn position_after_a_full_exit_has_the_cold_start_shape() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let (vault, _) = deploy(&env);
    let (_, token_a, token_b) = initialize(&env, &vault);
    let user = Address::generate(&env);

    StellarAssetClient::new(&env, &token_a).mint(&user, &1_000);
    StellarAssetClient::new(&env, &token_b).mint(&user, &1_000);

    let shares = vault.deposit(&user, &1_000, &1_000, &0);
    vault.withdraw(&user, &shares, &0, &0);

    let position = vault.get_user_position(&user);
    assert_eq!(position.shares, 0);
    assert_eq!(position.deposited_amount_a, 0);
    assert_eq!(position.deposited_amount_b, 0);

    let metrics = vault.get_metrics();
    assert_eq!(metrics.total_shares, 0);
    assert_eq!(metrics.total_amount_a, 0);
    assert_eq!(metrics.total_amount_b, 0);
}
