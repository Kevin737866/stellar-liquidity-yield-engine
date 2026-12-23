import { Account, Address, Keypair, StrKey } from 'stellar-sdk';
import { GovernanceSDK } from './governance';
import { RebalancerClient } from './rebalancer';
import { VaultClient } from './vaultClient';

const networkConfig = {
  network: 'testnet' as const,
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
};

const contractId = (byte: number): string => StrKey.encodeContract(Buffer.alloc(32, byte));

describe('transaction lifecycle coordination and metadata', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serializes duplicate VaultClient submissions and returns inclusion metadata', async () => {
    const vaultId = new Address(contractId(2));
    const user = Keypair.random();
    const client = new VaultClient(vaultId, networkConfig, {
      confirmationTimeoutMs: 1_000,
      confirmationPollIntervalMs: 5,
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const getTransaction = jest.fn().mockResolvedValue({
      status: 'SUCCESS',
      ledger: 77,
      feeCharged: '15',
      envelopeXdr: 'vault-envelope-xdr',
      resultXdr: { toXDR: () => 'vault-result-xdr' },
      resultMetaXdr: 'vault-meta-xdr',
    });
    const sendTransaction = jest.fn().mockImplementation(async () => {
      await gate;
      return { status: 'PENDING', hash: 'vault-hash' };
    });
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(user.publicKey(), '1')),
      sendTransaction,
      getTransaction,
    };
    const params = { amountA: 10n, amountB: 20n, minShares: 1n };

    const first = client.deposit(user, params);
    const second = client.deposit(user, params);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(getTransaction).toHaveBeenCalledTimes(1);
    expect(firstResult).toMatchObject({
      hash: 'vault-hash',
      success: true,
      status: 'SUCCESS',
      ledger: 77,
      feeCharged: '15',
      envelopeXdr: 'vault-envelope-xdr',
      resultXdr: 'vault-result-xdr',
      resultMetaXdr: 'vault-meta-xdr',
    });
    expect(secondResult).toEqual(firstResult);
  });

  it('does not serialize VaultClient submissions with different intents', async () => {
    const vaultId = new Address(contractId(3));
    const user = Keypair.random();
    const client = new VaultClient(vaultId, networkConfig, {
      confirmationPollIntervalMs: 5,
    });
    const sendTransaction = jest.fn().mockResolvedValue({
      status: 'PENDING',
      hash: 'vault-distinct-hash',
    });
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(user.publicKey(), '1')),
      sendTransaction,
      getTransaction: jest.fn().mockResolvedValue({ status: 'SUCCESS', ledger: 12 }),
    };

    await Promise.all([
      client.deposit(user, { amountA: 10n, amountB: 20n, minShares: 1n }),
      client.deposit(user, { amountA: 11n, amountB: 20n, minShares: 1n }),
    ]);

    expect(sendTransaction).toHaveBeenCalledTimes(2);
  });

  it('attaches typed contract-error metadata to VaultError', async () => {
    const client = new VaultClient(new Address(contractId(4)), networkConfig);
    (client as any).server = {
      simulateTransaction: jest.fn().mockResolvedValue({
        error: 'HostError: Error(Contract, #10)',
      }),
    };

    await expect(client.getVaultInfo()).rejects.toMatchObject({
      name: 'VaultError',
      code: 'GET_INFO_ERROR',
      contract: 'VaultError',
      contractErrorCode: 10,
      contractErrorName: 'InsufficientShares',
    });
  });

  it('returns inclusion metadata from Rebalancer submissions', async () => {
    const config = {
      ...networkConfig,
      contracts: {
        yieldEngine: contractId(1),
        rewardDistributor: contractId(1),
        rebalanceEngine: contractId(1),
        strategyRegistry: contractId(1),
      },
    };
    const client = new RebalancerClient(config, [], {
      confirmationTimeoutMs: 1_000,
      confirmationPollIntervalMs: 5,
    });
    const admin = Keypair.random();
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(admin.publicKey(), '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'rebalance-hash' }),
      getTransaction: jest.fn().mockResolvedValue({
        status: 'SUCCESS',
        ledger: 88,
        feeCharged: '12',
        envelopeXdr: 'rebalance-envelope-xdr',
        resultXdr: { toXDR: () => 'rebalance-result-xdr' },
      }),
    };
    const pool = new Address(Keypair.random().publicKey());
    const allocation = {
      poolId: pool,
      tokenA: new Address(Keypair.random().publicKey()),
      tokenB: new Address(Keypair.random().publicKey()),
      allocationPercent: 10_000,
      targetApy: 500,
      currentApy: 500,
      impermanentLossRisk: 50,
    };

    const result = await client.updateStrategy(
      admin,
      1,
      'Balanced',
      2,
      100,
      500,
      3_600,
      [allocation],
    );

    expect(result).toMatchObject({
      hash: 'rebalance-hash',
      success: true,
      status: 'SUCCESS',
      ledger: 88,
      feeCharged: '12',
      envelopeXdr: 'rebalance-envelope-xdr',
      resultXdr: 'rebalance-result-xdr',
      metadata: { ledger: 88, feeCharged: '12' },
    });
  });

  it('returns an explicit timeout result from Rebalancer confirmation', async () => {
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    const config = {
      ...networkConfig,
      contracts: {
        yieldEngine: contractId(1),
        rewardDistributor: contractId(1),
        rebalanceEngine: contractId(1),
        strategyRegistry: contractId(1),
      },
    };
    const client = new RebalancerClient(config, [], {
      confirmationTimeoutMs: 25,
      confirmationPollIntervalMs: 5,
    });
    const admin = Keypair.random();
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(admin.publicKey(), '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'timeout-hash' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'NOT_FOUND' }),
    };
    const pool = new Address(Keypair.random().publicKey());
    const allocation = {
      poolId: pool,
      tokenA: pool,
      tokenB: new Address(Keypair.random().publicKey()),
      allocationPercent: 10_000,
      targetApy: 500,
      currentApy: 500,
      impermanentLossRisk: 50,
    };

    const result = await client.updateStrategy(
      admin,
      1,
      'Timeout',
      1,
      100,
      500,
      3_600,
      [allocation],
    );

    expect(result).toMatchObject({
      success: false,
      status: 'TIMEOUT',
      timedOut: true,
      timeoutMs: 25,
      code: 'CONFIRMATION_TIMEOUT',
    });
    expect(result.error).toContain('Timed out after 25ms');
    expect(infoSpy).toHaveBeenCalled();
  });

  it('attaches typed contract-error metadata to RebalanceError', async () => {
    const config = {
      ...networkConfig,
      contracts: {
        yieldEngine: contractId(1),
        rewardDistributor: contractId(1),
        rebalanceEngine: contractId(1),
        strategyRegistry: contractId(1),
      },
    };
    const client = new RebalancerClient(config);
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(
        new Account(Keypair.random().publicKey(), '1'),
      ),
      simulateTransaction: jest.fn().mockResolvedValue({
        error: 'HostError: Error(Contract, #4)',
      }),
    };

    await expect(client.getStrategy(1)).rejects.toMatchObject({
      name: 'RebalanceError',
      code: 'GET_STRATEGY_ERROR',
      contract: 'RebalanceError',
      contractErrorCode: 4,
      contractErrorName: 'StrategyNotFound',
    });
  });
});

describe('GovernanceSDK transaction lifecycle', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns inclusion ledger and transaction metadata', async () => {
    const sdk = new GovernanceSDK(
      'https://soroban-testnet.stellar.org',
      'Test SDF Network ; September 2015',
    );
    (sdk as any).server = {
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'gov-meta-hash' }),
      getTransaction: jest.fn().mockResolvedValue({
        status: 'SUCCESS',
        ledger: 91,
        feeCharged: '12',
        envelopeXdr: 'gov-envelope-xdr',
        resultXdr: { toXDR: () => 'gov-result-xdr' },
      }),
    };

    const result = await sdk.submitTransaction({} as any);

    expect(result).toMatchObject({
      hash: 'gov-meta-hash',
      success: true,
      status: 'SUCCESS',
      ledger: 91,
      feeCharged: '12',
      envelopeXdr: 'gov-envelope-xdr',
      resultXdr: 'gov-result-xdr',
      metadata: { ledger: 91, feeCharged: '12' },
    });
  });

  it('returns an explicit timeout result instead of throwing', async () => {
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    const sdk = new GovernanceSDK(
      'https://soroban-testnet.stellar.org',
      'Test SDF Network ; September 2015',
      undefined,
      {},
      { confirmationTimeoutMs: 25, confirmationPollIntervalMs: 5 },
    );
    (sdk as any).server = {
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'gov-timeout-hash' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'NOT_FOUND' }),
    };

    const result = await sdk.submitTransaction({} as any);

    expect(result).toMatchObject({
      hash: 'gov-timeout-hash',
      success: false,
      status: 'TIMEOUT',
      timedOut: true,
      timeoutMs: 25,
      code: 'CONFIRMATION_TIMEOUT',
      error: 'Timed out after 25ms waiting for the transaction to be included.',
    });
    expect(infoSpy).toHaveBeenCalled();
  });

  it('serializes duplicate Governance submissions that share operation XDR', async () => {
    const sdk = new GovernanceSDK(
      'https://soroban-testnet.stellar.org',
      'Test SDF Network ; September 2015',
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sendTransaction = jest.fn().mockImplementation(async () => {
      await gate;
      return { status: 'PENDING', hash: 'gov-duplicate-hash' };
    });
    (sdk as any).server = {
      sendTransaction,
      getTransaction: jest.fn().mockResolvedValue({ status: 'SUCCESS', ledger: 5 }),
    };
    const operation = { toXDR: () => 'same-governance-operation' };
    const firstTx = {
      source: 'GSAME',
      operations: [operation],
      toXDR: () => 'first-governance-envelope',
    };
    const secondTx = {
      source: 'GSAME',
      operations: [operation],
      toXDR: () => 'second-governance-envelope',
    };

    const first = sdk.submitTransaction(firstTx as any);
    const second = sdk.submitTransaction(secondTx as any);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(sendTransaction).toHaveBeenCalledTimes(1);
    expect(firstResult).toEqual(secondResult);
    expect(firstResult.success).toBe(true);
  });
});
