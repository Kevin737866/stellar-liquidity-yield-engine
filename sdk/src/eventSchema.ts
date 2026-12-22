/**
 * Contract event schema versioning.
 *
 * Event consumers need to know which payload schema an event was emitted
 * with. Without that metadata an indexer has to guess from the payload shape,
 * and a contract upgrade that changes a field becomes indistinguishable from
 * corrupt data.
 *
 * This module defines the schema version the SDK understands, validates
 * versions declared on incoming events, and produces the metadata attached to
 * every event the `ContractEventListener` delivers. Events that predate
 * versioning carry no version and are treated as
 * {@link LEGACY_EVENT_SCHEMA_VERSION}; the listener can also stamp a default
 * version via `ListenerConfig.schemaVersion`.
 */

/**
 * Event schema version this SDK build understands.
 *
 * Bump this when the shape of event payloads consumed by the SDK changes in a
 * way consumers must handle. Existing listeners keep working: a version they
 * do not recognise is reported, not silently reinterpreted.
 */
export const EVENT_SCHEMA_VERSION = 1;

/**
 * Version assigned to events that carry no explicit schema metadata.
 *
 * The contracts emitted events before versioning existed, so an absent version
 * means "legacy" rather than "invalid". Listeners default to
 * {@link EVENT_SCHEMA_VERSION} when stamping events; set
 * `ListenerConfig.schemaVersion` to `LEGACY_EVENT_SCHEMA_VERSION` to preserve
 * the legacy label instead.
 */
export const LEGACY_EVENT_SCHEMA_VERSION = 0;

/** Highest schema version accepted by the parser (u16, room for growth). */
export const MAX_EVENT_SCHEMA_VERSION = 0xffff;

/** Schema versions this SDK can interpret. */
export const SUPPORTED_EVENT_SCHEMA_VERSIONS: readonly number[] = [EVENT_SCHEMA_VERSION];

/** Reason an event schema version was rejected. */
export type EventSchemaVersionErrorCode =
  | 'invalid_type'
  | 'not_integer'
  | 'out_of_range'
  | 'unsupported';

/** Thrown when an event declares a schema version that cannot be parsed. */
export class EventSchemaVersionError extends Error {
  readonly code: EventSchemaVersionErrorCode;
  readonly value: unknown;

  constructor(code: EventSchemaVersionErrorCode, value: unknown, message: string) {
    super(message);
    this.name = 'EventSchemaVersionError';
    this.code = code;
    this.value = value;
    Object.setPrototypeOf(this, EventSchemaVersionError.prototype);
  }
}

/** Metadata describing the schema version attached to a delivered event. */
export interface EventSchemaMetadata {
  /** Version attached to the event. */
  schemaVersion: number;
  /** Versions this SDK can interpret. */
  supportedVersions: readonly number[];
  /** Whether `schemaVersion` is one of {@link supportedVersions}. */
  compatible: boolean;
}

function formatValue(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

/**
 * Parse a declared event schema version from a number, decimal string, or
 * bigint.
 *
 * @throws {EventSchemaVersionError} when the value is not a non-negative
 *   integer within {@link MAX_EVENT_SCHEMA_VERSION}.
 */
export function parseEventSchemaVersion(value: unknown): number {
  if (value === null || value === undefined) {
    throw new EventSchemaVersionError(
      'invalid_type',
      value,
      `event schema version must be a number, decimal string, or bigint; received ${formatValue(value)}`,
    );
  }

  let parsed: number;

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new EventSchemaVersionError(
        'not_integer',
        value,
        `event schema version must be a finite integer; received ${formatValue(value)}`,
      );
    }
    if (!Number.isInteger(value)) {
      throw new EventSchemaVersionError(
        'not_integer',
        value,
        `event schema version must be an integer; received ${formatValue(value)}`,
      );
    }
    parsed = value;
  } else if (typeof value === 'bigint') {
    if (value > BigInt(MAX_EVENT_SCHEMA_VERSION) || value < 0n) {
      throw new EventSchemaVersionError(
        'out_of_range',
        value,
        `event schema version ${formatValue(value)} is outside the accepted range 0..${MAX_EVENT_SCHEMA_VERSION}`,
      );
    }
    parsed = Number(value);
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new EventSchemaVersionError(
        'not_integer',
        value,
        `event schema version string must contain only decimal digits; received ${formatValue(value)}`,
      );
    }
    const asBigInt = BigInt(trimmed);
    if (asBigInt > BigInt(MAX_EVENT_SCHEMA_VERSION)) {
      throw new EventSchemaVersionError(
        'out_of_range',
        value,
        `event schema version ${formatValue(value)} is outside the accepted range 0..${MAX_EVENT_SCHEMA_VERSION}`,
      );
    }
    parsed = Number(asBigInt);
  } else {
    throw new EventSchemaVersionError(
      'invalid_type',
      value,
      `event schema version must be a number, decimal string, or bigint; received ${typeof value}`,
    );
  }

  if (parsed < 0 || parsed > MAX_EVENT_SCHEMA_VERSION) {
    throw new EventSchemaVersionError(
      'out_of_range',
      value,
      `event schema version ${formatValue(value)} is outside the accepted range 0..${MAX_EVENT_SCHEMA_VERSION}`,
    );
  }

  return parsed;
}

/** Whether the SDK can interpret the given schema version. */
export function isSupportedEventSchemaVersion(version: number): boolean {
  return SUPPORTED_EVENT_SCHEMA_VERSIONS.includes(version);
}

/** Build the metadata attached to an event for the given schema version. */
export function getEventSchemaMetadata(
  schemaVersion: number = EVENT_SCHEMA_VERSION,
): EventSchemaMetadata {
  return {
    schemaVersion,
    supportedVersions: SUPPORTED_EVENT_SCHEMA_VERSIONS,
    compatible: isSupportedEventSchemaVersion(schemaVersion),
  };
}
