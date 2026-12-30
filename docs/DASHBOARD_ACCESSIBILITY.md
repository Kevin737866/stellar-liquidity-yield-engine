# Dashboard accessibility: empty, loading and failure states

The dashboard panels use the shared `EmptyState` component (`ui/src/components/EmptyState.tsx`) so screen readers and keyboard users get the same information as sighted users.

## Behavior

| State | Role | Announced | Shown when |
|-------|------|-----------|------------|
| Loading | `status` | Politely | `positionsLoading` / `rewardsLoading` is true and the list is empty. No empty state is shown while loading. |
| Empty | `status` | Politely | The list is `[]` (or `pendingRewards` is omitted), not loading, no error. |
| Failure | `alert` (`aria-live="assertive"`) | At once | An error message is set. The failure state replaces the empty and loading states, so a panel never shows both messages. |

While the first load of rewards is running, totals show no `$0.00` and no panel says there are no rewards. After a failed load, totals and the chart are hidden too, because the last values may be out of date. A refresh without an error keeps the current rows.

When the rewards list is hidden or empty, the selection is cleared and nothing can be claimed. After a refresh, a row stays selected only if it still holds the same token.

The positions and rewards panels each keep one `status` region on the page at all times and only change the text inside it. Screen readers often skip a region that arrives already filled. Inside such a region, use `<EmptyState announce={false} />`.

Retry moves keyboard focus to the panel heading (for the vault card, to the panel itself) before it calls the callback, because the button goes away while the panel loads. The callback should clear the error and set the loading prop, since a failure state replaces the loading note.

Decorative icons are `aria-hidden`. The retry button appears only when a retry callback is given, and has an accessible name.

## Panels and props (all new props are optional)

| Panel | Component | Props |
|-------|-----------|-------|
| Positions (vault list) | `Dashboard` | `positions`, `positionsLoading`, `positionsError`, `onRetryPositions`. Omitting `positions` keeps the built-in sample data. |
| Rewards | `RewardDashboard` | `pendingRewards` (now optional), `rewardsLoading`, `rewardsError`, `onRetryRewards` |
| Single vault | `YieldVaultCard` | An empty `vaultAddress` shows "No vault selected", and no vault client is created until there is an address. A failed load shows the failure state with Retry (calls `refresh`). |

No new configuration or dependencies. Tests: `ui/tests/emptyStates.test.tsx` (run `npm test -- --runInBand` in `ui/`).
