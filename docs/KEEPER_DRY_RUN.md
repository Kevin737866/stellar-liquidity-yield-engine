# Keeper Strategy Dry Run

`RebalancerClient.executeRebalance` accepts a `dryRun` option. With it enabled,
the client builds the same `execute_rebalance` transaction it would submit,
simulates it against the current ledger state, and stops. Nothing is signed and
nothing is sent, so an operator can validate a strategy move without moving
funds.

## Usage

```ts
const result = await rebalancer.executeRebalance(signer, proposal, {
  dryRun: true,
});

if (result.dryRun) {
  if (!result.success) {
    console.error('Dry run failed:', result.error);
  } else if (!result.wouldExecute) {
    console.warn('The contract would not execute this rebalance');
  } else {
    console.log('Rebalance would execute for proposal', result.proposal);
  }
}
```

The `dryRun` option is additive: omitting it preserves the existing submit
behavior, and passing a signer is still required because the transaction needs a
source account.

## Result

A dry run returns `RebalanceDryRunResult`:

| Field | Meaning |
| ----- | ------- |
| `dryRun` | Always `true`. |
| `success` | `false` when the simulation itself failed. |
| `wouldExecute` | The simulated `execute_rebalance` return value. |
| `executed` | Always `false`; a dry run never executes. |
| `hash` | Hash of the simulated (unsigned) transaction. |
| `proposal` | The proposal that was evaluated. |
| `error` | Why the simulation failed, when it did. |

## Failure and boundary behavior

- A simulation error is returned as `success: false` with `error`, not thrown.
- A simulation that requires restoring archived entries is reported as an
  unsuccessful dry run with an explanatory error.
- A missing signer still throws `SIGNER_REQUIRED` before any RPC call.
- Dry runs never call `sendTransaction`, `getTransaction`, or `waitForTransaction`.
