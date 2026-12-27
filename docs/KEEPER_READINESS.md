# Keeper readiness

`RebalancerClient` and `GovernanceSDK` expose `getKeeperReadiness()` for
operator health endpoints and startup checks. The returned report contains:

- `rpc.configured`, `rpc.healthy`, `rpc.endpoint`, and optional latency/error;
- `signer.configured`, the public key when usable, and an error otherwise; and
- `ready`, which is true only when both RPC and signer checks pass.

The check performs a Soroban `getHealth` probe by default. Use
`{ skipRpcCheck: true }` for a configuration-only check, or pass
`rpcHealthCheck.timeoutMs` to bound the probe. No secret key material is
returned.

```ts
const readiness = await governance.getKeeperReadiness({
  rpcHealthCheck: { timeoutMs: 2_000 },
});

if (!readiness.ready) {
  console.error('Keeper is not ready', readiness);
}
```
