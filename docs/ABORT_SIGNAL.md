# Cancelling SDK RPC calls with an AbortSignal

Issue #398. `VaultClientOptions.signal` lets a caller stop an SDK client's network work.

## Behaviour

| Situation | Result |
|---|---|
| Signal is already aborted when a call starts | The call rejects with `AbortError` and does not reach the network. |
| Signal aborts while a call is in flight | The call rejects with `AbortError` immediately. The HTTP request is **not** cancelled: the RPC client does not accept a signal, so its response is discarded. |
| Signal aborts during a transaction confirmation wait | `waitForTransaction` stops polling and rejects with `AbortError`. |
| Call completes before the signal aborts | Its result or error is returned unchanged. |
| No signal is given | Behaviour is unchanged from earlier versions. |

`AbortError` has `name === "AbortError"`. Check it with `error.name`.

## Usage

```ts
const controller = new AbortController();
const client = new VaultClient(vaultAddress, networkConfig, { signal: controller.signal });

setTimeout(() => controller.abort(), 5_000);

try {
  await client.getVaultInfo();
} catch (error) {
  if ((error as Error).name === 'AbortError') {
    // the call was cancelled, or was not started
  }
}
```

## Limits

- Cancellation applies to the client's RPC server, so it covers the simulate, send and read calls the vault client makes.
- Work that has already reached the network can still complete on the server. Only the caller stops waiting.
- A signal is client-wide. To cancel one operation without cancelling the rest, create a separate client for it.

## Tests

`sdk/src/abort.test.ts` covers the guard (pre-aborted, in flight, completed, failed), the confirmation wait, and `sleepWithSignal`...
