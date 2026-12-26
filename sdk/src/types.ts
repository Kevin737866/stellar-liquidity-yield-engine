import { Address, Transaction } from "stellar-sdk";
import type { RpcHealthCheckOptions } from './utils/transaction';

// Vault Types
export interface VaultInfo {
  name: string;
  tokenA: Address;
  tokenB: Address;
  poolId: Address;
  strategyId: number;
  feeRate: number; // Basis points (100 = 1%)
  harvestFee: number; // Basis points
  withdrawalFee: number; // Basis points
}

export interface UserPosition {
  shares: bigint;
  lastHarvest: number;
  depositedAmountA: bigint;
  depositedAmountB: bigint;
}

export interface VaultMetrics {
  totalShares: bigint;
  totalAmountA: bigint;
  totalAmountB: bigint;
  apy: number; // Basis points
  tvl: bigint; // Total Value Locked in USD (scaled)
  lastHarvest: number;
}

export interface DepositParams {
  amountA: bigint;
  amountB: bigint;
  minShares: bigint;
}

export interface WithdrawParams {
  shares: bigint;
  minAmountA: bigint;
  minAmountB: bigint;
}

// Rebalance Engine Types
export interface PoolAllocation {
  poolId: Address;
  tokenA: Address;
  tokenB: Address;
  allocationPercent: number; // Basis points (10000 = 100%)
  targetApy: number; // Basis points
  currentApy: number; // Basis points
  impermanentLossRisk: number; // Basis points
}

export interface RebalanceStrategy {
  strategyId: number;
  name: string;
  riskLevel: number; // 1=Conservative, 2=Balanced, 3=Aggressive
  minApyThreshold: number; // Basis points
  maxIlRisk: number; // Basis points
  rebalanceFrequency: number; // Seconds
  allocations: PoolAllocation[];
}

export interface RebalanceProposal {
  fromPool: Address;
  toPool: Address;
  amountA: bigint;
  amountB: bigint;
  expectedApyImprovement: number; // Basis points
  estimatedGasCost: bigint;
  timestamp: number;
  /**
   * Human-readable explanation of why this target vault was selected.
   * Issue #277: set by the analyser when it builds the proposal so callers
   * can surface the rationale in a UI without re-deriving it.
   */
  selectionReason?: string;
  // Projected IL exposure of the strategy after the move, in basis points.
  postRebalanceIlBps: number;
}

export interface RebalanceHistory {
  timestamp: number;
  fromPool: Address;
  toPool: Address;
  amountMoved: bigint;
  apyBefore: number;
  apyAfter: number;
  success: boolean;
  /**
   * When success is false, the reason the proposal was rejected.
   * Issue #275: recorded so operators can audit why a rebalance was skipped.
   */
  rejectionReason?: string;
}

export interface PoolApyRecord {
  apyBps: number;
  updatedAt: number;
  updatedBy: string;
}

// Reward Distributor Types
export interface RewardToken {
  tokenAddress: Address;
  symbol: string;
  decimals: number;
  weight: number; // Weight for distribution (basis points)
}

export interface RewardDistribution {
  vaultAddress: Address;
  totalRewards: Map<Address, bigint>; // token_address -> amount
  distributionTimestamp: number;
  merkleRoot: Buffer;
}

export interface UserRewardClaim {
  user: Address;
  vaultAddress: Address;
  rewards: Map<Address, bigint>; // token_address -> amount
  proof: Buffer[];
  claimed: boolean;
  claimTimestamp: number;
}

export interface RewardConfig {
  distributionFrequency: number; // Seconds between distributions
  claimDeadline: number; // Seconds after distribution when claims expire
  feeRate: number; // Fee rate for claiming rewards (basis points)
  minRewardAmount: bigint; // Minimum amount to claim
}

// Strategy Registry Types
export interface YieldStrategy {
  strategyId: number;
  name: string;
  description: string;
  creator: Address;
  riskLevel: number; // 1=Conservative, 2=Balanced, 3=Aggressive
  minInvestment: bigint;
  maxInvestment: bigint;
  feeStructure: FeeStructure;
  performanceHistory: PerformanceRecord[];
  isActive: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FeeStructure {
  managementFee: number; // Annual fee in basis points
  performanceFee: number; // Performance fee in basis points
  depositFee: number; // Deposit fee in basis points
  withdrawalFee: number; // Withdrawal fee in basis points
}

export interface PerformanceRecord {
  timestamp: number;
  totalValue: bigint;
  netApy: number; // Net APY after fees
  volatility: number; // Volatility measure in basis points
  sharpeRatio: number; // Sharpe ratio scaled by 10000
}

export interface StrategyParameters {
  targetTokens: Address[];
  allocationWeights: number[]; // Corresponding weights in basis points
  rebalanceThreshold: number; // Rebalance when allocation deviates by this much
  impermanentLossLimit: number; // Maximum acceptable IL in basis points
  minApyTarget: number; // Minimum APY target in basis points
}

export interface StrategyApproval {
  strategyId: number;
  approvedBy: Address;
  approvedAt: number;
  approvalType: number; // 1=Initial, 2=Update, 3=Removal
  comments: string;
}

// Pool and Market Types
export interface PoolInfo {
  id: Address;
  tokenA: Address;
  tokenB: Address;
  reserveA: bigint;
  reserveB: bigint;
  totalLiquidity: bigint;
  feeRate: number;
  apy: number;
  volume24h: bigint;
}

export interface TokenInfo {
  address: Address;
  symbol: string;
  name: string;
  decimals: number;
  price: number; // USD price
}

export interface PriceData {
  tokenA: number;
  tokenB: number;
  timestamp: number;
}

// Calculation Types
export interface ImpermanentLossData {
  currentPriceRatio: number;
  initialPriceRatio: number;
  ilPercent: number;
  timeElapsed: number;
}

export interface ApyProjection {
  projectedApy: number;
  confidence: number; // 0-100
  timeHorizon: number; // Days
  factors: string[];
}

export interface FeeRevenue {
  harvestFees: bigint;
  withdrawalFees: bigint;
  managementFees: bigint;
  performanceFees: bigint;
  totalFees: bigint;
}

/**
 * Assumptions used when annualizing the displayed yield-farming metrics.
 *
 * The calculator uses a simple 365-day annualization of the current daily
 * fee and reward rates. It does not model compounding, price changes, or
 * changes to liquidity, volume, fees, or reward emissions.
 */
export interface YieldAnnualization {
  /** Number of calendar days used for one year of annualization. */
  daysPerYear: 365;
  /** The displayed APYs are simple annualized rates, not compounded returns. */
  compounding: false;
  /** Length of the caller-supplied reporting interval, in days. */
  periodDays: number;
}

/** Annualized fee and reward metrics for a liquidity position. */
export interface YieldFarmingMetrics {
  /** Annualized trading-fee yield in basis points. */
  baseApy: number;
  /** Annualized token-reward yield in basis points. */
  rewardApy: number;
  /** Sum of `baseApy` and `rewardApy`, in basis points. */
  totalApy: number;
  /** Reward amount implied by each reward rate over one 24-hour day. */
  dailyRewards: Map<Address, bigint>;
  /** Assumptions that should be shown alongside the displayed APYs. */
  annualization: YieldAnnualization;
}

// Arbitrage Strategy Types
export interface ArbitrageThresholds {
  minApyDelta: number; // Minimum APY difference to trigger rebalance (basis points)
  maxIlTolerance: number; // Maximum acceptable IL (basis points)
  cooldownPeriod: number; // Seconds between rebalances per vault
  lastRebalanceTime: number; // Timestamp of last rebalance
}

export interface RiskAssessment {
  poolId: Address;
  impermanentLossRisk: number; // Basis points
  estimatedSlippage: number; // Basis points
  volatilityScore: number; // 0-100
  /** Position-size multiplier in basis points. Range: 5000–10000; 10000 = full size. */
  positionSizeMultiplierBps: number;
  circuitBreakerTriggered: boolean;
  timestamp: number;
}

export interface VolatilityMetrics {
  priceCorrelation: number; // -10000 to 10000 (percentage)
  volatility24h: number; // Basis points
  volatility7d: number; // Basis points
}

export interface ArbitrageOpportunity {
  poolId: Address;
  currentApy: number; // Basis points
  projectedApy: number; // Basis points after rebalance
  ilRisk: number; // Basis points
  netProfit: bigint; // In native token units
  apyDelta: number; // Difference in basis points
  recommended: boolean;
  /**
   * Human-readable explanation of why this vault was selected as the target.
   * Issue #277.
   */
  selectionReason?: string;
}

export interface RebalanceResult {
  timestamp: number;
  success: boolean;
  opportunity?: ArbitrageOpportunity;
  profit?: bigint;
  message: string;
  /**
   * When success is false, the reason the proposal was rejected or skipped.
   * Issue #275: persisted alongside the execution record for auditability.
   */
  rejectionReason?: string;
}

// Transaction Types
export interface TransactionOptions {
  gasLimit?: number;
  gasPrice?: number;
  /** Transaction validity window in seconds (passed to `TransactionBuilder.setTimeout`). */
  timeout?: number;
  skipConfirmation?: boolean;
  /**
   * Opt in to checking the Soroban RPC endpoint before submitting. If the
   * endpoint is unhealthy or does not respond before the timeout, submission
   * is aborted. Omitting this option preserves the existing behavior.
   */
  rpcHealthCheck?: RpcHealthCheckOptions;
  /** Cancels waiting for confirmation (#398). Does not cancel a transaction already submitted. */
  signal?: AbortSignal;
  /** Maximum time in milliseconds to poll RPC for transaction confirmation. */
  confirmationTimeoutMs?: number;
  /** Delay in milliseconds between `getTransaction` confirmation polls. */
  confirmationPollIntervalMs?: number;
}

// Vault Client Options
export interface VaultClientOptions {
  /**
   * Cancels this client's RPC calls (#398). Once aborted, new RPC calls and confirmation waits
   * throw an AbortError. Calls already in flight are not cancelled.
   */
  signal?: AbortSignal;
  /**
   * Public key of the account used as the source for read-only
   * `simulateTransaction` queries (e.g. the caller's own address).
   * Defaults to a freshly generated test account.
   */
  simulationSource?: string;
  /** Default confirmation polling timeout in milliseconds for write calls (default: 30,000 ms). */
  confirmationTimeoutMs?: number;
  /** Default delay in milliseconds between confirmation polls (default: 1,000 ms). */
  confirmationPollIntervalMs?: number;
  /** Called once per Soroban RPC call with its timing and outcome (#415). */
  telemetry?: import('./rpcTelemetry').RpcTelemetryHook;
}

/** Client-wide defaults for RebalancerClient write operations. */
export interface RebalancerClientOptions {
  /** Default confirmation polling timeout in milliseconds (default: 30,000 ms). */
  confirmationTimeoutMs?: number;
  /** Default delay in milliseconds between confirmation polls (default: 1,000 ms). */
  confirmationPollIntervalMs?: number;
  /** Opt in to checking the RPC endpoint before every submission. */
  rpcHealthCheck?: RpcHealthCheckOptions;
}

/** Canonical transaction lifecycle states surfaced by SDK write methods. */
export type TransactionStatus =
  | 'SUCCESS'
  | 'FAILED'
  | 'NOT_FOUND'
  | 'PENDING'
  | 'DUPLICATE'
  | 'TRY_AGAIN_LATER'
  | 'ERROR'
  | 'TIMEOUT';

/**
 * Metadata extracted from Soroban send/get-transaction RPC responses.
 *
 * Every field is optional because not every RPC response includes every value
 * (for example send responses do not carry an inclusion ledger). XDR fields
 * are base64 strings so they remain JSON-safe for logs and telemetry.
 */
export interface TransactionMetadata {
  status?: string;
  ledger?: number;
  createdAt?: number;
  applicationOrder?: number;
  feeBump?: boolean;
  fee?: string;
  feeCharged?: string;
  baseFee?: string;
  maxFee?: string;
  /** Source account paying the fee for a fee-bump envelope. */
  feeSource?: string;
  /** Fee paid by the inner transaction of a fee-bump envelope, in stroops. */
  innerFee?: string;
  /** Source account of the inner transaction of a fee-bump envelope. */
  innerSource?: string;
  /** Operation count of the inner transaction of a fee-bump envelope. */
  innerOperationCount?: number;
  /** Operation count declared by the transaction envelope. */
  operationCount?: number;
  envelopeXdr?: string;
  resultXdr?: string;
  resultMetaXdr?: string;
  errorResultXdr?: string;
  returnValueXdr?: string;
  latestLedger?: number;
  latestLedgerCloseTime?: number;
  diagnostics?: unknown[];
  [key: string]: unknown;
}

export interface TransactionResult {
  hash: string;
  success: boolean;
  gasUsed: number;
  error?: string;
  events?: any[];
  /** Ledger that included the transaction, when confirmation was awaited. */
  ledger?: number;
  /** Final or submission status reported by the RPC. */
  status?: TransactionStatus | string;
  /** Total fee charged in stroops, when available. */
  fee?: string;
  feeCharged?: string;
  /** Base fee declared by the network, when available. */
  baseFee?: string;
  /** Maximum fee declared by the transaction envelope, when available. */
  maxFee?: string;
  /** True when the submitted transaction is a fee-bump envelope. */
  feeBump?: boolean;
  /** Source account paying the fee for a fee-bump transaction. */
  feeSource?: string;
  /** Fee paid by the inner transaction in a fee-bump envelope. */
  innerFee?: string;
  envelopeXdr?: string;
  resultXdr?: string;
  resultMetaXdr?: string;
  /** Raw contract return value and its base64 XDR representation. */
  returnValue?: unknown;
  returnValueXdr?: string;
  /** Explicit timeout metadata for bounded confirmation polling. */
  timedOut?: boolean;
  timeoutMs?: number;
  /** Ledger close time and application order reported by RPC, when available. */
  createdAt?: number;
  applicationOrder?: number;
  latestLedger?: number;
  /** Machine-readable failure code (e.g. CONFIRMATION_TIMEOUT). */
  code?: string;
  /** Normalized transaction metadata for logging and telemetry. */
  metadata?: TransactionMetadata;
}

// Configuration Types
export interface NetworkConfig {
  network: "testnet" | "mainnet" | "futurenet";
  horizonUrl: string;
  sorobanRpcUrl: string;
  /**
   * Deployed contract IDs (C-strings) for the engine contracts.
   *
   * These are plain strings rather than `stellar-sdk` `Address` instances:
   * `new Contract(id)` accepts a string, `Contract.fromAddress` is not used
   * here, and an unconfigured deployment legitimately has no ID yet. Clients
   * treat an empty string as "not configured" instead of constructing a
   * placeholder `Address`, which is what previously forced callers to cast
   * their config with `as NetworkConfig`.
   */
  contracts: {
    yieldEngine: string;
    rewardDistributor: string;
    rebalanceEngine: string;
    strategyRegistry: string;
  };
}

/**
 * Async wallet signer, e.g. a Freighter-backed signer.
 *
 * Passed anywhere the SDK accepts `Keypair | TransactionSigner`. The SDK
 * detects the shape by the presence of `signTransaction`, so a `Keypair`
 * never has to implement this interface.
 */
export interface TransactionSigner {
  /** Resolve the signer's account address. */
  getPublicKey(): Promise<string>;
  /**
   * Optional: report the network passphrase the wallet is configured for.
   *
   * When present, `VaultClient`/`RebalancerClient` and `guardWalletSigner`
   * compare it with the passphrase they are about to sign for and refuse to
   * request a signature on a mismatch. Wallets that cannot report their
   * network simply omit this method.
   */
  getNetworkPassphrase?(): Promise<string | null | undefined>;
  /** Sign `transaction` for `networkPassphrase` and return the signed tx. */
  signTransaction(
    transaction: Transaction,
    networkPassphrase: string,
  ): Promise<Transaction>;
}

export type VaultClientConfig = Pick<
  NetworkConfig,
  "network" | "sorobanRpcUrl"
>;

export interface VaultConfig {
  vaultAddress: Address;
  tokenA: Address;
  tokenB: Address;
  slippageTolerance: number; // Basis points
  minLiquidity: bigint;
  maxSlippage: number; // Basis points
}

// Error Types
export interface DomainErrorDetails {
  cause?: unknown;
  contract?: string;
  contractErrorCode?: number;
  contractErrorName?: string;
}

export class VaultError extends Error {
  readonly cause?: unknown;
  readonly contract?: string;
  readonly contractErrorCode?: number;
  readonly contractErrorName?: string;

  constructor(
    message: string,
    public code?: string,
    details: DomainErrorDetails = {},
  ) {
    super(message);
    this.name = "VaultError";
    this.cause = details.cause;
    this.contract = details.contract;
    this.contractErrorCode = details.contractErrorCode;
    this.contractErrorName = details.contractErrorName;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class RebalanceError extends Error {
  readonly cause?: unknown;
  readonly contract?: string;
  readonly contractErrorCode?: number;
  readonly contractErrorName?: string;

  constructor(
    message: string,
    public code?: string,
    details: DomainErrorDetails = {},
  ) {
    super(message);
    this.name = "RebalanceError";
    this.cause = details.cause;
    this.contract = details.contract;
    this.contractErrorCode = details.contractErrorCode;
    this.contractErrorName = details.contractErrorName;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class RewardError extends Error {
  readonly cause?: unknown;
  readonly contract?: string;
  readonly contractErrorCode?: number;
  readonly contractErrorName?: string;

  constructor(
    message: string,
    public code?: string,
    details: DomainErrorDetails = {},
  ) {
    super(message);
    this.name = "RewardError";
    this.cause = details.cause;
    this.contract = details.contract;
    this.contractErrorCode = details.contractErrorCode;
    this.contractErrorName = details.contractErrorName;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class StrategyError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "StrategyError";
  }
}

// Utility Types
export type RiskLevel = "conservative" | "balanced" | "aggressive";
export type ApprovalType = "initial" | "update" | "removal";

export interface TimeInterval {
  start: number;
  end: number;
}

export interface PaginationOptions {
  limit?: number;
  offset?: number;
  order?: "asc" | "desc";
}

// Performance History Types (Issue #128)

/**
 * A snapshot of vault performance at a point in time, derived from harvest
 * events. Used by `VaultClient.getPerformanceHistory()`.
 */
export interface PerformanceSnapshot {
  /** Unix timestamp (seconds) when the snapshot was recorded */
  timestamp: number;
  /** APY in basis points at the time of the snapshot */
  apy: number;
  /** Total value locked at the time of the snapshot */
  tvl: bigint;
  /** Amount harvested in this event (in smallest token units) */
  harvestAmount: bigint;
}

/**
 * A single raw harvest event returned by `VaultClient.getHarvestHistory()`.
 */
export interface HarvestEvent {
  /** Unix timestamp (seconds) of the harvest */
  timestamp: number;
  /** Total rewards collected during this harvest */
  rewardsHarvested: bigint;
  /** Gas units consumed by this harvest transaction */
  gasUsed: number;
  /** Transaction hash of the harvest */
  txHash: string;
}

/**
 * An impermanent loss snapshot derived from on-chain price data.
 * Returned by `VaultClient.getILHistory()`.
 */
export interface ILSnapshot {
  /** Unix timestamp (seconds) of the measurement */
  timestamp: number;
  /** IL as a percentage (negative means loss) */
  ilPercent: number;
  /** Token B / Token A price ratio at this point in time */
  priceRatio: number;
}

/**
 * Aggregate harvest efficiency metrics computed by
 * `YieldCalculator.calculateHarvestEfficiency()`.
 */
export interface HarvestEfficiencyMetrics {
  /** Sum of all rewards harvested across all events */
  totalRewards: bigint;
  /** Sum of all gas used across all harvest events */
  totalGas: number;
  /**
   * Ratio of rewards to gas cost. Higher is better.
   * Computed as: Number(totalRewards) / totalGas (or 0 when totalGas === 0)
   */
  efficiencyRatio: number;
  /** Average gas consumed per individual harvest */
  avgGasPerHarvest: number;
}

/**
 * Pause reason categories for vault and rebalance engine pause events.
 * These help monitors and dashboards understand why a system was paused.
 */
/**
 * Pause reason categories for vault and rebalance engine pause events.
 * These help monitors and dashboards understand why a system was paused.
 */
export type PauseReason =
  | 'security' // Security concern detected (exploit, suspicious activity)
  | 'circuit_breaker' // Circuit breaker triggered (high volatility, large slippage)
  | 'slippage_protection' // Price deviation exceeded threshold
  | 'maintenance' // Scheduled maintenance or upgrade
  | 'governance' // Governance decision or protocol vote
  | 'liquidity_issue' // Insufficient liquidity in pool
  | 'emergency' // Emergency situation requiring immediate pause
  | 'manual'; // Manual administrative pause

// Event Types
export interface VaultEvent {
  type: "deposit" | "withdraw" | "harvest" | "pause" | "unpause";
  vault: Address;
  user?: Address;
  amount?: bigint;
  timestamp: number;
  data?: any;
  /** Reason for pause/unpause events */
  reason?: PauseReason;
  /** Additional context about the pause reason */
  reasonDetails?: string;
}

export interface RebalanceEvent {
  type: "proposal" | "execution" | "failure" | "pause" | "unpause";
  strategy: number;
  fromPool?: Address;
  toPool?: Address;
  amount?: bigint;
  timestamp: number;
  data?: any;
  /** Reason for pause/unpause events */
  reason?: PauseReason;
  /** Additional context about the pause reason */
  reasonDetails?: string;
}

export interface RewardEvent {
  type: "distribution" | "claim" | "expiry";
  vault: Address;
  user?: Address;
  amount?: bigint;
  timestamp: number;
  data?: any;
}
