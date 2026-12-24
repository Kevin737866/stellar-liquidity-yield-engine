import {
  DEFAULT_RECEIPT_STALE_AFTER_MS,
  buildExplorerReference,
  buildReceiptExport,
  describeOutcome,
  formatReceiptAmount,
  formatReceiptFee,
  formatRecordedAt,
  getOperationLabel,
  isReceiptStale,
  receiptFileName,
  serializeReceiptExport,
} from '@/features/pacts/receipt';
import {
  SAMPLE_PRIVATE_MEMO,
  SAMPLE_PRIVATE_SIGNATURE,
  SAMPLE_PRIVATE_TERMS,
  SAMPLE_PRIVATE_XDR,
  sampleReceipts,
} from '@/features/pacts/fixtures';
import type { PactReceiptRecord } from '@/features/pacts/types';

const VALID_HASH = 'ab'.repeat(32);
const EXPORTED_AT = '2026-12-18T00:00:00.000Z';

function exportFixtures() {
  return [
    SAMPLE_PRIVATE_TERMS,
    SAMPLE_PRIVATE_MEMO,
    SAMPLE_PRIVATE_SIGNATURE,
    SAMPLE_PRIVATE_XDR,
    'PRIVATE-SIGNER-ADDRESS-SENTINEL',
    'PRIVATE-SECRET-SENTINEL',
  ];
}

describe('receipt outcome and labels', () => {
  it('marks only confirmed records as completed', () => {
    const confirmed = describeOutcome('confirmed');
    expect(confirmed.label).toBe('Confirmed');
    expect(confirmed.completed).toBe(true);
    expect(confirmed.final).toBe(true);

    const pending = describeOutcome('pending');
    expect(pending.label).toBe('Pending');
    expect(pending.completed).toBe(false);
    expect(pending.final).toBe(false);
    expect(pending.note).toMatch(/not completed/i);

    const failed = describeOutcome('failed');
    expect(failed.label).toBe('Failed');
    expect(failed.completed).toBe(false);
    expect(failed.final).toBe(true);
    expect(failed.note).toMatch(/not completed/i);
  });

  it('falls back to an explicit unavailable outcome for unknown values', () => {
    const unknown = describeOutcome('mystery');
    expect(unknown.label).toBe('Outcome unavailable');
    expect(unknown.completed).toBe(false);
    expect(unknown.final).toBe(false);
  });

  it('labels known operations and preserves unknown ones', () => {
    expect(getOperationLabel('payment')).toBe('Payment');
    expect(getOperationLabel('agreement')).toBe('Agreement');
    expect(getOperationLabel('withdraw')).toBe('Withdraw');
    expect(getOperationLabel('custom')).toBe('custom');
    expect(getOperationLabel('')).toBe('Operation unavailable');
    expect(getOperationLabel(null)).toBe('Operation unavailable');
  });
});

describe('receipt amount, fee, and date formatting', () => {
  it('formats amounts and fees with their assets', () => {
    expect(formatReceiptAmount('5,000.00', 'USDC')).toBe('5,000.00 USDC');
    expect(formatReceiptAmount('', 'USDC')).toBe('Not available');
    expect(formatReceiptAmount('5,000.00', '')).toBe('Not available');
    expect(formatReceiptFee({ amount: '0.25', asset: 'USDC' })).toBe('0.25 USDC');
    expect(formatReceiptFee(null)).toBe('Not recorded');
    expect(formatReceiptFee({ amount: '0.25', asset: '' })).toBe('Not recorded');
  });

  it('formats recorded timestamps in UTC and rejects invalid values', () => {
    expect(formatRecordedAt('2026-12-17T14:32:00Z')).toBe('2026-12-17 14:32 UTC');
    expect(formatRecordedAt('not-a-date')).toBe('Not recorded');
    expect(formatRecordedAt(undefined)).toBe('Not recorded');
  });
});

describe('explorer references', () => {
  it('builds a testnet and mainnet explorer link for a valid Stellar hash', () => {
    const testnet = buildExplorerReference(VALID_HASH, 'testnet');
    expect(testnet.url).toBe(`https://stellar.expert/explorer/testnet/tx/${VALID_HASH}`);
    expect(testnet.transactionHash).toBe(VALID_HASH);
    expect(testnet.display).toBe(`${VALID_HASH.slice(0, 8)}…${VALID_HASH.slice(-6)}`);
    expect(testnet.unavailableReason).toBeNull();

    const mainnet = buildExplorerReference(` ${VALID_HASH} `, 'mainnet');
    expect(mainnet.url).toBe(`https://stellar.expert/explorer/public/tx/${VALID_HASH}`);
  });

  it('refuses to build a link from a missing or malformed hash', () => {
    const missing = buildExplorerReference(null, 'testnet');
    expect(missing.url).toBeNull();
    expect(missing.transactionHash).toBeNull();
    expect(missing.display).toBe('Not available');
    expect(missing.unavailableReason).toBe('missing');

    const truncated = buildExplorerReference('0x71c9…4f0b', 'testnet');
    expect(truncated.url).toBeNull();
    expect(truncated.unavailableReason).toBe('invalid');
  });

  it('allows a custom explorer base URL to be configured', () => {
    const previous = process.env.NEXT_PUBLIC_TESTNET_EXPLORER_URL;
    process.env.NEXT_PUBLIC_TESTNET_EXPLORER_URL = 'https://explorer.example/';
    try {
      expect(buildExplorerReference(VALID_HASH, 'testnet').url).toBe(
        `https://explorer.example/tx/${VALID_HASH}`,
      );
    } finally {
      if (previous === undefined) {
        delete process.env.NEXT_PUBLIC_TESTNET_EXPLORER_URL;
      } else {
        process.env.NEXT_PUBLIC_TESTNET_EXPLORER_URL = previous;
      }
    }
  });
});

describe('receipt export', () => {
  it('uses a public allow-list and excludes private evidence and unknown fields', () => {
    const record = sampleReceipts[0] as PactReceiptRecord & { signerSecret?: string };
    const withPrivateExtras: PactReceiptRecord & { signerSecret?: string } = {
      ...record,
      privateEvidence: {
        ...record.privateEvidence,
        signerAddress: 'PRIVATE-SIGNER-ADDRESS-SENTINEL',
      },
      signerSecret: 'PRIVATE-SECRET-SENTINEL',
    };

    const payload = buildReceiptExport(withPrivateExtras, {
      network: 'testnet',
      exportedAt: EXPORTED_AT,
    });
    const serialized = JSON.stringify(payload);

    for (const sentinel of exportFixtures()) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(payload).not.toHaveProperty('privateEvidence');
    expect(payload.receipt).not.toHaveProperty('privateEvidence');
    expect(payload.receipt).not.toHaveProperty('signerSecret');
    expect(Object.keys(payload.receipt).sort()).toEqual([
      'amount',
      'explorer',
      'fee',
      'id',
      'operation',
      'operationLabel',
      'outcome',
      'recordedAt',
      'reference',
    ]);
  });

  it('exports confirmed amounts, fees, outcome, and explorer accurately', () => {
    const payload = buildReceiptExport(sampleReceipts[0], {
      network: 'testnet',
      exportedAt: new Date(EXPORTED_AT),
    });

    expect(payload).toEqual({
      schemaVersion: 1,
      kind: 'pact-receipt',
      exportedAt: EXPORTED_AT,
      network: 'testnet',
      receipt: {
        id: 'receipt-001',
        reference: 'PACT-2026-001',
        operation: 'payment',
        operationLabel: 'Payment',
        amount: { value: '5,000.00', asset: 'USDC' },
        fee: { value: '0.25', asset: 'USDC' },
        outcome: {
          code: 'confirmed',
          label: 'Confirmed',
          completed: true,
          final: true,
          note: 'Transaction confirmed on-chain.',
        },
        recordedAt: '2026-12-17T14:32:00Z',
        explorer: {
          transactionHash: sampleReceipts[0].transactionHash,
          url: `https://stellar.expert/explorer/testnet/tx/${sampleReceipts[0].transactionHash}`,
        },
      },
    });
  });

  it('never exports pending or failed records as completed', () => {
    const pending = sampleReceipts.find((receipt) => receipt.outcome === 'pending')!;
    const pendingExport = buildReceiptExport(pending, {
      network: 'testnet',
      exportedAt: EXPORTED_AT,
    });
    expect(pendingExport.receipt.outcome.code).toBe('pending');
    expect(pendingExport.receipt.outcome.label).toBe('Pending');
    expect(pendingExport.receipt.outcome.label).not.toBe('Completed');
    expect(pendingExport.receipt.outcome.completed).toBe(false);
    expect(pendingExport.receipt.outcome.final).toBe(false);
    expect(pendingExport.receipt.fee).toBeNull();

    const failed = sampleReceipts.find((receipt) => receipt.outcome === 'failed')!;
    const failedExport = buildReceiptExport(failed, {
      network: 'testnet',
      exportedAt: EXPORTED_AT,
    });
    expect(failedExport.receipt.outcome.label).toBe('Failed');
    expect(failedExport.receipt.outcome.completed).toBe(false);
    expect(failedExport.receipt.outcome.final).toBe(true);
    expect(failedExport.receipt.explorer).toBeNull();
  });

  it('serializes valid JSON and names files from the public reference', () => {
    const serialized = serializeReceiptExport(sampleReceipts[1], {
      network: 'testnet',
      exportedAt: EXPORTED_AT,
    });
    const parsed = JSON.parse(serialized);
    expect(parsed.receipt.reference).toBe('PACT-2026-002');
    expect(serialized.endsWith('\n')).toBe(true);

    expect(receiptFileName({ id: 'receipt-1', reference: 'PACT 2026 / 001' })).toBe(
      'receipt-pact-2026-001.json',
    );
    expect(receiptFileName({ id: 'record-7', reference: '***' })).toBe(
      'receipt-record-7.json',
    );
    expect(receiptFileName({ id: '', reference: '' })).toBe('receipt-record.json');
  });
});

describe('receipt staleness', () => {
  const now = new Date('2026-12-18T12:00:00.000Z');

  it('flags only records older than the threshold as stale', () => {
    expect(isReceiptStale(undefined, now)).toBe(false);
    expect(isReceiptStale('2026-12-18T11:58:00.000Z', now)).toBe(false);
    expect(isReceiptStale('2026-12-18T11:50:00.000Z', now)).toBe(true);
    expect(
      isReceiptStale(
        new Date(now.getTime() - DEFAULT_RECEIPT_STALE_AFTER_MS).toISOString(),
        now,
      ),
    ).toBe(false);
    expect(isReceiptStale('2026-12-18T11:54:59.000Z', now)).toBe(true);
  });

  it('treats an unparseable refresh time as stale and a future one as fresh', () => {
    expect(isReceiptStale('not-a-date', now)).toBe(true);
    expect(isReceiptStale('2026-12-18T12:05:00.000Z', now)).toBe(false);
  });
});
