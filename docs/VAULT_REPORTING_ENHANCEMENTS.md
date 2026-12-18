# Vault dashboard and reporting enhancements

This note covers the UI behavior added for issues #465, #466, #473, and #474.

## Disabled vault actions (#465)

The deposit, withdraw, and harvest controls explain why an action is unavailable. Reasons include a paused vault, an in-flight transaction, a missing signer, invalid deposit amounts, and an invalid or excessive withdrawal amount. The helper is shared and unit-tested so the text stays consistent with the action availability checks.

## Empty and stale dashboard cards (#466)

The dashboard accepts optional `metrics`, `dataUpdatedAt` (milliseconds since the Unix epoch), `metricsLoading`, and `metricsError` props. A missing metric is shown as an empty value; a timestamp older than five minutes (or in the future) is marked stale; a current timestamp is shown as fresh. When a refresh fails, the dashboard explicitly indicates whether it is showing a last-known value or has no data. Existing callers can omit these props without breaking.

## JSON performance snapshots (#473)

The yield-vault card can capture APY and TVL readings and download the collected history as JSON. The export includes a schema version, vault address, export timestamp, sample count, and timestamped APY/TVL samples. TVL values are serialized as decimal strings to preserve bigint precision. A failed APY or TVL read is not recorded as a zero-valued sample.

## Per-vault fee and reward reporting (#474)

The reward dashboard includes a vault-specific summary with fee rate, realized fees earned (USD), pending rewards (USD), and pending reward amounts grouped by token. Supply `vaultFeeRateBps` from the vault's on-chain `feeRate` field and `vaultFeesEarnedUsd` only when an authoritative fee-revenue source is available. If realized fee revenue is unavailable, the UI says `Not reported` rather than implying that the amount is zero. Existing reward stream and claim behavior is unchanged.

## Validation

Focused unit coverage is in `ui/tests/vaultReporting.test.ts`. Run the UI test suite from `ui/` with `npm test -- --runInBand`, and run the production build with `npm run build`.
