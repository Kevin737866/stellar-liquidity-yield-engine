/**
 * Contract method ABI versions supported by the SDK clients.
 *
 * Integrators can inspect this metadata before wiring a keeper or dashboard to
 * a deployment and fail fast when a contract is newer than this SDK build.
 */

export type SupportedContractKind =
  | 'vault'
  | 'rebalancer'
  | 'governance'
  | 'rewardDistributor'
  | 'strategyRegistry';

export interface SupportedMethodVersions {
  readonly contract: SupportedContractKind;
  readonly contractVersion: number;
  readonly methods: Readonly<Record<string, number>>;
}

export const CONTRACT_ABI_VERSION = 1 as const;

function defineVersions(
  contract: SupportedContractKind,
  methodNames: readonly string[],
): SupportedMethodVersions {
  const methods: Record<string, number> = {};
  for (const method of methodNames) {
    methods[method] = CONTRACT_ABI_VERSION;
  }
  return Object.freeze({
    contract,
    contractVersion: CONTRACT_ABI_VERSION,
    methods: Object.freeze(methods),
  });
}

/** Frozen version metadata for every contract surface the SDK exposes. */
export const SUPPORTED_CONTRACT_METHOD_VERSIONS: Readonly<
  Record<SupportedContractKind, SupportedMethodVersions>
> = Object.freeze({
  vault: defineVersions('vault', [
    'deposit',
    'withdraw',
    'harvest',
    'get_storage_version',
    'get_vault_info',
    'get_metrics',
    'get_harvest_interval',
    'get_seconds_until_next_harvest',
    'can_harvest',
    'set_harvest_interval',
    'get_user_position',
    'get_apy',
    'get_tvl',
    'is_paused',
    'pause',
    'unpause',
  ]),
  rebalancer: defineVersions('rebalancer', [
    'create_strategy',
    'update_strategy',
    'analyze_rebalance_opportunities',
    'execute_rebalance',
    'get_strategies',
    'get_strategy',
    'get_history',
    'get_history_count',
    'get_current_allocations',
    'calculate_impermanent_loss',
    'simulate_rebalance',
    'pause',
    'unpause',
    'set_apy_keepers',
    'get_apy_keepers',
    'update_pool_apy',
    'get_pool_current_apy',
    'get_pool_apy_record',
    'register_known_pool',
    'unregister_known_pool',
    'is_known_pool',
    'get_known_pools',
    'set_max_apy_age',
    'get_max_apy_age',
    'is_apy_fresh',
  ]),
  governance: defineVersions('governance', [
    'get_proposal_events',
    'balance',
    'total_supply',
    'transfer',
    'delegate',
    'create_lock',
    'increase_lock',
    'extend_lock',
    'withdraw',
    'get_voting_power',
    'get_boosted_balance',
    'get_boost_multiplier',
    'get_lock_info',
    'stake',
    'unstake',
    'claim_rewards',
    'pending_rewards',
    'get_stake_balance',
    'claim_week',
    'get_claimable_fees',
    'get_total_fees_collected',
    'propose',
    'vote',
    'queue',
    'execute',
    'cancel',
    'get_proposal',
    'get_proposal_state',
    'has_quorum',
    'has_passed',
    'get_performance_fee',
    'get_withdrawal_fee',
    'get_rebalance_threshold',
    'get_insurance_reserve_target',
  ]),
  rewardDistributor: defineVersions('rewardDistributor', [
    'get_active_streams',
    'get_all_streams',
    'get_pending_rewards',
    'claim_rewards',
    'set_auto_compound',
    'get_auto_compound_config',
    'execute_auto_compound',
    'get_reward_history',
    'swap_tokens',
    'get_swap_quote',
    'emergency_withdraw',
    'get_reward_distribution_events',
  ]),
  strategyRegistry: defineVersions('strategyRegistry', ['get_active_strategies']),
});

export function getSupportedContractMethodVersions(
  contract: SupportedContractKind,
): SupportedMethodVersions {
  return SUPPORTED_CONTRACT_METHOD_VERSIONS[contract];
}

export function supportsContractMethodVersion(
  contract: SupportedContractKind,
  method: string,
  version: number = CONTRACT_ABI_VERSION,
): boolean {
  return SUPPORTED_CONTRACT_METHOD_VERSIONS[contract].methods[method] === version;
}
