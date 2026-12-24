import type { TransactionOperation } from '@/lib/transactionFilters';

export type ReceiptOperation = TransactionOperation | 'payment' | 'agreement';

export type ReceiptOutcome = 'confirmed' | 'pending' | 'failed';

export interface ReceiptFee {
  amount: string;
  asset: string;
}

/**
 * Public receipt fields. This is the only shape the receipt UI renders or
 * includes in an export.
 */
export interface PactReceipt {
  id: string;
  reference: string;
  operation: ReceiptOperation;
  amount: string;
  asset: string;
  fee?: ReceiptFee | null;
  outcome: ReceiptOutcome;
  recordedAt: string;
  transactionHash?: string | null;
}

/**
 * Data that may arrive alongside a receipt record but must never be rendered
 * or exported. Kept separate from `PactReceipt` so the public allow-list in
 * `receipt.ts` cannot accidentally copy it through.
 */
export interface PrivateReceiptEvidence {
  privateTerms?: string;
  memo?: string;
  signature?: string;
  rawEnvelopeXdr?: string;
  signerAddress?: string;
}

export interface PactReceiptRecord extends PactReceipt {
  privateEvidence?: PrivateReceiptEvidence;
}

export type WalletConnectionStatus = 'checking' | 'connected' | 'disconnected';
