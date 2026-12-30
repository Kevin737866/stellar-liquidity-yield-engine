import {
  Address,
  Account,
  Contract,
  Keypair,
  SorobanRpc,
  Transaction,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  xdr,
  scValToNative
} from 'stellar-sdk';
import { checkNetworkPassphrase } from './networkPassphrase';
import { guardRpcServer } from './abort';
import { toSimulationDiagnostics, type SimulationDiagnostics } from './simulation';
import { EventEmitter } from 'events';
import {
  VaultInfo,
  UserPosition,
  VaultMetrics,
  DepositParams,
  WithdrawParams,
  TransactionOptions,
  TransactionResult,
  VaultError,
  NetworkConfig,
  VaultClientConfig,
  VaultClientOptions,
  PauseReason,
  VaultEvent
} from './types';
import { evaluateStorageCompatibility, type CompatibilityReport } from './compatibility';
import { instrumentRpcServer } from './rpcTelemetry';
import {
  WalletMismatchError,
  assertWalletMatches,
  readWalletContext,
} from './utils/walletGuard';
import { TransactionIntentCoordinator } from './utils/transactionIntent';
import { buildTransactionResult, xdrToBase64 } from './utils/transactionMetadata';
import { parseContractError } from './errors';
import {
  checkRpcHealth,
  DEFAULT_CONFIRMATION_POLL_INTERVAL_MS,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
  isConfirmationTimeoutError,
  validateConfirmationTiming,
  waitForTransaction,
} from './utils/transaction';
import { addressArg, i128Arg, simulationReturnValue, u32Arg, u64Arg } from './utils/soroban';
import { resolveClientOptions, type SdkClientOptions } from './clientOptions';
import { assertValidContractId } from './networkConfig';
import {
  CacheInvalidationHub,
  createCacheInvalidationEvent,
  type CacheInvalidationHook,
} from './cacheInvalidation';
import {
  getSupportedContractMethodVersions,
  supportsContractMethodVersion,
  type SupportedMethodVersions,
} from './methodVersions';

function wrapVaultFailure(error: unknown, message: string, code: string): Error {
  if (error instanceof WalletMismatchError || isConfirmationTimeoutError(error)) return error;
  const detail = error instanceof Error ? error.message : String(error);
  const contractError = parseContractError(error, 'VaultError');
  return new VaultError(`${message}: ${detail}`, code, {
    cause: error,
    contract: contractError?.contract,
    contractErrorCode: contractError?.code,
    contractErrorName: contractError?.name,
  });
}
function isResolvedVaultConfig(value: VaultClientConfig | SdkClientOptions): value is VaultClientConfig {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const hasClientField = [
    'confirmationTimeoutMs',
    'confirmationPollIntervalMs',
    'rpcHealthCheck',
    'telemetry',
    'simulationSource',
    'keypair',
    'signer',
    'cache',
  ].some((key) => key in record);
  return (
    typeof record.network === 'string' &&
    typeof record.sorobanRpcUrl === 'string' &&
    !hasClientField
  );
}

export class VaultClient extends EventEmitter {
  private contract: Contract;
  private server: SorobanRpc.Server;
  private networkConfig: VaultClientConfig;
  private simulationSource?: string;
  private confirmationTimeoutMs: number;
  private confirmationPollIntervalMs: number;
  private intentCoordinator = new TransactionIntentCoordinator();
  private readonly vaultContractId: string;
  private readonly cacheInvalidation: CacheInvalidationHub;

  constructor(
    vaultAddress: Address | string,
    networkConfigOrOptions: VaultClientConfig | SdkClientOptions,
    options: VaultClientOptions = {}
  ) {
    super();
    const vaultContractId = assertValidContractId(
      vaultAddress.toString(),
      'vault address',
    );
    let networkConfig: VaultClientConfig;
    let clientOptions = options;
    if (isResolvedVaultConfig(networkConfigOrOptions)) {
      networkConfig = networkConfigOrOptions;
    } else {
      const resolved = resolveClientOptions(networkConfigOrOptions as SdkClientOptions);
      networkConfig = resolved.networkConfig;
      clientOptions = {
        ...options,
        simulationSource: options.simulationSource ?? resolved.simulationSource,
        confirmationTimeoutMs:
          options.confirmationTimeoutMs ?? resolved.confirmationTimeoutMs,
        confirmationPollIntervalMs:
          options.confirmationPollIntervalMs ?? resolved.confirmationPollIntervalMs,
        telemetry: options.telemetry ?? resolved.telemetry,
        cacheInvalidation: options.cacheInvalidation ?? resolved.cache.onInvalidate,
      };
    }

    const confirmationTimeoutMs =
      clientOptions.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
    const confirmationPollIntervalMs =
      clientOptions.confirmationPollIntervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
    validateConfirmationTiming(confirmationTimeoutMs, confirmationPollIntervalMs);

    this.vaultContractId = vaultContractId;
    this.contract = new Contract(vaultContractId);
    this.server = guardRpcServer(
      instrumentRpcServer(
        new SorobanRpc.Server(networkConfig.sorobanRpcUrl),
        clientOptions.telemetry,
      ),
      clientOptions.signal,
    );
    this.networkConfig = networkConfig;
    this.simulationSource = clientOptions.simulationSource;
    this.confirmationTimeoutMs = confirmationTimeoutMs;
    this.confirmationPollIntervalMs = confirmationPollIntervalMs;
    this.cacheInvalidation = new CacheInvalidationHub(clientOptions.cacheInvalidation);
  }

  /** Register a hook invoked after every successful vault write. */
  onCacheInvalidate(hook: CacheInvalidationHook): () => void {
    return this.cacheInvalidation.onInvalidate(hook);
  }

  /** Contract method versions understood by this client build. */
  getSupportedMethodVersions(): SupportedMethodVersions {
    return getSupportedContractMethodVersions('vault');
  }

  /** Whether this client supports a contract method at the requested version. */
  supportsMethodVersion(method: string, version: number = 1): boolean {
    return supportsContractMethodVersion('vault', method, version);
  }

  /**
   * Deposit tokens into the vault
   */
  async deposit(
    userKeyPair: any,
    params: DepositParams,
    options?: TransactionOptions
  ): Promise<TransactionResult> {
    try {
      const userAddress = await this.resolvePublicKey(userKeyPair);
      const account = await this.server.getAccount(userAddress);
      
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(
          this.contract.call(
            'deposit',
            ...this.prepareDepositArgs(userAddress, params)
          )
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(userKeyPair, tx);
      const result = await this.submitTransaction(
        'deposit',
        userAddress,
        params,
        signedTx,
        options,
      );
      if (result.success) {
        await this.notifyCacheInvalidated('deposit', result, {
          amountA: params.amountA.toString(),
          amountB: params.amountB.toString(),
          minShares: params.minShares.toString(),
        });
      }
      return result;
    } catch (error) {
      throw wrapVaultFailure(error, 'Deposit failed', 'DEPOSIT_ERROR');
    }
  }

  /**
   * Withdraw tokens from the vault
   */
  async withdraw(
    userKeyPair: any,
    params: WithdrawParams,
    options?: TransactionOptions
  ): Promise<TransactionResult & { amountA: bigint; amountB: bigint }> {
    try {
      const userAddress = await this.resolvePublicKey(userKeyPair);
      const account = await this.server.getAccount(userAddress);
      
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(
          this.contract.call(
            'withdraw',
            ...this.prepareWithdrawArgs(userAddress, params)
          )
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(userKeyPair, tx);
      const result = await this.submitTransaction(
        'withdraw',
        userAddress,
        params,
        signedTx,
        options,
      );
      const returnValue = result.returnValue as xdr.ScVal | undefined;
      if (result.success && returnValue) {
        const parsed = this.parseWithdrawResult(returnValue);
        const transactionResult = {
          ...result,
          amountA: parsed.amountA,
          amountB: parsed.amountB,
        };
        await this.notifyCacheInvalidated('withdraw', transactionResult, {
          amountA: parsed.amountA.toString(),
          amountB: parsed.amountB.toString(),
        });
        return transactionResult;
      }

      return {
        ...result,
        success: false,
        error: result.error ?? (result.status as string | undefined),
        amountA: 0n,
        amountB: 0n,
      };
    } catch (error) {
      throw wrapVaultFailure(error, 'Withdraw failed', 'WITHDRAW_ERROR');
    }
  }

  /**
   * Trigger harvest and auto-compounding
   */
  async harvest(
    userKeyPair: any,
    options?: TransactionOptions
  ): Promise<TransactionResult> {
    try {
      const userAddress = await this.resolvePublicKey(userKeyPair);
      const account = await this.server.getAccount(userAddress);
      
      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(this.contract.call('harvest', addressArg(userAddress)))
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(userKeyPair, tx);
      const result = await this.submitTransaction(
        'harvest',
        userAddress,
        {},
        signedTx,
        options,
      );
      if (result.success) {
        await this.notifyCacheInvalidated('harvest', result);
      }
      return result;
    } catch (error) {
      throw wrapVaultFailure(error, 'Harvest failed', 'HARVEST_ERROR');
    }
  }

  /**
   * Simulate a contract invocation and return typed diagnostics (#395, #396).
   * Nothing is submitted. A failed simulation is returned as `ok: false`, not thrown.
   * Network failures are thrown as a `VaultError` with code `SIMULATION_ERROR`.
   */
  async simulateInvocation(method: string, args: xdr.ScVal[] = []): Promise<SimulationDiagnostics> {
    let raw: unknown;
    try {
      const response = await this.server.simulateTransaction(
        new TransactionBuilder(await this.getSimulationAccount(), {
          fee: BASE_FEE,
          networkPassphrase: this.getNetworkPassphrase()
        })
          .addOperation(this.contract.call(method, ...args))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(response)) {
        // An error response carries no `minResourceFee` in the RPC's own type,
        // but some node versions include one; read it defensively so the
        // diagnostic reports it when present and null when it is not.
        raw = {
          error: response.error,
          minResourceFee: (response as { minResourceFee?: unknown }).minResourceFee,
        };
      } else {
        raw = {
          result: { retval: simulationReturnValue(response) },
          minResourceFee: response.minResourceFee,
          events: ((response as { events?: unknown[] }).events ?? []).map((event) => String(event))
        };
      }
    } catch (error) {
      throw wrapVaultFailure(error, 'Simulation failed', 'SIMULATION_ERROR');
    }
    return toSimulationDiagnostics(raw);
  }

  /**
   * Compare the deployed vault's storage version with this SDK build (#413).
   * Never throws: if the read fails, the status is `unknown` and the message says why.
   */
  async checkCompatibility(): Promise<CompatibilityReport> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_storage_version'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        return evaluateStorageCompatibility(null);
      }

      const version = scValToNative(simulationReturnValue(result));
      return evaluateStorageCompatibility(typeof version === 'number' ? version : null);
    } catch {
      return evaluateStorageCompatibility(null);
    }
  }

  /**
   * Get vault information
   */
  async getVaultInfo(): Promise<VaultInfo> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_vault_info'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return this.parseVaultInfo(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to get vault info', 'GET_INFO_ERROR');
    }
  }

  /**
   * Get vault metrics
   */
  async getMetrics(): Promise<VaultMetrics> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_metrics'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return this.parseMetrics(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to get metrics', 'GET_METRICS_ERROR');
    }
  }

  /**
   * Minimum seconds between two harvests for this vault (zero = unlimited).
   */
  async getHarvestInterval(): Promise<number> {
    return this.readHarvestConfig('get_harvest_interval', 'GET_HARVEST_INTERVAL_ERROR');
  }

  /**
   * Seconds remaining before the next harvest is allowed (zero = allowed now).
   */
  async getSecondsUntilNextHarvest(): Promise<number> {
    return this.readHarvestConfig(
      'get_seconds_until_next_harvest',
      'GET_SECONDS_UNTIL_NEXT_HARVEST_ERROR'
    );
  }

  /**
   * Whether this vault's configured harvest cadence currently allows a harvest.
   */
  async canHarvest(): Promise<boolean> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(await this.getSimulationAccount(), {
          fee: BASE_FEE,
          networkPassphrase: this.getNetworkPassphrase()
        })
          .addOperation(this.contract.call('can_harvest'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error ?? 'Failed to check harvest availability');
      }

      return Boolean(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to check harvest availability', 'CAN_HARVEST_ERROR');
    }
  }

  /**
   * Configure this vault's harvest cadence in seconds (admin only).
   * Pass zero to restore unlimited permissionless harvesting.
   */
  async setHarvestInterval(
    adminKeyPair: any,
    intervalSeconds: number,
    options?: TransactionOptions
  ): Promise<TransactionResult> {
    try {
      const adminAddress = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(adminAddress);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(
          this.contract.call(
            'set_harvest_interval',
            addressArg(adminAddress),
            u64Arg(intervalSeconds),
          )
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const result = await this.submitTransaction(
        'set_harvest_interval',
        adminAddress,
        { intervalSeconds },
        signedTx,
        options,
      );
      if (result.success) {
        await this.notifyCacheInvalidated('set_harvest_interval', result, {
          intervalSeconds,
        });
      }
      return result;
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Set harvest interval failed', 'SET_HARVEST_INTERVAL_ERROR');
    }
  }

  private async readHarvestConfig(method: string, code: string): Promise<number> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(await this.getSimulationAccount(), {
          fee: BASE_FEE,
          networkPassphrase: this.getNetworkPassphrase()
        })
          .addOperation(this.contract.call(method))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error ?? `Failed to read ${method}`);
      }

      return Number(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapVaultFailure(error, `Failed to read ${method}`, code);
    }
  }

  /**
   * Get user position
   */
  async getUserPosition(userAddress: Address): Promise<UserPosition> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_user_position', addressArg(userAddress)))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return this.parseUserPosition(simulationReturnValue(result));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to get user position', 'GET_POSITION_ERROR');
    }
  }

  /**
   * Get current APY
   */
  async getAPY(): Promise<number> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_apy'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return Number(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to get APY', 'GET_APY_ERROR');
    }
  }

  /**
   * Get Total Value Locked
   */
  async getTVL(): Promise<bigint> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('get_tvl'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return BigInt(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to get TVL', 'GET_TVL_ERROR');
    }
  }

  /**
   * Check if vault is paused
   */
  async isPaused(): Promise<boolean> {
    try {
      const result = await this.server.simulateTransaction(
        new TransactionBuilder(
          await this.getSimulationAccount(),
          {
            fee: BASE_FEE,
            networkPassphrase: this.getNetworkPassphrase()
          }
        )
          .addOperation(this.contract.call('is_paused'))
          .setTimeout(30)
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error(result.error);
      }

      return Boolean(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Failed to check pause status', 'PAUSE_CHECK_ERROR');
    }
  }

  /**
   * Pause vault (admin only)
   * @param adminKeyPair - Admin keypair for signing
   * @param reason - Reason for the pause (e.g., 'security', 'circuit_breaker', 'maintenance')
   * @param reasonDetails - Additional context about the pause reason
   * @param options - Transaction options
   */
  async pause(
    adminKeyPair: any,
    reason?: PauseReason,
    reasonDetails?: string,
    options?: TransactionOptions
  ): Promise<TransactionResult> {
    try {
      const adminAddress = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(adminAddress);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(this.contract.call('pause', addressArg(adminAddress)))
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        'pause',
        adminAddress,
        { reason, reasonDetails },
        signedTx,
        options,
      );

      // Emit pause event with reason if successful
      if (transactionResult.success && reason) {
        this.emitPauseEvent(reason, reasonDetails);
      }
      if (transactionResult.success) {
        await this.notifyCacheInvalidated('pause', transactionResult, { reason });
      }

      return transactionResult;
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Pause failed', 'PAUSE_ERROR');
    }
  }

  /**
   * Unpause vault (admin only)
   */
  async unpause(adminKeyPair: any, options?: TransactionOptions): Promise<TransactionResult> {
    try {
      const adminAddress = await this.resolvePublicKey(adminKeyPair);
      const account = await this.server.getAccount(adminAddress);

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(this.contract.call('unpause', addressArg(adminAddress)))
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const transactionResult = await this.submitTransaction(
        'unpause',
        adminAddress,
        {},
        signedTx,
        options,
      );

      // Emit unpause event if successful
      if (transactionResult.success) {
        this.emitUnpauseEvent();
        await this.notifyCacheInvalidated('unpause', transactionResult);
      }

      return transactionResult;
    } catch (error: any) {
      throw wrapVaultFailure(error, 'Unpause failed', 'UNPAUSE_ERROR');
    }
  }

  /**
   * Emit a pause event with reason for monitoring and dashboards
   */
  private emitPauseEvent(reason: PauseReason, reasonDetails?: string): void {
    const event: VaultEvent = {
      type: 'pause',
      vault: this.contract.address(),
      timestamp: Math.floor(Date.now() / 1000),
      reason,
      reasonDetails
    };
    this.emit('pause', event);
    this.emit('vaultEvent', event);
  }

  /**
   * Emit an unpause event for monitoring and dashboards
   */
  private emitUnpauseEvent(): void {
    const event: VaultEvent = {
      type: 'unpause',
      vault: this.contract.address(),
      timestamp: Math.floor(Date.now() / 1000)
    };
    this.emit('unpause', event);
    this.emit('vaultEvent', event);
  }

  // History / Analytics (Issue #128)

  /**
   * Resolve the source account used for read-only `simulateTransaction`
   * calls. Uses the caller-provided `simulationSource` address when given;
   * otherwise falls back to a freshly generated test account so queries are
   * not tied to the hardcoded friendbot address.
   */
  private async getSimulationAccount(): Promise<Account> {
    if (this.simulationSource) {
      return this.server.getAccount(this.simulationSource);
    }
    // A locally-constructed account is sufficient for read-only simulations;
    // no network lookup or funded account is required.
    return new Account(Keypair.random().publicKey(), '0');
  }

  /**
   * Check that this client's configured network passphrase matches the connected RPC (#400).
   * Submit paths do not call this automatically, to avoid an extra RPC call per transaction.
   * Call it once at startup, or before signing for a new network. Throws NetworkPassphraseError
   * on a mismatch or when the RPC cannot confirm the network.
   */
  async validateNetworkPassphrase(): Promise<string> {
    return checkNetworkPassphrase(this.server, this.getNetworkPassphrase());
  }

  private getNetworkPassphrase(): string {
    switch (this.networkConfig.network) {
      case 'mainnet':
        return Networks.PUBLIC;
      case 'testnet':
        return Networks.TESTNET;
      case 'futurenet':
        return Networks.FUTURENET;
      default:
        throw new VaultError('Invalid network configuration', 'INVALID_NETWORK');
    }
  }

  /**
   * Encode `deposit(user: Address, amount_a: i128, amount_b: i128, min_shares: i128)`
   * as ScVals. `Contract.call` requires XDR-encoded arguments; passing raw
   * strings throws an XDR Write Error when the transaction is built.
   */
  private prepareDepositArgs(user: string, params: DepositParams): xdr.ScVal[] {
    return [
      addressArg(user),
      i128Arg(params.amountA),
      i128Arg(params.amountB),
      i128Arg(params.minShares),
    ];
  }

  /**
   * Encode `withdraw(user: Address, shares: i128, min_amount_a: i128, min_amount_b: i128)`
   * as ScVals. See {@link prepareDepositArgs} for why the encoding matters.
   */
  private prepareWithdrawArgs(user: string, params: WithdrawParams): xdr.ScVal[] {
    return [
      addressArg(user),
      i128Arg(params.shares),
      i128Arg(params.minAmountA),
      i128Arg(params.minAmountB),
    ];
  }

  /**
   * Parse the `get_vault_info` return value into a typed `VaultInfo`.
   *
   * The contract returns a struct where `name` is a Symbol and token/pool
   * addresses are Addresses; `scValToNative` handles the symbol-to-string
   * and address-to-G-address conversions for us.
   */
  private parseVaultInfo(returnValue: xdr.ScVal): VaultInfo {
    const data = scValToNative(returnValue) as any;
    return {
      name: data.name,
      tokenA: new Address(data.token_a),
      tokenB: new Address(data.token_b),
      poolId: new Address(data.pool_id),
      strategyId: Number(data.strategy_id),
      feeRate: Number(data.fee_rate),
      harvestFee: Number(data.harvest_fee),
      withdrawalFee: Number(data.withdrawal_fee)
    };
  }

  private parseMetrics(returnValue: xdr.ScVal): VaultMetrics {
    const data = scValToNative(returnValue) as any;
    return {
      totalShares: BigInt(data.total_shares),
      totalAmountA: BigInt(data.total_amount_a),
      totalAmountB: BigInt(data.total_amount_b),
      apy: Number(data.apy),
      tvl: BigInt(data.tvl),
      lastHarvest: Number(data.last_harvest)
    };
  }

  private parseUserPosition(returnValue: xdr.ScVal): UserPosition {
    const data = scValToNative(returnValue) as any;
    return {
      shares: BigInt(data.shares),
      lastHarvest: Number(data.last_harvest),
      depositedAmountA: BigInt(data.deposited_amount_a),
      depositedAmountB: BigInt(data.deposited_amount_b)
    };
  }

  /**
   * Parse the `withdraw` return value into the withdrawn token amounts.
   *
   * The contract returns a tuple `(final_amount_a, final_amount_b)`, which
   * is encoded as an ScVal vector of i128s; `scValToNative` turns it into a
   * plain array of bigints.
   */
  private parseWithdrawResult(returnValue: xdr.ScVal): { amountA: bigint; amountB: bigint } {
    const [amountA, amountB] = scValToNative(returnValue) as [bigint, bigint];
    return {
      amountA: BigInt(amountA),
      amountB: BigInt(amountB)
    };
  }

  /**
   * Resolve the account public key from either a `Keypair` (synchronous
   * `publicKey()`) or an async wallet signer such as Freighter
   * (`getPublicKey(): Promise<string>`).
   */
  private async resolvePublicKey(signerOrKeypair: any): Promise<string> {
    if (typeof signerOrKeypair.getPublicKey === 'function') {
      return await signerOrKeypair.getPublicKey();
    }
    return signerOrKeypair.publicKey();
  }

  private async submitTransaction(
    operation: string,
    signer: string,
    args: unknown,
    transaction: Transaction,
    options?: TransactionOptions,
  ): Promise<TransactionResult> {
    const intent = {
      contractId: this.contract.address().toString(),
      operation,
      signer,
      args,
    };

    return this.intentCoordinator.run(intent, async () => {
      if (options?.rpcHealthCheck) {
        await checkRpcHealth(this.server, options.rpcHealthCheck);
      }

      const sendResult = await this.server.sendTransaction(transaction);

      if (sendResult.status === 'ERROR') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: false,
          status: sendResult.status,
          error: xdrToBase64(sendResult.errorResult) ?? 'Transaction submission failed',
        });
      }

      if (sendResult.status === 'TRY_AGAIN_LATER') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: false,
          status: sendResult.status,
          code: 'TRY_AGAIN_LATER',
          error: 'The RPC asked us to retry later (status TRY_AGAIN_LATER).',
        });
      }

      if ((sendResult.status as string) === 'SUCCESS') {
        return buildTransactionResult({
          hash: sendResult.hash,
          sendResponse: sendResult,
          transaction,
          success: true,
          status: sendResult.status,
        });
      }

      const txResult = await this.confirmTransaction(sendResult.hash, options);
      const status = txResult.status as string;
      const success = txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS;
      return buildTransactionResult({
        hash: sendResult.hash,
        sendResponse: sendResult,
        getResponse: txResult,
        transaction,
        success,
        status,
        error: success
          ? undefined
          : txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED
            ? txResult.status
            : undefined,
      });
    });
  }

  private async confirmTransaction(hash: string, options?: TransactionOptions): Promise<any> {
    if (options?.skipConfirmation) {
      return { status: SorobanRpc.Api.GetTransactionStatus.SUCCESS };
    }
    const timeoutMs = options?.confirmationTimeoutMs ?? this.confirmationTimeoutMs;
    const intervalMs = options?.confirmationPollIntervalMs ?? this.confirmationPollIntervalMs;
    return waitForTransaction(this.server, hash, { timeoutMs, intervalMs, signal: options?.signal });
  }

  /**
   * Sign a transaction with either a `Keypair` (synchronous `sign()`) or an
   * async wallet signer (`signTransaction(tx, networkPassphrase)`). This is
   * what wires browser-wallet signing (e.g. Freighter) into every write
   * method.
   */
  private async signWith(signerOrKeypair: any, tx: Transaction): Promise<Transaction> {
    if (typeof signerOrKeypair.signTransaction === 'function') {
      const networkPassphrase = this.getNetworkPassphrase();
      const wallet = await readWalletContext(signerOrKeypair);
      assertWalletMatches(wallet, {
        expectedPublicKey: tx.source,
        expectedNetworkPassphrase: networkPassphrase,
      });
      return await signerOrKeypair.signTransaction(tx, networkPassphrase);
    }
    // A Stellar Keypair is signed *by the transaction*: `tx.sign(keypair)`.
    // `Keypair.sign()` itself takes a Buffer of bytes, not a Transaction, so
    // calling it with the transaction throws ERR_INVALID_ARG_TYPE.
    tx.sign(signerOrKeypair);
    return tx;
  }

  private async notifyCacheInvalidated(
    operation: string,
    result: TransactionResult,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.cacheInvalidation.notify(
      createCacheInvalidationEvent('vault', operation, {
        contractId: this.vaultContractId,
        transactionHash: result.hash,
        ledger: (result as { ledger?: number }).ledger,
        metadata,
      }),
    );
  }
}
