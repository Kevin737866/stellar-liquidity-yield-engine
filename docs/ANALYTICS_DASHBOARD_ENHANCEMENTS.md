# Analytics and Dashboard Enhancements

This document describes the resolution plan and expected behavior for the following assigned issues:

- #479 — Show confidence and data-age metadata alongside oracle metrics
- #472 — Add export of account activity as CSV
- #471 — Add historical vault balance charting from indexed events
- #468 — Add a refresh control with last-updated time to portfolio panels

All four items are implemented in the existing Analytics, reporting, and Dashboard surfaces while remaining backward-compatible with current consumers.

---

## #479 — Confidence and data-age metadata alongside oracle metrics

### Behavior
- Oracle metric responses include `confidence` and `dataAge` (or equivalent metadata fields) alongside the metric value.
- `confidence` is represented as a normalized score or interval consistent with the existing oracle feed schema.
- `dataAge` is derived from the observation timestamp and the current clock, and is returned in a consistent unit (seconds).
- The UI renders the metadata next to each oracle metric so consumers can judge reliability at a glance.

### Boundary and failure cases
- Missing or malformed confidence data falls back to an explicit `unknown` state rather than failing the whole payload.
- Missing timestamps produce a `null` data age with a clear "unavailable" indicator.
- Stale or future-dated observations are flagged explicitly rather than silently displayed as fresh.

### Compatibility
- Existing metric fields remain unchanged; new metadata fields are additive.

---

## #472 — Export account activity as CSV

### Behavior
- Account activity views expose an export action that downloads the current account's activity as a CSV file.
- The CSV includes a stable header row (timestamp, event/transaction type, asset, amount, counterparty/reference, status) and RFC 4180-compliant escaping.
- Export respects active filters and date ranges shown in the UI.

### Boundary and failure cases
- Empty activity sets produce a valid CSV containing only the header row.
- Fields containing commas, quotes, or newlines are correctly escaped.
- Export failures surface a clear user-facing error and do not leave a partial/corrupt download.

### Compatibility
- No existing API or view contracts are removed; export is additive.

---

## #471 — Historical vault balance charting from indexed events

### Behavior
- Vault detail views include a historical balance chart built from indexed vault events.
- The series is ordered chronologically and handles multiple events within the same ledger/timestamp deterministically.
- The chart supports standard time-range selection and displays empty, loading, and error states.

### Boundary and failure cases
- No indexed events produces an empty-state chart rather than an error.
- Gaps in indexed history are rendered transparently without interpolating misleading balances.
- Out-of-order or duplicate events are deduplicated/sorted before charting.

### Compatibility
- Uses existing indexed event structures; no breaking changes to indexer outputs.

---

## #468 — Refresh control with last-updated time on portfolio panels

### Behavior
- Portfolio panels include a manual refresh control and a visible "last updated" timestamp.
- Triggering refresh re-fetches panel data and updates the timestamp on successful completion.
- Timestamp formatting is locale-aware and clearly indicates relative or absolute update time.

### Boundary and failure cases
- A failed refresh preserves previously loaded data and keeps the previous timestamp, while surfacing an error state.
- Concurrent refresh requests are prevented or debounced to avoid duplicate fetches.
- Panels with no successful load yet show an explicit "never updated" / initial state.

### Compatibility
- Refresh behavior is additive to existing portfolio panel data flows.
