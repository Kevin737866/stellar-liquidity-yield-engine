/**
 * Wallet/account guards for the SDK transaction lifecycle.
 *
 * A wallet can sign a transaction for the wrong account or the wrong network
 * without the caller noticing. The transaction is valid, so it is submitted
 * and either fails on-chain or — worse for a mainnet/testnet mix-up — succeeds
 * somewhere the user did not intend. The signing prompt is the last point
 * where the mismatch can be caught cheaply, so this module compares the
 * wallet's account and network against what the transaction expects and throws
 * a structured {@link WalletMismatchError} before any signature is requested.
 *
 * `guardWalletSigner` wraps an async wallet signer and applies the checks on
 * every `signTransaction` call:
 *
 * ```ts
 * const signer = guardWalletSigner(freighterSigner, {
 *   expectedPublicKey: userAddress,
 *   expectedNetworkPassphrase: Networks.TESTNET,
 * });
 *
 * await client.deposit(signer, params); // throws before Freighter opens
 * ```
 */

import type { TransactionSigner } from '../types';

export type WalletMismatchKind = 'account' | 'network';

/** A single account or network difference between wallet and expectation. */
export interface WalletMismatch {
  kind: WalletMismatchKind;
  /** Value the transaction requires. */
  expected: string;
  /** Value the wallet reports, or `null` when it could not be determined. */
  actual: string | null;
  /** Human-readable explanation, safe to show to a user. */
  message: string;
}

/** The wallet state used for comparison. Missing values are "unknown". */
export interface WalletContext {
  /** Account the wallet is currently connected to. */
  publicKey?: string | null;
  /** Network passphrase the wallet reports, when it can report one. */
  networkPassphrase?: string | null;
}

export interface WalletExpectation {
  /** Account the transaction must be signed by. */
  expectedPublicKey?: string | null;
  /** Network passphrase the transaction must be signed for. */
  expectedNetworkPassphrase?: string | null;
  /**
   * Treat an unknown wallet network as a mismatch. Defaults to `false` so
   * wallets that cannot report their network still work; set it to `true`
   * when a network mismatch is unacceptable and the wallet supports reporting.
   */
  requireNetworkPassphrase?: boolean;
}

/** Options for {@link guardWalletSigner}. */
export interface GuardWalletSignerOptions extends WalletExpectation {
  /**
   * Check the wallet account against the transaction source when no explicit
   * `expectedPublicKey` is given. Defaults to `true`.
   */
  checkSourceAccount?: boolean;
  /** Check the wallet network. Defaults to `true`. */
  checkNetwork?: boolean;
}

/** Thrown when the wallet does not match the transaction's expectations. */
export class WalletMismatchError extends Error {
  readonly code = 'WALLET_MISMATCH';
  readonly mismatches: WalletMismatch[];

  constructor(mismatches: WalletMismatch[]) {
    super(
      mismatches.length === 0
        ? 'Wallet does not match the transaction requirements'
        : mismatches.map((mismatch) => mismatch.message).join('; '),
    );
    this.name = 'WalletMismatchError';
    this.mismatches = mismatches;
    // Restore the prototype chain for ES5 targets and instanceof checks.
    Object.setPrototypeOf(this, WalletMismatchError.prototype);
  }

  /** Distinct mismatch kinds present in this error. */
  get kinds(): WalletMismatchKind[] {
    return [...new Set(this.mismatches.map((mismatch) => mismatch.kind))];
  }

  /** Whether the error contains a mismatch of the given kind. */
  has(kind: WalletMismatchKind): boolean {
    return this.mismatches.some((mismatch) => mismatch.kind === kind);
  }
}

function normalize(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Compare the wallet's account and network with the transaction expectations.
 *
 * Returns every mismatch found instead of stopping at the first, so a caller
 * can show the user everything that needs fixing at once. Missing expectations
 * and unknown wallet values (except when `requireNetworkPassphrase` is set)
 * are skipped: the guard only reports what it can prove is wrong.
 */
export function detectWalletMismatches(
  wallet: WalletContext,
  expectation: WalletExpectation,
): WalletMismatch[] {
  const mismatches: WalletMismatch[] = [];

  const expectedKey = normalize(expectation.expectedPublicKey);
  if (expectedKey) {
    const actualKey = normalize(wallet.publicKey);
    if (!actualKey) {
      mismatches.push({
        kind: 'account',
        expected: expectedKey,
        actual: null,
        message:
          'No wallet account is connected. Connect the wallet that owns ' +
          `${expectedKey} before signing.`,
      });
    } else if (actualKey !== expectedKey) {
      mismatches.push({
        kind: 'account',
        expected: expectedKey,
        actual: actualKey,
        message:
          `Wallet account ${actualKey} does not match the transaction account ` +
          `${expectedKey}. Switch accounts in the wallet before signing.`,
      });
    }
  }

  const expectedNetwork = normalize(expectation.expectedNetworkPassphrase);
  if (expectedNetwork) {
    const actualNetwork = normalize(wallet.networkPassphrase);
    if (!actualNetwork) {
      if (expectation.requireNetworkPassphrase) {
        mismatches.push({
          kind: 'network',
          expected: expectedNetwork,
          actual: null,
          message:
            'Could not determine the wallet network, so it cannot be verified ' +
            `against the required network "${expectedNetwork}".`,
        });
      }
    } else if (actualNetwork !== expectedNetwork) {
      mismatches.push({
        kind: 'network',
        expected: expectedNetwork,
        actual: actualNetwork,
        message:
          `Wallet is connected to "${actualNetwork}" but the transaction targets ` +
          `"${expectedNetwork}". Switch networks in the wallet before signing.`,
      });
    }
  }

  return mismatches;
}

/**
 * Throw a {@link WalletMismatchError} when the wallet does not match the
 * expectations. A no-op when everything matches or nothing can be verified.
 */
export function assertWalletMatches(
  wallet: WalletContext,
  expectation: WalletExpectation,
): void {
  const mismatches = detectWalletMismatches(wallet, expectation);
  if (mismatches.length > 0) {
    throw new WalletMismatchError(mismatches);
  }
}

/** Wallet signers may optionally expose the network they are configured for. */
export interface NetworkAwareSigner extends TransactionSigner {
  getNetworkPassphrase?(): Promise<string | null | undefined>;
}

/**
 * Read the wallet's current account and (when supported) network. Exposed so
 * transaction clients can run the same check before requesting a signature.
 */
export async function readWalletContext(signer: NetworkAwareSigner): Promise<WalletContext> {
  return {
    publicKey: await signer.getPublicKey(),
    networkPassphrase:
      typeof signer.getNetworkPassphrase === 'function'
        ? await signer.getNetworkPassphrase()
        : null,
  };
}

/**
 * Wrap a wallet signer so every signature request is preceded by an account
 * and network check.
 *
 * The wrapper resolves the wallet's current account (and network when the
 * signer exposes `getNetworkPassphrase`) and throws before calling
 * `signer.signTransaction` on any mismatch. Expectations fall back to the
 * transaction itself: the source account and the passphrase the SDK is about
 * to sign for.
 */
export function guardWalletSigner(
  signer: NetworkAwareSigner,
  options: GuardWalletSignerOptions = {},
): TransactionSigner {
  return {
    async getPublicKey() {
      return signer.getPublicKey();
    },

    async signTransaction(transaction, networkPassphrase) {
      const expectedPublicKey =
        options.checkSourceAccount === false
          ? options.expectedPublicKey
          : options.expectedPublicKey ?? transaction.source;

      const expectedNetworkPassphrase =
        options.checkNetwork === false
          ? options.expectedNetworkPassphrase
          : options.expectedNetworkPassphrase ?? networkPassphrase;

      const wallet = await readWalletContext(signer);

      assertWalletMatches(wallet, {
        expectedPublicKey,
        expectedNetworkPassphrase,
        requireNetworkPassphrase: options.requireNetworkPassphrase,
      });

      return signer.signTransaction(transaction, networkPassphrase);
    },
  };
}
