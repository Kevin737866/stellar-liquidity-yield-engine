# Event ordering guarantees

`ContractEventListener` (`sdk/src/eventListener.ts`) delivers events from
Soroban RPC to handlers. This page states the delivery order that SDK consumers
can rely on, and the points where duplicates are possible.

## Guarantees

### 1. Events in one response are delivered in RPC order

The listener walks `response.events` in the exact order the RPC returned it.
Typed and raw handlers are called synchronously for each event before the
listener moves to the next event. Events are not sorted or re-batched by the
SDK.

If the RPC returns events from several ledgers in one page, those events are
delivered in the array order the RPC chose.

### 2. Polls never overlap

`poll()`, `pollWithResult()`, and the interval started by `start()` are
serialized through one internal queue. A poll that is requested while another
poll is in flight waits for the first poll to finish, even when the first poll
failed. Two poll responses are therefore never dispatched at the same time.

### 3. Replays never interleave with live polls

`replay()` uses the same queue as polling. A replay waits for an in-flight poll
to finish, and a poll requested during a replay waits for the replay to finish.
Handlers never see live and replayed events interleaved.

Inside a replay, pages are fetched in ascending ledger order. Each page is
dispatched in RPC order before the next page is requested.

### 4. Handler order for one event is fixed

For a single event that passes all filters:

1. Every handler added with `onRaw()` is called, in registration order.
2. If the event carries a known event name (for example `deposit`), every
   handler added with `on()` for that name is called, in registration order.

Handlers added with `onError()`, `onCheckpoint()`, and `onStateChange()` are
observers. They do not change the delivery order of contract events.

The listener does not await a handler's return value. If a handler starts
asynchronous work, the listener does not wait for that work to finish before
delivering the next event. Completion order of asynchronous handler work is the
caller's responsibility.

### 5. The cursor moves forward only

Between polls, the listener never moves its cursor backwards. When a page is
full (`events.length === pageSize`), the listener keeps the last event's id as
a paging cursor and the next request resumes strictly after that event, so
events later in the same ledger are not skipped or reordered.

When a page is not full, the cursor moves to the node's `latestLedger + 1`.
Events that are dropped by a filter (address, topic, payload size, or strict
schema version) do not stop delivery of later events in the same batch, and
the cursor still advances past them.

## Boundary and failure behaviour

| Situation | Effect on order |
| --- | --- |
| A handler throws synchronously | The poll fails, the cursor does not advance, and the same page is fetched again on the next poll. Events already delivered in that page can be delivered again. Error handlers are called once for the failed poll. |
| The RPC request fails | Nothing is dispatched for that poll and the cursor does not advance. The next successful poll starts from the same position. |
| Saved cursor is expired or pruned | The listener drops the paging token and resumes from its ledger cursor. Part of the last consumed ledger can be replayed, so events can arrive again, but no later event is skipped. |
| Process restarts with a `CheckpointStore` | The listener restores the checkpoint before the first poll and continues from that position. Order across the restart is ascending ledger order, as with a normal poll. |
| A replay is aborted with `signal` | The replay stops between pages. Events already dispatched stay delivered; the live cursor and checkpoint are not changed. |
| An event is filtered or oversized | The event is skipped and counted. Remaining events in the batch keep their order. |

## Delivery model: at least once

The listener provides **at-least-once** delivery, not exactly-once. A repeated
page, a cursor expiration, or a restart from a checkpoint can deliver an event
that a handler already saw.

Consumers that must not process an event twice should deduplicate on a stable
key such as the event `id` or a combination of ledger, contract id, topic, and
value. Store the key together with the processed record.

## Example

```ts
const seen = new Set<string>();
const listener = new ContractEventListener(server, {
  startLedger: currentLedger,
  contractAddresses: [VAULT],
});

listener.onRaw((event) => {
  const key = `${event.ledger}:${event.contractId}:${JSON.stringify(event.topic)}`;
  if (seen.has(key)) return; // duplicate from a replay or cursor expiry
  seen.add(key);
  indexer.write(event);
});

listener.start(5_000);
```

## Related documentation

- [Event listener operations](EVENT_LISTENER_OPERATIONS.md) — payload
  validation, bounded replay, and subscription health.
- [Contract event schema versioning](EVENT_SCHEMA_VERSIONING.md) — the
  `schemaVersion` stamped on delivered events.
- [Indexer checkpoint recovery](INDEXER_CHECKPOINT_RECOVERY.md) — durable
  cursor recovery after an outage.
