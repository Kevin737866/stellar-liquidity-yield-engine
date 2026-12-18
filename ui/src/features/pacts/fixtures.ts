import type { PactReceiptRecord } from './types';

const txHash = (seed: string): string => seed.padEnd(64, '0');

/**
 * Sentinel values prove that private record fields never appear in the DOM or
 * in an exported receipt. They are fake strings, not credentials.
 */
export const SAMPLE_PRIVATE_TERMS = 'PRIVATE-TERMS-SENTINEL-DO-NOT-EXPORT';
export const SAMPLE_PRIVATE_MEMO = 'PRIVATE-MEMO-SENTINEL-DO-NOT-EXPORT';
export const SAMPLE_PRIVATE_SIGNATURE = 'PRIVATE-SIGNATURE-SENTINEL-DO-NOT-EXPORT';
export const SAMPLE_PRIVATE_XDR = 'PRIVATE-ENVELOPE-XDR-SENTINEL-DO-NOT-EXPORT';

/**
 * Deterministic fixture records used until PACT-082/PACT-067 provide a real
 * receipt source. The private evidence block exists only to exercise redaction.
 */
export const sampleReceipts: readonly PactReceiptRecord[] = [
  {
    id: 'receipt-001',
    reference: 'PACT-2026-001',
    operation: 'payment',
    amount: '5,000.00',
    asset: 'USDC',
    fee: { amount: '0.25', asset: 'USDC' },
    outcome: 'confirmed',
    recordedAt: '2026-12-17T14:32:00Z',
    transactionHash: txHash('8f3ac21d'),
    privateEvidence: {
      privateTerms: SAMPLE_PRIVATE_TERMS,
      memo: SAMPLE_PRIVATE_MEMO,
      signature: SAMPLE_PRIVATE_SIGNATURE,
      rawEnvelopeXdr: SAMPLE_PRIVATE_XDR,
    },
  },
  {
    id: 'receipt-002',
    reference: 'PACT-2026-002',
    operation: 'agreement',
    amount: '12,400.00',
    asset: 'XLM',
    fee: null,
    outcome: 'pending',
    recordedAt: '2026-12-17T11:05:00Z',
    transactionHash: txHash('2b719e4a'),
  },
  {
    id: 'receipt-003',
    reference: 'PACT-2026-003',
    operation: 'withdraw',
    amount: '2,150.00',
    asset: 'USDC',
    fee: { amount: '0.10', asset: 'USDC' },
    outcome: 'failed',
    recordedAt: '2026-12-16T18:47:00Z',
    // Truncated legacy hash: the UI must not build a broken explorer link.
    transactionHash: '0x71c9…4f0b',
  },
  {
    id: 'receipt-004',
    reference: 'PACT-2026-004',
    operation: 'claim',
    amount: '84.10',
    asset: 'USDC',
    fee: { amount: '0.02', asset: 'USDC' },
    outcome: 'confirmed',
    recordedAt: '2026-12-15T16:08:00Z',
    transactionHash: txHash('4e881c3d'),
  },
];
