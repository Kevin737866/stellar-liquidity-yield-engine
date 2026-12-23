# Simulating contract invocations

Issues #395 and #396. `VaultClient.simulateInvocation(method, args)` simulates a contract call and returns typed diagnostics. Nothing is submitted.

```ts
const diagnostics = await client.simulateInvocation('get_storage_version');
if (diagnostics.ok) {
  // diagnostics.returnValue is the raw ScVal; decode it with scValToNative
  // diagnostics.minResourceFee is the minimum fee in stroops, as a string, or null
} else {
  // diagnostics.error.code is 'SIMULATION_FAILED' or 'MALFORMED_RESPONSE'
  // diagnostics.error.message says why
}
```

## Result

| Field | Meaning |
|---|---|
| `ok` | `true` only when the simulation returned a value. |
| `returnValue` | Raw return `ScVal`, or `null` on failure. |
| `minResourceFee` | Minimum resource fee in stroops (string), or `null` if the RPC gave none. |
| `events` | Event payloads as strings, in RPC order. |
| `error` | `null` on success. Otherwise `{ code, message }`. |

## Error behaviour

- A simulation the contract rejects returns `ok: false` with code `SIMULATION_FAILED`. It does not throw.
- A response with neither a result nor an error returns `MALFORMED_RESPONSE`.
- An RPC network failure throws a `VaultError` with code `SIMULATION_ERROR`.

The mapping is in `sdk/src/simulation.ts`, which has no Stellar SDK import, and is covered by `sdk/src/simulation.test.ts`.
