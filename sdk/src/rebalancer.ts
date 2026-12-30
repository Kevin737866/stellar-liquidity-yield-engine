import { EventEmitter } from 'events';
import {
  Address,
  Contract,
  Keypair,
  SorobanRpc,
  Transaction,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  xdr,
  nativeToScVal,
  scValToNative,
} from "stellar-sdk";
import {
  RebalanceStrategy,
  RebalanceProposal,
  RebalanceHistory,
  PoolAllocation,
  PoolApyRecord,
  TransactionOptions,
  TransactionResult,
  TransactionSigner,
  RebalanceError,
  NetworkConfig,
  PauseReason,
  RebalanceEvent,
  RebalancerClientOptions,
} from "./types";
import { assertWalletMatches, readWalletContext } from "./utils/walletGuard";
import {
  checkRpcHealth,
  confirmTransactionWithResult,
  DEFAULT_CONFIRMATION_POLL_INTERVAL_MS,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
  validateConfirmationTiming,
} from "./utils/transaction";
import { TransactionIntentCoordinator } from "./utils/transactionIntent";
import { buildTransactionResult, xdrToBase64 } from "./utils/transactionMetadata";
import { parseContractError } from "./errors";
import { getKeeperReadiness, type KeeperReadinessOptions, type KeeperReadinessReport } from "./keeperReadiness";
import {
  DEFAULT_QUERY_MAX_PAGE_SIZE,
  collectItems,
  collectPages,
  paginateContractQuery,
  type CollectedPages,
  type IteratedPage,
} from "./utils/paginate";
import { instrumentRpcServer } from "./rpcTelemetry";
import {
  isResolvedNetworkConfig,
  resolveClientOptions,
  type SdkClientOptions,
} from "./clientOptions";
import { assertValidContractId } from "./networkConfig";
import {
  CacheInvalidationHub,
  createCacheInvalidationEvent,
  type CacheInvalidationHook,
} from "./cacheInvalidation";
import {
  getSupportedContractMethodVersions,
  supportsContractMethodVersion,
  type SupportedMethodVersions,
} from "./methodVersions";
import {
  addressArg,
  simulationReturnValue,
  u32Arg,
  u64Arg,
  i128Arg,
  vecArg,
  structArg,
  symbolArg,
} from "./utils/soroban";

/** Default page size used when walking rebalance history (#419). */
export const DEFAULT_HISTORY_PAGE_SIZE = 100;

/**
 * Largest history page the rebalance contract accepts.
 *
 * `getHistoryPage` rejects limits above this with `INVALID_PAGINATION`, so the
 * shared iterator clamps to it instead of sending a request the contract would
 * refuse.
 */
export const MAX_HISTORY_PAGE_SIZE = 1000;

/**
 * Options for walking the full rebalance history (#419).
 *
 * These are the paging options of {@link paginateContractQuery} minus the ones
 * that do not apply to this contract entrypoint (the fetcher and the mode are
 * fixed).
 */
export interface IterateHistoryOptions {
  /** Entries requested per contract call. Clamped to {@link MAX_HISTORY_PAGE_SIZE}. */
  pageSize?: number;
  /** Stop after this many pages; the result reports `complete: false`. */
  maxPages?: number;
  /** Stop once at least this many entries have been read. */
  maxItems?: number;
  /** Cancellation signal, checked before every page is requested. */
  signal?: AbortSignal;
}

function wrapRebalanceFailure(
  error: unknown,
  message: string,
  code: string,
): RebalanceError {
  const detail = error instanceof Error ? error.message : String(error);
  const contractError = parseContractError(error, "RebalanceError");
  return new RebalanceError(`${message}: ${detail}`, code, {
    cause: error,
    contract: contractError?.contract,
    contractErrorCode: contractError?.code,
    contractErrorName: contractError?.name,
  });
}

export class RebalancerClient extends EventEmitter {
  private contract: Contract;
  private server: SorobanRpc.Server;
  private networkConfig: NetworkConfig;
  private knownPoolIds: Set<string>;
  private readonly rebalanceContractId: string;
  private readonly confirmationTimeoutMs: number;
  private readonly confirmationPollIntervalMs: number;
  private readonly defaultRpcHealthCheck?: RebalancerClientOptions["rpcHealthCheck"];
  private intentCoordinator = new TransactionIntentCoordinator();
  private readonly cacheInvalidation: CacheInvalidationHub;

  constructor(
    networkConfigOrOptions: NetworkConfig | SdkClientOptions,
    knownPoolIdsOrOptions: string[] | RebalancerClientOptions = [],
    options: RebalancerClientOptions = {},
  ) {
    super();
    let networkConfig: NetworkConfig;
    if (isResolvedNetworkConfig(networkConfigOrOptions)) {
      networkConfig = networkConfigOrOptions as NetworkConfig;
    } else {
      networkConfig = resolveClientOptions(networkConfigOrOptions as SdkClientOptions)
        .networkConfig;
    }

    let knownPoolIds: string[] = [];
    let clientOptions: RebalancerClientOptions = {};
    if (Array.isArray(knownPoolIdsOrOptions)) {
      knownPoolIds = knownPoolIdsOrOptions;
    } else if (knownPoolIdsOrOptions) {
      clientOptions = knownPoolIdsOrOptions;
    }
    clientOptions = { ...clientOptions, ...options };
    knownPoolIds = knownPoolIds.length > 0 ? knownPoolIds : clientOptions.knownPoolIds ?? [];

    const rebalanceEngineId = networkConfig.contracts?.rebalanceEngine?.trim();
    if (!rebalanceEngineId) {
      throw new RebalanceError(
        "Missing rebalanceEngine contract ID in network configuration",
        "MISSING_CONTRACT_ID",
      );
    }
    const validatedRebalanceEngineId = assertValidContractId(
      rebalanceEngineId,
      "rebalanceEngine contract ID",
    );
    const confirmationTimeoutMs =
      clientOptions.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
    const confirmationPollIntervalMs =
      clientOptions.confirmationPollIntervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
    validateConfirmationTiming(confirmationTimeoutMs, confirmationPollIntervalMs);

    this.rebalanceContractId = validatedRebalanceEngineId;
    this.contract = new Contract(validatedRebalanceEngineId);
    this.server = instrumentRpcServer(
      new SorobanRpc.Server(networkConfig.sorobanRpcUrl),
      clientOptions.telemetry,
    );
    this.networkConfig = networkConfig;
    this.knownPoolIds = new Set(knownPoolIds);
    this.confirmationTimeoutMs = confirmationTimeoutMs;
    this.confirmationPollIntervalMs = confirmationPollIntervalMs;
    this.defaultRpcHealthCheck = clientOptions.rpcHealthCheck;
    this.cacheInvalidation = new CacheInvalidationHub(clientOptions.cacheInvalidation);
  }

  /** Register a hook invoked after every successful rebalancer write. */
  onCacheInvalidate(hook: CacheInvalidationHook): () => void {
    return this.cacheInvalidation.onInvalidate(hook);
  }

  /** Contract method versions understood by this client build. */
  getSupportedMethodVersions(): SupportedMethodVersions {
    return getSupportedContractMethodVersions("rebalancer");
  }

  /** Whether this client supports a contract method at the requested version. */
  supportsMethodVersion(method: string, version: number = 1): boolean {
    return supportsContractMethodVersion("rebalancer", method, version);
  }

  setKnownPoolIds(poolIds: string[]): void {
    this.knownPoolIds = new Set(poolIds);
  }

  /**
   * Report whether this client has a healthy RPC endpoint and usable keeper
   * signer. Pass `skipRpcCheck` for a configuration-only probe.
   */
  async getKeeperReadiness(
    signer?: Keypair | TransactionSigner,
    options: KeeperReadinessOptions = {},
  ): Promise<KeeperReadinessReport> {
    return getKeeperReadiness(this.server, signer, options);
  }

  private validateKnownPools(allocations: PoolAllocation[]): void {
    if (this.knownPoolIds.size === 0) {
      return;
    }

    for (const allocation of allocations) {
      if (!this.knownPoolIds.has(allocation.poolId.toString())) {
        throw new RebalanceError(
          `Unknown pool reference: ${allocation.poolId.toString()}`,
          "UNKNOWN_POOL",
        );
      }
    }
  }

  /**
   * Create a new rebalance strategy
   */
  async createStrategy(
    adminKeyPair: any,
    name: string,
    riskLevel: number,
    minApyThreshold: number,
    maxIlRisk: number,
    rebalanceFrequency: number,
    allocations: PoolAllocation[],
    options?: TransactionOptions,
  ): Promise<TransactionResult & { strategyId: number }> {
    this.validateKnownPools(allocations);

    try {
      const account = await this.server.getAccount(adminKeyPair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "create_strategy",
            addressArg(adminKeyPair.publicKey()),
            symbolArg(name),
            u32Arg(riskLevel),
            u32Arg(minApyThreshold),
            u32Arg(maxIlRisk),
            u64Arg(rebalanceFrequency),
            this.formatAllocations(allocations),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      // A Stellar Keypair is signed *by the transaction*: `tx.sign(keypair)`.
      // `Keypair.sign()` itself takes a Buffer of bytes, not a Transaction.
      tx.sign(adminKeyPair as Keypair);
      const signedTx = tx;
      const result = await this.submitTransaction(
        "create_strategy",
        adminKeyPair.publicKey(),
        { name, riskLevel, minApyThreshold, maxIlRisk, rebalanceFrequency, allocations },
        signedTx,
        options,
      );
      const strategyId = result.success && result.returnValue
        ? Number(scValToNative(result.returnValue as xdr.ScVal))
        : 0;
      const transactionResult = { ...result, strategyId };
      if (result.success) {
        await this.notifyCacheInvalidated("create_strategy", transactionResult, {
          strategyId,
          name,
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Create strategy failed", "CREATE_STRATEGY_ERROR");
    }
  }

  /**
   * Update an existing strategy
   */
  async updateStrategy(
    adminKeyPair: any,
    strategyId: number,
    name: string,
    riskLevel: number,
    minApyThreshold: number,
    maxIlRisk: number,
    rebalanceFrequency: number,
    allocations: PoolAllocation[],
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    this.validateKnownPools(allocations);

    try {
      const account = await this.server.getAccount(adminKeyPair.publicKey());

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "update_strategy",
            addressArg(adminKeyPair.publicKey()),
            u32Arg(strategyId),
            symbolArg(name),
            u32Arg(riskLevel),
            u32Arg(minApyThreshold),
            u32Arg(maxIlRisk),
            u64Arg(rebalanceFrequency),
            this.formatAllocations(allocations),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      // A Stellar Keypair is signed *by the transaction*: `tx.sign(keypair)`.
      // `Keypair.sign()` itself takes a Buffer of bytes, not a Transaction.
      tx.sign(adminKeyPair as Keypair);
      const signedTx = tx;
      const result = await this.submitTransaction(
        "update_strategy",
        adminKeyPair.publicKey(),
        {
          strategyId,
          name,
          riskLevel,
          minApyThreshold,
          maxIlRisk,
          rebalanceFrequency,
          allocations,
        },
        signedTx,
        options,
      );
      if (result.success) {
        await this.notifyCacheInvalidated("update_strategy", result, {
          strategyId,
          name,
        });
      }
      return result;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Update strategy failed", "UPDATE_STRATEGY_ERROR");
    }
  }

  /**
   * Analyze rebalance opportunities for a strategy
   */
  async analyzeRebalanceOpportunities(
    strategyId: number,
  ): Promise<RebalanceProposal[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call(
              "analyze_rebalance_opportunities",
              u32Arg(strategyId),
            ),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to analyze rebalance opportunities: ${result.error}`);
      }

      return this.parseRebalanceProposals(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Analysis failed", "ANALYSIS_ERROR");
    }
  }

  /**
   * Execute a rebalance proposal.
   *
   * Accepts either a Stellar `Keypair` or an async wallet `TransactionSigner`
   * (e.g. Freighter). Both paths build the `execute_rebalance` call, sign it
   * for the configured network, and submit it to the RPC node.
   */
  async executeRebalance(
    userKeyPair: Keypair | TransactionSigner,
    proposal: RebalanceProposal,
    options?: TransactionOptions,
  ): Promise<TransactionResult & { executed: boolean }> {
    try {
      if (!userKeyPair) {
        throw new RebalanceError(
          "A keypair or wallet signer is required to execute a rebalance",
          "SIGNER_REQUIRED",
        );
      }

      const usesWalletSigner =
        typeof (userKeyPair as TransactionSigner).signTransaction ===
        "function";

      const publicKey = usesWalletSigner
        ? await (userKeyPair as TransactionSigner).getPublicKey()
        : (userKeyPair as Keypair).publicKey();

      const account = await this.server.getAccount(publicKey);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "execute_rebalance",
            addressArg(publicKey),
            this.formatRebalanceProposal(proposal),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      let signedTx: Transaction;
      if (usesWalletSigner) {
        signedTx = await (userKeyPair as TransactionSigner).signTransaction(
          tx,
          this.getNetworkPassphrase(),
        );
      } else {
        tx.sign(userKeyPair as Keypair);
        signedTx = tx;
      }

      const result = await this.submitTransaction(
        "execute_rebalance",
        publicKey,
        { proposal },
        signedTx,
        options,
      );
      const executed =
        result.success && result.returnValue
          ? Boolean(scValToNative(result.returnValue as xdr.ScVal))
          : false;
      const transactionResult = { ...result, executed };
      if (result.success && executed) {
        await this.notifyCacheInvalidated("execute_rebalance", transactionResult, {
          fromPool: proposal.fromPool.toString(),
          toPool: proposal.toPool.toString(),
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Execute rebalance failed", "EXECUTE_ERROR");
    }
  }

  /**
   * Get all strategies
   */
  async getStrategies(): Promise<RebalanceStrategy[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("get_strategies"))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get strategies: ${result.error}`);
      }

      return this.parseStrategies(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get strategies", "GET_STRATEGIES_ERROR");
    }
  }

  /**
   * Get specific strategy
   */
  async getStrategy(strategyId: number): Promise<RebalanceStrategy> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call("get_strategy", u32Arg(strategyId)),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get strategy: ${result.error}`);
      }

      return this.parseStrategy(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get strategy", "GET_STRATEGY_ERROR");
    }
  }

  /**
   * Get rebalance history
   */
  async getHistory(limit: number = 100): Promise<RebalanceHistory[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("get_history", u32Arg(limit)))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get history: ${result.error}`);
      }

      return this.parseHistory(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get history", "GET_HISTORY_ERROR");
    }
  }

  /**
   * Fetch one bounded page of rebalance history in chronological order.
   * `offset` is the zero-based index of the first history entry.
   */
  async getHistoryPage(limit: number = 100, offset: number = 0): Promise<RebalanceHistory[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      throw new RebalanceError('History page limit must be an integer between 1 and 1000', 'INVALID_PAGINATION');
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 0xffff_ffff) {
      throw new RebalanceError('History page offset must be a u32 integer', 'INVALID_PAGINATION');
    }

    try {
      const result: any = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call(
              'get_history_paginated',
              nativeToScVal(limit, { type: 'u32' }),
              nativeToScVal(offset, { type: 'u32' }),
            ),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get history page: ${result.error}`);
      }

      return this.parseHistory(simulationReturnValue(result));
    } catch (error: any) {
      if (error instanceof RebalanceError && error.code === 'INVALID_PAGINATION') throw error;
      throw wrapRebalanceFailure(error, 'Failed to get history page', 'GET_HISTORY_PAGE_ERROR');
    }
  }

  /** Return the total number of rebalance history entries for pagination UI. */
  async getHistoryCount(): Promise<number> {
    try {
      const result: any = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call('get_history_count'))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get history count: ${result.error}`);
      }

      const count = Number(scValToNative(simulationReturnValue(result)));
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new Error('Contract returned an invalid history count');
      }
      return count;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, 'Failed to get history count', 'GET_HISTORY_COUNT_ERROR');
    }
  }

  /**
   * Iterate the full rebalance history through the shared pagination iterator
   * (#419), page by page, in chronological order.
   *
   * This is the replacement for hand-written
   * `for (offset = 0; offset < total; offset += pageSize)` loops: termination,
   * short pages and a source that stops advancing are all handled once, in
   * {@link paginateContractQuery}, and the contract is read through the same
   * `get_history_paginated` entrypoint as {@link getHistoryPage}.
   *
   * `getHistoryPage` and `getHistoryCount` are unchanged, so existing callers
   * keep working; this simply composes them.
   *
   * ```ts
   * for await (const page of client.iterateHistory({ pageSize: 50 })) {
   *   render(page.items);        // page.items is RebalanceHistory[]
   * }
   *
   * const history = await client.getAllHistory({ maxItems: 500 });
   * ```
   *
   * Boundary behavior: `pageSize` is clamped to the contract's u32 limit, and
   * `maxPages` / `maxItems` stop the iteration early. Use
   * {@link getAllHistoryPage} when the caller must know whether the result was
   * complete rather than truncated.
   *
   * Failure behavior: invalid pagination options throw `PaginationError` before
   * any RPC call; an RPC or contract failure surfaces as the usual
   * `RebalanceError` with code `GET_HISTORY_PAGE_ERROR`.
   */
  iterateHistory(
    options: IterateHistoryOptions = {},
  ): AsyncIterable<IteratedPage<RebalanceHistory>> {
    const { pageSize = DEFAULT_HISTORY_PAGE_SIZE, ...rest } = options;

    return paginateContractQuery<RebalanceHistory>({
      ...rest,
      mode: 'offset',
      pageSize,
      // The contract takes a u32 limit and offset, so a page size above the
      // ceiling is clamped here rather than being rejected by the contract.
      maxPageSize: Math.min(DEFAULT_QUERY_MAX_PAGE_SIZE, MAX_HISTORY_PAGE_SIZE),
      fetchPage: async ({ limit, cursor }) => {
        const offset = Number(cursor);
        const items = await this.getHistoryPage(limit, offset);
        return { items, hasMore: items.length >= limit };
      },
    });
  }

  /**
   * Read the rebalance history through the shared pagination iterator and
   * report whether the result is complete (#419).
   *
   * Unlike {@link getHistory}, which returns the most recent `limit` entries,
   * this walks every page. Use the returned `complete` flag instead of
   * assuming the history was read in full.
   *
   * ```ts
   * const page = await client.getAllHistoryPage({ pageSize: 100 });
   * if (!page.complete) console.warn(`stopped early (${page.stoppedBy})`);
   * ```
   *
   * @throws {PaginationError} for invalid options, a stalled cursor, or an
   *   aborted signal; {@link RebalanceError} for RPC/contract failures.
   */
  async getAllHistoryPage(
    options: IterateHistoryOptions = {},
  ): Promise<CollectedPages<RebalanceHistory>> {
    return collectPages(this.iterateHistory(options));
  }

  /**
   * Read every rebalance history entry through the shared pagination iterator
   * (#419), bounded by the same options as {@link iterateHistory}.
   *
   * Prefer {@link getAllHistoryPage} when the caller needs to distinguish a
   * complete result from one truncated by `maxPages` or `maxItems`.
   */
  async getAllHistory(
    options: IterateHistoryOptions = {},
  ): Promise<RebalanceHistory[]> {
    return collectItems(this.iterateHistory(options));
  }

  /**
   * Get current allocations for a strategy
   */
  async getCurrentAllocations(strategyId: number): Promise<PoolAllocation[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call(
              "get_current_allocations",
              u32Arg(strategyId),
            ),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get current allocations: ${result.error}`);
      }

      return this.parseAllocations(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get allocations", "GET_ALLOCATIONS_ERROR");
    }
  }

  /**
   * Calculate impermanent loss for a pool
   */
  async calculateImpermanentLoss(
    poolId: Address,
    priceRatio: number,
    initialPriceRatio: number,
  ): Promise<number> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call(
              "calculate_impermanent_loss",
              addressArg(poolId),
              i128Arg(priceRatio),
              i128Arg(initialPriceRatio),
            ),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to calculate impermanent loss: ${result.error}`);
      }

      return Number(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "IL calculation failed", "IL_CALCULATION_ERROR");
    }
  }

  /**
   * Simulate rebalance before execution
   *
   * @param maxShiftPercent - Issue #274: cap each rebalance to this percentage
   *   (1–100) of the total position so liquidity moves gradually. Omit or
   *   pass 100 to retain the previous all-or-nothing behaviour.
   */
  async simulateRebalance(
    strategyId: number,
    currentAllocations: PoolAllocation[],
    marketConditions: any,
    maxShiftPercent: number = 100
  ): Promise<{
    proposals: RebalanceProposal[];
    expectedApyImprovement: number;
    estimatedGasCost: bigint;
    riskAssessment: number;
  }> {
    try {
      const rawProposals = await this.analyzeRebalanceOpportunities(strategyId);

      // Issue #274: scale each proposal's amounts down to the allowed shift
      // fraction so a single cycle never moves more than `maxShiftPercent`% of
      // the position.
      const shiftFraction = Math.min(Math.max(maxShiftPercent, 1), 100);
      const proposals: RebalanceProposal[] = rawProposals.map((p) => ({
        ...p,
        amountA: (p.amountA * BigInt(shiftFraction)) / 100n,
        amountB: (p.amountB * BigInt(shiftFraction)) / 100n,
      }));

      // Calculate expected APY improvement
      let totalApyImprovement = 0;
      for (const proposal of proposals) {
        totalApyImprovement += proposal.expectedApyImprovement;
      }

      // Estimate total gas cost
      let totalGasCost = 0n;
      for (const proposal of proposals) {
        totalGasCost += proposal.estimatedGasCost;
      }

      // Assess risk based on IL and market volatility
      const riskAssessment = this.calculateRiskAssessment(
        proposals,
        marketConditions,
      );

      return {
        proposals,
        expectedApyImprovement:
          totalApyImprovement / Math.max(proposals.length, 1),
        estimatedGasCost: totalGasCost,
        riskAssessment,
      };
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Simulation failed", "SIMULATION_ERROR");
    }
  }

  /**
   * Pause rebalance engine (admin only)
   * @param adminKeyPair - Admin keypair for signing
   * @param reason - Reason for the pause (e.g., 'security', 'circuit_breaker', 'maintenance')
   * @param reasonDetails - Additional context about the pause reason
   * @param options - Transaction options
   */
  async pause(
    adminKeyPair: any,
    reason?: PauseReason,
    reasonDetails?: string,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call("pause", addressArg(publicKey)),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "pause",
        publicKey,
        { reason, reasonDetails },
        signedTx,
        options,
      );

      if (transactionResult.success && reason) {
        this.emitPauseEvent(reason, reasonDetails);
      }
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("pause", transactionResult, { reason });
      }

      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Pause failed", "PAUSE_ERROR");
    }
  }

  /**
   * Unpause rebalance engine (admin only)
   */
  async unpause(
    adminKeyPair: any,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call("unpause", addressArg(publicKey)),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "unpause",
        publicKey,
        {},
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("unpause", transactionResult);
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Unpause failed", "UNPAUSE_ERROR");
    }
  }

  /** Manage dedicated APY oracle keepers. Admin-only setter; keepers may publish data without admin privileges. */
  async setApyKeepers(
    adminKeyPair: Keypair | TransactionSigner,
    keepers: string[],
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "set_apy_keepers",
            addressArg(publicKey),
            vecArg(keepers.map((keeper) => addressArg(keeper))),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "set_apy_keepers",
        publicKey,
        { keepers },
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("set_apy_keepers", transactionResult, {
          keeperCount: keepers.length,
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Set APY keepers failed", "SET_APY_KEEPERS_ERROR");
    }
  }

  async getApyKeepers(): Promise<string[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("get_apy_keepers"))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get APY keepers: ${result.error}`);
      }

      const data = scValToNative(simulationReturnValue(result)) as string[];
      return Array.isArray(data) ? data : [];
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get APY keepers", "GET_APY_KEEPERS_ERROR");
    }
  }

  async updatePoolApy(
    keeperKeyPair: Keypair | TransactionSigner,
    poolId: Address | string,
    apyBps: number,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    if (!Number.isInteger(apyBps) || apyBps < 0 || apyBps > 1_000_000) {
      throw new RebalanceError(
        `Invalid APY observation: ${apyBps} (must be an integer between 0 and 1000000 bps)`,
        "INVALID_APY_OBSERVATION",
      );
    }

    try {
      const publicKey = await this.resolvePublicKey(keeperKeyPair);
      const account = await this.server.getAccount(publicKey);
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "update_pool_apy",
            addressArg(publicKey),
            addressArg(poolId),
            u32Arg(apyBps),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(keeperKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "update_pool_apy",
        publicKey,
        { poolId: poolId.toString(), apyBps },
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("update_pool_apy", transactionResult, {
          poolId: poolId.toString(),
          apyBps,
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Update pool APY failed", "UPDATE_POOL_APY_ERROR");
    }
  }

  async getPoolCurrentApy(poolId: Address | string): Promise<number> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call("get_pool_current_apy", addressArg(poolId)),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get pool APY: ${result.error}`);
      }

      return Number(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get pool APY", "GET_POOL_APY_ERROR");
    }
  }

  async getPoolApyRecord(
    poolId: Address | string,
  ): Promise<PoolApyRecord | null> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(
            this.contract.call("get_pool_apy_record", addressArg(poolId)),
          )
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get pool APY record: ${result.error}`);
      }

      const record = scValToNative(simulationReturnValue(result)) as any;
      if (!record) {
        return null;
      }

      return {
        apyBps: Number(record.apy_bps),
        updatedAt: Number(record.updated_at),
        updatedBy: new Address(record.updated_by).toString(),
      };
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get pool APY record", "GET_POOL_APY_RECORD_ERROR");
    }
  }

  async registerKnownPool(
    adminKeyPair: Keypair | TransactionSigner,
    poolId: Address | string,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "register_known_pool",
            addressArg(publicKey),
            addressArg(poolId),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "register_known_pool",
        publicKey,
        { poolId: poolId.toString() },
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("register_known_pool", transactionResult, {
          poolId: poolId.toString(),
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Register known pool failed", "REGISTER_KNOWN_POOL_ERROR");
    }
  }

  async unregisterKnownPool(
    adminKeyPair: Keypair | TransactionSigner,
    poolId: Address | string,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "unregister_known_pool",
            addressArg(publicKey),
            addressArg(poolId),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "unregister_known_pool",
        publicKey,
        { poolId: poolId.toString() },
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("unregister_known_pool", transactionResult, {
          poolId: poolId.toString(),
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Unregister known pool failed", "UNREGISTER_KNOWN_POOL_ERROR");
    }
  }

  async isKnownPool(poolId: Address | string): Promise<boolean> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("is_known_pool", addressArg(poolId)))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to check known pool: ${result.error}`);
      }

      return Boolean(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to check known pool", "IS_KNOWN_POOL_ERROR");
    }
  }

  async getKnownPools(): Promise<string[]> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("get_known_pools"))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get known pools: ${result.error}`);
      }

      const pools = scValToNative(simulationReturnValue(result)) as any[];
      return Array.isArray(pools) ? pools.map((pool) => pool.toString()) : [];
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Failed to get known pools", "GET_KNOWN_POOLS_ERROR");
    }
  }

  async setMaxApyAge(
    adminKeyPair: Keypair | TransactionSigner,
    maxAge: number,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    try {
      const publicKey = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(publicKey);
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase(),
      })
        .addOperation(
          this.contract.call(
            "set_max_apy_age",
            addressArg(publicKey),
            u64Arg(maxAge),
          ),
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signTransaction(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        "set_max_apy_age",
        publicKey,
        { maxAge },
        signedTx,
        options,
      );
      if (transactionResult.success) {
        await this.notifyCacheInvalidated("set_max_apy_age", transactionResult, {
          maxAge,
        });
      }
      return transactionResult;
    } catch (error: any) {
      throw wrapRebalanceFailure(error, "Set max APY age failed", "SET_MAX_APY_AGE_ERROR");
    }
  }

  async getMaxApyAge(): Promise<number> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("get_max_apy_age"))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to get max APY age: ${result.error}`);
      }

      return Number(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapRebalanceFailure(
        error,
        "Failed to get max APY age",
        "GET_MAX_APY_AGE_ERROR",
      );
    }
  }

  async isApyFresh(poolId: Address | string): Promise<boolean> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.server.getAccount(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          ),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase(),
          },
        )
          .addOperation(this.contract.call("is_apy_fresh", addressArg(poolId)))
          .setTimeout(30)
          .build(),
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(`Failed to check APY freshness: ${result.error}`);
      }

      const returnValue =
        (result as any).result?.returnValue ?? (result as any).result?.retval;
      if (returnValue === undefined) {
        throw new Error("Failed to check APY freshness");
      }
      return Boolean(scValToNative(returnValue));
    } catch (error: any) {
      throw wrapRebalanceFailure(
        error,
        "Freshness check failed",
        "FRESHNESS_CHECK_ERROR",
      );
    }
  }

  private async notifyCacheInvalidated(
    operation: string,
    result: TransactionResult,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.cacheInvalidation.notify(
      createCacheInvalidationEvent("rebalancer", operation, {
        contractId: this.rebalanceContractId,
        transactionHash: result.hash,
        ledger: (result as { ledger?: number }).ledger,
        metadata,
      }),
    );
  }

  /**
   * Emit a pause event with reason for monitoring and dashboards
   */
  private emitPauseEvent(reason: PauseReason, reasonDetails?: string): void {
    const event: RebalanceEvent = {
      type: 'pause',
      strategy: 0, // Default strategy ID, can be overridden if needed
      timestamp: Math.floor(Date.now() / 1000),
      reason,
      reasonDetails
    };
    this.emit('pause', event);
    this.emit('rebalanceEvent', event);
  }

  /**
   * Emit an unpause event for monitoring and dashboards
   */
  private emitUnpauseEvent(): void {
    const event: RebalanceEvent = {
      type: 'unpause',
      strategy: 0, // Default strategy ID
      timestamp: Math.floor(Date.now() / 1000)
    };
    this.emit('unpause', event);
    this.emit('rebalanceEvent', event);
  }

  private async submitTransaction(
    operation: string,
    signer: string,
    args: unknown,
    transaction: Transaction,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    const timeoutMs = options?.confirmationTimeoutMs ?? this.confirmationTimeoutMs;
    const pollIntervalMs =
      options?.confirmationPollIntervalMs ?? this.confirmationPollIntervalMs;
    validateConfirmationTiming(timeoutMs, pollIntervalMs);

    const intent = {
      contractId: this.contract.address().toString(),
      operation,
      signer,
      args,
    };

    return this.intentCoordinator.run(intent, async () => {
      const healthCheck = options?.rpcHealthCheck ?? this.defaultRpcHealthCheck;
      if (healthCheck) {
        await checkRpcHealth(this.server, healthCheck);
      }

      const sendResult = await this.server.sendTransaction(transaction);
      const status = sendResult.status as string;

      if (sendResult.status === 'ERROR') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: false,
          status,
          error: xdrToBase64(sendResult.errorResult) ?? 'Transaction submission failed',
        });
      }

      if (status === 'TRY_AGAIN_LATER') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: false,
          status,
          code: 'TRY_AGAIN_LATER',
          error: 'The RPC asked us to retry later (status TRY_AGAIN_LATER).',
        });
      }

      if (status === 'SUCCESS') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: true,
          status,
        });
      }

      if (options?.skipConfirmation) {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: true,
          status,
        });
      }

      const confirmation = await confirmTransactionWithResult(
        this.server,
        sendResult.hash,
        { timeoutMs, intervalMs: pollIntervalMs },
      );

      if (confirmation.timedOut || !confirmation.response) {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: false,
          status: 'TIMEOUT',
          timedOut: true,
          timeoutMs,
          code: 'CONFIRMATION_TIMEOUT',
          error: `Timed out after ${timeoutMs}ms waiting for transaction ${sendResult.hash}`,
        });
      }

      const response = confirmation.response;
      const confirmedStatus = response.status as string;
      const success = response.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS;
      return buildTransactionResult({
        hash: sendResult.hash,
        sendResponse: sendResult,
        getResponse: response,
        transaction,
        success,
        status: confirmedStatus,
        error: success
          ? undefined
          : confirmedStatus === SorobanRpc.Api.GetTransactionStatus.FAILED
            ? 'The transaction was included but failed on chain.'
            : `Unexpected confirmation status: ${confirmedStatus}`,
      });
    });
  }

  // Helper methods
  private getNetworkPassphrase(): string {
    switch (this.networkConfig.network) {
      case "mainnet":
        return Networks.PUBLIC;
      case "testnet":
        return Networks.TESTNET;
      case "futurenet":
        return Networks.FUTURENET;
      default:
        throw new RebalanceError(
          "Invalid network configuration",
          "INVALID_NETWORK",
        );
    }
  }

  private async resolvePublicKey(
    signer: Keypair | TransactionSigner,
  ): Promise<string> {
    if (typeof (signer as TransactionSigner).getPublicKey === "function") {
      return await (signer as TransactionSigner).getPublicKey();
    }
    return (signer as Keypair).publicKey();
  }

  private async signTransaction(
    signer: Keypair | TransactionSigner,
    tx: Transaction,
  ): Promise<Transaction> {
    const usesWalletSigner =
      typeof (signer as TransactionSigner).signTransaction === "function";

    if (usesWalletSigner) {
      const networkPassphrase = this.getNetworkPassphrase();
      const walletSigner = signer as TransactionSigner;
      const wallet = await readWalletContext(walletSigner);
      assertWalletMatches(wallet, {
        expectedPublicKey: tx.source,
        expectedNetworkPassphrase: networkPassphrase,
      });
      return await walletSigner.signTransaction(tx, networkPassphrase);
    }

    tx.sign(signer as Keypair);
    return tx;
  }

  private formatAllocations(allocations: PoolAllocation[]): xdr.ScVal {
    return vecArg(
      allocations.map((alloc) =>
        structArg([
          ["pool_id", addressArg(alloc.poolId)],
          ["token_a", addressArg(alloc.tokenA)],
          ["token_b", addressArg(alloc.tokenB)],
          ["allocation_percent", u32Arg(alloc.allocationPercent)],
          ["target_apy", u32Arg(alloc.targetApy)],
          ["current_apy", u32Arg(alloc.currentApy)],
          ["impermanent_loss_risk", u32Arg(alloc.impermanentLossRisk)],
        ]),
      ),
    );
  }

  private formatRebalanceProposal(proposal: RebalanceProposal): xdr.ScVal {
    return structArg([
      ["from_pool", addressArg(proposal.fromPool)],
      ["to_pool", addressArg(proposal.toPool)],
      ["amount_a", i128Arg(proposal.amountA)],
      ["amount_b", i128Arg(proposal.amountB)],
      ["expected_apy_improvement", u32Arg(proposal.expectedApyImprovement)],
      ["estimated_gas_cost", i128Arg(proposal.estimatedGasCost)],
      ["timestamp", u64Arg(proposal.timestamp)],
      ["post_rebalance_il_bps", u32Arg(proposal.postRebalanceIlBps)],
    ]);
  }

  /**
   * Parse a vector of `RebalanceProposal` structs using `scValToNative`.
   *
   * The contract encodes each proposal as a struct; `scValToNative` converts
   * the outer vector to an array and each struct to an object with snake_case
   * keys, mapping i128s to bigints and u64s/u32s to numbers.
   *
   * Issue #277: a `selectionReason` is synthesised from the struct fields so
   * callers can display a human-readable explanation without re-deriving it.
   */
  private parseRebalanceProposals(returnValue: xdr.ScVal): RebalanceProposal[] {
    const data = scValToNative(returnValue) as any[];

    return data.map((item) => {
      const expectedApyImprovement = Number(item.expected_apy_improvement);
      const selectionReason =
        `Pool selected: APY improvement of ${expectedApyImprovement} bps expected ` +
        `(from pool ${item.from_pool} → ${item.to_pool}).`;
      return {
        fromPool: new Address(item.from_pool),
        toPool: new Address(item.to_pool),
        amountA: BigInt(item.amount_a),
        amountB: BigInt(item.amount_b),
        expectedApyImprovement,
        estimatedGasCost: BigInt(item.estimated_gas_cost),
        timestamp: Number(item.timestamp),
        postRebalanceIlBps: Number(item.post_rebalance_il_bps),
        selectionReason,
      };
    });
  }

  private parseStrategies(returnValue: xdr.ScVal): RebalanceStrategy[] {
    const data = scValToNative(returnValue) as any[];

    return data.map((strategy) => ({
      strategyId: Number(strategy.strategy_id),
      name: strategy.name,
      riskLevel: Number(strategy.risk_level),
      minApyThreshold: Number(strategy.min_apy_threshold),
      maxIlRisk: Number(strategy.max_il_risk),
      rebalanceFrequency: Number(strategy.rebalance_frequency),
      allocations: this.parseAllocationsValue(strategy.allocations),
    }));
  }

  private parseStrategy(returnValue: xdr.ScVal): RebalanceStrategy {
    const data = scValToNative(returnValue) as any;
    return {
      strategyId: Number(data.strategy_id),
      name: data.name,
      riskLevel: Number(data.risk_level),
      minApyThreshold: Number(data.min_apy_threshold),
      maxIlRisk: Number(data.max_il_risk),
      rebalanceFrequency: Number(data.rebalance_frequency),
      allocations: this.parseAllocationsValue(data.allocations),
    };
  }

  private parseAllocations(returnValue: xdr.ScVal): PoolAllocation[] {
    const data = scValToNative(returnValue) as any[];
    return this.parseAllocationsValue(data);
  }

  private parseAllocationsValue(allocations: any[]): PoolAllocation[] {
    return allocations.map((alloc) => ({
      poolId: new Address(alloc.pool_id),
      tokenA: new Address(alloc.token_a),
      tokenB: new Address(alloc.token_b),
      allocationPercent: Number(alloc.allocation_percent),
      targetApy: Number(alloc.target_apy),
      currentApy: Number(alloc.current_apy),
      impermanentLossRisk: Number(alloc.impermanent_loss_risk),
    }));
  }

  private parseHistory(returnValue: xdr.ScVal): RebalanceHistory[] {
    const data = scValToNative(returnValue) as any[];

    return data.map((item) => ({
      timestamp: Number(item.timestamp),
      fromPool: new Address(item.from_pool),
      toPool: new Address(item.to_pool),
      amountMoved: BigInt(item.amount_moved),
      apyBefore: Number(item.apy_before),
      apyAfter: Number(item.apy_after),
      success: Boolean(item.success),
      // Issue #275: expose the rejection reason when the contract records one.
      rejectionReason: item.rejection_reason ?? undefined,
    }));
  }

  private calculateRiskAssessment(
    proposals: RebalanceProposal[],
    marketConditions: any,
  ): number {
    // Simple risk assessment based on IL risk and market volatility
    let totalRisk = 0;
    for (const proposal of proposals) {
      // Risk increases with expected APY improvement (higher reward = higher risk)
      totalRisk += proposal.expectedApyImprovement / 100;
    }

    // Factor in market volatility
    const volatilityFactor = marketConditions.volatility || 1;
    totalRisk *= volatilityFactor;

    // Normalize to 0-100 scale
    return Math.min(Math.max(totalRisk, 0), 100);
  }
}
