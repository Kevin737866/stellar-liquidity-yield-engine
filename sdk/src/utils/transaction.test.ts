import { checkRpcHealth, RpcHealthCheckError } from './transaction';
import { Account, Address, Keypair, StrKey } from 'stellar-sdk';
import { GovernanceSDK } from '../governance';
import { VaultClient } from '../vaultClient';
import {
  DEFAULT_CONFIRMATION_POLL_INTERVAL_MS,
  DEFAULT_CONFIRMATION_TIMEOUT_MS,
  validateConfirmationTiming,
  waitForTransaction,
} from './transaction';

describe('checkRpcHealth', () => {
  const endpoint = 'https://soroban.example.com';

  it('returns a report for a healthy endpoint', async () => {
    const server = {
      serverURL: { toString: () => endpoint },
      getHealth: jest.fn().mockResolvedValue({ status: 'healthy' }),
    };

    const report = await checkRpcHealth(server as any, { timeoutMs: 100 });

    expect(report.endpoint).toBe(endpoint);
    expect(report.status).toBe('healthy');
    expect(report.latencyMs).toBeGreaterThanOrEqual(0);
    expect(report.checkedAt).toBeGreaterThan(0);
    expect(server.getHealth).toHaveBeenCalledTimes(1);
  });

  it('rejects if the endpoint reports an unhealthy status', async () => {
    const server = {
      serverURL: { toString: () => endpoint },
      getHealth: jest.fn().mockResolvedValue({ status: 'unhealthy' }),
    };

    await expect(checkRpcHealth(server as any)).rejects.toMatchObject({
      name: 'RpcHealthCheckError',
      endpoint,
    });
  });

  it('reports transport failures with endpoint context', async () => {
    const server = {
      serverURL: { toString: () => endpoint },
      getHealth: jest.fn().mockRejectedValue(new Error('connection refused')),
    };

    await expect(checkRpcHealth(server as any)).rejects.toThrow(
      `${endpoint}: connection refused`,
    );
  });

  it('times out when the endpoint does not respond', async () => {
    const server = {
      serverURL: { toString: () => endpoint },
      getHealth: jest.fn().mockReturnValue(new Promise(() => {})),
    };

    await expect(checkRpcHealth(server as any, { timeoutMs: 1 })).rejects.toBeInstanceOf(
      RpcHealthCheckError,
    );
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid timeout %s',
    async (timeoutMs) => {
      const server = {
        serverURL: { toString: () => endpoint },
        getHealth: jest.fn(),
      };

      await expect(
        checkRpcHealth(server as any, { timeoutMs }),
      ).rejects.toThrow('timeoutMs must be a positive finite number');
      expect(server.getHealth).not.toHaveBeenCalled();
    },
  );
});
describe('validateConfirmationTiming', () => {
  it('accepts positive finite values', () => {
    expect(() =>
      validateConfirmationTiming(DEFAULT_CONFIRMATION_TIMEOUT_MS, DEFAULT_CONFIRMATION_POLL_INTERVAL_MS),
    ).not.toThrow();
    expect(() => validateConfirmationTiming(1, 1)).not.toThrow();
  });

  it('rejects zero, negative, or non-finite values', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => validateConfirmationTiming(bad, 100)).toThrow(/Invalid confirmation timeoutMs/);
      expect(() => validateConfirmationTiming(1000, bad)).toThrow(/Invalid confirmation poll intervalMs/);
    }
  });
});

describe('waitForTransaction', () => {
  it('polls past NOT_FOUND and returns when SUCCESS arrives', async () => {
    const mockServer = {
      getTransaction: jest
        .fn()
        .mockResolvedValueOnce({ status: 'NOT_FOUND' })
        .mockResolvedValueOnce({ status: 'SUCCESS', ledger: 42 }),
    } as any;

    const result = await waitForTransaction(mockServer, 'tx_hash_1', {
      timeoutMs: 500,
      intervalMs: 5,
    });

    expect(result).toEqual({ status: 'SUCCESS', ledger: 42 });
    expect(mockServer.getTransaction).toHaveBeenCalledTimes(2);
  });

  it('throws with configured timeoutMs when confirmation exceeds deadline', async () => {
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    const mockServer = {
      getTransaction: jest.fn().mockResolvedValue({ status: 'NOT_FOUND' }),
    } as any;

    await expect(
      waitForTransaction(mockServer, 'tx_timeout', {
        timeoutMs: 25,
        intervalMs: 5,
      }),
    ).rejects.toThrow('Timed out after 25ms waiting for transaction tx_timeout');

    expect(infoSpy).toHaveBeenCalled();
    infoSpy.mockRestore();
  });

  it('rejects invalid timeoutMs or intervalMs before polling', async () => {
    const mockServer = { getTransaction: jest.fn() } as any;

    await expect(
      waitForTransaction(mockServer, 'tx_bad', { timeoutMs: 0, intervalMs: 10 }),
    ).rejects.toThrow(/Invalid confirmation timeoutMs/);
    await expect(
      waitForTransaction(mockServer, 'tx_bad', { timeoutMs: 100, intervalMs: -5 }),
    ).rejects.toThrow(/Invalid confirmation poll intervalMs/);
    expect(mockServer.getTransaction).not.toHaveBeenCalled();
  });
});

describe('VaultClient configurable confirmation timeout', () => {
  const vaultId = new Address(StrKey.encodeContract(Buffer.alloc(32, 2)));
  const networkConfig = {
    network: 'testnet' as const,
    horizonUrl: 'https://horizon-testnet.stellar.org',
    sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
  };

  it('rejects invalid client-level confirmation timing options', () => {
    expect(
      () =>
        new VaultClient(vaultId, networkConfig, {
          confirmationTimeoutMs: 0,
        }),
    ).toThrow(/Invalid confirmation timeoutMs/);
    expect(
      () =>
        new VaultClient(vaultId, networkConfig, {
          confirmationPollIntervalMs: -10,
        }),
    ).toThrow(/Invalid confirmation poll intervalMs/);
  });

  it('uses per-call confirmationTimeoutMs override and supports skipConfirmation', async () => {
    const client = new VaultClient(vaultId, networkConfig, {
      confirmationTimeoutMs: 5000,
      confirmationPollIntervalMs: 5,
    });
    const userPublicKey = Keypair.random().publicKey();
    const user = {
      getPublicKey: async () => userPublicKey,
      signTransaction: async (tx: any) => tx,
    };
    const mockServer = {
      getAccount: jest.fn().mockResolvedValue(new Account(userPublicKey, '1')),
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'hash_abc' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'NOT_FOUND' }),
    };
    (client as any).server = mockServer;

    await expect(
      client.deposit(
        user,
        { amountA: 10n, amountB: 10n, minShares: 1n },
        { confirmationTimeoutMs: 25, confirmationPollIntervalMs: 5 },
      ),
    ).rejects.toThrow('Timed out after 25ms waiting for transaction hash_abc');

    mockServer.getTransaction.mockClear();
    const skipped = await client.deposit(
      user,
      { amountA: 10n, amountB: 10n, minShares: 1n },
      { skipConfirmation: true },
    );
    expect(skipped.success).toBe(true);
    expect(mockServer.getTransaction).not.toHaveBeenCalled();
  });
});

describe('GovernanceSDK configurable confirmation timeout', () => {
  it('uses client default confirmationTimeoutMs and allows per-call override', async () => {
    const sdk = new GovernanceSDK(
      'https://soroban-testnet.stellar.org',
      'Test SDF Network ; September 2015',
      undefined,
      {},
      { confirmationTimeoutMs: 25, confirmationPollIntervalMs: 5 },
    );
    const mockServer = {
      sendTransaction: jest.fn().mockResolvedValue({ status: 'PENDING', hash: 'gov_hash' }),
      getTransaction: jest.fn().mockResolvedValue({ status: 'NOT_FOUND' }),
    };
    (sdk as any).server = mockServer;

    const resDefault = await sdk.submitTransaction({} as any);
    expect(resDefault.success).toBe(false);
    expect(resDefault.error).toContain('Timed out after 25ms');

    const resOverride = await sdk.submitTransaction({} as any, {
      timeoutMs: 40,
      pollIntervalMs: 5,
    });
    expect(resOverride.success).toBe(false);
    expect(resOverride.error).toContain('Timed out after 40ms');
  });

  it('rejects invalid confirmation timing in constructor or submitTransaction', async () => {
    expect(
      () =>
        new GovernanceSDK(
          'https://soroban-testnet.stellar.org',
          'Test SDF Network ; September 2015',
          undefined,
          {},
          { confirmationTimeoutMs: -1 },
        ),
    ).toThrow(/Invalid confirmation timeoutMs/);

    const sdk = new GovernanceSDK(
      'https://soroban-testnet.stellar.org',
      'Test SDF Network ; September 2015',
    );
    await expect(sdk.submitTransaction({} as any, { timeoutMs: 0 })).rejects.toThrow(
      /Invalid confirmation timeoutMs/,
    );
  });
});
