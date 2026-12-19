# Wallet Transaction Attempt Lifecycle and Resume (#420)

## Scope and mapping

Issue #420 describes a Pactum capability for recovering after a tab is closed
during submission. This repository has no `frontend/` directory or `packages/wallet/`
workspace. The existing wallet code lives in the UI module:

| Issue reference | This repository |
| --- | --- |
| `frontend/src/lib/wallet.ts` | `ui/src/lib/wallet.ts` (new attempt lifecycle module) |
| `frontend/src/lib/sorobanTxHelpers.ts` | `ui/src/lib/sorobanTxHelpers.ts` (read-only canonical status helpers) |
| `frontend/src/context/WalletContext.tsx` | No wallet context exists; existing `ui/src/hooks/useYieldVault.ts` and `ui/src/lib/freighter.ts` own connection and signing |
| `packages/wallet/` (proposed) | Kept in `ui/src/lib/` to match current UI imports and avoid a new package boundary |

Existing `ui/src/lib/freighter.ts`, `ui/src/hooks/useTxStatus.ts`,
`ui/src/hooks/useYieldVault.ts`, and SDK callers are unchanged. The new modules
are additive; no existing state names or signatures changed.

## States and transitions

Each intent ID has one persisted attempt record:

```text
preparation -> signing -> submission -> confirmed
                    |          |  \-> failed
                    |          \-> unknown -> (read-only resume)
                    \-> failed
```

| State | Meaning |
| --- | --- |
| `preparation` | Canonical intent is validated and persisted before any wallet call. |
| `signing` | The signer has been asked for the source account and signature. |
| `submission` | A transaction hash was accepted by the submission boundary. |
| `confirmed` | Canonical Soroban RPC reported `SUCCESS` for the recorded hash. |
| `failed` | A definitive failure occurred. Only a local failure with no hash and `retryable: true` can be retried explicitly. |
| `unknown` | The outcome cannot be confirmed (for example a submission timeout, `NOT_FOUND`, or an RPC error). The recorded hash, if any, is kept. |

Transition rules enforced by `TransactionAttemptManager`:

- A second attempt with the same intent ID is refused with `DUPLICATE_ATTEMPT`
  while the attempt is in flight, confirmed, failed without retry permission, or
  unknown. The same intent ID with a different canonical intent is refused with
  `INTENT_CONFLICT`.
- `markSubmission` is idempotent for the same hash and refuses a different hash
  with `DUPLICATE_SUBMISSION`.
- Once a transaction hash exists, failures are never marked retryable.
- A failed attempt can only be restarted with `retryFailed: true` when
  `retryable` is true and `txHash` is null. The attempt number increments and
  the history records `retry_started`.

## Resume without a second payment

`TransactionAttemptManager.resumeAttempt(intentId, statusClient)` accepts only a
read-only `CanonicalStatusClient`. It has no signer or submit callback, so the
resume path cannot request a second payment.

Resume behavior:

| Stored state | Canonical result | New state |
| --- | --- | --- |
| `submission` / `unknown` with hash | `SUCCESS` | `confirmed` (stale local state corrected) |
| `submission` / `unknown` with hash | `FAILED` | `failed`, `TRANSACTION_FAILED`, not retryable |
| `submission` / `unknown` with hash | `NOT_FOUND` | `unknown`, `CANONICAL_NOT_FOUND`, hash kept |
| `submission` / `unknown` with hash | timeout or provider error | `unknown`, hash kept, no resubmit |
| `submission` / `unknown` without hash | not checked | `unknown`, `MISSING_TX_HASH`, no resubmit |
| `preparation` / `signing` | not checked | `failed`, `INTERRUPTED_BEFORE_SUBMISSION`, retryable local failure |
| `confirmed` / `failed` | not checked | unchanged |

An RPC `NOT_FOUND` is not treated as failure and never triggers a replacement
submission. A later resume can still resolve to `confirmed` or `failed` when the
canonical network status becomes available.

## Displayed intent and canonical transaction

`executeTransactionAttempt` accepts `intent` and the optional `displayedIntent`
the user saw. `normalizeTransactionIntent` validates and canonicalises both, and
`assertDisplayedIntentMatches` compares every field: intent ID, network, account,
operation, asset code/issuer, amount and destination.

Any mismatch raises `INTENT_MISMATCH` before storage, signing or submission. The
persisted attempt is also re-checked immediately before submission; if state or
canonical intent changed during signing, submission is refused.

## Supported networks, assets and fail-closed rules

- Only `testnet` and `mainnet` are accepted. Any other network raises
  `UNSUPPORTED_NETWORK`.
- Assets are either native `XLM` (no issuer allowed) or a 1-12 character
  alphanumeric code with a valid Stellar `G...` issuer. Other asset forms raise
  `UNSUPPORTED_ASSET`.
- Accounts must be valid `G...` addresses; destinations must be valid `G...` or
  `C...` addresses.
- Amounts must be positive integer strings in base units within the signed
  128-bit Soroban range.
- Wallet account mismatch raises `AUTHORIZATION_MISMATCH` before signing.
- Wallet rejection, signing timeout, submission rejection, sequence mismatch
  (`SEQUENCE_MISMATCH`), insufficient funds, submission timeout and ambiguous
  provider failures produce explicit `failed` or `unknown` records.
- Canonical status helper maps only `SUCCESS`, `FAILED` and `NOT_FOUND`. Unknown
  RPC statuses, malformed hashes and provider failures raise typed errors and
  never become a confirmed result.

## Storage and diagnostics

Attempts are stored in one versioned JSON document under
`stellar-liquidity-yield-engine.wallet-attempts.v1` in browser `localStorage`
(or an injected `AttemptStorage`). Storage read/write failures and malformed or
tampered records raise `STORAGE_UNAVAILABLE` / `STORAGE_CORRUPT` before signing
or submission.

Attempt records contain only public intent data (network, account, operation,
asset, amount, destination), transaction hash, state history and sanitized error
text. They never store private keys, wallet seeds, signed XDR payloads or raw
provider responses. `sanitizeDiagnosticMessage` redacts key/seed-like values,
long encoded blobs and control characters before storage.

Local storage does not provide a cross-tab lock. A future multi-tab wallet
context should serialize attempt creation across tabs; the duplicate guard here
covers a single storage snapshot.

## Interface assumptions and dependencies

PACT-053, PACT-058 and PACT-036 are not present in this repository. The module
works against this documented fixture/interface contract instead of duplicating
another feature's ownership:

- **Canonical intent input**: caller supplies a stable `intentId` and the public
  fields in `TransactionIntent`; no private agreement data is stored.
- **Wallet signer**: `{ getPublicKey(): Promise<string>, sign(intent, context): Promise<unknown> }`.
  Existing Freighter integration remains the signer provider; a small adapter can
  wrap `createFreighterSigner` or a keypair signer.
- **Submission boundary**: callback returns `accepted`/`pending` with a hash,
  `rejected` with an optional code/retryable flag, or `unknown` with an optional
  hash. The module does not build or sign Soroban operations itself.
- **Canonical status reader**: read-only `getTransaction(hash)` returning
  `SUCCESS`, `FAILED` or `NOT_FOUND`. `createCanonicalStatusClient` adapts a
  `SorobanRpc.Server`-like object.
- **Deterministic fixtures**: `ui/tests/fixtures/stellarTestnet.ts` contains
  synthetic valid testnet `G`/`C` addresses, a USDC issuer, fixed transaction
  hashes and a status client fixture. No credentials or seeds are included.

When the shared wallet context or PACT-053/058/036 interfaces land, pass their
result through `executeTransactionAttempt` and `resumeAttempt` instead of adding
a second persistence path.

## Validation

Run from the repository root:

```bash
(cd ui && npx jest tests/walletAttempts.test.ts --runInBand)
npx tsc --noEmit -p ui/tsconfig.json
```

Focused tests cover: full success, wallet rejection and explicit retry, canonical
`FAILED`, `NOT_FOUND` and provider/timeout resume, stale local state corrected
from canonical status, interrupted preparation/signing, duplicate submission,
intent conflict and mismatch (amount, destination, asset, network), unsupported
network/asset/operation/amount, authorization mismatch, sequence/rejection
handling, ambiguous submission timeout, corrupt/unavailable storage, tampered
attempts before submission, private-data redaction and status helper mapping.

Recorded validation on 2026-12-18:

- `npx jest tests/walletAttempts.test.ts --runInBand` (from `ui/`): 1 suite,
  25 tests passed, exit 0.
- `npx tsc --noEmit -p ui/tsconfig.json` (from repository root): exit 0.
- Fixture references: synthetic testnet addresses, USDC issuer and fixed hashes
  in `ui/tests/fixtures/stellarTestnet.ts`; no live network or credentials used.
