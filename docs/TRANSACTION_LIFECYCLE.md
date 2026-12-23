# Transaction lifecycle

The SDK write paths in `VaultClient`, `RebalancerClient`, and
`GovernanceSDK.submitTransaction` share one transaction lifecycle contract:
duplicate intents are coordinated, confirmation polling is bounded, submission
results include inclusion metadata, and Soroban contract errors are mapped to
typed errors.

## Intent coordination

Each submission derives a deterministic intent key from its contract, operation,
signer, and semantic arguments. `VaultClient` and `RebalancerClient` use their
method arguments; `GovernanceSDK` derives the key from the transaction source
and operation XDR, so independently built transactions with the same contract
call share an intent even when their sequence numbers or time bounds differ.

`TransactionIntentCoordinator` keeps one in-flight promise per key:

- Concurrent calls for the same intent share one RPC submission and one result.
- Concurrent calls for different intents run independently.
- The entry is removed when the promise settles, so a later legitimate call can
  retry after a failure or submit a new transaction after completion.

Intent keys are client-scoped. Two separate client instances do not coordinate
with each other.

## Confirmation polling

All write methods accept positive finite confirmation timing values. Invalid
values fail before an RPC submission is attempted.

| Client | Default timeout | Per-call overrides |
| --- | ---: | --- |
| `VaultClient` | 30,000 ms | `options.confirmationTimeoutMs`, `options.confirmationPollIntervalMs` |
| `RebalancerClient` | 30,000 ms | `options.confirmationTimeoutMs`, `options.confirmationPollIntervalMs` |
| `GovernanceSDK` | 60,000 ms | `options.timeoutMs`, `options.pollIntervalMs` |

`VaultClient` and `RebalancerClient` also accept confirmation defaults in their
constructor options. `RebalancerClient` accepts a client-wide
`rpcHealthCheck` option as well as the per-call `TransactionOptions.rpcHealthCheck`.
`VaultClient` and `GovernanceSDK` support the per-call health check.

Confirmation polls stop at the configured deadline. `waitForTransaction` throws
`ConfirmationTimeoutError` for callers that need exception semantics (the
`VaultClient` write path preserves this existing behavior). The shared
`confirmTransactionWithResult` helper and the `RebalancerClient` /
`GovernanceSDK` submission paths return an explicit timeout result instead:

```ts
{
  success: false,
  status: 'TIMEOUT',
  timedOut: true,
  timeoutMs: 25_000,
  code: 'CONFIRMATION_TIMEOUT',
  error: 'Timed out after 25000ms waiting for the transaction to be included.'
}
```

If `skipConfirmation` is set on a Vault or Rebalancer call, the SDK returns
after the RPC accepts the transaction and does not poll for an inclusion ledger.

## Submission metadata

Successful and failed submissions preserve backward-compatible fields
(`hash`, `success`, `gasUsed`, `error`) while adding data available from the
RPC responses and transaction envelope:

- `ledger` — inclusion ledger for a confirmed transaction.
- `status` — final or submission status such as `SUCCESS`, `FAILED`,
  `PENDING`, `DUPLICATE`, `TRY_AGAIN_LATER`, `ERROR`, or `TIMEOUT`.
- `fee`, `feeCharged`, `baseFee`, `maxFee` — fee values in stroops when the
  response or XDR exposes them.
- `feeBump`, `feeSource`, `innerFee` — fee-bump details when the envelope is a
  fee-bump transaction.
- `envelopeXdr`, `resultXdr`, `resultMetaXdr` — JSON-safe base64 XDR strings.
- `returnValue`, `returnValueXdr` — contract return value and its XDR encoding.
- `createdAt`, `applicationOrder`, `latestLedger` — RPC ledger timing fields
  when available.
- `metadata` — the normalized `TransactionMetadata` object containing the same
  optional fields for logging and telemetry.

XDR values are encoded safely: objects exposing `toXDR()` are converted to
base64, invalid or missing values are omitted, and errors from an XDR encoder
do not hide the submission result.

## Contract errors

`sdk/src/errors.ts` maps Soroban contract enum codes for `EngineError`,
`VaultError`, `RebalanceError`, and `RewardError` to `SorobanContractError`.
The typed error exposes a stable `code` (for example `CONTRACT_VAULT_10`), the
contract name, the numeric code, and the Rust variant name
(`InsufficientShares`).

```ts
import { normalizeContractError, isSorobanContractError } from './sdk/src/errors';

const error = normalizeContractError(
  { error: 'HostError: Error(Contract, #10)' },
  'VaultError',
);

if (isSorobanContractError(error)) {
  console.log(error.code, error.contractErrorName);
}
```

Domain clients preserve the mapped contract details on `VaultError` and
`RebalanceError` metadata (`contract`, `contractErrorCode`,
`contractErrorName`) while retaining their existing operation-level codes such
as `GET_INFO_ERROR` or `GET_STRATEGY_ERROR`. Raw Soroban RPC errors without a
contract context keep their existing classification so existing integrations
remain backward-compatible.
