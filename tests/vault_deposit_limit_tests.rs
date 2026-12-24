//! Per-leg deposit cap tests for risk governance (Issue #228).
//!
//! The vault exposes an optional per-leg maximum deposit. Zero means "no cap",
//! so vaults that never configure one behave exactly as before. The cap is an
//! economic parameter: it is queued behind the timelock and enforced before any
//! tokens move.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Env, Symbol};
use stellar_liquidity_yield_engine::{
    VaultError, YieldVault, YieldVaultClient, DEFAULT_MAX_DEPOSIT, DEFAULT_TIMELOCK_DELAY,
};

struct Fixture<'a> {
    vault: YieldVaultClient<'a>,
    token_a: TokenClient<'a>,
    token_b: TokenClient<'a>,
    admin: Address,
    user: Address,
}

fn setup(env: &Env) -> Fixture<'_> {
    let admin = Address::generate(env);
    let user = Address::generate(env);
    let treasury = Address::generate(env);
    let token_a = env.register_stellar_asset_contract_v2(admin.clone());
    let token_b = env.register_stellar_asset_contract_v2(admin.clone());
    let token_a_admin = StellarAssetClient::new(env, &token_a.address());
    let token_b_admin = StellarAssetClient::new(env, &token_b.address());

    let vault_addr = env.register(YieldVault, ());
    let vault = YieldVaultClient::new(env, &vault_addr);
    vault.initialize(
        &admin,
        &Symbol::new(env, "CapVault"),
        &token_a.address(),
        &token_b.address(),
        &Address::generate(env),
        &1,
        &0,
        &0,
        &0,
        &treasury,
    );

    token_a_admin.mint(&user, &1_000_000);
    token_b_admin.mint(&user, &1_000_000);

    Fixture {
        vault,
        token_a: TokenClient::new(env, &token_a.address()),
        token_b: TokenClient::new(env, &token_b.address()),
        admin,
        user,
    }
}

/// Queue and execute a cap change through the timelock.
fn apply_caps(fixture: &Fixture, env: &Env, max_a: i128, max_b: i128) {
    let id = fixture
        .vault
        .propose_set_max_deposit_amounts(&fixture.admin, &max_a, &max_b);
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + DEFAULT_TIMELOCK_DELAY);
    fixture.vault.execute_pending_action(&fixture.admin, &id);
}

#[test]
fn caps_default_to_unlimited() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);

    assert_eq!(
        fixture.vault.get_max_deposit_amounts(),
        (DEFAULT_MAX_DEPOSIT, DEFAULT_MAX_DEPOSIT)
    );

    let shares = fixture.vault.deposit(&fixture.user, &500_000, &500_000, &0);
    assert_eq!(shares, 1_000_000);
}

#[test]
fn cap_change_is_admin_only_and_timelocked() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    let outsider = Address::generate(&env);

    assert!(fixture
        .vault
        .try_propose_set_max_deposit_amounts(&outsider, &100, &100)
        .is_err());

    let id = fixture
        .vault
        .propose_set_max_deposit_amounts(&fixture.admin, &100, &200);
    // Queued, not applied.
    assert_eq!(fixture.vault.get_max_deposit_amounts(), (0, 0));

    assert!(fixture
        .vault
        .try_execute_pending_action(&fixture.admin, &id)
        .is_err());
    assert_eq!(fixture.vault.get_max_deposit_amounts(), (0, 0));

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + DEFAULT_TIMELOCK_DELAY);
    fixture.vault.execute_pending_action(&fixture.admin, &id);

    assert_eq!(fixture.vault.get_max_deposit_amounts(), (100, 200));
}

#[test]
fn negative_caps_are_rejected_when_proposed() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);

    assert_eq!(
        fixture
            .vault
            .try_propose_set_max_deposit_amounts(&fixture.admin, &-1, &0)
            .unwrap_err()
            .unwrap(),
        VaultError::NegativeMaximumDeposit.into()
    );
    assert_eq!(
        fixture
            .vault
            .try_propose_set_max_deposit_amounts(&fixture.admin, &0, &-1)
            .unwrap_err()
            .unwrap(),
        VaultError::NegativeMaximumDeposit.into()
    );
}

#[test]
fn deposit_above_a_leg_cap_is_rejected_before_tokens_move() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    apply_caps(&fixture, &env, 1_000, 500);

    assert_eq!(
        fixture
            .vault
            .try_deposit(&fixture.user, &1_001, &0, &0)
            .unwrap_err()
            .unwrap(),
        VaultError::AmountAboveMaximum.into()
    );
    assert_eq!(
        fixture
            .vault
            .try_deposit(&fixture.user, &0, &501, &0)
            .unwrap_err()
            .unwrap(),
        VaultError::AmountAboveMaximum.into()
    );

    // Nothing moved and no position was created by the rejected deposits.
    assert_eq!(fixture.token_a.balance(&fixture.user), 1_000_000);
    assert_eq!(fixture.token_b.balance(&fixture.user), 1_000_000);
    assert_eq!(fixture.vault.get_user_position(&fixture.user).shares, 0);
    assert_eq!(fixture.vault.get_metrics().total_shares, 0);

    // The boundary itself is accepted on each leg.
    let shares = fixture.vault.deposit(&fixture.user, &1_000, &500, &0);
    assert_eq!(shares, 1_500);
}

#[test]
fn zero_cap_leaves_that_leg_unlimited() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    apply_caps(&fixture, &env, 0, 500);

    // token_a is uncapped; token_b is not.
    let shares = fixture.vault.deposit(&fixture.user, &10_000, &500, &0);
    assert_eq!(shares, 10_500);

    assert_eq!(
        fixture
            .vault
            .try_deposit(&fixture.user, &0, &501, &0)
            .unwrap_err()
            .unwrap(),
        VaultError::AmountAboveMaximum.into()
    );
}

#[test]
fn caps_can_be_lifted_again() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    apply_caps(&fixture, &env, 100, 100);

    assert!(fixture
        .vault
        .try_deposit(&fixture.user, &101, &0, &0)
        .is_err());

    apply_caps(&fixture, &env, 0, 0);
    assert_eq!(fixture.vault.get_max_deposit_amounts(), (0, 0));

    let shares = fixture.vault.deposit(&fixture.user, &101, &0, &0);
    assert_eq!(shares, 101);
}
