import {
  getExplorerTxUrl,
  isValidTransactionHash,
  type UiNetwork,
} from '@/config/network';
import type {
  PactReceiptRecord,
  ReceiptFee,
  ReceiptOperation,
  ReceiptOutcome,
} from './types';

export type OutcomeBadgeVariant = 'success' | 'warning' | 'danger' | 'outline';

export interface ReceiptOutcomeMeta {
  code: ReceiptOutcome | 'unknown';
  label: string;
  note: string;
  completed: boolean;
  final: boolean;
  badgeVariant: OutcomeBadgeVariant;
}

const OUTCOME_META: Record<ReceiptOutcome, ReceiptOutcomeMeta> = {
  confirmed: {
    code: 'confirmed',
    label: 'Confirmed',
    note: 'Transaction confirmed on-chain.',
    completed: true,
    final: true,
    badgeVariant: 'success',
  },
  pending: {
    code: 'pending',
    label: 'Pending',
    note: 'Not completed yet. Waiting for network confirmation.',
    completed: false,
    final: false,
    badgeVariant: 'warning',
  },
  failed: {
    code: 'failed',
    label: 'Failed',
    note: 'Not completed. The transaction failed.',
    completed: false,
    final: true,
    badgeVariant: 'danger',
  },
};

const UNKNOWN_OUTCOME: ReceiptOutcomeMeta = {
  code: 'unknown',
  label: 'Outcome unavailable',
  note: 'The transaction outcome is not known.',
  completed: false,
  final: false,
  badgeVariant: 'outline',
};

const OPERATION_LABELS: Record<ReceiptOperation, string> = {
  deposit: 'Deposit',
  withdraw: 'Withdraw',
  rebalance: 'Rebalance',
  harvest: 'Harvest',
  claim: 'Claim',
  payment: 'Payment',
  agreement: 'Agreement',
};

/**
 * Map an outcome to a label that never claims completion for a pending or
 * failed record. Unknown values fall back to an explicit unavailable state.
 */
export function describeOutcome(outcome: ReceiptOutcome | string | null | undefined): ReceiptOutcomeMeta {
  if (typeof outcome === 'string' && outcome in OUTCOME_META) {
    return OUTCOME_META[outcome as ReceiptOutcome];
  }
  return UNKNOWN_OUTCOME;
}

export function getOperationLabel(operation: ReceiptOperation | string | null | undefined): string {
  if (typeof operation === 'string' && operation in OPERATION_LABELS) {
    return OPERATION_LABELS[operation as ReceiptOperation];
  }
  return typeof operation === 'string' && operation.trim().length > 0 ? operation : 'Operation unavailable';
}

export function formatReceiptAmount(amount: string | null | undefined, asset: string | null | undefined): string {
  const trimmedAmount = (amount ?? '').trim();
  const trimmedAsset = (asset ?? '').trim();
  if (!trimmedAmount || !trimmedAsset) return 'Not available';
  return `${trimmedAmount} ${trimmedAsset}`;
}

export function formatReceiptFee(fee: ReceiptFee | null | undefined): string {
  if (!fee) return 'Not recorded';
  const trimmedAmount = (fee.amount ?? '').trim();
  const trimmedAsset = (fee.asset ?? '').trim();
  if (!trimmedAmount || !trimmedAsset) return 'Not recorded';
  return `${trimmedAmount} ${trimmedAsset}`;
}

export function formatRecordedAt(recordedAt: string | null | undefined): string {
  const trimmed = (recordedAt ?? '').trim();
  if (!trimmed) return 'Not recorded';
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return 'Not recorded';
  return `${new Date(parsed).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export interface ExplorerReference {
  url: string | null;
  transactionHash: string | null;
  display: string;
  unavailableReason: 'missing' | 'invalid' | null;
}

export function buildExplorerReference(
  transactionHash: string | null | undefined,
  network: UiNetwork,
): ExplorerReference {
  const trimmed = (transactionHash ?? '').trim();
  if (!trimmed) {
    return {
      url: null,
      transactionHash: null,
      display: 'Not available',
      unavailableReason: 'missing',
    };
  }

  if (!isValidTransactionHash(trimmed)) {
    return {
      url: null,
      transactionHash: null,
      display: 'Not available',
      unavailableReason: 'invalid',
    };
  }

  const url = getExplorerTxUrl(trimmed, network);
  return {
    url,
    transactionHash: url ? trimmed : null,
    display: `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`,
    unavailableReason: url ? null : 'invalid',
  };
}

export interface ReceiptExportPayload {
  schemaVersion: 1;
  kind: 'pact-receipt';
  exportedAt: string;
  network: UiNetwork;
  receipt: {
    id: string;
    reference: string;
    operation: string;
    operationLabel: string;
    amount: { value: string; asset: string };
    fee: { value: string; asset: string } | null;
    outcome: {
      code: string;
      label: string;
      completed: boolean;
      final: boolean;
      note: string;
    };
    recordedAt: string;
    explorer: { transactionHash: string; url: string } | null;
  };
}

export interface BuildReceiptExportOptions {
  network: UiNetwork;
  exportedAt?: Date | string;
}

/**
 * Build a public export payload using an explicit allow-list. Private
 * evidence, memos, signatures, envelopes, and any extra record fields are
 * never copied into the result.
 */
export function buildReceiptExport(
  receipt: PactReceiptRecord,
  options: BuildReceiptExportOptions,
): ReceiptExportPayload {
  const exportedAt =
    options.exportedAt instanceof Date
      ? options.exportedAt.toISOString()
      : typeof options.exportedAt === 'string'
        ? options.exportedAt
        : new Date().toISOString();

  const outcome = describeOutcome(receipt.outcome);
  const explorer = buildExplorerReference(receipt.transactionHash, options.network);
  const amountValue = (receipt.amount ?? '').trim();
  const asset = (receipt.asset ?? '').trim();
  const feeValue = receipt.fee?.amount?.trim() ?? '';
  const feeAsset = receipt.fee?.asset?.trim() ?? '';
  const hasFee = feeValue.length > 0 && feeAsset.length > 0;

  return {
    schemaVersion: 1,
    kind: 'pact-receipt',
    exportedAt,
    network: options.network,
    receipt: {
      id: receipt.id,
      reference: receipt.reference,
      operation: receipt.operation,
      operationLabel: getOperationLabel(receipt.operation),
      amount: { value: amountValue, asset },
      fee: hasFee ? { value: feeValue, asset: feeAsset } : null,
      outcome: {
        code: outcome.code,
        label: outcome.label,
        completed: outcome.completed,
        final: outcome.final,
        note: outcome.note,
      },
      recordedAt: receipt.recordedAt,
      explorer:
        explorer.url && explorer.transactionHash
          ? { transactionHash: explorer.transactionHash, url: explorer.url }
          : null,
    },
  };
}

export function serializeReceiptExport(
  receipt: PactReceiptRecord,
  options: BuildReceiptExportOptions,
): string {
  return `${JSON.stringify(buildReceiptExport(receipt, options), null, 2)}\n`;
}

export function receiptFileName(receipt: Pick<PactReceiptRecord, 'id' | 'reference'>): string {
  const fromReference = (receipt.reference ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const fromId = (receipt.id ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `receipt-${fromReference || fromId || 'record'}.json`;
}

export const DEFAULT_RECEIPT_STALE_AFTER_MS = 5 * 60 * 1000;

/**
 * A receipt view is stale when its last refresh is older than the threshold.
 * An unparseable refresh timestamp is treated as stale so the UI does not
 * present unverified data as fresh. No timestamp means no age information.
 */
export function isReceiptStale(
  lastUpdatedAt: string | null | undefined,
  now: Date,
  staleAfterMs: number = DEFAULT_RECEIPT_STALE_AFTER_MS,
): boolean {
  if (!lastUpdatedAt) return false;
  const updatedMs = Date.parse(lastUpdatedAt);
  if (Number.isNaN(updatedMs)) return true;
  return now.getTime() - updatedMs > staleAfterMs;
}

export function downloadReceiptFile(filename: string, content: string): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('Browser downloads are not available in this environment.');
  }

  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
