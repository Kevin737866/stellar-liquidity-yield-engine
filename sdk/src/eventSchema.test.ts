import {
  EVENT_SCHEMA_VERSION,
  LEGACY_EVENT_SCHEMA_VERSION,
  MAX_EVENT_SCHEMA_VERSION,
  SUPPORTED_EVENT_SCHEMA_VERSIONS,
  EventSchemaVersionError,
  getEventSchemaMetadata,
  isSupportedEventSchemaVersion,
  parseEventSchemaVersion,
} from './eventSchema';

describe('event schema constants', () => {
  it('exposes the current schema version and supported set', () => {
    expect(EVENT_SCHEMA_VERSION).toBe(1);
    expect(LEGACY_EVENT_SCHEMA_VERSION).toBe(0);
    expect(MAX_EVENT_SCHEMA_VERSION).toBe(0xffff);
    expect(SUPPORTED_EVENT_SCHEMA_VERSIONS).toEqual([EVENT_SCHEMA_VERSION]);
  });
});

describe('parseEventSchemaVersion', () => {
  it('accepts numbers, decimal strings, and bigints', () => {
    expect(parseEventSchemaVersion(1)).toBe(1);
    expect(parseEventSchemaVersion('1')).toBe(1);
    expect(parseEventSchemaVersion(' 1 ')).toBe(1);
    expect(parseEventSchemaVersion(1n)).toBe(1);
    expect(parseEventSchemaVersion(0)).toBe(0);
  });

  it('rejects missing and non-numeric types', () => {
    for (const value of [null, undefined, true, {}, []]) {
      expect(() => parseEventSchemaVersion(value)).toThrow(EventSchemaVersionError);
    }
  });

  it('rejects non-integer numbers', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, 1.5]) {
      expect(() => parseEventSchemaVersion(value)).toThrow(EventSchemaVersionError);
    }
  });

  it('rejects negative and out-of-range versions', () => {
    expect(() => parseEventSchemaVersion(-1)).toThrow(/outside the accepted range/);
    expect(() => parseEventSchemaVersion(MAX_EVENT_SCHEMA_VERSION + 1)).toThrow(
      /outside the accepted range/,
    );
    expect(() => parseEventSchemaVersion(String(MAX_EVENT_SCHEMA_VERSION + 1))).toThrow(
      /outside the accepted range/,
    );
    expect(() => parseEventSchemaVersion(BigInt(MAX_EVENT_SCHEMA_VERSION) + 1n)).toThrow(
      /outside the accepted range/,
    );
  });

  it('rejects non-decimal strings', () => {
    for (const value of ['', '1.0', 'v1', '-1', '0x1']) {
      expect(() => parseEventSchemaVersion(value)).toThrow(EventSchemaVersionError);
    }
  });

  it('exposes a machine-readable error code', () => {
    try {
      parseEventSchemaVersion('v1');
      throw new Error('expected parseEventSchemaVersion to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(EventSchemaVersionError);
      expect((err as EventSchemaVersionError).code).toBe('not_integer');
      expect((err as EventSchemaVersionError).value).toBe('v1');
    }
  });
});

describe('isSupportedEventSchemaVersion', () => {
  it('accepts the current version and rejects unknown ones', () => {
    expect(isSupportedEventSchemaVersion(EVENT_SCHEMA_VERSION)).toBe(true);
    expect(isSupportedEventSchemaVersion(LEGACY_EVENT_SCHEMA_VERSION)).toBe(false);
    expect(isSupportedEventSchemaVersion(2)).toBe(false);
  });
});

describe('getEventSchemaMetadata', () => {
  it('reports compatibility for the default version', () => {
    expect(getEventSchemaMetadata()).toEqual({
      schemaVersion: EVENT_SCHEMA_VERSION,
      supportedVersions: SUPPORTED_EVENT_SCHEMA_VERSIONS,
      compatible: true,
    });
  });

  it('marks an unknown version as incompatible', () => {
    expect(getEventSchemaMetadata(99)).toMatchObject({
      schemaVersion: 99,
      compatible: false,
    });
  });
});
