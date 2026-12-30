// Main exports for the Stellar Liquidity Yield Engine SDK

import { Address, Keypair } from 'stellar-sdk';
import { GovernanceSDK, type GovernanceContracts } from './governance';
import { VaultClient } from './vaultClient';
import { RebalancerClient } from './rebalancer';
import {
  DEFAULT_NETWORK,
  DEFAULT_NETWORK_ENDPOINTS,
  MAINNET_CONFIG,
  NetworkConfigError,
  TESTNET_CONFIG,
  contractsFromEnv,
  getNetworkPassphrase,
  requiredEnvContract,
  resolveNetworkConfig,
  selectNetworkConfig,
  type NetworkConfigErrorCode,
  type NetworkEndpointDefaults,
  type OptionalNetworkConfig,
  type SupportedNetwork,
} from './networkConfig';
import {
  resolveClientOptions,
  type SdkClientOptions,
} from './clientOptions';
import type { RebalancerClientOptions, VaultClientOptions } from './types';
export * from './keeperBackoff';
export * from './compatibility';
export * from './rpcTelemetry';
export * from './logRedaction';
export * from './errors';
export { getKeeperReadiness } from './keeperReadiness';
export type { KeeperReadinessOptions, KeeperReadinessReport, KeeperSigner } from './keeperReadiness';
export * from './clientOptions';
export * from './cacheInvalidation';
export * from './methodVersions';
export * from './types';
export { VaultClient } from './vaultClient';
export {
  RebalancerClient,
  DEFAULT_HISTORY_PAGE_SIZE,
  MAX_HISTORY_PAGE_SIZE,
} from './rebalancer';
export type { IterateHistoryOptions } from './rebalancer';
export { YieldCalculator } from './yieldCalculator';
export * from './insurance';
export * from './utils';
export {
  DEFAULT_NETWORK,
  DEFAULT_NETWORK_ENDPOINTS,
  MAINNET_CONFIG,
  NetworkConfigError,
  TESTNET_CONFIG,
  assertValidContractId,
  assertValidNetworkConfigContracts,
  contractsFromEnv,
  getNetworkPassphrase,
  isValidContractId,
  requiredEnvContract,
  resolveNetworkConfig,
  selectNetworkConfig,
  type NetworkConfigErrorCode,
  type NetworkEndpointDefaults,
  type OptionalNetworkConfig,
  type SupportedNetwork,
};

// Re-export commonly used types and classes for convenience
export {
  ArbitrageScanner,
  ArbitrageExecutor,
  ArbitrageOptimizer,
  HorizonVolatilitySource,
  realizedVolatilityBp,
  DEFAULT_POOL_CACHE_CAPACITY,
} from './arbitrage';
export type {
  VolatilitySource,
  VolatilityMetrics,
  PoolMetrics,
  Opportunity,
  RoundTripCostEstimate,
  RoundTripCostEstimator,
  OpportunityScanOptions,
} from './arbitrage';

// Issue #130: Strategy registry client for fetching active strategies.
// A dedicated on-chain registry contract is not yet deployed, so this client
// constructs sensible default strategies from the SDK's YieldStrategy type.
// When a real registry contract is available, replace `fetchActiveStrategies`
// with a contract call to `get_active_strategies`.
export { StrategyRegistryClient } from './strategyRegistryClient';

// Keeper write pacing: rate-limit transaction submissions to avoid throttling.
export { WriteRateLimiter } from './utils/rateLimiter';
export type { WriteRateLimiterOptions, WriteRateLimiterStats } from './utils/rateLimiter';

// RPC synchronization: ledger-head lag detection for keepers.
export {
  RpcLagMonitor,
  checkRpcLag,
  computeLedgerLag,
  classifyLag,
  formatLagMessage,
  DEFAULT_WARNING_LEDGERS,
  DEFAULT_CRITICAL_LEDGERS,
  LEDGER_CLOSE_TIME_SECONDS,
} from './rpcSync';
export type { RpcLagReport, RpcLagOptions, RpcLagThresholds, LagSeverity, LedgerHeadSource, RpcLagMonitorOptions } from './rpcSync';

export { ExecutionBudgetManager, STATE_KEY_EXECUTION_BUDGETS } from './keeperBudgets';
export type {
  ExecutionBudgetDecision,
  ExecutionBudgetSkipReason,
  ExecutionBudgetState,
  ExecutionBudgetUsage,
  StrategyBudget,
  StrategyExecutionBudgets,
} from './keeperBudgets';

// Keeper health metrics for ops monitoring.
export { KeeperMetrics, KEEPER_METRICS_PREFIX, } from './keeperMetrics';
export type {
  KeeperMetricsSnapshot,
  KeeperMetricsOptions,
  MetricSample,
  MetricType,
} from './keeperMetrics';
export type { RpcLagReport, RpcLagOptions, RpcLagThresholds, LagSeverity, LedgerHeadSource } from './rpcSync';

// Address-filtered contract event listener for off-chain keepers.
// Operators running multiple contracts can restrict a single listener to only
// the contract addresses they care about, eliminating noise from unrelated
// on-chain activity.
export {
  ContractEventListener,
  DEFAULT_PAGE_SIZE,
  EVENT_CURSOR_KEY,
  DEFAULT_MAX_EVENT_PAYLOAD_BYTES,
  MAX_REPLAY_LEDGERS,
  CursorExpiredError,
  ReplayRangeError,
  eventPayloadSizeBytes,
  isCursorExpiredError,
  classifyCursorExpiration,
  validateTopicPrefixes,
  matchesTopicPrefix,
  matchesAnyTopicPrefix,
} from './eventListener';
export type {
  PollResult,
  CursorExpirationReason,
  ReplayErrorCode,
  ReplayOptions,
  ReplayResult,
  EventSubscriptionHealth,
  SubscriptionHealthStatus,
  ListenerConfig,
  EventSource,
  GetEventsFilter,
  GetEventsRequest,
  GetEventsResponse,
  RawContractEvent,
  FilteredVaultEvent,
  FilteredRebalanceEvent,
  FilteredRewardEvent,
  UnknownContractEvent,
  KnownEventName,
  EventHandlerMap,
  EventHandler,
  RawEventHandler,
  CheckpointHandler,
  ListenerErrorEvent,
  ListenerState,
  ListenerStateTransitionReason,
  ListenerStateTransition,
  ListenerStateHandler,
} from './eventListener';

// Durable keeper state: checkpoints let a keeper resume exactly where it left
// off after a crash, a deploy, or an extended outage.
export {
  CHECKPOINT_VERSION,
  CheckpointError,
  FileCheckpointStore,
  MemoryCheckpointStore,
  createCheckpoint,
  createStateCheckpoint,
  isKeeperCheckpoint,
  normalizeCheckpoint,
} from './persistence';
export type { CheckpointStore, KeeperCheckpoint } from './persistence';

// Recovery planning after a failed contract upgrade. The operator runbook is
// docs/RUNBOOK_FAILED_UPGRADE.md; this is its machine-checkable triage step.
export {
  UpgradeRecoveryInputError,
  planUpgradeRecovery,
  formatUpgradeRecoveryPlan,
} from './upgradeRecovery';
export type {
  UpgradeFailurePhase,
  LiveContractCode,
  UpgradeRecoveryObservation,
  UpgradeRecoveryOutcome,
  UpgradeRecoveryPlan,
  RecoverySeverity,
  RecoveryStep,
} from './upgradeRecovery';
// Compatibility checks for contract storage migrations: run a captured storage
// fixture through a migration ladder before shipping the wasm. The operator
// procedure is docs/STORAGE_MIGRATION_COMPATIBILITY.md.
export {
  MigrationCompatibilityError,
  assertMigrationCompatible,
  checkMigrationCompatibility,
  formatMigrationCompatibilityReport,
  validateMigrationLadder,
} from './storageMigrationCompat';
export type {
  MigrationCompatibilityIssue,
  MigrationCompatibilityOptions,
  MigrationCompatibilityResult,
  MigrationIssueCode,
  MigrationStep,
  StorageFixture,
  StoredEntry,
} from './storageMigrationCompat';

// Scheduled rebalancing is driven by `AutoRebalancer.run()`, which applies the
// configured cron expression and cooldown; call it from your own scheduler.
export { AutoRebalancer } from './bots/autoRebalancer';
export type {
  AutoRebalancerOptions,
  RebalancerConfig,
  RebalancerState,
  RebalanceResult,
  SkippedActionLog,
} from './bots/autoRebalancer';

// Governance SDK exports
export {
  GovernanceSDK,
  ProposalState,
  GOVERNANCE_PAGE_SIZE,
  GOVERNANCE_MAX_PAGE_SIZE,
  paginateProposals,
  summarizeGovernanceParticipation,
  type GovernanceProposal,
  type SubmitTransactionOptions,
  type SubmittedTransaction,
  type ProposalPage,
  type CallData,
  type LockInfo,
  type FeeDistribution,
  type ProtocolParameters,
  type GovernanceContracts,
  type IterateProposalsOptions,
  type GovernanceClientRuntimeOptions,
  DEFAULT_GOVERNANCE_CONTRACTS,
  DEFAULT_TOKEN_DECIMALS,
  isContractConfigured,
  calculateVotingPower,
  calculateBoostMultiplier,
  formatVotingPower,
  formatAmount,
  parseStroops,
  formatBasisPoints,
  formatDuration,
  hasProposalPassed,
  getTimeUntilExpiry,
  GOVERNANCE_CONSTANTS
} from './governance';

// Migration checklist for protocol configuration changes. The operator
// procedure is docs/CONFIG_MIGRATION_CHECKLIST.md.
export {
  PROTOCOL_CONFIG_BOUNDS,
  buildConfigMigrationChecklist,
  validateProtocolConfig,
} from './configMigration';
export type {
  ConfigBound,
  ConfigChangeScope,
  ConfigMigrationChecklist,
  ConfigValueChange,
  ProtocolConfig,
  ProtocolConfigChangeRequest,
  ProtocolConfigField,
} from './configMigration';

// Utility functions
export function createVaultClient(
  vaultAddress: string | Address,
  networkOrOptions: SupportedNetwork | OptionalNetworkConfig | SdkClientOptions = DEFAULT_NETWORK,
  options: VaultClientOptions = {},
) {
  const resolved = resolveClientOptions(networkOrOptions);
  return new VaultClient(vaultAddress, resolved.networkConfig, {
    ...options,
    simulationSource: options.simulationSource ?? resolved.simulationSource,
    confirmationTimeoutMs:
      options.confirmationTimeoutMs ?? resolved.confirmationTimeoutMs,
    confirmationPollIntervalMs:
      options.confirmationPollIntervalMs ?? resolved.confirmationPollIntervalMs,
    telemetry: options.telemetry ?? resolved.telemetry,
    cacheInvalidation: options.cacheInvalidation ?? resolved.cache.onInvalidate,
  });
}

export function createRebalancerClient(
  networkOrOptions: SupportedNetwork | OptionalNetworkConfig | SdkClientOptions = DEFAULT_NETWORK,
  options: RebalancerClientOptions = {},
) {
  const resolved = resolveClientOptions(networkOrOptions);
  return new RebalancerClient(resolved.networkConfig, options.knownPoolIds ?? [], {
    ...options,
    confirmationTimeoutMs:
      options.confirmationTimeoutMs ?? resolved.confirmationTimeoutMs,
    confirmationPollIntervalMs:
      options.confirmationPollIntervalMs ?? resolved.confirmationPollIntervalMs,
    rpcHealthCheck: options.rpcHealthCheck ?? resolved.rpcHealthCheck,
    telemetry: options.telemetry ?? resolved.telemetry,
    cacheInvalidation: options.cacheInvalidation ?? resolved.cache.onInvalidate,
  });
}

export interface CreateGovernanceClientOptions
  extends Omit<SdkClientOptions, 'contracts' | 'keypair'> {
  /**
   * Optional signer for governance transactions. The client can be created
   * without one (read-only calls still work); call `setKeypair()` later or
   * pass the keypair here to enable signing.
   */
  keypair?: Keypair;
  /**
   * Contract IDs for the governance deployment. Anything omitted falls back to
   * `DEFAULT_GOVERNANCE_CONTRACTS`, which is read from `process.env`.
   *
   * Browser bundles cannot read server-side environment variables, so UI
   * callers must pass these explicitly.
   */
  contracts?: Partial<GovernanceContracts>;
}

export function createGovernanceClient(
  networkOrOptions: SupportedNetwork | CreateGovernanceClientOptions = DEFAULT_NETWORK,
  options: CreateGovernanceClientOptions = {},
): GovernanceSDK {
  const requested: CreateGovernanceClientOptions =
    typeof networkOrOptions === 'string'
      ? { ...options, network: networkOrOptions }
      : { ...networkOrOptions };
  const {
    contracts: governanceContracts,
    governanceContracts: explicitGovernanceContracts,
    keypair: requestedKeypair,
    ...networkOptions
  } = requested;
  const resolved = resolveClientOptions(networkOptions);
  const keypair = requestedKeypair ?? resolved.keypair;
  return new GovernanceSDK(
    resolved.networkConfig.sorobanRpcUrl,
    resolved.networkPassphrase,
    keypair,
    governanceContracts ?? explicitGovernanceContracts,
    {
      confirmationTimeoutMs: resolved.confirmationTimeoutMs,
      confirmationPollIntervalMs: resolved.confirmationPollIntervalMs,
      cacheInvalidation: resolved.cache.onInvalidate,
    },
  );
}

// SDK API compatibility: exported surface is covered by regression tests
// (see sdk/tests/apiCompatibility.test.ts) so that removing or renaming a
// public export is caught before a release ships.

// Version - single source of truth from package.json
export const VERSION: string = (() => {
  try {
    return require('../../package.json').version;
  } catch {
    try {
      return require('../package.json').version;
    } catch {
      return '0.1.0';
    }
  }
})();

// Event origin labels: contract events vs Horizon-style ledger events.
export {
  CONTRACT_EVENT_ORIGIN,
  LEDGER_EVENT_ORIGIN,
  toLedgerEvent,
  isLedgerEvent,
  isContractEvent,
} from './eventOrigin';
export type { EventOrigin, LedgerEvent } from './eventOrigin';

// Staged validation for contract upgrades: seven gates from preflight to
// closeout, so promotion is refused until the wasm is installed, simulated,
// exercised on a separate contract and approved. The operator procedure is
// docs/STAGED_UPGRADE_VALIDATION.md.
export {
  StagedUpgradeValidationError,
  WASM_HASH_PATTERN,
  assertStagedUpgradeReady,
  formatStagedUpgradePlan,
  planStagedUpgrade,
} from './stagedUpgrade';
export type {
  StagedUpgradeEvidence,
  StagedUpgradePlan,
  StagedUpgradeStage,
  StagedUpgradeStageId,
  StagedUpgradeStageStatus,
} from './stagedUpgrade';
export * from './networkPassphrase';
export * from './abort';
