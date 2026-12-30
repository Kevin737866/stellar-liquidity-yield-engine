use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{
    contract, contracterror, contractimpl, panic_with_error, Address, Env, Symbol,
    Vec as SorobanVec,
};
use stellar_liquidity_yield_engine::{
    ILInsurance, ILInsuranceClient, MultiRewardDistributor, MultiRewardDistributorClient,
    YieldVault, YieldVaultClient,
};

/// A token-shaped contract that always rejects transfers. Its balance is large
/// enough to ensure the caller reaches the transfer operation rather than an
/// earlier insufficient-balance guard.
#[contract]
struct FailingToken;

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum TransferError {
    Rejected = 1,
}

#[contractimpl]
impl FailingToken {
    pub fn balance(_env: Env, _account: Address) -> i128 {
        i128::MAX
    }

    pub fn transfer(env: Env, _from: Address, _to: Address, _amount: i128) {
        panic_with_error!(env, TransferError::Rejected);
    }
}

fn failing_token(env: &Env) -> Address {
    env.register(FailingToken, ())
}

#[test]
fn reward_pool_funding_and_claim_propagate_token_transfer_errors() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();

    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let swap_router = Address::generate(&env);
    let user = Address::generate(&env);
    let vault = Address::generate(&env);
    let token = failing_token(&env);

    let distributor_id = env.register(MultiRewardDistributor, ());
    let distributor = MultiRewardDistributorClient::new(&env, &distributor_id);
    distributor.initialize(&admin, &treasury, &swap_router);

    // Funding fails at the token transfer and must not update pool accounting.
    let funding_error = distributor
        .try_fund_reward_pool(&admin, &token, &1_000)
        .unwrap_err();
    assert!(funding_error.is_err());

    distributor.add_reward_stream(&admin, &token, &100, &7, &0);
    env.ledger().set_timestamp(env.ledger().timestamp() + 10);
    distributor.update_rewards(&user, &vault, &1_000, &7);

    // The mocked balance passes the preflight check, so this exercises the
    // transfer used to pay the claimant. Pending rewards remain pending after
    // the failed transaction because Soroban rolls back the invocation.
    let claim_error = distributor
        .try_claim_rewards(
            &user,
            &vault,
            &SorobanVec::from_array(&env, [0_u32]),
            &None::<Address>,
        )
        .unwrap_err();
    assert!(claim_error.is_err());
    assert!(
        distributor
            .get_pending_rewards(&user, &SorobanVec::from_array(&env, [0_u32]))
            .get(0)
            .unwrap()
            > 0
    );
}

#[test]
fn insurance_purchase_propagates_premium_transfer_errors_without_creating_policy() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();

    let admin = Address::generate(&env);
    let buyer = Address::generate(&env);
    let reserve_token = failing_token(&env);
    let insurance_id = env.register(ILInsurance, ());
    let insurance = ILInsuranceClient::new(&env, &insurance_id);
    insurance.initialize(&admin, &reserve_token);

    let purchase_error = insurance
        .try_purchase_insurance(
            &buyer,
            &100_000_i128,
            &7 * 24 * 60 * 60,
            &1_000_000_i128,
            &1_000_u32,
            &5_000_u32,
            &false,
            &reserve_token,
        )
        .unwrap_err();
    assert!(purchase_error.is_err());
    assert!(insurance.try_get_policy(&0).is_err());
}

#[test]
fn vault_deposit_propagates_first_token_transfer_error_without_minting_shares() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();

    let admin = Address::generate(&env);
    let user = Address::generate(&env);
    let treasury = Address::generate(&env);
    let token_a = failing_token(&env);
    let token_b = soroban_sdk::token::StellarAssetClient::new(
        &env,
        &env.register_stellar_asset_contract_v2(admin.clone())
            .address(),
    );
    let token_b_address = token_b.address.clone();
    let vault_id = env.register(YieldVault, ());
    let vault = YieldVaultClient::new(&env, &vault_id);

    vault.initialize(
        &admin,
        &Symbol::new(&env, "error-test-vault"),
        &token_a,
        &token_b_address,
        &Address::generate(&env),
        &1,
        &100,
        &50,
        &25,
        &treasury,
    );

    let deposit_error = vault.try_deposit(&user, &1_000, &1_000, &0).unwrap_err();
    assert!(deposit_error.is_err());
    assert_eq!(vault.get_metrics().total_shares, 0);
}
