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
import { waitForTransaction } from './utils/transaction';
import { evaluateStorageCompatibility, type CompatibilityReport } from './compatibility';
import { instrumentRpcServer } from './rpcTelemetry';
import {
  WalletMismatchError,
  assertWalletMatches,
  readWalletContext,
} from './utils/walletGuard';

function wrapVaultFailure(error: unknown, message: string, code: string): Error {
  if (error instanceof WalletMismatchError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new VaultError(`${message}: ${detail}`, code);
}
import {
  checkRpcHealth,
  DEFAULT_CONFIRMATION_POLL_INTERVAL_MS,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
  validateConfirmationTiming,
  waitForTransaction
} from './utils/transaction';
import { addressArg, simulationReturnValue, toAddress, u32Arg } from './utils/soroban';

export class VaultClient extends EventEmitter {
  private contract: Contract;
  private server: SorobanRpc.Server;
  private networkConfig: VaultClientConfig;
  private simulationSource?: string;
  private confirmationTimeoutMs: number;
  private confirmationPollIntervalMs: number;

  constructor(
    vaultAddress: Address,
    networkConfig: VaultClientConfig,
    options: VaultClientOptions = {}
  ) {
    super();
    const confirmationTimeoutMs =
      options.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
    const confirmationPollIntervalMs =
      options.confirmationPollIntervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
    validateConfirmationTiming(confirmationTimeoutMs, confirmationPollIntervalMs);

    this.contract = new Contract(vaultAddress.toString());
    this.server = guardRpcServer(
      instrumentRpcServer(
        new SorobanRpc.Server(networkConfig.sorobanRpcUrl),
        options.telemetry,
      ),
      options.signal,
    );
    this.networkConfig = networkConfig;
    this.simulationSource = options.simulationSource;
    this.confirmationTimeoutMs = confirmationTimeoutMs;
    this.confirmationPollIntervalMs = confirmationPollIntervalMs;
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
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64')
        };
      }

      const txResult = await this.confirmTransaction(result.hash, options);
      return {
        hash: result.hash,
        success: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        gasUsed: 0,
        error: txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED ? txResult.status : undefined
      };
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
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64'),
          amountA: 0n,
          amountB: 0n
        };
      }

      const txResult = await this.confirmTransaction(result.hash, options);

      if (
        txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS &&
        txResult.returnValue
      ) {
        const returnValue = this.parseWithdrawResult(txResult.returnValue);

        return {
          hash: result.hash,
          success: true,
          gasUsed: 0,
          amountA: returnValue.amountA,
          amountB: returnValue.amountB
        };
      }

      return {
        hash: result.hash,
        success: false,
        gasUsed: 0,
        error: txResult.status,
        amountA: 0n,
        amountB: 0n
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
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64')
        };
      }

      const txResult = await this.confirmTransaction(result.hash, options);
      return {
        hash: result.hash,
        success: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        gasUsed: 0,
        error: txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED ? txResult.status : undefined
      };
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
        raw = { error: response.error, minResourceFee: response.minResourceFee };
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to get vault info');
      }

      return this.parseVaultInfo(simulationReturnValue(result));
    } catch (error: any) {
      throw new VaultError(`Failed to get vault info: ${error.message}`, 'GET_INFO_ERROR');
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to get metrics');
      }

      return this.parseMetrics(simulationReturnValue(result));
    } catch (error: any) {
      throw new VaultError(`Failed to get metrics: ${error.message}`, 'GET_METRICS_ERROR');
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
          .build()
      );

      if (result.result?.status !== 'SUCCESS') {
        throw new Error('Failed to check harvest availability');
      }

      return Boolean(scValToNative(result.result.returnValue));
    } catch (error: any) {
      throw new VaultError(`Failed to check harvest availability: ${error.message}`, 'CAN_HARVEST_ERROR');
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
          this.contract.call('set_harvest_interval', adminAddress, intervalSeconds.toString())
        )
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64')
        };
      }

      const txResult = await this.confirmTransaction(result.hash);
      return {
        hash: result.hash,
        success: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        gasUsed: 0,
        error: txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED ? txResult.status : undefined
      };
    } catch (error: any) {
      throw new VaultError(`Set harvest interval failed: ${error.message}`, 'SET_HARVEST_INTERVAL_ERROR');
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
          .build()
      );

      if (result.result?.status !== 'SUCCESS') {
        throw new Error(`Failed to read ${method}`);
      }

      return Number(scValToNative(result.result.returnValue));
    } catch (error: any) {
      throw new VaultError(error.message, code);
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to get user position');
      }

      return this.parseUserPosition(simulationReturnValue(result));
    } catch (error: any) {
      throw new VaultError(`Failed to get user position: ${error.message}`, 'GET_POSITION_ERROR');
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to get APY');
      }

      return Number(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw new VaultError(`Failed to get APY: ${error.message}`, 'GET_APY_ERROR');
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to get TVL');
      }

      return BigInt(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw new VaultError(`Failed to get TVL: ${error.message}`, 'GET_TVL_ERROR');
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
          .build()
      );

      if (SorobanRpc.Api.isSimulationError(result)) {
        throw new Error('Failed to check pause status');
      }

      return Boolean(scValToNative(simulationReturnValue(result)));
    } catch (error: any) {
      throw new VaultError(`Failed to check pause status: ${error.message}`, 'PAUSE_CHECK_ERROR');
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
      const account = await this.server.getAccount(await this.resolvePublicKey(adminKeyPair));

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(this.contract.call('pause', adminKeyPair.publicKey()))
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64')
        };
      }

      const txResult = await this.confirmTransaction(result.hash, options);
      const transactionResult = {
        hash: result.hash,
        success: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        gasUsed: 0,
        error: txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED ? txResult.status : undefined
      };

      // Emit pause event with reason if successful
      if (transactionResult.success && reason) {
        this.emitPauseEvent(reason, reasonDetails);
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
      const account = await this.server.getAccount(await this.resolvePublicKey(adminKeyPair));

      const tx = new TransactionBuilder(account, {
        fee: options?.gasLimit ? `${options.gasLimit}` : BASE_FEE,
        networkPassphrase: this.getNetworkPassphrase()
      })
        .addOperation(this.contract.call('unpause', adminKeyPair.publicKey()))
        .setTimeout(options?.timeout || 30)
        .build();

      const signedTx = await this.signWith(adminKeyPair, tx);
      const result = await this.server.sendTransaction(signedTx);

      if (result.status === 'ERROR') {
        return {
          hash: result.hash,
          success: false,
          gasUsed: 0,
          error: result.errorResult?.toXDR('base64')
        };
      }

      const txResult = await this.confirmTransaction(result.hash, options);
      const transactionResult = {
        hash: result.hash,
        success: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS,
        gasUsed: 0,
        error: txResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED ? txResult.status : undefined
      };

      // Emit unpause event if successful
      if (transactionResult.success) {
        this.emitUnpauseEvent();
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

  private prepareDepositArgs(user: string, params: DepositParams): any[] {
    return [
      user,
      params.amountA.toString(),
      params.amountB.toString(),
      params.minShares.toString()
    ];
  }

  private prepareWithdrawArgs(user: string, params: WithdrawParams): any[] {
    return [
      user,
      params.shares.toString(),
      params.minAmountA.toString(),
      params.minAmountB.toString()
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
    return signerOrKeypair.sign(tx);
  }
}
