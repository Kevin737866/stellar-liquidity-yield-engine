import { Keypair } from 'stellar-sdk';
import { getKeeperReadiness } from './keeperReadiness';
import { GovernanceSDK } from './governance';

const healthyServer = () => ({
  serverURL: { toString: () => 'https://rpc.example.test' },
  getHealth: jest.fn().mockResolvedValue({ status: 'healthy' }),
});

describe('keeper readiness', () => {
  it('reports a healthy RPC and signer as ready', async () => {
    const report = await getKeeperReadiness(healthyServer(), Keypair.random());

    expect(report.ready).toBe(true);
    expect(report.rpc).toMatchObject({ configured: true, healthy: true, endpoint: 'https://rpc.example.test' });
    expect(report.signer.publicKey).toMatch(/^G/);
  });

  it('reports missing signer without throwing', async () => {
    const report = await getKeeperReadiness(healthyServer());

    expect(report.ready).toBe(false);
    expect(report.signer).toMatchObject({ configured: false, error: 'Keeper signer is not configured' });
  });

  it('reports RPC failures and preserves signer diagnostics', async () => {
    const server = healthyServer();
    server.getHealth.mockRejectedValue(new Error('connection refused'));
    const report = await getKeeperReadiness(server, Keypair.random());

    expect(report.ready).toBe(false);
    expect(report.rpc.healthy).toBe(false);
    expect(report.rpc.error).toMatch(/connection refused/);
    expect(report.signer.publicKey).toMatch(/^G/);
  });

  it('exposes readiness on the governance operations surface', async () => {
    const sdk = new GovernanceSDK('https://rpc.example.test', 'test passphrase', Keypair.random());
    (sdk as any).server = healthyServer();

    await expect(sdk.getKeeperReadiness()).resolves.toMatchObject({ ready: true });
  });
});
