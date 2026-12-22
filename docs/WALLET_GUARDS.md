# Wallet account and network guards

A wallet can sign for a different account or a different network than the
transaction expects. The signature is valid, so the mistake only surfaces
on-chain. `sdk/src/utils/walletGuard.ts` compares the wallet with the
transaction before any signature is requested.

## API

```ts
import {
  assertWalletMatches,
  detectWalletMismatches,
  guardWalletSigner,
  WalletMismatchError,
} from 'stellar-liquidity-yield-engine-sdk';

// Check once, before building or signing.
const mismatches = detectWalletMismatches(
  { publicKey: walletAddress, networkPassphrase: walletNetwork },
  { expectedPublicKey: userAddress, expectedNetworkPassphrase: Networks.TESTNET },
);

// Or throw a structured error.
assertWalletMatches(wallet, expectation);

// Or wrap a signer so every signature request is guarded.
const signer = guardWalletSigner(freighterSigner, {
  expectedPublicKey: userAddress,
  expectedNetworkPassphrase: Networks.TESTNET,
});
```

`WalletMismatchError` exposes:

- `code` — always `WALLET_MISMATCH`
- `mismatches` — every account and network difference found
- `kinds` — distinct `'account'` / `'network'` values
- `has(kind)` — convenience predicate

## Behaviour

Normal operation:

- matching account and network pass through with no change
- surrounding whitespace is trimmed before comparison
- all mismatches are reported together, not just the first

Boundaries:

- an absent wallet account is reported as an account mismatch when an account
  is required
- an absent wallet network is skipped by default, because older wallet
  versions cannot report it
- set `requireNetworkPassphrase: true` when an unknown network must block
  signing

Failure handling:

- `guardWalletSigner` resolves the wallet account (and network when the signer
  exposes `getNetworkPassphrase`) before calling `signTransaction`
- on any mismatch the wrapped signer is never called, so the wallet prompt
  never opens
- expectations fall back to the transaction itself: `transaction.source` and
  the passphrase passed to `signTransaction`
- `checkSourceAccount: false` / `checkNetwork: false` disable an individual
  check

## Integration

`VaultClient` and `RebalancerClient` run the same check in their signing path
for any async wallet signer. `VaultClient` rethrows `WalletMismatchError`
unchanged; other failures keep their existing `VaultError`/`RebalanceError`
wrapping.

The UI's `createFreighterSigner(network, { expectedPublicKey })` wraps the
Freighter signer with `guardWalletSigner` and reports the wallet network from
`getNetworkDetails()` / `getNetwork()` when the installed version supports it.
