import { Address, Keypair, Networks, StrKey } from 'stellar-sdk';
import {
  DEFAULT_NETWORK_ENDPOINTS,
  NetworkConfigError,
  assertValidContractId,
  isValidContractId,
  resolveNetworkConfig,
} from './networkConfig';
import { resolveClientOptions } from './clientOptions';
import {
  createGovernanceClient,
  createRebalancerClient,
  createVaultClient,
} from './index';
import { GovernanceSDK, isContractConfigured } from './governance';
import { RebalancerClient } from './rebalancer';
import { StrategyRegistryClient } from './strategyRegistryClient';
import { VaultClient } from './vaultClient';
import { RebalanceError } from './types';

const contractId = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const vaultId = contractId(1);
const rebalanceId = contractId(2);
const strategyRegistryId = contractId(3);
const governorId = contractId(4);

describe('centralized SDK client options (#409)', () => {
  it('resolves network, RPC, contracts, timings, signer and cache hooks in one object', () => {
    const signer = Keypair.random();
    const hook = jest.fn();
    const resolved = resolveClientOptions(
      {
        network: 'mainnet',
        sorobanRpcUrl: 'https://rpc.example.com',
        horizonUrl: 'https://horizon.example.com',
        contracts: { yieldEngine: vaultId, rebalanceEngine: rebalanceId },
        confirmationTimeoutMs: 1200,
        confirmationPollIntervalMs: 25,
        simulationSource: signer.publicKey(),
        signer,
        cache: { capacity: 20, ttlMs: 500, onInvalidate: hook },
      },
      {},
    );

    expect(resolved.networkConfig).toMatchObject({
      network: 'mainnet',
      sorobanRpcUrl: 'https://rpc.example.com',
      horizonUrl: 'https://horizon.example.com',
      contracts: { yieldEngine: vaultId, rebalanceEngine: rebalanceId },
    });
    expect(resolved.networkPassphrase).toBe(Networks.PUBLIC);
    expect(resolved.confirmationTimeoutMs).toBe(1200);
    expect(resolved.confirmationPollIntervalMs).toBe(25);
    expect(resolved.simulationSource).toBe(signer.publicKey());
    expect(resolved.signer).toBe(signer);
    expect(resolved.cache).toMatchObject({ capacity: 20, ttlMs: 500, onInvalidate: hook });
  });

  it('keeps explicit options ahead of environment overrides and public defaults', () => {
    const resolved = resolveClientOptions(
      { network: 'testnet', sorobanRpcUrl: 'https://explicit-rpc.example.com' },
      {
        HORIZON_URL: 'https://env-horizon.example.com',
        SOROBAN_RPC_URL: 'https://env-rpc.example.com',
      },
    );

    expect(resolved.networkConfig.sorobanRpcUrl).toBe('https://explicit-rpc.example.com');
    expect(resolved.networkConfig.horizonUrl).toBe('https://env-horizon.example.com');
    expect(resolved.confirmationTimeoutMs).toBeGreaterThan(0);
  });

  it('rejects invalid confirmation timings and malformed endpoints before client construction', () => {
    expect(() =>
      resolveClientOptions({ network: 'testnet', confirmationTimeoutMs: 0 }, {}),
    ).toThrow(/Invalid confirmation timeoutMs/);
    expect(() =>
      resolveClientOptions({ network: 'testnet', sorobanRpcUrl: 'ws://bad' }, {}),
    ).toThrow(NetworkConfigError);
  });

  it('creates clients through the typed options object and preserves positional factories', () => {
    const hook = jest.fn();
    const options = {
      network: 'testnet' as const,
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      contracts: {
        yieldEngine: vaultId,
        rebalanceEngine: rebalanceId,
        strategyRegistry: strategyRegistryId,
      },
      cache: { onInvalidate: hook },
    };

    expect(createVaultClient(vaultId, options)).toBeInstanceOf(VaultClient);
    expect(createVaultClient(new Address(vaultId), 'testnet')).toBeInstanceOf(VaultClient);
    expect(createRebalancerClient(options)).toBeInstanceOf(RebalancerClient);
    expect(createGovernanceClient({
      ...options,
      contracts: { governance: governorId },
    })).toBeInstanceOf(GovernanceSDK);
  });
});

describe('contract ID validation before client creation (#411)', () => {
  it('accepts valid C-addresses and rejects malformed configured IDs', () => {
    expect(isValidContractId(vaultId)).toBe(true);
    expect(assertValidContractId(`  ${vaultId}  `, 'vault')).toBe(vaultId);
    expect(() => assertValidContractId('CGOV', 'governance')).toThrow(
      NetworkConfigError,
    );
    expect(() =>
      resolveNetworkConfig({ contracts: { yieldEngine: 'not-a-contract' } }, {}),
    ).toThrow(NetworkConfigError);

    try {
      resolveNetworkConfig({ contracts: { yieldEngine: 'CGOV' } }, {});
      fail('Expected NetworkConfigError');
    } catch (error) {
      expect(error).toBeInstanceOf(NetworkConfigError);
      expect((error as NetworkConfigError).code).toBe('INVALID_CONTRACT_ID');
    }
  });

  it('rejects invalid IDs supplied to Vault, Rebalancer, Governance and Strategy Registry clients', () => {
    const base = {
      network: 'testnet' as const,
      horizonUrl: DEFAULT_NETWORK_ENDPOINTS.testnet.horizonUrl,
      sorobanRpcUrl: DEFAULT_NETWORK_ENDPOINTS.testnet.sorobanRpcUrl,
    };

    expect(() => new VaultClient('CGOV', base)).toThrow(NetworkConfigError);
    expect(() =>
      new RebalancerClient({
        ...base,
        contracts: {
          yieldEngine: vaultId,
          rewardDistributor: vaultId,
          rebalanceEngine: 'CGOV',
          strategyRegistry: vaultId,
        },
      }),
    ).toThrow(NetworkConfigError);
    expect(() =>
      new StrategyRegistryClient({
        ...base,
        contracts: {
          yieldEngine: vaultId,
          rewardDistributor: vaultId,
          rebalanceEngine: rebalanceId,
          strategyRegistry: 'CGOV',
        },
      }),
    ).toThrow(NetworkConfigError);
    expect(() =>
      new GovernanceSDK({
        network: 'testnet',
        sorobanRpcUrl: base.sorobanRpcUrl,
        governanceContracts: { governance: 'CGOV' },
      }),
    ).toThrow(NetworkConfigError);
    expect(isContractConfigured('CGOV')).toBe(false);
    expect(isContractConfigured(vaultId)).toBe(true);
  });

  it('keeps unconfigured contracts optional while rejecting missing required IDs', () => {
    expect(() => new RebalancerClient({}, {})).toThrow(RebalanceError);
    expect(isContractConfigured('')).toBe(false);
    expect(isContractConfigured('UNCONFIGURED')).toBe(false);
  });
});

describe('supported contract method versions (#412)', () => {
  const options = {
    network: 'testnet' as const,
    sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    contracts: {
      yieldEngine: vaultId,
      rebalanceEngine: rebalanceId,
      strategyRegistry: strategyRegistryId,
    },
  };

  it('exposes immutable method-version metadata from SDK clients', () => {
    const vault = createVaultClient(vaultId, options);
    const rebalancer = createRebalancerClient(options);
    const governance = createGovernanceClient({ ...options, contracts: { governance: governorId } });
    const registry = new StrategyRegistryClient({
      ...options,
      horizonUrl: DEFAULT_NETWORK_ENDPOINTS.testnet.horizonUrl,
    });

    for (const client of [vault, rebalancer, governance, registry]) {
      const info = client.getSupportedMethodVersions();
      expect(info.contractVersion).toBe(1);
      expect(Object.isFrozen(info)).toBe(true);
      expect(Object.isFrozen(info.methods)).toBe(true);
    }
    expect(vault.getSupportedMethodVersions().methods.deposit).toBe(1);
    expect(rebalancer.getSupportedMethodVersions().methods.execute_rebalance).toBe(1);
    expect(governance.getSupportedMethodVersions().methods.propose).toBe(1);
    expect(registry.getSupportedMethodVersions().methods.get_active_strategies).toBe(1);
    expect(vault.supportsMethodVersion('deposit')).toBe(true);
    expect(vault.supportsMethodVersion('deposit', 2)).toBe(false);
  });
});
