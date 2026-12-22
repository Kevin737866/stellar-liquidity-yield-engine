#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Ledger, LedgerInfo},
    Address, Env, Symbol,
};
use stellar_liquidity_yield_engine::{EmergencyRecord, StellarLiquidityYieldEngine};

const FIXED_BASE_TIMESTAMP: u64 = 1_700_000_000;
const FIXED_BASE_SEQUENCE: u32 = 100_000;

fn set_fixed_ledger(env: &Env, timestamp: u64, sequence_number: u32) {
    env.ledger().set(LedgerInfo {
        timestamp,
        sequence_number,
        protocol_version: 22,
        network_id: [0; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 16,
        min_persistent_entry_ttl: 4096,
        max_entry_ttl: 6_312_000,
    });
}

fn advance_ledger(env: &Env, delta_seconds: u64, delta_sequences: u32) {
    let current = env.ledger().get();
    set_fixed_ledger(
        env,
        current.timestamp.saturating_add(delta_seconds),
        current.sequence_number.saturating_add(delta_sequences),
    );
}

#[test]
fn fixed_ledger_clock_is_deterministic_across_runs() {
    let run_once = || {
        let env = Env::default();
        set_fixed_ledger(&env, FIXED_BASE_TIMESTAMP, FIXED_BASE_SEQUENCE);

        let contract_id = env.register(StellarLiquidityYieldEngine, ());
        let admin = Address::generate(&env);
        let registry = Address::generate(&env);
        let distributor = Address::generate(&env);

        env.as_contract(&contract_id, || {
            StellarLiquidityYieldEngine::initialize(
                env.clone(),
                admin.clone(),
                registry,
                distributor,
            );
            StellarLiquidityYieldEngine::pause(env.clone(), admin.clone());
        });

        advance_ledger(&env, 3_600, 720);

        env.as_contract(&contract_id, || {
            StellarLiquidityYieldEngine::unpause(env.clone(), admin.clone());
            let first: EmergencyRecord =
                StellarLiquidityYieldEngine::get_emergency_record(env.clone(), 0);
            let second: EmergencyRecord =
                StellarLiquidityYieldEngine::get_emergency_record(env.clone(), 1);
            (
                first.action,
                first.timestamp,
                second.action,
                second.timestamp,
            )
        })
    };

    let first_run = run_once();
    let second_run = run_once();

    assert_eq!(first_run, second_run);
    assert_eq!(first_run.0, Symbol::new(&Env::default(), "pause"));
    assert_eq!(first_run.1, FIXED_BASE_TIMESTAMP);
    assert_eq!(first_run.2, Symbol::new(&Env::default(), "unpause"));
    assert_eq!(first_run.3, FIXED_BASE_TIMESTAMP + 3_600);
}

// Wire the three issue scenarios below once you paste the exact modules:
// 1. Harvest accrual under fixed ledger timestamps (t=0, before window, boundary, after).
// 2. Cooldown rejection before expiry and allowance at/after boundary.
// 3. Staleness checks (fresh vs. boundary vs. stale/expired).
