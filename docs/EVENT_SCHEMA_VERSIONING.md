# Contract event schema versioning

Event consumers need to know which payload schema an event was emitted with.
`sdk/src/eventSchema.ts` defines the schema version the SDK understands and
`ContractEventListener` attaches that metadata to every event it delivers.

## API

```ts
import {
  EVENT_SCHEMA_VERSION,
  LEGACY_EVENT_SCHEMA_VERSION,
  parseEventSchemaVersion,
  getEventSchemaMetadata,
  isSupportedEventSchemaVersion,
} from 'stellar-liquidity-yield-engine-sdk';

EVENT_SCHEMA_VERSION;            // 1
LEGACY_EVENT_SCHEMA_VERSION;     // 0 (events that carry no version)
parseEventSchemaVersion('1');    // 1
getEventSchemaMetadata();        // { schemaVersion: 1, supportedVersions: [1], compatible: true }
```

Delivered events now include `schemaVersion`:

- raw handler payloads (`UnknownContractEvent`)
- typed vault / rebalance / reward payloads (`FilteredVaultEvent`, …)

## Behaviour

Normal operation:

- an event that declares a supported version is delivered with that version
- an event with no version is stamped with `ListenerConfig.schemaVersion`
  (default `EVENT_SCHEMA_VERSION`)
- `listener.eventSchemaMetadata` reports the stamped version, the supported
  set, and whether they are compatible

Boundaries:

- a declared but unknown version (for example `2` from a newer contract) is
  delivered unchanged in lenient mode
- an unparseable declaration (`'v2'`, `-1`, `1.5`, above the u16 ceiling) is
  reported through the error handler and replaced with the configured default
- `schemaVersion` may be a number, decimal string, or bigint

Failure handling:

- with `strictSchemaVersion: true`, events with an unparseable or unsupported
  version are not dispatched; the error handler receives an
  `EventSchemaVersionError` with code `unsupported` (or the parse failure code)
- a skipped event still counts toward cursor advancement, so a full page is
  not replayed forever
- an invalid `ListenerConfig.schemaVersion` throws at construction time

## Example

```ts
const listener = new ContractEventListener(server, {
  startLedger: currentLedger,
  schemaVersion: EVENT_SCHEMA_VERSION,
  strictSchemaVersion: true,
});

listener.onError(({ error }) => {
  if (error instanceof EventSchemaVersionError) {
    // Alert: the deployed contract emits a schema this SDK does not know.
  }
});

listener.on('deposit', (event) => {
  indexer.write({ ...event, schemaVersion: event.schemaVersion });
});
```

## Operational notes

- On-chain event emission is unchanged; events that predate versioning are
  labelled `0` or with the configured default, so existing integrations keep
  working.
- Downstream indexers should store `schemaVersion` next to each record so a
  later migration can distinguish legacy rows from current ones.
- Bump `EVENT_SCHEMA_VERSION` and extend `SUPPORTED_EVENT_SCHEMA_VERSIONS` when
  the SDK learns a new payload shape.
