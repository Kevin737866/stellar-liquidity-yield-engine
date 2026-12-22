import { checkNetworkPassphrase, NetworkPassphraseError } from './networkPassphrase';

const TESTNET = 'Test SDF Network ; September 2015';
const MAINNET = 'Public Global Stellar Network ; September 2015';

const source = (impl: () => Promise<{ passphrase?: unknown }>) => ({ getNetwork: impl });

describe('checkNetworkPassphrase (#400)', () => {
  it('resolves with the RPC passphrase when it matches', async () => {
    await expect(checkNetworkPassphrase(source(async () => ({ passphrase: TESTNET })), TESTNET)).resolves.toBe(TESTNET);
  });

  it('rejects a mismatch with the expected and actual values', async () => {
    const err = await checkNetworkPassphrase(source(async () => ({ passphrase: MAINNET })), TESTNET).catch((e) => e);
    expect(err).toBeInstanceOf(NetworkPassphraseError);
    expect(err.code).toBe('NETWORK_PASSPHRASE_MISMATCH');
    expect(err.expected).toBe(TESTNET);
    expect(err.actual).toBe(MAINNET);
  });

  it('treats an RPC failure as unavailable, never as a pass', async () => {
    const err = await checkNetworkPassphrase(source(async () => { throw new Error('ECONNREFUSED'); }), TESTNET).catch((e) => e);
    expect(err.code).toBe('NETWORK_UNAVAILABLE');
    expect(err.message).toContain('ECONNREFUSED');
  });

  it.each([
    ['missing passphrase', {}],
    ['empty passphrase', { passphrase: '' }],
    ['non-string passphrase', { passphrase: 42 }],
  ])('rejects a response with a %s as invalid', async (_name, info) => {
    const err = await checkNetworkPassphrase(source(async () => info), TESTNET).catch((e) => e);
    expect(err.code).toBe('NETWORK_RESPONSE_INVALID');
  });

  it('requires an expected passphrase', async () => {
    await expect(checkNetworkPassphrase(source(async () => ({ passphrase: TESTNET })), '')).rejects.toThrow(TypeError);
  });
});
