//! Consumer-oriented tests demonstrating unambiguous parsing of `YieldVault`
//! analytics and fee events (`vault_deposit`, `vault_withdraw`, `vault_harvest`,
//! and `vault_fee` with `FeeKind`).

use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    token::StellarAssetClient,
    Address, Env, Symbol, TryFromVal,
};
use stellar_liquidity_yield_engine::{
    DepositAnalyticsEvent, FeeCollectedEvent, FeeKind, HarvestAnalyticsEvent,
    WithdrawAnalyticsEvent, YieldVault, YieldVaultClient,
};

fn main() {}

#[derive(Debug, Eq, PartialEq)]
enum ParsedVaultEvent {
    Deposit(DepositAnalyticsEvent),
    Withdraw(WithdrawAnalyticsEvent),
    Harvest(HarvestAnalyticsEvent),
    Fee(FeeCollectedEvent),
}

/// Example off-chain consumer parser that decodes `YieldVault` analytics and
/// fee events from raw Soroban event tuples `(contract, topics, data)`.
fn parse_vault_analytics_events(env: &Env, vault_id: &Address) -> Vec<ParsedVaultEvent> {
    let mut parsed = Vec::new();
    for (contract, topics, data) in env.events().all().iter() {
        if &contract != vault_id {
            continue;
        }
        let Some(first_topic) = topics.get(0) else {
            continue;
        };
        let Ok(topic_sym) = Symbol::try_from_val(env, &first_topic) else {
            continue;
        };

        if topic_sym == Symbol::new(env, "vault_deposit") {
            if let Ok(ev) = DepositAnalyticsEvent::try_from_val(env, &data) {
                parsed.push(ParsedVaultEvent::Deposit(ev));
            }
        } else if topic_sym == Symbol::new(env, "vault_withdraw") {
            if let Ok(ev) = WithdrawAnalyticsEvent::try_from_val(env, &data) {
                parsed.push(ParsedVaultEvent::Withdraw(ev));
            }
        } else if topic_sym == Symbol::new(env, "vault_harvest") {
            if let Ok(ev) = HarvestAnalyticsEvent::try_from_val(env, &data) {
                parsed.push(ParsedVaultEvent::Harvest(ev));
            }
        } else if topic_sym == Symbol::new(env, "vault_fee") {
            if let Ok(ev) = FeeCollectedEvent::try_from_val(env, &data) {
                parsed.push(ParsedVaultEvent::Fee(ev));
            }
        }
    }
    parsed
}

#[test]
fn off_chain_consumer_distinguishes_deposit_withdraw_harvest_and_fee_events() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let treasury = Address::generate(&env);
    let user = Address::generate(&env);
    let keeper = Address::generate(&env);
    let pool_id = Address::generate(&env);

    let token_a = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let token_b = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let vault_id = env.register_contract(None, YieldVault);
    let client = YieldVaultClient::new(&env, &vault_id);

    // Initialize vault with 1% performance fee, 0.5% harvest fee, 0.25% withdrawal fee
    client.initialize(
        &admin,
        &pool_id,
        &token_a,
        &token_b,
        &100u32,
        &50u32,
        &25u32,
        &treasury,
    );
    // Enable 1% deposit fee
    client.set_deposit_fee_bps(&admin, &100u32);

    // Mint tokens to user
    let sac_a = StellarAssetClient::new(&env, &token_a);
    let sac_b = StellarAssetClient::new(&env, &token_b);
    sac_a.mint(&user, &1_000_000);
    sac_b.mint(&user, &1_000_000);

    // 1. Deposit
    env.ledger().set_timestamp(100);
    let shares = client.deposit(&user, &100_000, &100_000, &0);
    let deposit_events = parse_vault_analytics_events(&env, &vault_id);
    assert!(deposit_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Deposit(ev)
            if ev.user == user
                && ev.gross_a == 100_000
                && ev.gross_b == 100_000
                && ev.net_a == 99_000
                && ev.net_b == 99_000
                && ev.shares == shares
                && ev.timestamp == 100
    )));
    assert!(deposit_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Fee(ev)
            if ev.fee_kind == FeeKind::Deposit
                && ev.payer == user
                && ev.treasury == treasury
                && ev.fee_a == 1_000
                && ev.fee_b == 1_000
    )));

    // 2. Harvest (mint rewards to vault first so harvest has rewards to compound)
    sac_a.mint(&vault_id, &10_000);
    sac_b.mint(&vault_id, &10_000);
    env.ledger().set_timestamp(200);
    client.harvest(&keeper);
    let harvest_events = parse_vault_analytics_events(&env, &vault_id);
    assert!(harvest_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Harvest(ev) if ev.caller == keeper && ev.timestamp == 200
    )));
    assert!(harvest_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Fee(ev) if ev.fee_kind == FeeKind::Harvest && ev.payer == keeper
    )));

    // 3. Withdraw
    env.ledger().set_timestamp(300);
    client.withdraw(&user, &shares, &0, &0);
    let withdraw_events = parse_vault_analytics_events(&env, &vault_id);
    assert!(withdraw_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Withdraw(ev)
            if ev.user == user && ev.shares == shares && ev.timestamp == 300
    )));
    assert!(withdraw_events.iter().any(|e| matches!(
        e,
        ParsedVaultEvent::Fee(ev) if ev.fee_kind == FeeKind::Withdraw && ev.payer == user
    )));
}
