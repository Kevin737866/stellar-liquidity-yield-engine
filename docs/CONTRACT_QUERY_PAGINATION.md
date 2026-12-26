# Shared pagination for contract query results

`sdk/src/utils/paginate.ts` provides one pagination iterator for the list-shaped
data the SDK reads from Soroban contracts. Use it anywhere a client has to walk
more than one page of results, instead of hand-writing a `for` loop with an
offset.

Before this existed, every caller re-implemented the loop: `RebalancerClient`
callers wrote `for (offset = 0; offset < total; offset += pageSize)`, the event
listener wrote its own cursor loop, and governance sliced arrays in memory.
Each copy had to decide when to stop and what to do with a short page, and none
of them guarded against an RPC that returns the same page forever.

The iterator is generic over the item type and supports both contract paging
shapes:

- **Offset paging** (default) — `fetchPage` receives a zero-based numeric
  `cursor` and a `limit`; the cursor advances by the number of items returned.
  This is what `get_history_paginated` and `get_performance_history_page` expect.
- **Cursor paging** — `fetchPage` returns the next cursor in `nextCursor`, and
  `null` / `undefined` / `''` ends the iteration. This is what `getEvents`-style
  RPC responses expect.

## API

| Export | Purpose |
| --- | --- |
| `paginateContractQuery(options)` | Async iterable of pages. The core primitive. |
| `collectPages(pages)` | Consumes the iterable and returns `{ items, pages, pagesRead, itemCount, complete, stoppedBy, total }`. |
| `collectItems(pages)` | Consumes the iterable and returns just the items. |
| `paginateArray(items, options?)` | Pages an already-fetched array with the same rules. |
| `resolvePaginationOptions(options)` | Validates options and resolves defaults without fetching. |
| `PaginationError` | Carries a machine-readable `code` and the offending `value`. |
| `DEFAULT_QUERY_PAGE_SIZE` | Default items per page (`50`). |
| `DEFAULT_QUERY_MAX_PAGE_SIZE` | Default ceiling for a single page (`1000`). |
| `DEFAULT_QUERY_MAX_PAGES` | Default page-count safety limit (`10000`). |

Types: `PaginateContractQueryOptions`, `PageRequest`, `PageResult`,
`IteratedPage`, `PaginationSummary`, `CollectedPages`, `PaginatedIterator`,
`PageCursor`, `PaginationErrorCode`.

```ts
import { collectPages, paginateContractQuery } from 'stellar-liquidity-yield-engine-sdk';

const result = await collectPages(
  paginateContractQuery({
    pageSize: 50,
    fetchPage: ({ limit, cursor }) => client.getHistoryPage(limit, Number(cursor)),
  }),
);

result.items;      // every entry, in contract order
result.pagesRead;  // pages actually fetched
result.complete;   // false when maxPages/maxItems truncated the read
```

Page by page, when the caller wants to stream results rather than buffer them:

```ts
for await (const page of paginateContractQuery({ pageSize: 50, fetchPage })) {
  console.log(page.pageIndex, page.cursor, page.items.length, page.itemCount);
}
```

Each yielded page carries `items`, `pageIndex`, the `cursor` that produced it,
`nextCursor` (`null` once the source is exhausted), and the running `itemCount`,
plus `total` when the source reported one.

## Options

| Option | Default | Notes |
| --- | --- | --- |
| `fetchPage` | required | May be sync or async. A bare array is accepted as `{ items }`. |
| `pageSize` | `DEFAULT_QUERY_PAGE_SIZE` (50) | Clamped to `maxPageSize`. Must be a positive safe integer. |
| `maxPageSize` | `DEFAULT_QUERY_MAX_PAGE_SIZE` (1000) | Hard ceiling for one request. |
| `mode` | `'offset'` | `'offset'` or `'cursor'`. |
| `startCursor` | `0` (offset) / `''` (cursor) | Where the first page starts. |
| `maxPages` | `DEFAULT_QUERY_MAX_PAGES` (10000) | Stops the iteration with `complete: false`. |
| `maxItems` | none | Stops once at least this many items are yielded. |
| `signal` | none | `AbortSignal`, checked before every request. |

## Behaviour

Normal:

- pages are yielded in contract order, with their position in the whole result
  set
- offset mode advances the cursor by the number of items received, so a
  contract that returns more items than `limit` does not cause entries to be
  skipped
- a short or empty page ends the iteration when the source does not set
  `hasMore` explicitly
- the iterable can be consumed more than once; each `for await` restarts from
  `startCursor`

Boundary:

- `pageSize` above `maxPageSize` is clamped, not rejected — the ceiling exists
  to bound the RPC response, not to fail the query
- an empty source still costs one request and yields one empty page, so the
  reported `total: 0` survives; the result is `complete: true`
- a source that is exactly one full page is `complete: true`
- a full final page costs one extra request unless the source sets
  `hasMore: false`
- `maxPages` and `maxItems` stop the iteration and report `complete: false`
  with `stoppedBy: 'max_pages'` / `'max_items'`
- `maxItems` never truncates mid-page: the page that crosses the threshold is
  yielded whole
- breaking out of `for await` reports `stoppedBy: 'consumer'`

Failure:

| Code | Meaning |
| --- | --- |
| `invalid_page_size` | `pageSize` is not a positive safe integer |
| `invalid_max_page_size` | `maxPageSize` is not a positive safe integer |
| `invalid_max_pages` | `maxPages` or `maxItems` is not a positive safe integer |
| `invalid_start_cursor` | negative/fractional offset cursor, or a non-string/number cursor |
| `invalid_fetch_page` | `fetchPage` is not a function |
| `invalid_page` | the page is not an array, or `total` is not a non-negative integer |
| `stalled_cursor` | the source reported more data but the cursor cannot advance |
| `aborted` | the `AbortSignal` was aborted |

Errors thrown by `fetchPage` propagate **unchanged**: pagination never swallows
or rewrites the underlying RPC or contract error, so callers keep seeing the
real `RebalanceError` / `VaultError`.

Invalid options throw `PaginationError` before any page is requested, so a
misconfigured caller never pays for an RPC call.

### Non-terminating sources

A source that always reports more data would spin forever. Two anomalies are
distinguished:

- **cursor paging** — the source returns the same cursor as the previous page.
  This throws `stalled_cursor` on the second request.
- **offset paging** — the source reports `hasMore: true` but returns an empty
  page, so the offset can never advance. This throws `stalled_cursor`
  immediately.

A source that keeps returning full pages forever is stopped by `maxPages`
instead, with `complete: false` — a keeper can checkpoint and resume rather
than crash. This mirrors the guard `ContractEventListener.replay()` already
applies to `getEvents`.

## Where it is used

| Surface | Method | Contract entrypoint |
| --- | --- | --- |
| `RebalancerClient` | `iterateHistory()`, `getAllHistoryPage()`, `getAllHistory()` | `get_history_paginated` |
| `GovernanceSDK` | `iterateProposalPages()`, `getAllProposalsPage()` | slices `getAllProposals()` |

```ts
import { createRebalancerClient } from 'stellar-liquidity-yield-engine-sdk';

const client = createRebalancerClient('testnet');

for await (const page of client.iterateHistory({ pageSize: 50 })) {
  render(page.items);
}

const history = await client.getAllHistoryPage({ pageSize: 50 });
if (!history.complete) {
  console.warn(`truncated (${history.stoppedBy}) after ${history.itemCount} entries`);
}
```

```ts
import { createGovernanceClient } from 'stellar-liquidity-yield-engine-sdk';

const sdk = createGovernanceClient('testnet');
const proposals = await sdk.getAllProposalsPage({ pageSize: 25, maxProposals: 200 });
```

Client-level defaults and ceilings:

| Surface | `pageSize` default | Ceiling |
| --- | --- | --- |
| `RebalancerClient.iterateHistory` | `DEFAULT_HISTORY_PAGE_SIZE` (100) | `MAX_HISTORY_PAGE_SIZE` (1000, the contract's u32 limit) |
| `GovernanceSDK.iterateProposalPages` | `GOVERNANCE_PAGE_SIZE` (25) | `GOVERNANCE_MAX_PAGE_SIZE` (100) |

Existing surfaces are unchanged and backward-compatible:
`RebalancerClient.getHistoryPage()` / `getHistoryCount()` and
`GovernanceSDK.getProposalPage()` / `paginateProposals()` keep their current
signatures and results. The new methods compose them.

## Operational notes

- Prefer `collectPages()` over `collectItems()` in keepers and dashboards, and
  check `complete`. A truncated read is otherwise indistinguishable from a
  short history.
- `pageSize` is clamped, so it is safe to source it from configuration; an
  invalid (zero, negative, fractional, `NaN`) value is still rejected.
- The iterator issues requests sequentially, one page at a time. Soroban RPC
  rate limits therefore bound the total wall-clock time, not the number of
  pages.
- Pass an `AbortSignal` when a UI view can be dismissed mid-read, so the
  remaining pages are not fetched.
- No new configuration or environment variables are introduced by this module.

See `examples/contract-query-pagination.ts` for a runnable demonstration of
both paging shapes, and `examples/rebalance-history-pagination.ts` for the
client-level usage.
