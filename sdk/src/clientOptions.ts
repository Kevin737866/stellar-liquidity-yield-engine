import type { Keypair } from 'stellar-sdk';
import type {
  NetworkConfig,
  TransactionSigner,
} from './types';
import type { RpcHealthCheckOptions } from './utils/transaction';
import type { RpcTelemetryHook } from './rpcTelemetry';
import type { CacheInvalidationHook } from './cacheInvalidation';
import type { GovernanceContracts } from './governance';
import {
  DEFAULT_NETWORK,
  getNetworkPassphrase,
  resolveNetworkConfig,
  type EnvRecord,
  type OptionalNetworkConfig,
  type SupportedNetwork,
} from './networkConfig';
import {
  DEFAULT_CONFIRMATION_POLL_INTERVAL_MS,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
  validateConfirmationTiming,
} from './utils/transaction';

export type SdkSigner = Keypair | TransactionSigner;

export interface SdkCacheOptions {
  /** Maximum entries retained by client-owned caches. */
  capacity?: number;
  /** Default cache TTL in milliseconds; `0` disables expiry. */
  ttlMs?: number;
  /** Called after a successful write so consumers can invalidate cached reads. */
  onInvalidate?: CacheInvalidationHook;
}

/**
 * Central typed configuration object for SDK clients and factories.
 *
 * It combines network/RPC endpoints, contract IDs, confirmation defaults,
 * telemetry, cache hooks, and an optional signer in one place while remaining
 * compatible with the legacy positional client constructors.
 */
export interface SdkClientOptions extends OptionalNetworkConfig {
  /** Default confirmation timeout in milliseconds. */
  confirmationTimeoutMs?: number;
  /** Default delay between confirmation polls in milliseconds. */
  confirmationPollIntervalMs?: number;
  /** Opt-in RPC health check applied before write submission. */
  rpcHealthCheck?: RpcHealthCheckOptions;
  /** RPC telemetry hook shared by clients that support instrumentation. */
  telemetry?: RpcTelemetryHook;
  /** Source account used by read-only `simulateTransaction` calls. */
  simulationSource?: string;
  /** Optional sync keypair (used by GovernanceSDK). */
  keypair?: Keypair;
  /** Optional keypair or async wallet signer. */
  signer?: SdkSigner;
  /** Cache bounds and post-write invalidation hook. */
  cache?: SdkCacheOptions;
  /** Optional governance contract overrides for `new GovernanceSDK(options)`. */
  governanceContracts?: Partial<GovernanceContracts>;
}

export interface ResolvedSdkClientOptions {
  networkConfig: NetworkConfig;
  networkPassphrase: string;
  confirmationTimeoutMs: number;
  confirmationPollIntervalMs: number;
  rpcHealthCheck?: RpcHealthCheckOptions;
  telemetry?: RpcTelemetryHook;
  simulationSource?: string;
  keypair?: Keypair;
  signer?: SdkSigner;
  cache: Readonly<SdkCacheOptions>;
}

/** Detect an already-resolved NetworkConfig so lazy env-backed contracts are not re-read. */
export function isResolvedNetworkConfig(value: unknown): value is NetworkConfig {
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
    typeof record.horizonUrl === 'string' &&
    typeof record.sorobanRpcUrl === 'string' &&
    record.contracts !== undefined &&
    !hasClientField
  );
}

function isKeypair(value: SdkSigner | undefined): value is Keypair {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Keypair>;
  return typeof candidate.publicKey === 'function' && typeof candidate.sign === 'function';
}

/**
 * Resolve a network preset, partial network config, or centralized client
 * options object into complete client configuration.
 */
export function resolveClientOptions(
  input: SupportedNetwork | SdkClientOptions | NetworkConfig = DEFAULT_NETWORK,
  env?: EnvRecord,
): ResolvedSdkClientOptions {
  const options: SdkClientOptions =
    typeof input === 'string' ? { network: input } : input ?? {};
  const networkConfig = isResolvedNetworkConfig(input)
    ? input
    : resolveNetworkConfig(options, env);
  const confirmationTimeoutMs =
    options.confirmationTimeoutMs ?? DEFAULT_CONFIRMATION_TIMEOUT_MS;
  const confirmationPollIntervalMs =
    options.confirmationPollIntervalMs ?? DEFAULT_CONFIRMATION_POLL_INTERVAL_MS;
  validateConfirmationTiming(confirmationTimeoutMs, confirmationPollIntervalMs);

  const signer = options.signer ?? options.keypair;
  const keypair = options.keypair ?? (isKeypair(signer) ? signer : undefined);

  return {
    networkConfig,
    networkPassphrase: getNetworkPassphrase(networkConfig.network),
    confirmationTimeoutMs,
    confirmationPollIntervalMs,
    rpcHealthCheck: options.rpcHealthCheck,
    telemetry: options.telemetry,
    simulationSource: options.simulationSource,
    keypair,
    signer,
    cache: Object.freeze({
      capacity: options.cache?.capacity,
      ttlMs: options.cache?.ttlMs,
      onInvalidate: options.cache?.onInvalidate,
    }),
  };
}
