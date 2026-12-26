//! Tests for the typed `treasury_rotated` event emitted when a queued
//! treasury rotation is committed.

use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    token::StellarAssetClient,
    Address, Env, Symbol, TryFromVal, Vec as SorobanVec,
};
use stellar_liquidity_yield_engine::{TreasuryRotatedEvent, YieldVault, YieldVaultClient};

fn main() {}

#[test]
fn test_treasury_rotation_event() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();

    let admin = Address::generate(&env);
    let initial_treasury = Address::generate(&env);
    let new_treasury = Address::generate(&env);
    let pool_id = Address::generate(&env);

    let token_a = env.register_stellar_asset_contract_v2(admin.clone());
    let token_b = env.register_stellar_asset_contract_v2(admin.clone());

    let vault_id = env.register_contract(None, YieldVault);
    let vault = YieldVaultClient::new(&env, &vault_id);

    vault.initialize(
        &admin,
        &Symbol::new(&env, "TestVault"),
        &token_a.address(),
        &token_b.address(),
        &pool_id,
        &1,
        &100,
        &50,
        &25,
        &initial_treasury,
    );

    let action_id = vault.propose_set_treasury(&admin, &new_treasury);

    // Wait out the timelock and execute the rotation.
    env.ledger().set_timestamp(vault.get_timelock_delay() + 1);
    vault.execute_pending_action(&admin, &action_id);

    let events = env.events().all();
    let rotated_topic = Symbol::new(&env, "treasury_rotated");
    let updated_topic = Symbol::new(&env, "treasury_updated");

    let mut rotated_events = SorobanVec::new(&env);
    let mut updated_count = 0u32;

    for (contract, topics, data) in events.iter() {
        if contract != &vault_id {
            continue;
        }
        let Some(topic_val) = topics.get(0) else {
            continue;
        };
        let Ok(topic) = Symbol::try_from_val(&env, &topic_val) else {
            continue;
        };
        if topic == rotated_topic {
            if let Ok(ev) = TreasuryRotatedEvent::try_from_val(&env, &data) {
                rotated_events.push_back(ev);
            }
        } else if topic == updated_topic {
            updated_count += 1;
        }
    }

    assert_eq!(
        rotated_events.len(),
        1,
        "exactly one treasury_rotated event expected"
    );
    let ev = rotated_events.get(0).unwrap();
    assert_eq!(ev.prior_treasury, initial_treasury);
    assert_eq!(ev.new_treasury, new_treasury);

    assert_eq!(
        updated_count, 0,
        "no legacy treasury_updated event expected"
    );
}
