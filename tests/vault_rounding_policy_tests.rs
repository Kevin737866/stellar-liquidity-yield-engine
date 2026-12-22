//! Rounding-policy tests for `YieldVault` share accounting (Issue #226).
//!
//! Share minting and redemption both truncate towards zero, so every rounding
//! remainder stays in the vault and accrues to existing holders. These tests
//! lock in that policy:
//!
//! - the policy is documented next to the math it governs;
//! - repeated deposit/withdraw cycles keep `total_shares` exactly conserved,
//!   never reduce the vault's balances or share price, and never let the
//!   cycling user recover more than they put in;
//! - the drift per cycle is bounded (it does not compound), and
//! - when every holder exits, no shares and no token balances are stranded.

use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{Address, Env, Symbol};
use stellar_liquidity_yield_engine::{YieldVault, YieldVaultClient};

/// Deploy a zero-fee vault so share math is not obscured by fee rounding.
struct Fixture<'a> {
    vault: YieldVaultClient<'a>,
    token_a: TokenClient<'a>,
    token_b: TokenClient<'a>,
    token_a_admin: StellarAssetClient<'a>,
    token_b_admin: StellarAssetClient<'a>,
    vault_addr: Address,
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
        &Symbol::new(env, "RoundVault"),
        &token_a.address(),
        &token_b.address(),
        &Address::generate(env),
        &1,
        &0,
        &0,
        &0,
        &treasury,
    );

    Fixture {
        vault,
        token_a: TokenClient::new(env, &token_a.address()),
        token_b: TokenClient::new(env, &token_b.address()),
        token_a_admin,
        token_b_admin,
        vault_addr,
    }
}

fn combined_balance(fixture: &Fixture, who: &Address) -> i128 {
    fixture.token_a.balance(who) + fixture.token_b.balance(who)
}

#[test]
fn rounding_policy_is_documented_next_to_the_share_math() {
    let source = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/yield_vault.rs"),
    )
    .expect("read src/yield_vault.rs");

    for helper in ["fn shares_for_deposit", "fn amounts_for_withdraw"] {
        let at = source
            .find(helper)
            .unwrap_or_else(|| panic!("{helper} is missing"));
        let documented = &source[at.saturating_sub(1_800)..at];
        assert!(
            documented.contains("# Rounding policy"),
            "{helper} must carry a rounding-policy section"
        );
        assert!(
            documented.contains("truncates towards zero"),
            "{helper} must state the truncation direction"
        );
    }
}

#[test]
fn repeated_deposit_withdraw_cycles_do_not_drift() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);

    let anchor = Address::generate(&env);
    let cycler = Address::generate(&env);
    fixture.token_a_admin.mint(&anchor, &1_000_000);
    fixture.token_b_admin.mint(&anchor, &1_000_000);
    fixture.token_a_admin.mint(&cycler, &1_000);

    // Anchor the share price just above 1 so every cycle truncates.
    fixture.vault.deposit(&anchor, &1_000_000, &1_000_000, &0);
    fixture.token_a_admin.mint(&fixture.vault_addr, &1_000);
    fixture.token_b_admin.mint(&fixture.vault_addr, &1_000);
    env.ledger().set_timestamp(1_000);
    fixture.vault.harvest(&anchor);

    let metrics = fixture.vault.get_metrics();
    let anchored_shares = metrics.total_shares;
    assert_eq!(anchored_shares, 2_000_000);
    assert_eq!(metrics.total_amount_a, 1_001_000);

    let mut previous_vault_value = metrics.total_amount_a + metrics.total_amount_b;
    let start_user_value = combined_balance(&fixture, &cycler);
    let mut previous_user_value = start_user_value;

    const CYCLES: i128 = 25;
    for cycle in 0..CYCLES {
        let shares = fixture.vault.deposit(&cycler, &3, &0, &0);
        assert!(shares > 0, "cycle {cycle} minted no shares");
        fixture.vault.withdraw(&cycler, &shares, &0, &0);

        let metrics = fixture.vault.get_metrics();
        assert_eq!(
            metrics.total_shares, anchored_shares,
            "cycle {cycle} changed total_shares"
        );

        let vault_value = metrics.total_amount_a + metrics.total_amount_b;
        assert!(
            vault_value >= previous_vault_value,
            "cycle {cycle} shrank the vault"
        );
        previous_vault_value = vault_value;

        let user_value = combined_balance(&fixture, &cycler);
        assert!(
            user_value <= previous_user_value,
            "cycle {cycle} created value for the cycler"
        );
        assert!(
            previous_user_value - user_value <= 2,
            "cycle {cycle} lost more than the documented truncation bound"
        );
        previous_user_value = user_value;

        assert_eq!(fixture.vault.get_user_position(&cycler).shares, 0);
    }

    let total_drift = start_user_value - previous_user_value;
    assert!(
        total_drift <= 2 * CYCLES,
        "drift compounded across cycles: {total_drift} > {}",
        2 * CYCLES
    );
    // The anchor is untouched by the cycler's rounding losses.
    assert_eq!(
        fixture.vault.get_user_position(&anchor).shares,
        anchored_shares
    );
}

#[test]
fn full_exits_leave_no_shares_or_balances_stranded() {
    let env = Env::default();
    env.mock_all_auths_allowing_non_root_auth();
    let fixture = setup(&env);

    let first = Address::generate(&env);
    let second = Address::generate(&env);
    fixture.token_a_admin.mint(&first, &10);
    fixture.token_b_admin.mint(&first, &10);
    fixture.token_a_admin.mint(&second, &10);
    fixture.token_b_admin.mint(&second, &10);

    // Indivisible deposits plus a harvest leave a remainder on the first exit.
    // Shares are minted per unit of combined value, so 3+3 mints 6 shares and
    // 4+4 mints 8.
    let first_shares = fixture.vault.deposit(&first, &3, &3, &0);
    let second_shares = fixture.vault.deposit(&second, &4, &4, &0);
    assert_eq!((first_shares, second_shares), (6, 8));

    fixture.token_a_admin.mint(&fixture.vault_addr, &1_000);
    fixture.token_b_admin.mint(&fixture.vault_addr, &1_000);
    env.ledger().set_timestamp(1_000);
    fixture.vault.harvest(&first);

    let before = fixture.vault.get_metrics();
    assert_eq!(before.total_amount_a, 1_007);
    assert_eq!(before.total_amount_b, 1_007);

    let (first_a, first_b) = fixture.vault.withdraw(&first, &first_shares, &0, &0);
    let (second_a, second_b) = fixture.vault.withdraw(&second, &second_shares, &0, &0);

    assert_eq!(first_a + second_a, before.total_amount_a);
    assert_eq!(first_b + second_b, before.total_amount_b);

    let after = fixture.vault.get_metrics();
    assert_eq!(after.total_shares, 0);
    assert_eq!(after.total_amount_a, 0);
    assert_eq!(after.total_amount_b, 0);
    assert_eq!(fixture.token_a.balance(&fixture.vault_addr), 0);
    assert_eq!(fixture.token_b.balance(&fixture.vault_addr), 0);
}
