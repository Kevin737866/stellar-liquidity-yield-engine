import React, { useId } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, Loader2 } from 'lucide-react';
import type { DepositReview } from '../lib/depositReview';

interface DepositReviewPanelProps {
  review: DepositReview;
  /** Submit the reviewed deposit. */
  onConfirm: () => void;
  /** Return to the amount form without depositing. */
  onCancel: () => void;
  /** True while the confirmed transaction is in flight. */
  submitting?: boolean;
}

/**
 * Confirmation step shown before a vault deposit is signed or submitted.
 *
 * The user sees the vault, both amounts, and the fee that will be charged, and
 * must explicitly confirm. Review warnings are listed, and the confirm button
 * is disabled when the review is not valid.
 */
export function DepositReviewPanel({
  review,
  onConfirm,
  onCancel,
  submitting = false,
}: DepositReviewPanelProps) {
  const headingId = useId();
  const canConfirm = review.valid && !submitting;

  return (
    <section
      className="rounded-lg border border-slate-300 bg-white p-4"
      aria-labelledby={headingId}
      data-testid="deposit-review"
    >
      <h4 id={headingId} className="text-sm font-semibold text-slate-900">
        Review your deposit
      </h4>
      <p className="mt-1 text-xs text-slate-600">
        Nothing has been submitted yet. Check the details, then confirm to sign the deposit
        transaction.
      </p>

      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-slate-600">Vault</dt>
          <dd className="font-medium text-slate-900">{review.vaultName || '—'}</dd>
        </div>
        {review.lines.map((line) => (
          <div key={line.token}>
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-slate-600">Deposit {line.token}</dt>
              <dd className="font-mono font-medium text-slate-900">{line.formatted}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 text-xs text-slate-500">
              <dt>Fee ({review.feeRateBps / 100}%)</dt>
              <dd className="font-mono">{line.feeFormatted}</dd>
            </div>
          </div>
        ))}
      </dl>

      {review.errors.length > 0 && (
        <ul className="mt-3 space-y-1 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700" role="alert">
          {review.errors.map((error, index) => (
            <li key={index} className="flex items-start gap-1.5">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span>{error}</span>
            </li>
          ))}
        </ul>
      )}

      {review.warnings.length > 0 && (
        <ul className="mt-3 space-y-1 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
          {review.warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Back to amounts
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={!canConfirm}
          className="inline-flex flex-1 items-center justify-center gap-1 rounded bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? (
            <>
              <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              Processing…
            </>
          ) : (
            <>
              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
              Confirm deposit
            </>
          )}
        </button>
      </div>
    </section>
  );
}

export default DepositReviewPanel;
