# Issues #434 and #435 — Event Fixture Versioning and Duplicate Delivery Detection

| Issue | Subject | Area |
| --- | --- | --- |
| [#434](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/434) | Add contract event fixture versioning for SDK tests | Event ingestion and indexing |
| [#435](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/435) | Detect duplicate event delivery in downstream indexer helpers | Event ingestion and indexing |

This document records the agreed resolution for both assigned issues. It is a
**documentation-only change**: no runtime code is modified here. The design,
boundaries, failure behaviour and test expectations below are the contract that
closes the two issues and that implementation work should be measured against.

---

## #434 — Contract event fixture versioning for SDK tests

### Problem

SDK tests capture contract events as JSON fixtures. Without a version marker a
fixture is ambiguous: a reader cannot tell which event schema it belongs to, a
schema change silently invalidates old captures, and replaying a fixture against
a newer decoder produces misleading failures instead of an explicit migration.

### Resolution

Add an explicit version to every contract-event fixture and validate it with a
pure harness, following the pattern already used for storage fixtures in
`sdk/src/storageMigrationCompat.ts` (`StorageFixture.version`, `invalid_fixture`,
`checkMigrationCompatibility`, `assertMigrationCompatible`).

**Fixture shape**

```ts
interface ContractEventFixture {
  contract: string;        // emitting contract address, non-empty
  version: number;         // non-negative integer; 0 = legacy/unversioned
  events: FixtureEvent[];  // may be empty (fresh deployment)
}

interface FixtureEvent {
  id?: string;             // stable RPC id when available
  ledger: number;          // non-negative integer
  topic?: unknown[];
  value?: unknown;
  name?: string;           // decoded event name when known
}
```

**Public helpers (SDK)**

- `checkEventFixtureCompatibility(fixture, targetVersion, steps?)` → structured
  result with `fromVersion`, `toVersion`, `issues[]`, and replayed `events`.
- `assertEventFixtureCompatible(...)` → throws on any incompatibility, for CI
  use. Both helpers must be pure: the captured fixture is never mutated.

**Versioning rules**

- `version` must be a non-negative integer. `0` means "captured before
  versioning" and is treated as the base of the migration ladder.
- Migrations only move forward: `targetVersion < fixture.version` is reported as
  `downgrade` and rejected.
- `targetVersion === fixture.version` is a compatible no-op returning a clone of
  `events`.
- Every step between `fromVersion` and `targetVersion` must exist; a gap is
  `missing_migration_step`.
- Each migration step is replayed twice from the original fixture; a
  non-deterministic result is `unstable_migration`.

**Fixture validation codes**

| Code | Condition |
| --- | --- |
| `invalid_fixture` | not an object, missing/empty `contract`, bad `version`, non-array `events`, non-serializable value |
| `duplicate_event_id` | two events share the same stable `id` |
| `unordered_ledgers` | ledger sequence decreases |
| `payload_too_large` | `topic` + `value` exceeds `DEFAULT_MAX_EVENT_PAYLOAD_BYTES` (65 536 UTF-8 bytes, from `sdk/src/eventListener.ts`) |
| `unknown_event_name` | `name` is not in the decoder's known event set |

**Behaviour to cover in tests**

- Normal: legacy `version: 0` fixture migrates through the ladder to the target;
  already-at-target fixture is a no-op; empty event list is valid.
- Boundary: version `0` targeting `0`, `limit = 0` on payload bytes, duplicate
  ids that differ only by ledger, event exactly at the payload ceiling.
- Failure: non-integer/negative version, downgrade, ladder gap, throwing step,
  step returning malformed events, duplicate keys, mutated fixture, replay
  mismatch, non-object fixture.

**Documentation**

Extend `docs/EVENT_LISTENER_OPERATIONS.md` with a "Fixture versioning" section
and cross-link `docs/STORAGE_MIGRATION_COMPATIBILITY.md`, so the event and storage
migration workflows stay consistent.

---

## #435 — Duplicate event delivery in downstream indexer helpers

### Problem

`RawContractEvent.id` is documented in `sdk/src/eventListener.ts` as "used for
deduplication", but the listener currently only uses it as a paging cursor
(`pagingCursor` / `EVENT_CURSOR_KEY`). Overlapping RPC pages, a replay after a
checkpoint restore, and a retry after a crash can therefore deliver the same
event to a downstream helper more than once. `docs/INDEXER_CHECKPOINT_RECOVERY.md`
already warns that consumers should be idempotent or deduplicate by a stable
event identifier; this issue makes that guarantee explicit in the helpers.

### Resolution

**Stable identity**

1. Prefer the RPC `id` when present.
2. When `id` is absent (older nodes, hand-rolled test sources), derive a
   composite key from `contractId`, `ledger`, the event's index within the page,
   and a hash of `topic` + `value`.
3. If neither can be computed, deliver the event and increment
   `unidentifiableEvents`, logging `reason: "unidentifiable_event"`. Never drop
   data because identity could not be established.

**Where deduplication happens**

Apply the filter in the downstream indexer helper, before handlers and before
the checkpoint advances. The listener's cursor keeps moving: a duplicate must
not stall polling. Re-delivery is recorded with `reason: "duplicate_event"` and
the event is not handed to handlers a second time.

**Bounded memory**

Track identities in a bounded set (default `10_000`, configurable via
`maxSeenEvents`). Evict oldest-first so a long-running indexer cannot grow
without limit. The window is deliberately finite: durability comes from the
checkpoint, not from an unbounded in-memory set.

**Replay semantics**

`replay()` remains an explicit re-delivery mechanism for backfills and
verification (see `docs/EVENT_LISTENER_OPERATIONS.md`). Deduplication is
**off** for replay by default; callers that want it can opt in with
`dedupe: true`. Live polling is deduplicated by default, preserving existing
handler signatures and behaviour for all other callers.

**Observability**

Expose `eventsSeen`, `eventsDelivered`, `eventsDuplicate` and
`unidentifiableEvents` counters alongside the existing subscription-health
counters, so an operator can tell whether an indexer is silently skipping
events.

**Behaviour to cover in tests**

- Normal: same `id` twice in one page → one delivery; same `id` across
  overlapping pages → one delivery; distinct ids → all delivered.
- Boundary: page boundary at the dedup window size, eviction of the oldest id,
  events with identical payloads but different ledgers, missing `id` fallback.
- Failure: non-serializable payload in the fallback key, malformed `id`,
  checkpoint restore followed by a replay of the same ledger range, replay with
  and without `dedupe`, counter accuracy after drops.

**Documentation**

Update `docs/INDEXER_CHECKPOINT_RECOVERY.md` and
`docs/EVENT_LISTENER_OPERATIONS.md` with the identity rules, the dedup window,
the replay exception, and the new counters.

---

## Acceptance-criteria mapping

| Criterion | #434 | #435 |
| --- | --- | --- |
| Requested behaviour is defined and visible to users/operators | Versioned fixture schema + helper API | Stable identity rules, dedup counters and log reasons |
| Boundary and failure cases explicit and covered | Version/payload/migration cases above | Window/eviction/replay/fallback cases above |
| Backward compatible | `version: 0` legacy fixtures supported | Live dedup on, replay off; handler signatures unchanged |
| Directly related documentation updated | `EVENT_LISTENER_OPERATIONS.md`, `STORAGE_MIGRATION_COMPATIBILITY.md` | `INDEXER_CHECKPOINT_RECOVERY.md`, `EVENT_LISTENER_OPERATIONS.md` |

Closes #434
Closes #435
