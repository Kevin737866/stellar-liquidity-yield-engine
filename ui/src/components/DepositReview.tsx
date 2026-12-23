import { useEffect, useId, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { formatUnits, type DepositReview as DepositReviewData } from '@/lib/depositReview';

interface DepositReviewProps {
  review: DepositReviewData;
  confirmDisabled?: boolean;
  confirmDisabledReason?: string | null;
  backDisabled?: boolean;
  onConfirm: () => void;
  onBack: () => void;
}

const NOT_AVAILABLE = 'Not available';

// Addresses are shown in full: the review exists so the user can check exactly
// what they sign, and a shortened address hides most of its characters.
const address = (value: string | null) => value || NOT_AVAILABLE;

/** Review step shown before a vault deposit is signed and submitted. */
export function DepositReview({
  review,
  confirmDisabled = false,
  confirmDisabledReason = null,
  backDisabled = false,
  onConfirm,
  onBack,
}: DepositReviewProps) {
  const headingId = useId();
  const reasonId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const rows: Array<[string, string, boolean?]> = [
    ['Vault', review.vaultLabel],
    ['Vault address', address(review.vaultAddress), true],
    ['Network', review.network],
    ['Signer', address(review.signerAddress), true],
    ['Token A address', address(review.tokenA), true],
    ['Token B address', address(review.tokenB), true],
    ['Token A amount', formatUnits(review.amountA)],
    ['Token B amount', formatUnits(review.amountB)],
    [
      'Estimated shares',
      review.estimatedShares === null
        ? 'Not available (vault data not loaded)'
        : formatUnits(review.estimatedShares),
    ],
    ['Minimum shares', formatUnits(review.minShares)],
  ];

  return (
    <div
      className="rounded-md border border-slate-200 bg-slate-50 p-3"
      role="group"
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !backDisabled) {
          event.stopPropagation();
          onBack();
        }
      }}
    >
      <h4
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold text-slate-900"
      >
        Review deposit
      </h4>
      <dl className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
        {rows.map(([label, value, isAddress]) => (
          <div key={label}>
            <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
            <dd
              className={`mt-0.5 font-medium text-slate-900 ${isAddress ? 'break-all font-mono text-xs' : 'break-words'}`}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-amber-800">
        {review.warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
      {confirmDisabled && confirmDisabledReason && (
        <p id={reasonId} className="mt-3 text-xs text-red-700">{confirmDisabledReason}</p>
      )}
      <div className="mt-3 flex gap-3">
        <Button
          type="button"
          onClick={onConfirm}
          disabled={confirmDisabled}
          aria-describedby={confirmDisabled && confirmDisabledReason ? reasonId : undefined}
          className="flex-1"
        >
          Confirm deposit
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={backDisabled}
          className="flex-1"
        >
          Back to edit
        </Button>
      </div>
    </div>
  );
}
