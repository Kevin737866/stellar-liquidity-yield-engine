import type {
  TransactionMetadata,
  TransactionResult,
  TransactionStatus,
} from '../types';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return undefined;
}

function optionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint' && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readMember(source: Record<string, unknown>, key: string): unknown {
  const raw = source[key];
  if (typeof raw === 'function') {
    try {
      return raw.call(source);
    } catch {
      return undefined;
    }
  }
  return raw;
}

function readValue(source: unknown, key: string): unknown {
  const rec = asRecord(source);
  return rec ? readMember(rec, key) : undefined;
}

function readOperationCount(source: Record<string, unknown>): number | undefined {
  const direct =
    optionalNumber(readMember(source, 'operationCount')) ??
    optionalNumber(readMember(source, 'operationsCount'));
  if (direct !== undefined) return direct;
  const operations = readMember(source, 'operations');
  return Array.isArray(operations) ? operations.length : undefined;
}

/** Encode an XDR value, XDR object, or base64 string to a JSON-safe string. */
export function xdrToBase64(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  const rec = asRecord(value);
  if (rec && typeof rec.toXDR === 'function') {
    try {
      const encoded = (rec.toXDR as (format?: string) => unknown)('base64');
      if (typeof encoded === 'string') return encoded;
      if (encoded instanceof Uint8Array) return Buffer.from(encoded).toString('base64');
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function applyResultMetadata(target: TransactionMetadata, result: unknown, depth = 0): void {
  if (depth > 4) return;
  const rec = asRecord(result);
  if (!rec) return;

  const feeCharged = optionalString(readMember(rec, 'feeCharged'));
  if (feeCharged !== undefined && target.feeCharged === undefined) {
    target.feeCharged = feeCharged;
  }
  const nested = readMember(rec, 'result');
  if (nested && nested !== rec) applyResultMetadata(target, nested, depth + 1);
}

function applyEnvelopeMetadata(
  target: TransactionMetadata,
  envelope: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet<object>(),
): void {
  if (depth > 4) return;
  const rec = asRecord(envelope);
  if (!rec || seen.has(rec)) return;
  seen.add(rec);

  try {
    const inner = readMember(rec, 'innerTransaction');
    if (inner && inner !== envelope) {
      const innerRec = asRecord(inner);
      if (innerRec) {
        target.feeBump = true;
        const innerFee = optionalString(readMember(innerRec, 'fee'));
        if (innerFee !== undefined) target.innerFee = innerFee;
        const innerSource =
          optionalString(readMember(innerRec, 'source') ?? readMember(innerRec, 'sourceAccount'));
        if (innerSource !== undefined) target.innerSource = innerSource;
        const innerOperationCount = readOperationCount(innerRec);
        if (innerOperationCount !== undefined) {
          target.innerOperationCount = innerOperationCount;
        }
      }
    }

    const fee = optionalString(readMember(rec, 'fee'));
    if (fee !== undefined) {
      if (target.fee === undefined) target.fee = fee;
      if (target.maxFee === undefined) target.maxFee = fee;
    }
    const feeSource = optionalString(
      readMember(rec, 'feeSource') ?? readMember(rec, 'feeSourceAccount'),
    );
    if (feeSource !== undefined && target.feeSource === undefined) {
      target.feeSource = feeSource;
    }

    if (typeof rec.toXDR === 'function' && target.envelopeXdr === undefined) {
      const encoded = xdrToBase64(rec);
      if (encoded !== undefined) target.envelopeXdr = encoded;
    }
    const operationCount = readOperationCount(rec);
    if (operationCount !== undefined && target.operationCount === undefined) {
      target.operationCount = operationCount;
    }

    for (const key of ['tx', 'v0', 'v1', 'feeBump'] as const) {
      const nested = readMember(rec, key);
      if (nested === undefined || nested === null || nested === rec) continue;
      if (typeof nested === 'object') {
        if (key === 'feeBump') target.feeBump = true;
        applyEnvelopeMetadata(target, nested, depth + 1, seen);
      }
    }
  } finally {
    seen.delete(rec);
  }
}

function applyResponseMetadata(target: TransactionMetadata, source: unknown): void {
  const rec = asRecord(source);
  if (!rec) return;

  const status = optionalString(rec.status);
  if (status !== undefined) target.status = status;
  const ledger = optionalNumber(rec.ledger);
  if (ledger !== undefined) target.ledger = ledger;
  const createdAt = optionalNumber(rec.createdAt);
  if (createdAt !== undefined) target.createdAt = createdAt;
  const applicationOrder = optionalNumber(rec.applicationOrder);
  if (applicationOrder !== undefined) target.applicationOrder = applicationOrder;
  const feeBump = optionalBoolean(rec.feeBump);
  if (feeBump !== undefined) target.feeBump = feeBump;

  for (const field of ['fee', 'feeCharged', 'baseFee', 'maxFee'] as const) {
    const value = optionalString(rec[field]);
    if (value !== undefined) target[field] = value;
  }

  for (const field of [
    'envelopeXdr',
    'resultXdr',
    'resultMetaXdr',
    'errorResultXdr',
    'returnValueXdr',
  ] as const) {
    const value = xdrToBase64(rec[field]);
    if (value !== undefined) target[field] = value;
  }

  const errorResult = xdrToBase64(rec.errorResult);
  if (errorResult !== undefined) target.errorResultXdr = errorResult;
  const returnValue = xdrToBase64(rec.returnValue);
  if (returnValue !== undefined) target.returnValueXdr = returnValue;

  const envelope = readMember(rec, 'envelopeXdr') ?? readMember(rec, 'envelope');
  if (envelope !== undefined) applyEnvelopeMetadata(target, envelope);
  const result = readMember(rec, 'resultXdr') ?? readMember(rec, 'result');
  if (result !== undefined) applyResultMetadata(target, result);

  const latestLedger = optionalNumber(rec.latestLedger);
  if (latestLedger !== undefined) target.latestLedger = latestLedger;
  const latestLedgerCloseTime = optionalNumber(rec.latestLedgerCloseTime);
  if (latestLedgerCloseTime !== undefined) {
    target.latestLedgerCloseTime = latestLedgerCloseTime;
  }
  if (Array.isArray(rec.diagnostics)) target.diagnostics = rec.diagnostics;
}

/** Extract transaction metadata from send/get RPC responses and an envelope. */
export function extractTransactionMetadata(...sources: unknown[]): TransactionMetadata {
  const metadata: TransactionMetadata = {};
  for (const source of sources) {
    if (Array.isArray(source)) {
      for (const item of source) applyResponseMetadata(metadata, item);
    } else {
      applyResponseMetadata(metadata, source);
    }
  }
  applyEnvelopeMetadata(metadata, sources[sources.length - 1]);
  return metadata;
}

export interface BuildTransactionResultInput {
  hash: string;
  sendResponse?: unknown;
  getResponse?: unknown;
  transaction?: unknown;
  success?: boolean;
  status?: TransactionStatus | string;
  error?: string;
  timedOut?: boolean;
  timeoutMs?: number;
  code?: string;
  extras?: Record<string, unknown>;
}

function inferSuccess(status: string | undefined): boolean {
  return status === 'SUCCESS' || status === 'PENDING' || status === 'DUPLICATE';
}

/**
 * Build a backward-compatible TransactionResult enriched with inclusion
 * ledger, fee, XDR, return value, and normalized metadata where available.
 */
export function buildTransactionResult(input: BuildTransactionResultInput): TransactionResult {
  const send = asRecord(input.sendResponse);
  const get = asRecord(input.getResponse);
  const metadata = extractTransactionMetadata(
    input.sendResponse,
    input.getResponse,
    input.transaction,
  );

  const status = input.status ?? optionalString(get?.status) ?? optionalString(send?.status);
  const success = input.success ?? inferSuccess(status);
  const fallbackError =
    success
      ? undefined
      : input.error ??
        (typeof status === 'string' && status.length > 0
          ? status
          : 'Transaction failed');

  const result: TransactionResult = {
    hash: input.hash,
    success,
    gasUsed: 0,
    error: fallbackError,
    status,
    ledger: metadata.ledger,
    fee: metadata.fee,
    feeCharged: metadata.feeCharged,
    baseFee: metadata.baseFee,
    maxFee: metadata.maxFee,
    feeBump: metadata.feeBump,
    feeSource: metadata.feeSource,
    innerFee: metadata.innerFee,
    envelopeXdr: metadata.envelopeXdr,
    resultXdr: metadata.resultXdr,
    resultMetaXdr: metadata.resultMetaXdr,
    returnValue: get?.returnValue,
    returnValueXdr: metadata.returnValueXdr,
    createdAt: metadata.createdAt,
    applicationOrder: metadata.applicationOrder,
    latestLedger: metadata.latestLedger,
    metadata,
  };

  if (input.timedOut !== undefined) result.timedOut = input.timedOut;
  if (input.timeoutMs !== undefined) result.timeoutMs = input.timeoutMs;
  if (input.code !== undefined) result.code = input.code;
  if (input.error !== undefined) result.error = input.error;

  for (const [key, value] of Object.entries(input.extras ?? {})) {
    if (value !== undefined) (result as unknown as Record<string, unknown>)[key] = value;
  }
  return result;
}
