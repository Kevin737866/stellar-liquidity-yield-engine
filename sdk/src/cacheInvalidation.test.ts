import { Account, Address, Keypair, StrKey, nativeToScVal } from 'stellar-sdk';
import { VaultClient } from './vaultClient';
import { CacheInvalidationHub, notifyCacheInvalidation } from './cacheInvalidation';
import { RebalancerClient } from './rebalancer';

const vaultId = StrKey.encodeContract(Buffer.alloc(32, 9));
const networkConfig = {
  network: 'testnet' as const,
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
  contracts: {
    yieldEngine: vaultId,
    rewardDistributor: '',
    rebalanceEngine: vaultId,
    strategyRegistry: '',
  },
};

describe('post-write cache invalidation hooks (#418)', () => {
  it('notifies hooks only after a successful vault write', async () => {
    const hook = jest.fn();
    const client = new VaultClient(new Address(vaultId), networkConfig, {
      cacheInvalidation: hook,
    });
    const user = Keypair.random();
    const mockServer = {
      getAccount: jest.fn().mockResolvedValue(new Account(user.publicKey(), '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'tx-ok' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    };
    (client as any).server = mockServer;

    const result = await client.deposit(
      user,
      { amountA: 10n, amountB: 20n, minShares: 1n },
      { skipConfirmation: true },
    );

    expect(result.success).toBe(true);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith(
      expect.objectContaining({
        client: 'vault',
        operation: 'deposit',
        contractId: vaultId,
        transactionHash: 'tx-ok',
      }),
    );

    mockServer.sendTransaction.mockResolvedValueOnce({
      status: 'ERROR',
      hash: 'tx-rejected',
      errorResult: { toXDR: () => 'rejected' },
    });
    const rejected = await client.withdraw(
      user,
      { shares: 1n, minAmountA: 1n, minAmountB: 1n },
      { skipConfirmation: true },
    );
    expect(rejected.success).toBe(false);
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('supports late subscription, unsubscribe, and isolates failing hooks', async () => {
    const failing = jest.fn(() => {
      throw new Error('cache unavailable');
    });
    const late = jest.fn();
    const client = new VaultClient(new Address(vaultId), networkConfig, {
      cacheInvalidation: failing,
    });
    const unsubscribe = client.onCacheInvalidate(late);
    const user = Keypair.random();
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(user.publicKey(), '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'tx-2' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    };

    await expect(
      client.deposit(
        user,
        { amountA: 1n, amountB: 1n, minShares: 1n },
        { skipConfirmation: true },
      ),
    ).resolves.toMatchObject({ success: true });
    expect(late).toHaveBeenCalledTimes(1);
    unsubscribe();
    await client.harvest(user, { skipConfirmation: true });
    expect(late).toHaveBeenCalledTimes(1);
  });

  it('exposes a reusable hook registry that swallows observer failures', async () => {
    const hub = new CacheInvalidationHub(() => {
      throw new Error('bad observer');
    });
    const seen = jest.fn();
    const off = hub.onInvalidate(seen);
    await hub.notify({
      client: 'sdk',
      operation: 'manual',
      timestamp: new Date().toISOString(),
    });
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    expect(hub.size).toBe(1);

    await expect(
      notifyCacheInvalidation([seen], {
        client: 'sdk',
        operation: 'manual',
        timestamp: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
  });

  it('notifies after a successful rebalancer write', async () => {
    const hook = jest.fn();
    const admin = Keypair.random();
    const client = new RebalancerClient(networkConfig, [], { cacheInvalidation: hook });
    (client as any).server = {
      getAccount: jest.fn().mockResolvedValue(new Account(admin.publicKey(), '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'reb-1' }),
      getTransaction: jest.fn().mockResolvedValue({
        status: 'SUCCESS',
        returnValue: nativeToScVal(7, { type: 'u32' }),
      }),
    };

    const result = await client.createStrategy(
      admin,
      'balanced',
      2,
      100,
      500,
      3600,
      [],
    );
    expect(result.success).toBe(true);
    expect(hook).toHaveBeenCalledWith(
      expect.objectContaining({
        client: 'rebalancer',
        operation: 'create_strategy',
        contractId: vaultId,
        transactionHash: 'reb-1',
      }),
    );
  });
});
