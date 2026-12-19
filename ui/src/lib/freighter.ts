import { Transaction, TransactionBuilder, Networks } from 'stellar-sdk';
import {
  guardWalletSigner,
  WalletMismatchError,
  type TransactionSigner,
} from 'stellar-liquidity-yield-engine-sdk';

/**
 * Minimal typings for the Freighter browser extension's injected API
 * (`window.freighterApi`). Keep these loose so the helper keeps working as
 * Freighter's SDK evolves.
 */
declare global {
  interface Window {
    freighterApi?: {
      isConnected: () => Promise<{ isConnected: boolean }>;
      getPublicKey: () => Promise<string>;
      getNetworkDetails?: () => Promise<{
        networkPassphrase?: string;
        network?: string;
      }>;
      getNetwork?: () => Promise<string>;
      signTransaction: (
        txXdr: string,
        opts?: { networkPassphrase?: string; network?: string }
      ) => Promise<string>;
    };
  }
}

export type FreighterNetwork = 'testnet' | 'mainnet';

export const isFreighterAvailable = (): boolean =>
  typeof window !== 'undefined' && !!window.freighterApi;

export const isFreighterConnected = async (): Promise<boolean> => {
  if (!isFreighterAvailable()) return false;
  try {
    const { isConnected } = await window.freighterApi!.isConnected();
    return isConnected;
  } catch {
    return false;
  }
};

export const getFreighterPublicKey = async (): Promise<string> => {
  if (!isFreighterAvailable()) {
    throw new Error('Freighter is not installed. Add the Freighter extension to your browser.');
  }
  return window.freighterApi!.getPublicKey();
};

export const getNetworkPassphrase = (network: FreighterNetwork): string =>
  network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

const networkPassphraseForName = (name: string): string | undefined => {
  switch (name.trim().toLowerCase()) {
    case 'testnet':
      return Networks.TESTNET;
    case 'mainnet':
    case 'public':
      return Networks.PUBLIC;
    default:
      return undefined;
  }
};

/**
 * Ask the wallet which network it is connected to. Returns `undefined` when
 * the installed Freighter version does not expose the network, in which case
 * the SDK guard skips the network comparison instead of guessing.
 */
export const getFreighterNetworkPassphrase = async (): Promise<string | undefined> => {
  if (!isFreighterAvailable()) return undefined;
  try {
    const details = await window.freighterApi!.getNetworkDetails?.();
    if (details?.networkPassphrase) return details.networkPassphrase;
    const name = await window.freighterApi!.getNetwork?.();
    return name ? networkPassphraseForName(name) : undefined;
  } catch {
    return undefined;
  }
};

export interface FreighterSignerOptions {
  /**
   * Account the transaction must be signed by. When omitted, the SDK guard
   * still compares the connected wallet with the transaction source account.
   */
  expectedPublicKey?: string;
}

/**
 * Build a `TransactionSigner` backed by Freighter. It can be passed straight
 * into `VaultClient.deposit/withdraw/harvest` as the `userKeyPair` argument —
 * the client detects the async `getPublicKey`/`signTransaction` shape and
 * signs real transactions through the wallet.
 *
 * The signer is wrapped by the SDK's wallet guard, so a wallet connected to a
 * different account or network is reported before Freighter opens its signing
 * prompt.
 */
export const createFreighterSigner = (
  network: FreighterNetwork,
  options: FreighterSignerOptions = {}
): TransactionSigner => {
  const expectedNetworkPassphrase = getNetworkPassphrase(network);

  const signer: TransactionSigner = {
    async getPublicKey() {
      return getFreighterPublicKey();
    },
    async getNetworkPassphrase() {
      return getFreighterNetworkPassphrase();
    },
    async signTransaction(tx: Transaction, networkPassphrase: string) {
      if (!isFreighterAvailable()) {
        throw new Error('Freighter is not installed. Add the Freighter extension to your browser.');
      }
      if (networkPassphrase !== expectedNetworkPassphrase) {
        throw new WalletMismatchError([
          {
            kind: 'network',
            expected: expectedNetworkPassphrase,
            actual: networkPassphrase,
            message:
              `The transaction targets "${networkPassphrase}" but this signer is ` +
              `configured for "${expectedNetworkPassphrase}".`,
          },
        ]);
      }
      const signedXdr = await window.freighterApi!.signTransaction(tx.toXDR(), {
        networkPassphrase
      });
      return TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
    }
  };

  return guardWalletSigner(signer, {
    expectedPublicKey: options.expectedPublicKey,
    expectedNetworkPassphrase
  });
};

export const shortenAddress = (address: string, head = 6, tail = 4): string =>
  address.length > head + tail + 3
    ? `${address.slice(0, head)}…${address.slice(-tail)}`
    : address;