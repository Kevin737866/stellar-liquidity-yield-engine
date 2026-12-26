//! Focused coverage for operator-configurable pause reason catalogs.

use soroban_sdk::{testutils::Address as _, Address, Env, String, Vec};
use stellar_liquidity_yield_engine::{
    PauseReason, RebalanceEngine, RebalanceEngineClient, StellarLiquidityYieldEngine,
    StellarLiquidityYieldEngineClient,
};

fn reason(env: &Env, code: u32, label: &str) -> PauseReason {
    PauseReason {
        code,
        label: String::from_str(env, label),
    }
}

#[test]
fn rebalance_engine_requires_catalog_reason_and_clears_it_on_unpause() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(RebalanceEngine, ());
    let client = RebalanceEngineClient::new(&env, &id);
    client.initialize(&admin);

    let mut catalog = Vec::new(&env);
    catalog.push_back(reason(&env, 7, "oracle_failure"));
    catalog.push_back(reason(&env, 9, "scheduled_maintenance"));
    client.set_pause_reason_catalog(&admin, &catalog);
    assert_eq!(client.get_pause_reason_catalog(), catalog);

    assert!(client.try_pause_with_reason(&admin, &99).is_err());
    assert!(!client.is_paused());
    assert_eq!(client.get_pause_reason(), None);

    client.pause_with_reason(&admin, &7);
    assert!(client.is_paused());
    assert_eq!(
        client.get_pause_reason(),
        Some(reason(&env, 7, "oracle_failure"))
    );

    client.unpause(&admin);
    assert!(!client.is_paused());
    assert_eq!(client.get_pause_reason(), None);
}

#[test]
fn engine_rejects_invalid_catalog_entries_and_preserves_legacy_pause() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let id = env.register(StellarLiquidityYieldEngine, ());
    let client = StellarLiquidityYieldEngineClient::new(&env, &id);
    client.initialize(&admin, &Address::generate(&env), &Address::generate(&env));

    let mut duplicate = Vec::new(&env);
    duplicate.push_back(reason(&env, 1, "security"));
    duplicate.push_back(reason(&env, 1, "other"));
    assert!(client
        .try_set_pause_reason_catalog(&admin, &duplicate)
        .is_err());

    let mut empty_label = Vec::new(&env);
    empty_label.push_back(reason(&env, 2, ""));
    assert!(client
        .try_set_pause_reason_catalog(&admin, &empty_label)
        .is_err());

    client.pause(&admin);
    assert!(client.is_paused());
    assert_eq!(client.get_pause_reason(), None);
    client.unpause(&admin);
}
