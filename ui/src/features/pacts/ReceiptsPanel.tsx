'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { getNetwork, type UiNetwork } from '@/config/network';
import { ReceiptCard, type ReceiptDownloader } from './ReceiptCard';
import {
  DEFAULT_RECEIPT_STALE_AFTER_MS,
  isReceiptStale,
} from './receipt';
import type { PactReceiptRecord, WalletConnectionStatus } from './types';

export interface ReceiptsPanelProps {
  receipts: readonly PactReceiptRecord[];
  loading?: boolean;
  error?: string | null;
  emptyMessage?: string;
  onRetry?: () => void;
  walletStatus?: WalletConnectionStatus;
  onRefreshWallet?: () => void;
  lastUpdatedAt?: string;
  now?: Date;
  network?: UiNetwork;
  staleAfterMs?: number;
  onDownload?: ReceiptDownloader;
}

function walletMessage(status: WalletConnectionStatus): string {
  switch (status) {
    case 'checking':
      return 'Checking wallet connection…';
    case 'connected':
      return 'Wallet connected. Private terms and signing material are never shown or exported.';
    case 'disconnected':
    default:
      return 'Wallet not connected. Public receipt details are still available; private terms and signing material are never shown or exported.';
  }
}

export function ReceiptsPanel({
  receipts,
  loading = false,
  error = null,
  emptyMessage = 'No receipts yet.',
  onRetry,
  walletStatus = 'disconnected',
  onRefreshWallet,
  lastUpdatedAt,
  now,
  network = getNetwork(),
  staleAfterMs = DEFAULT_RECEIPT_STALE_AFTER_MS,
  onDownload,
}: ReceiptsPanelProps) {
  const headingId = useId();
  const currentTime = now ?? new Date();
  const hasReceipts = receipts.length > 0;
  const stale =
    !loading && !error && hasReceipts && isReceiptStale(lastUpdatedAt, currentTime, staleAfterMs);

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-4">
      <div>
        <h2 id={headingId} className="text-xl font-semibold text-slate-900">
          Private receipts
        </h2>
        <p className="mt-1 text-sm text-slate-600">
          Review payments and agreements, then export a record without private evidence.
        </p>
      </div>

      <div
        role="status"
        aria-live="polite"
        className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="break-words">{walletMessage(walletStatus)}</p>
        {onRefreshWallet ? (
          <Button
            variant="outline"
            size="sm"
            onClick={onRefreshWallet}
            disabled={walletStatus === 'checking'}
            className="self-start whitespace-nowrap sm:self-auto"
          >
            Check wallet again
          </Button>
        ) : null}
      </div>

      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-slate-200 bg-white p-4"
        >
          <p className="text-sm font-medium text-slate-700">Loading receipts…</p>
          <div aria-hidden="true" className="mt-4 grid gap-4 md:grid-cols-2">
            {[0, 1].map((item) => (
              <div key={item} className="space-y-3 rounded-lg border border-slate-100 p-4">
                <div className="h-4 w-24 rounded bg-slate-100" />
                <div className="h-6 w-40 max-w-full rounded bg-slate-100" />
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="h-12 rounded bg-slate-100" />
                  <div className="h-12 rounded bg-slate-100" />
                </div>
                <div className="h-8 w-full rounded bg-slate-100" />
              </div>
            ))}
          </div>
        </div>
      ) : error ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm">
          <p className="font-medium text-red-800">Could not load receipts.</p>
          <p className="mt-1 break-words text-red-700">{error}</p>
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry} className="mt-3">
              Retry
            </Button>
          ) : null}
        </div>
      ) : !hasReceipts ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center">
          <h3 className="text-base font-semibold text-slate-900">{emptyMessage}</h3>
          <p className="mt-1 text-sm text-slate-600">
            Confirmed, pending, and failed payments or agreements will appear here.
          </p>
        </div>
      ) : (
        <>
          {stale ? (
            <p
              role="status"
              className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
            >
              Receipt data may be out of date. Refresh before relying on it.
            </p>
          ) : null}

          <ul className="grid min-w-0 gap-4 md:grid-cols-2">
            {receipts.map((receipt) => (
              <li key={receipt.id} className="min-w-0">
                <ReceiptCard
                  receipt={receipt}
                  network={network}
                  now={now}
                  onDownload={onDownload}
                />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
