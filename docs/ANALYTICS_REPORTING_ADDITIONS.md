# Analytics and Reporting Additions

This document describes the resolution plan and expected behavior for the following assigned issues:

- #480 — Add a report for failed and retried keeper actions
- #478 — Add a comparison view for user-selected vaults
- #470 — Show deposited principal separately from accrued rewards
- #469 — Add portfolio-level value aggregation across supported vaults
- #482 — Add an insurance coverage and premium history view

All listed items are implemented in the existing Analytics and reporting surfaces while remaining backward-compatible with current consumers.

---

## #480 — Report for failed and retried keeper actions

### Behavior
- The Analytics/reporting surface exposes a keeper-actions report listing failed keeper actions and the retries attempted for them.
- Each entry includes the keeper/action identifier, attempt count, last failure reason, timestamp of the latest attempt, and current status (failed, retried, or recovered).
- Report rows can be filtered by time range and status, and the totals are summarized at the top of the report.

### Boundary and failure cases
- When there are no failed or retried actions, the report shows an explicit empty state rather than an error.
- Actions with missing failure metadata render an `unknown` reason while remaining visible.
- Actions that eventually succeed after retries are still recorded and marked as recovered; retries are never silently dropped.
- Report aggregation failures surface a clear error and do not return partial or misleading totals.

### Compatibility
- The report is additive and reuses existing keeper action records and retry metadata; no existing keeper or analytics contracts are removed.

---

## #478 — Comparison view for user-selected vaults

### Behavior
- Users can select two or more supported vaults and open a side-by-side comparison view.
- The comparison view presents comparable metrics per vault (such as TVL/balance, APY/yield, risk indicators, and recent activity) in aligned columns.
- The selected vault set is reflected in the view state so the comparison can be refreshed or shared consistently.

### Boundary and failure cases
- Selecting fewer than two vaults shows a clear prompt to select additional vaults instead of an empty or broken table.
- Selecting an unsupported or unavailable vault shows an inline unavailable state for that vault without failing the whole comparison.
- Missing metric values for a vault are rendered as explicit `n/a` placeholders rather than zeros.
- Duplicate vault selections are deduplicated.

### Compatibility
- Uses existing vault metric data sources; no changes to vault contracts or indexer outputs.

---

## #470 — Show deposited principal separately from accrued rewards

### Behavior
- Position and portfolio views display deposited principal and accrued rewards as distinct values, with a combined total where relevant.
- Principal reflects the originally deposited amount; accrued rewards reflect earned yield since deposit.
- Both values are shown consistently in the same units/precision conventions used by existing balance displays.

### Boundary and failure cases
- Positions with zero accrued rewards show a zero reward value explicitly alongside the principal.
- When reward data is unavailable, the principal remains visible and the reward field shows an `unavailable` indicator instead of `0`.
- Rounding and precision follow existing token amount conventions and never cause principal + rewards to disagree with the displayed total beyond normal rounding tolerance.

### Compatibility
- Existing total-balance fields remain available; the principal/reward split is additive.

---

## #469 — Portfolio-level value aggregation across supported vaults

### Behavior
- The portfolio view exposes an aggregated total value across all supported vaults held by the user.
- Aggregation sums each vault position's value (using existing valuation conventions) and reports per-vault contributions alongside the portfolio total.
- The aggregation respects the same filters/time range as the portfolio view.

### Boundary and failure cases
- An empty portfolio (no vault positions) reports a zero total with an explicit empty state.
- Unsupported or unpriced vault positions are excluded from the numeric total and listed separately as excluded rather than silently counted as zero.
- Duplicate or stale position entries are deduplicated using the latest known position data before aggregation.
- If one vault's valuation is temporarily unavailable, the portfolio total is either computed from available vaults with a clear partial-coverage notice or marked unavailable, never silently understated.

### Compatibility
- Aggregation is additive and reuses existing per-vault valuation logic; no existing portfolio API contracts are removed.

---

## Operational notes

- No new configuration is required for these additions; they consume existing analytics, keeper, and vault data sources.
- Behavior is documented here for operators and contributors; existing dashboard/analytics documentation remains valid.

## #482 — Insurance coverage and premium history

The insurance panel now includes a coverage and premium history table. It shows
each policy's start date, coverage amount, premium paid, term, and lifecycle
status (active, expired, or claimed), with newest policies first. Summary totals
separate total coverage, premiums paid, and currently active coverage.

An empty policy collection renders an explicit empty state. Policy status is
derived from the supplied current timestamp, so expired and claimed policies do
not remain marked active. The `policyHistory` prop is additive; existing callers
that provide only an active policy continue to render using that policy as the
initial history entry.
