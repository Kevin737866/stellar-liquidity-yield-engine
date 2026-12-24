# Private Receipts and Export UI

This repository has no Pactum frontend (`frontend/src`, `frontend-dashboard-remote`,
`frontend-wizard-remote`) and no pact backend. Issue #444 is implemented in the
existing Next.js UI as a receipt feature under `ui/src/features/pacts/` and
served at `/receipts`.

## Public record contract

`PactReceipt` in `ui/src/features/pacts/types.ts` is the only shape the UI
renders and exports:

- `reference`, `operation`, `amount`, `asset`, `fee`, `outcome`, `recordedAt`,
  and `transactionHash`.
- `privateEvidence` may accompany a record (`PactReceiptRecord`) and is never
  read by the card or copied by the exporter.

`buildReceiptExport` constructs the export payload with an explicit allow-list.
The JSON schema is versioned (`schemaVersion: 1`, `kind: "pact-receipt"`). Any
memo, private terms, signature, signed envelope, signer address, or unknown
extra field is excluded.

## Outcome and explorer rules

- `confirmed`: label `Confirmed`, `completed: true`, `final: true`.
- `pending`: label `Pending`, `completed: false`, `final: false`; the note says
  the record is not completed and waits for confirmation.
- `failed`: label `Failed`, `completed: false`, `final: true`; the note says the
  record is not completed.
- Unknown values render `Outcome unavailable` and never claim completion.
- Explorer links are built from `getExplorerTxUrl` in `ui/src/config/network.ts`.
  A Stellar transaction hash must be 64 hex characters. Missing or malformed
  hashes render `Not available` with a reason and export `explorer: null`, so
  the UI never emits a broken or misleading reference.
- Explorer base URLs default to Stellar Expert for testnet/mainnet and can be
  overridden with `NEXT_PUBLIC_TESTNET_EXPLORER_URL` /
  `NEXT_PUBLIC_MAINNET_EXPLORER_URL`.

## Interface assumptions and dependencies

PACT-082 and PACT-067 are not present in this repository. The feature works
against deterministic fixtures in `ui/src/features/pacts/fixtures.ts` instead of
duplicating their ownership boundary. The fixture records include fake sentinel
private values only to prove redaction in tests.

When a real receipt source exists, map it to `PactReceiptRecord` and pass it to
`ReceiptsPanel`. Do not pass decrypted private terms into `PactReceipt` fields.
`useWalletStatus` only reports Freighter connection state; it does not decrypt
or expose signing material.

## States

`ReceiptsPanel` exposes explicit, accessible states:

- wallet: `checking`, `connected`, `disconnected` (with a re-check action)
- `loading` status with hidden skeleton cards
- `error` alert with optional retry action
- empty state with guidance
- stale warning when `lastUpdatedAt` is older than the threshold (or invalid)
- narrow screens: single-column cards, wrapping references/hashes, stacked actions

## Validation

```bash
cd ui
npm install
npm run build
npm test -- --runInBand
```
