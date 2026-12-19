import type { Transaction } from 'stellar-sdk';
import {
  WalletMismatchError,
  assertWalletMatches,
  detectWalletMismatches,
  guardWalletSigner,
  type NetworkAwareSigner,
} from './walletGuard';

const ACCOUNT_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ACCOUNT_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBR5Z';
const TESTNET = 'Test SDF Network ; September 2015';
const MAINNET = 'Public Global Stellar Network ; September 2015';

function txFrom(source: string): Transaction {
  return { source } as unknown as Transaction;
}

function fakeSigner(overrides: Partial<NetworkAwareSigner> = {}): NetworkAwareSigner {
  return {
    getPublicKey: async () => ACCOUNT_A,
    signTransaction: async (transaction) => transaction,
    ...overrides,
  };
}

describe('detectWalletMismatches', () => {
  it('reports nothing when there is nothing to verify', () => {
    expect(detectWalletMismatches({}, {})).toEqual([]);
  });

  it('accepts a matching account', () => {
    expect(
      detectWalletMismatches({ publicKey: ACCOUNT_A }, { expectedPublicKey: ACCOUNT_A }),
    ).toEqual([]);
  });

  it('trims surrounding whitespace before comparing', () => {
    expect(
      detectWalletMismatches({ publicKey: `  ${ACCOUNT_A} ` }, { expectedPublicKey: ACCOUNT_A }),
    ).toEqual([]);
  });

  it('reports an account mismatch with both addresses', () => {
    const [mismatch] = detectWalletMismatches(
      { publicKey: ACCOUNT_B },
      { expectedPublicKey: ACCOUNT_A },
    );

    expect(mismatch.kind).toBe('account');
    expect(mismatch.expected).toBe(ACCOUNT_A);
    expect(mismatch.actual).toBe(ACCOUNT_B);
    expect(mismatch.message).toContain(ACCOUNT_B);
    expect(mismatch.message).toContain(ACCOUNT_A);
  });

  it('reports a disconnected wallet when an account is required', () => {
    const [mismatch] = detectWalletMismatches({}, { expectedPublicKey: ACCOUNT_A });

    expect(mismatch.kind).toBe('account');
    expect(mismatch.actual).toBeNull();
    expect(mismatch.message).toMatch(/No wallet account is connected/);
  });

  it('accepts a matching network passphrase', () => {
    expect(
      detectWalletMismatches(
        { networkPassphrase: TESTNET },
        { expectedNetworkPassphrase: TESTNET },
      ),
    ).toEqual([]);
  });

  it('reports a network mismatch', () => {
    const [mismatch] = detectWalletMismatches(
      { networkPassphrase: MAINNET },
      { expectedNetworkPassphrase: TESTNET },
    );

    expect(mismatch.kind).toBe('network');
    expect(mismatch.expected).toBe(TESTNET);
    expect(mismatch.actual).toBe(MAINNET);
    expect(mismatch.message).toMatch(/Switch networks/);
  });

  it('skips an unknown wallet network by default', () => {
    expect(
      detectWalletMismatches({}, { expectedNetworkPassphrase: TESTNET }),
    ).toEqual([]);
  });

  it('reports an unknown wallet network when verification is required', () => {
    const [mismatch] = detectWalletMismatches(
      {},
      { expectedNetworkPassphrase: TESTNET, requireNetworkPassphrase: true },
    );

    expect(mismatch.kind).toBe('network');
    expect(mismatch.actual).toBeNull();
  });

  it('reports account and network mismatches together', () => {
    const mismatches = detectWalletMismatches(
      { publicKey: ACCOUNT_B, networkPassphrase: MAINNET },
      { expectedPublicKey: ACCOUNT_A, expectedNetworkPassphrase: TESTNET },
    );

    expect(mismatches.map((mismatch) => mismatch.kind)).toEqual(['account', 'network']);
  });
});

describe('assertWalletMatches', () => {
  it('does nothing when the wallet matches', () => {
    expect(() =>
      assertWalletMatches(
        { publicKey: ACCOUNT_A, networkPassphrase: TESTNET },
        { expectedPublicKey: ACCOUNT_A, expectedNetworkPassphrase: TESTNET },
      ),
    ).not.toThrow();
  });

  it('throws a WalletMismatchError carrying every mismatch', () => {
    try {
      assertWalletMatches(
        { publicKey: ACCOUNT_B, networkPassphrase: MAINNET },
        { expectedPublicKey: ACCOUNT_A, expectedNetworkPassphrase: TESTNET },
      );
      throw new Error('expected assertWalletMatches to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WalletMismatchError);
      const error = err as WalletMismatchError;
      expect(error.code).toBe('WALLET_MISMATCH');
      expect(error.kinds).toEqual(['account', 'network']);
      expect(error.has('account')).toBe(true);
      expect(error.has('network')).toBe(true);
      expect(error.message).toMatch(/does not match the transaction account/);
      expect(error.message).toMatch(/Wallet is connected to/);
    }
  });
});

describe('guardWalletSigner', () => {
  it('delegates signing when account and network match', async () => {
    const signed = txFrom(ACCOUNT_A);
    const signTransaction = jest.fn(async () => signed);
    const signer = fakeSigner({
      getNetworkPassphrase: async () => TESTNET,
      signTransaction,
    });

    const guarded = guardWalletSigner(signer, {
      expectedPublicKey: ACCOUNT_A,
      expectedNetworkPassphrase: TESTNET,
    });
    const tx = txFrom(ACCOUNT_A);
    await expect(guarded.signTransaction(tx, TESTNET)).resolves.toBe(signed);
    expect(signTransaction).toHaveBeenCalledWith(tx, TESTNET);
  });

  it('delegates getPublicKey', async () => {
    const signer = fakeSigner();
    const guarded = guardWalletSigner(signer);
    await expect(guarded.getPublicKey()).resolves.toBe(ACCOUNT_A);
  });

  it('checks the wallet account against the transaction source by default', async () => {
    const signTransaction = jest.fn();
    const signer = fakeSigner({ signTransaction });

    const guarded = guardWalletSigner(signer);

    await expect(guarded.signTransaction(txFrom(ACCOUNT_B), TESTNET)).rejects.toBeInstanceOf(
      WalletMismatchError,
    );
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it('checks the wallet network against the signing passphrase by default', async () => {
    const signTransaction = jest.fn();
    const signer = fakeSigner({ getNetworkPassphrase: async () => MAINNET, signTransaction });

    const guarded = guardWalletSigner(signer);

    await expect(guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET)).rejects.toMatchObject({
      code: 'WALLET_MISMATCH',
    });
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it('prefers an explicit expected account over the transaction source', async () => {
    const signer = fakeSigner();

    const guarded = guardWalletSigner(signer, { expectedPublicKey: ACCOUNT_B });

    await expect(guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET)).rejects.toBeInstanceOf(
      WalletMismatchError,
    );
  });

  it('can skip the source-account check', async () => {
    const signer = fakeSigner();
    const guarded = guardWalletSigner(signer, { checkSourceAccount: false });

    await expect(guarded.signTransaction(txFrom(ACCOUNT_B), TESTNET)).resolves.toBeDefined();
  });

  it('can skip the network check', async () => {
    const signer = fakeSigner({ getNetworkPassphrase: async () => MAINNET });
    const guarded = guardWalletSigner(signer, { checkNetwork: false });

    await expect(guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET)).resolves.toBeDefined();
  });

  it('does not fail when the wallet cannot report its network', async () => {
    const signer = fakeSigner();
    const guarded = guardWalletSigner(signer, { expectedNetworkPassphrase: TESTNET });

    await expect(guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET)).resolves.toBeDefined();
  });

  it('enforces the network when the signer requires verification', async () => {
    const signer = fakeSigner();
    const guarded = guardWalletSigner(signer, {
      expectedNetworkPassphrase: TESTNET,
      requireNetworkPassphrase: true,
    });

    await expect(guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET)).rejects.toBeInstanceOf(
      WalletMismatchError,
    );
  });

  it('reports both mismatches at once', async () => {
    const signer = fakeSigner({ getNetworkPassphrase: async () => MAINNET });
    const guarded = guardWalletSigner(signer, {
      expectedPublicKey: ACCOUNT_B,
      expectedNetworkPassphrase: TESTNET,
    });

    try {
      await guarded.signTransaction(txFrom(ACCOUNT_A), TESTNET);
      throw new Error('expected signing to be rejected');
    } catch (err) {
      expect(err).toBeInstanceOf(WalletMismatchError);
      expect((err as WalletMismatchError).kinds).toEqual(['account', 'network']);
    }
  });
});
