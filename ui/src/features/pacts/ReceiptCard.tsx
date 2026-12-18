'use client';

import { useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { UiNetwork } from '@/config/network';
import {
  buildExplorerReference,
  describeOutcome,
  downloadReceiptFile,
  formatReceiptAmount,
  formatReceiptFee,
  formatRecordedAt,
  getOperationLabel,
  receiptFileName,
  serializeReceiptExport,
} from './receipt';
import type { PactReceiptRecord } from './types';

export type ReceiptDownloader = (filename: string, content: string) => void;

export interface ReceiptCardProps {
  receipt: PactReceiptRecord;
  network: UiNetwork;
  now?: Date;
  onDownload?: ReceiptDownloader;
}

type ExportState =
  | { kind: 'idle' }
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string };

export function ReceiptCard({ receipt, network, now, onDownload }: ReceiptCardProps) {
  const headingId = useId();
  const [exportState, setExportState] = useState<ExportState>({ kind: 'idle' });

  const outcome = describeOutcome(receipt.outcome);
  const explorer = buildExplorerReference(receipt.transactionHash, network);
  const operationLabel = getOperationLabel(receipt.operation);

  const handleExport = () => {
    try {
      const content = serializeReceiptExport(receipt, {
        network,
        exportedAt: now ?? new Date(),
      });
      const filename = receiptFileName(receipt);
      const download = onDownload ?? downloadReceiptFile;
      download(filename, content);
      setExportState({
        kind: 'success',
        message: `Receipt ${receipt.reference} exported.`,
      });
    } catch {
      // Keep diagnostics free of private record fields. The user gets an
      // actionable message and the record id is enough to trace the failure.
      console.error('[receipt-export] export failed', { receiptId: receipt.id });
      setExportState({
        kind: 'error',
        message: 'Could not export this receipt. Check download permissions and try again.',
      });
    }
  };

  return (
    <Card className="min-w-0">
      <CardContent className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              {operationLabel}
            </p>
            <h3 id={headingId} className="break-words text-lg font-semibold text-slate-900">
              {receipt.reference}
            </h3>
            <p className="text-sm text-slate-600">
              Recorded {formatRecordedAt(receipt.recordedAt)}
            </p>
          </div>
          <Badge variant={outcome.badgeVariant} className="self-start whitespace-nowrap">
            {outcome.label}
          </Badge>
        </div>

        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="font-medium text-slate-600">Amount</dt>
            <dd className="mt-0.5 break-words text-base font-semibold text-slate-900">
              {formatReceiptAmount(receipt.amount, receipt.asset)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-medium text-slate-600">Fee</dt>
            <dd className="mt-0.5 break-words text-base font-semibold text-slate-900">
              {formatReceiptFee(receipt.fee)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-medium text-slate-600">Outcome</dt>
            <dd className="mt-0.5 text-slate-900">
              <span>{outcome.label}</span>
              <span className="mt-0.5 block text-xs text-slate-600">{outcome.note}</span>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-medium text-slate-600">Explorer reference</dt>
            <dd className="mt-0.5 text-slate-900">
              {explorer.url && explorer.transactionHash ? (
                <a
                  href={explorer.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all font-mono text-xs text-blue-700 underline underline-offset-2 hover:text-blue-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
                >
                  {explorer.display}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <span className="break-words text-slate-700">
                  Not available
                  <span className="mt-0.5 block text-xs text-slate-600">
                    {explorer.unavailableReason === 'invalid'
                      ? 'The recorded transaction hash is not a valid Stellar hash.'
                      : 'No transaction hash was recorded for this receipt.'}
                  </span>
                </span>
              )}
            </dd>
          </div>
        </dl>

        <div className="mt-4 flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-slate-600">
            Exports include public receipt fields only. Private terms and signing material are
            never included.
          </p>
          <Button
            variant="outline"
            size="sm"
            aria-label={`Export receipt ${receipt.reference} as JSON`}
            onClick={handleExport}
            className="self-start whitespace-nowrap sm:self-auto"
          >
            Export receipt
          </Button>
        </div>

        {exportState.kind !== 'idle' ? (
          <p
            role={exportState.kind === 'error' ? 'alert' : 'status'}
            className={
              exportState.kind === 'error'
                ? 'mt-3 text-sm text-red-700'
                : 'mt-3 text-sm text-green-800'
            }
          >
            {exportState.message}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
