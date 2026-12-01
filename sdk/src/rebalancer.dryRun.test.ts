import { Account, Address, Keypair, StrKey, nativeToScVal } from 'stellar-sdk';
import { RebalancerClient } from './rebalancer';
import type { RebalanceProposal } from './types';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 3));
const POOL_A = new Address(StrKey.encodeContract(Buffer.alloc(32, 4)));
const POOL_B = new Address(StrKey.encodeContract(Buffer.alloc(32, 5)));

const proposal: RebalanceProposal = {
  fromPool: POOL_A,
  toPool: POOL_B,
  amountA: 1_000n,
  amountB: 2_000n,
  expectedApyImprovement: 150,
  estimatedGasCost: 10n,
  timestamp: 1_700_000_000,
  postRebalanceIlBps: 25,
};

function makeClient() {
  const client = new RebalancerClient({
    network: 'testnet',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
    contracts: {
      yieldEngine: CONTRACT_ID,
      rewardDistributor: CONTRACT_ID,
      rebalanceEngine: CONTRACT_ID,
      strategyRegistry: CONTRACT_ID,
    },
  });
  const server = {
    getAccount: jest.fn().mockResolvedValue(
      new Account(Keypair.random().publicKey(), '1'),
    ),
    simulateTransaction: jest.fn(),
    sendTransaction: jest.fn(),
    getTransaction: jest.fn(),
  };
  (client as any).server = server;
  return { client, server };
}

describe('RebalancerClient.executeRebalance dry-run', () => {
  it('simulates the rebalance without signing or submitting it', async () => {
    const { client, server } = makeClient();
    server.simulateTransaction.mockResolvedValue({
      result: { retval: nativeToScVal(true, { type: 'bool' }) },
    });
    const signer = {
      getPublicKey: jest.fn().mockResolvedValue(Keypair.random().publicKey()),
      sign: jest.fn(),
      signTransaction: jest.fn(),
    };

    const result = (await client.executeRebalance(signer as any, proposal, {
      dryRun: true,
    })) as any;

    expect(result).toMatchObject({
      dryRun: true,
      success: true,
      executed: false,
      wouldExecute: true,
    });
    expect(result.hash).toEqual(expect.any(String));
    expect(result.proposal).toBe(proposal);
    expect(server.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(server.sendTransaction).not.toHaveBeenCalled();
    expect(signer.sign).not.toHaveBeenCalled();
    expect(signer.signTransaction).not.toHaveBeenCalled();
  });

  it('reports the contract refusing the rebalance without submitting', async () => {
    const { client, server } = makeClient();
    server.simulateTransaction.mockResolvedValue({
      result: { retval: nativeToScVal(false, { type: 'bool' }) },
    });

    const result = (await client.executeRebalance(
      Keypair.random(),
      proposal,
      { dryRun: true },
    )) as any;

    expect(result).toMatchObject({
      dryRun: true,
      success: true,
      wouldExecute: false,
    });
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it('surfaces a failed simulation as an unsuccessful dry run', async () => {
    const { client, server } = makeClient();
    server.simulateTransaction.mockResolvedValue({
      error: 'transaction simulation failed: insufficient allowance',
    });

    const result = (await client.executeRebalance(
      Keypair.random(),
      proposal,
      { dryRun: true },
    )) as any;

    expect(result.success).toBe(false);
    expect(result.wouldExecute).toBe(false);
    expect(result.error).toContain('insufficient allowance');
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it('still requires a signer for a dry run', async () => {
    const { client } = makeClient();

    await expect(
      client.executeRebalance(undefined as any, proposal, { dryRun: true }),
    ).rejects.toMatchObject({ code: 'SIGNER_REQUIRED' });
  });
});
