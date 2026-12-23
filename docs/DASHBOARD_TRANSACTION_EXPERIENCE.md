# Dashboard transaction experience resolutions

This document defines the resolution plan and expected behavior for the four
issues assigned as part of the Dashboard transaction experience area:

| Issue | Subject | Primary surfaces |
| --- | --- | --- |
| [#467](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/467) | Preserve dashboard filter state when returning from detail views | `ui/src/components/TransactionHistory.tsx`, `ui/src/lib/transactionFilters.ts` |
| [#464](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/464) | Add a confirmation guard for irreversible governance actions | `ui/src/components/GovernancePanel.tsx`, `ui/src/components/VotingPanel.tsx`, `ui/src/components/StakingModal.tsx` |
| [#463](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/463) | Allow users to dismiss completed transaction notifications | `ui/src/hooks/useTxStatus.ts`, `ui/src/components/YieldVaultCard.tsx`, `ui/src/components/RebalancePanel.tsx`, `ui/src/components/RewardDashboard.tsx` |
| [#461](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues/461) | Add copy controls for contract and account identifiers | `ui/src/components/TransactionHistory.tsx`, `ui/src/components/TransactionConfirmationDetails.tsx`, `ui/src/components/GovernancePanel.tsx` |

Each section describes the current behavior, the intended behavior, the boundary
and failure cases, the compatibility contract, focused tests, and related
documentation. Existing component props and exported library functions stay
compatible unless a section says otherwise.

---

## #467 — Preserve dashboard filter state when returning from detail views

### Current behavior

`TransactionHistory` owns `status`, `operation`, `startDate`, and `endDate` in
local React state. Unmounting the component — by opening a detail route,
navigating back, or refreshing the page — resets every filter to
`DEFAULT_TRANSACTION_FILTERS`, so the user loses the list they were reviewing.

### Intended behavior

- Keep the existing filter validation and filtering logic in
  `ui/src/lib/transactionFilters.ts` as the single source of truth.
- Sync the active filters to the URL query string:
  `?status=...&operation=...&start=...&end=...`.
- Restore the filters from the URL when the transactions view mounts. Opening a
  transaction detail view and returning with the browser Back button restores
  the exact filtered list.
- Write filter changes with `router.replace` (or the equivalent history replace
  call), so changing filters does not add extra history entries. The Back
  button still returns to the page the user came from.
- Omit default values from the URL. Clear filters removes the query keys and
  resets the list to all transactions.
- Apply the restored filters to the confirmation details panel and the
  "Showing X of Y transactions" summary, so the visible detail always belongs to
  a transaction in the filtered result.

### Boundary and failure cases

- Invalid `status` or `operation` values, unknown keys, and malformed date
  strings fall back to their defaults through `isTransactionStatusFilter` and
  `isTransactionOperationFilter`; they never throw or hide all rows.
- A missing start or end date remains allowed; the existing date-range logic
  decides whether the range is valid.
- A reversed date range keeps the existing explicit behavior in the date inputs
  (`min`/`max`) and `isTimestampInDateRange`; restored values are not silently
  rewritten.
- An empty or partially encoded query string renders the default view.
- When the component is rendered outside a Next.js router (for example in a unit
  test or embedded view), it still works using in-memory state. URL sync is
  additive, not required for rendering.

### Compatibility

- `TransactionHistory` keeps its `transactions` prop and current labels,
  table structure, and filter controls.
- `TransactionFilters`, `DEFAULT_TRANSACTION_FILTERS`, and the filter guards
  keep their current signatures; URL serialization lives in a small helper so
  callers do not need to change.

### Tests and documentation

- Extend `ui/tests/transactionFilters.test.ts` for serializing and parsing
  filters, including invalid and empty values.
- Extend `ui/tests/TransactionHistory.test.tsx` to render with restored URL
  filters, change a filter, return from a details view, clear filters, and
  verify invalid query values fall back to defaults.
- Document the query keys and restore behavior in this file and reference it
  from the README transactions section.

---

## #464 — Add a confirmation guard for irreversible governance actions

### Current behavior

Governance writes run immediately after a click:

- `GovernancePanel.runAction()` calls `castVote`, `createLock`,
  `increaseLock`, `extendLock`, or `withdrawFromEscrow` without an intermediate
  confirmation step.
- `VotingPanel.handleSubmit()` calls `onVote` directly.
- `StakingModal.handleSubmit()` calls `onCreateLock`, `onIncreaseLock`,
  `onExtendLock`, or `onWithdraw` directly.

Votes, lock creation, lock increases, lock extensions, and escrow withdrawal
cannot be undone from the UI. Withdrawing an expired lock also removes voting
power and the boost multiplier.

### Intended behavior

- Add a shared confirmation dialog used before every irreversible governance
  action.
- The dialog shows a plain-language summary of the exact action:
  - Vote: proposal title or ID, vote direction (`For` or `Against`), and voting
    amount.
  - Lock actions: token amount and lock duration (or the new duration for an
    extension).
  - Withdraw: token amount and a warning that voting power and boost are lost.
- The dialog has **Cancel** and **Confirm** actions. Cancel is the initial focus
  target for the destructive withdrawal action. Escape and the backdrop close
  the dialog without sending a transaction.
- No contract write runs until the user selects Confirm. Selecting Cancel,
  closing the dialog, or navigating away leaves governance state unchanged.
- While the transaction is submitting, both buttons are disabled and the
  confirm action shows a pending state, so a double click cannot send two
  transactions.
- If the write fails, the existing error area in `GovernancePanel` shows the
  error and the dialog may be closed or retried. If the write succeeds, the
  dialog closes and the existing refresh runs.
- The dialog uses `role="dialog"`, `aria-modal="true"`, a labelled title and
  description, traps focus while open, and returns focus to the button that
  opened it when closed.

### Boundary and failure cases

- Missing or stale proposal/lock data disables the action before the dialog
  opens; the user sees the existing validation message instead of an empty
  confirmation.
- The existing input validation (positive amount, amount within balance, lock
  expiry for withdrawal, selected vote direction) still runs before the dialog
  opens.
- Keyboard-only users can open, cancel, confirm, and close the dialog with
  Enter, Space, and Escape.
- A wallet rejection or RPC failure is treated as a failed write, not a
  success; it never closes as if the action succeeded.
- Proposal execution, queueing, and cancellation, if added to the governance
  surfaces later, use the same guard.

### Compatibility

- Existing props and callbacks (`onVote`, `onCreateLock`, `onIncreaseLock`,
  `onExtendLock`, `onWithdraw`, and `GovernancePanel`'s `runAction`) keep their
  signatures. The guard wraps these handlers rather than changing their
  contracts.

### Tests and documentation

- Add component tests for `VotingPanel`, `StakingModal`, and `GovernancePanel`
  that confirm:
  - no callback or contract write runs before Confirm;
  - Cancel, Escape, and backdrop close without a write;
  - Confirm runs the write exactly once and disables duplicate submissions;
  - failed writes surface an error;
  - focus moves into the dialog and returns to the trigger on close.
- Add a short section to the governance UI documentation and README describing
  which actions require confirmation and why.

---

## #463 — Allow users to dismiss completed transaction notifications

### Current behavior

Transaction status notifications are not consistent across the dashboard:

- `YieldVaultCard` and `RebalancePanel` show `txStatus` banners with a Dismiss
  action for confirmed and failed states.
- `RewardDashboard` shows success and error alerts with an unlabeled `×` close
  control.
- `useTxStatus` mirrors status to `localStorage` through
  `sdk/src/txStatusStorage.ts`, so a completed notification can reappear after a
  reload, a remount, or a storage event from another tab even after dismissal.

### Intended behavior

- Every completed transaction notification — confirmed or failed, including
  reward claims and conversions — has an explicit, accessible dismiss control.
- Dismissing a completed notification hides it immediately and clears the
  persisted transaction status so it does not return on reload, remount, or
  another tab.
- The dismiss control is available only after the transaction is complete.
  Submitting and pending notifications stay visible until they finish or fail.
- The dismiss button has an accessible name that identifies the notification,
  for example "Dismiss confirmed rebalance notification" or "Dismiss reward
  claim confirmation". It is reachable and operable by keyboard.
- Dismissing a notification does not revert or change the transaction result
  and does not refresh or re-submit the transaction.
- Multiple completed notifications can be dismissed independently.

### Boundary and failure cases

- A completed notification with no transaction hash is still dismissible; the
  missing hash does not block the dismiss control.
- Long failure messages wrap within the notification and do not hide the
  dismiss control.
- A failed transaction with a retry action keeps both choices: the user can
  retry or dismiss. Dismissing clears the notification and retry context.
- If `localStorage` is unavailable, throws, or contains malformed data,
  dismissal still works in memory. Persistence failures never surface as a UI
  error.
- A storage event from another tab for an already-dismissed notification does
  not resurrect it. Dismissal writes an idle or removed state that the storage
  listener ignores when no notification should be shown.
- Notifications are not auto-dismissed by a timer, so a failure is never hidden
  before the user sees it.

### Compatibility

- `useTxStatus` keeps its existing return fields. `resetTx` remains the
  dismiss/reset API and additionally clears persisted state completely.
- Existing `Dismiss` labels in `YieldVaultCard` and `RebalancePanel` remain
  visible; the behavior is aligned across all transaction surfaces.

### Tests and documentation

- Add or extend tests for `useTxStatus` to cover clearing persisted state on
  dismissal, reload behavior, storage events, and unavailable storage.
- Add component tests for `YieldVaultCard`, `RebalancePanel`, and
  `RewardDashboard` to cover dismissing confirmed and failed notifications,
  accessible button names, keyboard use, and retry plus dismiss behavior.
- Update transaction status documentation in this file and the README section
  on persistent transaction status.

---

## #461 — Add copy controls for contract and account identifiers

### Current behavior

Identifiers are displayed as plain text across the dashboard:

- Wallet addresses in `GovernancePanel` are shortened.
- Transaction hashes appear in `TransactionHistory` rows and in transaction
  status banners.
- Vault and pool values appear in `TransactionConfirmationDetails`.
- Contract configuration identifiers appear in the network diagnostics and
  governance configuration areas.

Users must select and copy these values manually, which is error-prone on small
or truncated text.

### Intended behavior

- Add a reusable copy control for identifiers, used next to:
  - account/wallet addresses;
  - contract IDs, including vault, pool, and configured contract identifiers;
  - transaction hashes in the history table and transaction status banners.
- Each control has an accessible name that names the value, for example "Copy
  wallet address", "Copy transaction hash", "Copy vault contract ID", or "Copy
  pool contract ID".
- The control copies the complete, exact identifier value, never the shortened
  display text. Truncation remains display-only.
- On success, show a short "Copied" status for about two seconds using a live
  region, then restore the normal label. The status is announced to assistive
  technology.
- On failure, show "Copy failed" in the same live region and leave the
  identifier visible so the user can select it manually. Errors do not throw or
  break the surrounding panel.
- Use the Clipboard API when available and fall back to a selection-based copy
  method when it is unavailable or rejected. No new dependency is required.

### Boundary and failure cases

- Missing, empty, or whitespace-only identifiers do not show a copy control, or
  show it disabled with an explicit unavailable label. Placeholder values such
  as `Not recorded` are never copied as identifiers.
- Copying works for long identifiers without truncating the copied value.
- Rapid repeated clicks do not stack timers or leave the feedback stuck; the
  latest result wins.
- The button is keyboard focusable and uses the project's button focus styles.
- Clipboard permission denial, insecure context, and unsupported browser APIs
  are handled with the fallback and the explicit failure feedback.

### Compatibility

- Existing shortened displays and optional `vault`/`pool` fields remain
  unchanged. The copy control is additive and does not alter the data contract.
- No new environment variables or configuration steps are needed.

### Tests and documentation

- Add unit tests for the copy helper with a mocked successful clipboard, a
  rejected clipboard, a missing clipboard API, and an empty value.
- Add component tests that verify the accessible label, exact copied value for
  a truncated identifier, success and failure feedback, and disabled/hidden
  behavior for missing identifiers.
- Document the copy controls and their failure behavior in this file and the
  README transactions section.

---

## Verification

After implementing the changes described above, run the UI checks from the
repository root:

```bash
cd ui
npm install
npm test -- --runInBand
npm run build
```

The focused tests cover the normal path, boundary values, failure handling, and
backward compatibility for each issue. No new configuration or operational
steps are required for these dashboard transaction experience changes.
