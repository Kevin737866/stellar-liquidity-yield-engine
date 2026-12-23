/**
 * Schema version metadata coverage for ContractEventListener.
 *
 * Complements eventListener.test.ts without modifying it: these tests focus on
 * the version stamped on delivered events and the strict/lenient handling of
 * declared versions the SDK does not support.
 */

import {
  ContractEventListener,
  type EventSource,
  type GetEventsResponse,
  type ListenerErrorEvent,
  type RawContractEvent,
} from './eventListener';
import {
  EVENT_SCHEMA_VERSION,
  LEGACY_EVENT_SCHEMA_VERSION,
  EventSchemaVersionError,
} from './eventSchema';

const VAULT = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

function raw(
  topic: unknown[],
  schemaVersion?: number | string | bigint | null,
): RawContractEvent {
  return {
    contractId: VAULT,
    topic,
    value: { ok: true },
    ledger: 100,
    ledgerClosedAt: '2024-01-01T00:00:00Z',
    id: `event-${String(schemaVersion)}-${Math.random()}`,
    ...(schemaVersion === undefined ? {} : { schemaVersion }),
  };
}

function source(events: RawContractEvent[]): EventSource {
  return {
    async getEvents(): Promise<GetEventsResponse> {
      return { events, latestLedger: 100 };
    },
  };
}

describe('ContractEventListener event schema metadata', () => {
  beforeEach(() => {
    jest.spyOn(console, 'debug').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stamps the current schema version on raw and typed events by default', async () => {
    const listener = new ContractEventListener(source([raw(['deposit'])]), { startLedger: 100 });

    const rawVersions: number[] = [];
    const typedVersions: number[] = [];
    listener.onRaw((event) => rawVersions.push(event.schemaVersion));
    listener.on('deposit', (event) => typedVersions.push(event.schemaVersion));

    await listener.poll();

    expect(rawVersions).toEqual([EVENT_SCHEMA_VERSION]);
    expect(typedVersions).toEqual([EVENT_SCHEMA_VERSION]);
  });

  it('can stamp legacy events explicitly', async () => {
    const listener = new ContractEventListener(source([raw(['deposit'])]), {
      startLedger: 100,
      schemaVersion: LEGACY_EVENT_SCHEMA_VERSION,
    });

    let seen: number | undefined;
    listener.on('deposit', (event) => {
      seen = event.schemaVersion;
    });

    await listener.poll();

    expect(seen).toBe(LEGACY_EVENT_SCHEMA_VERSION);
    expect(listener.schemaVersion).toBe(LEGACY_EVENT_SCHEMA_VERSION);
    expect(listener.eventSchemaMetadata.compatible).toBe(false);
  });

  it('delivers a declared supported version unchanged', async () => {
    const listener = new ContractEventListener(source([raw(['harvest'], EVENT_SCHEMA_VERSION)]), {
      startLedger: 100,
    });

    let seen: number | undefined;
    listener.onRaw((event) => {
      seen = event.schemaVersion;
    });

    await listener.poll();

    expect(seen).toBe(EVENT_SCHEMA_VERSION);
  });

  it('delivers unknown versions in lenient mode', async () => {
    const listener = new ContractEventListener(source([raw(['harvest'], 2)]), {
      startLedger: 100,
    });

    let seen: number | undefined;
    listener.onRaw((event) => {
      seen = event.schemaVersion;
    });

    await listener.poll();

    expect(seen).toBe(2);
  });

  it('drops unknown versions in strict mode and reports them', async () => {
    const listener = new ContractEventListener(source([raw(['harvest'], 2)]), {
      startLedger: 100,
      strictSchemaVersion: true,
    });

    const handler = jest.fn();
    const errors: ListenerErrorEvent[] = [];
    listener.onRaw(handler);
    listener.onError((event) => errors.push(event));

    await listener.poll();

    expect(handler).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBeInstanceOf(EventSchemaVersionError);
    expect((errors[0].error as EventSchemaVersionError).code).toBe('unsupported');
  });

  it('falls back to the configured version for unparseable declarations', async () => {
    const listener = new ContractEventListener(source([raw(['deposit'], 'v2')]), {
      startLedger: 100,
    });

    const errors: ListenerErrorEvent[] = [];
    let seen: number | undefined;
    listener.onError((event) => errors.push(event));
    listener.onRaw((event) => {
      seen = event.schemaVersion;
    });

    await listener.poll();

    expect(seen).toBe(EVENT_SCHEMA_VERSION);
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBeInstanceOf(EventSchemaVersionError);
  });

  it('drops unparseable declarations in strict mode', async () => {
    const listener = new ContractEventListener(source([raw(['deposit'], 'v2')]), {
      startLedger: 100,
      strictSchemaVersion: true,
    });

    const handler = jest.fn();
    const errors: ListenerErrorEvent[] = [];
    listener.onRaw(handler);
    listener.onError((event) => errors.push(event));

    await listener.poll();

    expect(handler).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
  });

  it('rejects an invalid configured schema version', () => {
    expect(
      () =>
        new ContractEventListener(source([]), {
          startLedger: 100,
          schemaVersion: -1,
        }),
    ).toThrow(EventSchemaVersionError);
  });
});
