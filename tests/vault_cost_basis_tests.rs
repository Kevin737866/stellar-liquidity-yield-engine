//! Cost-basis method tests for the vault performance fee (Issue #227).
//!
//! The vault applies one cost-basis method to every user:
//!
//! - `AverageCost` (the default) prorates the position's remaining deposits
//!   across the redeemed shares, which is the historical behaviour.
//! - `Fifo` prices the oldest deposit lots first.
//!
//! The method is an economic parameter, so switching it is queued behind the
//! timelock. Deposit lots are recorded on every deposit whatever the active
//! method, so a switch applies to positions that already exist.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Env, Symbol};
use stellar_liquidity_yield_engine::{
    CostBasisMethod, YieldVault, YieldVaultClient, DEFAULT_TIMELOCK_DELAY,
};

/// Deploy a vault that charges a 1% performance fee and nothing else, so the
/// treasury balance after a withdrawal is exactly the performance fee.
struct Fixture<'a> {
    vault: YieldVaultClient<'a>,
    token_a: TokenClient<'a>,
    token_b: TokenClient<'a>,
    token_a_admin: StellarAssetClient<'a>,
    token_b_admin: StellarAssetClient<'a>,
    vault_addr: Address,
    admin: Address,
    treasury: Address,
}

fn setup(env: &Env) -> Fixture<'_> {
    let admin = Address::generate(env);
    let treasury = Address::generate(env);
    let token_a = env.register_stellar_asset_contract_v2(admin.clone());
    let token_b = env.register_stellar_asset_contract_v2(admin.clone());
    let token_a_admin = StellarAssetClient::new(env, &token_a.address());
    let token_b_admin = StellarAssetClient::new(env, &token_b.address());

    let vault_addr = env.register(YieldVault, ());
    let vault = YieldVaultClient::new(env, &vault_addr);
    vault.initialize(
        &admin,
        &Symbol::new(env, "FeeVault"),
        &token_a.address(),
        &token_b.address(),
        &Address::generate(env),
        &1,
        &100, // fee_rate: 1% of realized gain
        &0,   // harvest_fee
        &0,   // withdrawal_fee
        &treasury,
    );

    Fixture {
        vault,
        token_a: TokenClient::new(env, &token_a.address()),
        token_b: TokenClient::new(env, &token_b.address()),
        token_a_admin,
        token_b_admin,
        vault_addr,
        admin,
        treasury,
    }
}

fn fund(fixture: &Fixture, who: &Address, amount: i128) {
    fixture.token_a_admin.mint(who, &amount);
    fixture.token_b_admin.mint(who, &amount);
}

/// Activate `method` through the timelock.
fn activate_cost_basis_method(fixture: &Fixture, env: &Env, method: CostBasisMethod) {
    let id = fixture
        .vault
        .propose_set_cost_basis_method(&fixture.admin, &method);
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + DEFAULT_TIMELOCK_DELAY);
    fixture.vault.execute_pending_action(&fixture.admin, &id);
}

/// Two deposits at different share prices: 2000 shares at price 1, then 1000
/// shares at price 2. The user holds 3000 shares for 4000 combined tokens.
fn seed_position(fixture: &Fixture, env: &Env, user: &Address) {
    fund(fixture, user, 10_000);
    fixture.vault.deposit(user, &1_000, &1_000, &0);

    // Double the share price with a harvest, backed by real rewards.
    fixture.token_a_admin.mint(&fixture.vault_addr, &1_000);
    fixture.token_b_admin.mint(&fixture.vault_addr, &1_000);
    env.ledger().set_timestamp(1_000);
    fixture.vault.harvest(&fixture.admin);

    fixture.vault.deposit(user, &1_000, &1_000, &0);
    assert_eq!(fixture.vault.get_user_position(user).shares, 3_000);
}

#[test]
fn default_cost_basis_method_is_average_cost() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);

    assert_eq!(
        fixture.vault.get_cost_basis_method(),
        CostBasisMethod::AverageCost
    );
}

#[test]
fn cost_basis_method_change_is_timelocked_and_admin_only() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    let outsider = Address::generate(&env);

    assert!(fixture
        .vault
        .try_propose_set_cost_basis_method(&outsider, &CostBasisMethod::Fifo)
        .is_err());

    let id = fixture
        .vault
        .propose_set_cost_basis_method(&fixture.admin, &CostBasisMethod::Fifo);

    // Queued, not applied.
    assert_eq!(
        fixture.vault.get_cost_basis_method(),
        CostBasisMethod::AverageCost
    );

    // Early execution is rejected and the action stays queued.
    assert!(fixture
        .vault
        .try_execute_pending_action(&fixture.admin, &id)
        .is_err());
    assert_eq!(
        fixture.vault.get_cost_basis_method(),
        CostBasisMethod::AverageCost
    );

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + DEFAULT_TIMELOCK_DELAY);
    fixture.vault.execute_pending_action(&fixture.admin, &id);

    assert_eq!(fixture.vault.get_cost_basis_method(), CostBasisMethod::Fifo);
    assert!(fixture.vault.get_pending_action(&id).is_none());
}

#[test]
fn fifo_prices_the_oldest_lot_first() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    let user = Address::generate(&env);

    seed_position(&fixture, &env, &user);
    activate_cost_basis_method(&fixture, &env, CostBasisMethod::Fifo);
    assert_eq!(fixture.vault.get_cost_basis_method(), CostBasisMethod::Fifo);

    // Redeeming 1000 of 3000 shares pays out 1000 of each token.
    let (out_a, out_b) = fixture.vault.withdraw(&user, &1_000, &0, &0);

    // FIFO cost of the oldest 1000 shares is 500 + 500, so the realized gain is
    // 2000 - 1000 = 1000 and the 1% fee is 10, split 5/5 across the legs.
    assert_eq!(fixture.token_a.balance(&fixture.treasury), 5);
    assert_eq!(fixture.token_b.balance(&fixture.treasury), 5);
    assert_eq!(out_a, 995);
    assert_eq!(out_b, 995);

    // The lots advance with the position: the next 1000 shares are still
    // priced from the first lot's remainder (500 + 500), so the fee repeats.
    fixture.vault.withdraw(&user, &1_000, &0, &0);
    assert_eq!(fixture.token_a.balance(&fixture.treasury), 10);
    assert_eq!(fixture.token_b.balance(&fixture.treasury), 10);
}

#[test]
fn average_cost_is_cheaper_than_fifo_for_the_same_exit() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let average_vault = setup(&env);
    let fifo_vault = setup(&env);
    let average_user = Address::generate(&env);
    let fifo_user = Address::generate(&env);

    seed_position(&average_vault, &env, &average_user);
    seed_position(&fifo_vault, &env, &fifo_user);
    activate_cost_basis_method(&fifo_vault, &env, CostBasisMethod::Fifo);

    average_vault.vault.withdraw(&average_user, &1_000, &0, &0);
    fifo_vault.vault.withdraw(&fifo_user, &1_000, &0, &0);

    // AverageCost: cost is 2000 * 1000 / 3000 = 666 per leg, gain 668, fee 6,
    // split 3/3 across the legs.
    assert_eq!(average_vault.token_a.balance(&average_vault.treasury), 3);
    // FIFO: cost is 500 per leg, gain 1000, fee 10, split 5/5.
    assert_eq!(fifo_vault.token_a.balance(&fifo_vault.treasury), 5);
    assert!(
        fifo_vault.token_a.balance(&fifo_vault.treasury)
            > average_vault.token_a.balance(&average_vault.treasury)
    );
}

#[test]
fn switching_back_to_average_cost_keeps_working() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);
    let user = Address::generate(&env);

    seed_position(&fixture, &env, &user);
    activate_cost_basis_method(&fixture, &env, CostBasisMethod::Fifo);
    fixture.vault.withdraw(&user, &1_000, &0, &0);

    activate_cost_basis_method(&fixture, &env, CostBasisMethod::AverageCost);
    assert_eq!(
        fixture.vault.get_cost_basis_method(),
        CostBasisMethod::AverageCost
    );

    // The remaining position is still redeemable in full.
    let remaining = fixture.vault.get_user_position(&user).shares;
    assert_eq!(remaining, 2_000);
    let (out_a, out_b) = fixture.vault.withdraw(&user, &remaining, &0, &0);
    assert!(out_a > 0 && out_b > 0);
    assert_eq!(fixture.vault.get_user_position(&user).shares, 0);
}
