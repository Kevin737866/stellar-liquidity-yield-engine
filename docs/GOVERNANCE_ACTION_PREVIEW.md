# Governance Action Preview

`previewGovernanceAction` turns a proposal's `callData` into a before/after view
of the protocol parameters it would change. The dashboard uses it in the
selected-proposal view so a voter sees the affected values before casting a
vote.

## Usage

```ts
import { previewGovernanceAction } from 'stellar-liquidity-yield-engine-sdk';

const preview = previewGovernanceAction(
  proposal.callData[0],
  await governance.getProtocolParameters(),
);

for (const change of preview.parameterChanges) {
  console.log(`${change.name}: ${change.currentValue} -> ${change.proposedValue}`);
}
```

## Behavior

- Parameter setters (`set_performance_fee`, `set_withdrawal_fee`,
  `set_rebalance_threshold`, `set_insurance_reserve_target`) resolve their
  argument names automatically.
- `propose_parameter_change(parameter, value)` resolves the target parameter
  from its first argument.
- Unknown entrypoints name their arguments positionally (`arg0`, `arg1`) and add
  a warning instead of hiding them.
- An action that sets a value to its current value reports `changed: false`, so
  a no-op is not shown as a change.
- Values missing from the current parameters are reported with
  `currentValue: null` and a warning.
- Malformed call data (missing `functionName`, non-array `args`) throws a
  `TypeError`.

Custom entrypoints can supply names explicitly:

```ts
const preview = previewGovernanceAction(call, current, {
  parameterNames: ['performanceFee'],
});
```

When current parameters cannot be read, the dashboard still renders the
proposal's proposed values and shows a warning that the "before" values are
unavailable.
