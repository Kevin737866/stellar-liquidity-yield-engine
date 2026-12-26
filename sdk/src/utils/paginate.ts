/**
 * Shared pagination iterator for contract query results (#419).
 *
 * The SDK reads list-shaped data from Soroban contracts in several places, and
 * every caller used to re-implement the loop that walks those results:
 *
 * - `RebalancerClient.getHistoryPage(limit, offset)` pages by offset against a
 *   `u32` cursor (contract entrypoint `get_history_paginated`).
 * - `StrategyRegistryClient` pages performance history by offset (contract
 *   entrypoint `get_performance_history_page`).
 * - `GovernanceSDK.getProposalPage()` / `paginateProposals()` slice an
 *   already-fetched array.
 * - `ContractEventListener` pages `getEvents` responses by opaque cursor.
 *
 * Each loop had to decide when to stop, what a short page means, and what to do
 * when the RPC hands back the same page forever. Getting any of that wrong is
 * expensive: a keeper that never terminates, or a UI that quietly shows only
 * the first page, is worse than an explicit failure.
 *
 * This module is the one place those rules live. `paginateContractQuery`
 * returns an async iterable of pages, so callers write `for await` and get the
 * same normal, boundary and failure behavior everywhere:
 *
 * ```ts
 * import { paginateContractQuery, collectPages } from 'stellar-liquidity-yield-engine-sdk';
 *
 * // Offset-based contract entrypoint (get_history_paginated / _page)
 * const page = await collectPages(
 *   paginateContractQuery({
 *     pageSize: 50,
 *     fetchPage: ({ limit, cursor }) =>
 *       rebalancer.getHistoryPage(limit, Number(cursor)),
 *   }),
 * );
 * page.items;      // every RebalanceHistory entry, in order
 * page.pagesRead;  // pages fetched
 * page.complete;   // true when the source was exhausted rather than truncated
 * ```
 *
 * The iterator supports both contract paging shapes:
 *
 * - **offset paging** (the default): `fetchPage` receives a zero-based numeric
 *   `cursor` and a `limit`, and the cursor advances by the number of items
 *   returned. This is what `get_history_paginated` and
 *   `get_performance_history_page` expect.
 * - **cursor paging**: `fetchPage` returns the cursor to use for the next page
 *   in `nextCursor`. `null`/`undefined`/`''` ends the iteration. This is what
 *   `getEvents`-style RPC responses expect.
 *
 * See docs/CONTRACT_QUERY_PAGINATION.md for the full behavioural contract.
 */

/** Default number of items requested per page when no page size is configured. */
export const DEFAULT_QUERY_PAGE_SIZE = 50;

/**
 * Largest page size accepted by default.
 *
 * Contract entrypoints in this repository take a `u32` limit, and a single
 * `simulateTransaction` has to decode the whole response, so an unbounded page
 * is a real cost. Callers that legitimately need more can raise the ceiling
 * with `maxPageSize`.
 */
export const DEFAULT_QUERY_MAX_PAGE_SIZE = 1000;

/**
 * Default safety limit on how many pages one iteration may read.
 *
 * A misbehaving source that always reports more data must not spin forever, so
 * the iterator stops and reports truncation instead.
 */
export const DEFAULT_QUERY_MAX_PAGES = 10_000;

/** Reason a pagination configuration or a page was rejected. */
export type PaginationErrorCode =
  | 'invalid_page_size'
  | 'invalid_max_page_size'
  | 'invalid_max_pages'
  | 'invalid_start_cursor'
  | 'invalid_fetch_page'
  | 'invalid_page'
  | 'stalled_cursor'
  | 'aborted';

/**
 * Raised for pagination failures, as opposed to failures of the underlying
 * contract call (which propagate unchanged so callers keep seeing the real RPC
 * or contract error).
 */
export class PaginationError extends Error {
  readonly code: PaginationErrorCode;
  /** The offending configuration value, cursor, or page, when available. */
  readonly value?: unknown;

  constructor(code: PaginationErrorCode, message: string, value?: unknown) {
    super(message);
    this.name = 'PaginationError';
    this.code = code;
    this.value = value;
    // Keeps `instanceof` working when the SDK is transpiled down to ES5.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Cursor handed to a page fetcher. Offset paging uses a number, cursor paging a string. */
export type PageCursor = string | number;

/** Request passed to `fetchPage` for one page. */
export interface PageRequest {
  /** Page size for this request. Never larger than the configured maximum. */
  limit: number;
  /**
   * Where this page starts.
   *
   * Offset paging: the zero-based index of the first item, starting at
   * `startCursor` and advancing by the number of items received.
   * Cursor paging: the opaque cursor returned by the previous page, or
   * `startCursor` on the first call.
   */
  cursor: PageCursor;
  /** Zero-based index of this page within the iteration. */
  pageIndex: number;
}

/**
 * One page of contract query results.
 *
 * `fetchPage` may return either this object shape or a bare array, which is
 * treated as `{ items, hasMore: items.length === limit }` for offset paging.
 */
export interface PageResult<T> {
  /** Items in this page, in contract order. Must be an array. */
  items: readonly T[];
  /**
   * Cursor to request the next page with (cursor paging only).
   * `null`, `undefined` or `''` mean there is no next page.
   */
  nextCursor?: PageCursor | null;
  /**
   * Whether another page exists.
   *
   * When omitted the iterator infers it: `true` for a full page, `false` for a
   * short or empty one. Set it explicitly when the contract reports the count
   * itself, so a final page that happens to be full does not trigger one extra
   * request.
   */
  hasMore?: boolean;
  /** Total item count reported by the contract, when the query provides one. */
  total?: number;
}

/** A page yielded by the iterator, with its position in the whole result set. */
export interface IteratedPage<T> {
  /** Items in this page, in contract order. */
  items: T[];
  /** Zero-based index of this page. */
  pageIndex: number;
  /** Cursor that was used to request this page. */
  cursor: PageCursor;
  /** Cursor to request the next page with, or `null` when the source is exhausted. */
  nextCursor: PageCursor | null;
  /** Items yielded by this and every earlier page. */
  itemCount: number;
  /** Total reported by the source, when it provided one. */
  total?: number;
}

/**
 * An iterator that also reports how the iteration ended.
 *
 * `paginateContractQuery` returns these; any other async iterable is accepted
 * by {@link collectPages} but reports a summary derived from its pages.
 */
export interface PaginatedIterator<T> extends AsyncIterator<IteratedPage<T>> {
  /** Summary of the iteration as it stands. Meaningful once iteration has ended. */
  summary(): PaginationSummary;
}

/** Summary of a finished iteration. */
export interface PaginationSummary {
  /** Pages actually fetched. */
  pagesRead: number;
  /** Items actually returned across those pages. */
  itemCount: number;
  /**
   * `true` when the source was exhausted. `false` when the iteration stopped
   * early because `maxPages`, `maxItems`, or the caller's `break` cut it short.
   */
  complete: boolean;
  /** Why the iteration ended. */
  stoppedBy: 'exhausted' | 'max_pages' | 'max_items' | 'consumer';
  /** Total reported by the source, when it provided one. */
  total?: number;
}

/** Options accepted by {@link paginateContractQuery}. */
export interface PaginateContractQueryOptions<T> {
  /**
   * Fetches one page of results.
   *
   * May return the page synchronously or as a promise. A rejection propagates
   * to the caller unchanged: pagination never swallows or rewrites the
   * underlying contract/RPC error.
   */
  fetchPage: (
    request: PageRequest,
  ) => Promise<PageResult<T> | readonly T[]> | PageResult<T> | readonly T[];
  /** Items requested per page. Default {@link DEFAULT_QUERY_PAGE_SIZE}. */
  pageSize?: number;
  /**
   * Hard ceiling for `pageSize`, and the value `pageSize` is clamped to.
   * Default {@link DEFAULT_QUERY_MAX_PAGE_SIZE}.
   */
  maxPageSize?: number;
  /**
   * Paging strategy. `'offset'` (default) advances a numeric cursor by the
   * item count; `'cursor'` follows `nextCursor` from each response.
   */
  mode?: 'offset' | 'cursor';
  /** Cursor for the first page. Offset mode defaults to `0`. */
  startCursor?: PageCursor;
  /**
   * Stop after this many pages. Default {@link DEFAULT_QUERY_MAX_PAGES}. Reaching it
   * sets `complete: false` rather than throwing, so a long-running keeper can
   * checkpoint and resume instead of crashing.
   */
  maxPages?: number;
  /**
   * Stop once at least this many items have been yielded. The page that crosses
   * the threshold is yielded whole; the iterator never truncates mid-page.
   */
  maxItems?: number;
  /** Cancellation signal, checked before every page is requested. */
  signal?: AbortSignal;
}

/** Result of {@link collectPages}. */
export interface CollectedPages<T> extends PaginationSummary {
  /** Every item across every page, in contract order. */
  items: T[];
  /** The pages themselves, for callers that need page boundaries. */
  pages: IteratedPage<T>[];
}

function assertPositiveInteger(
  value: unknown,
  code: PaginationErrorCode,
  label: string,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new PaginationError(
      code,
      `${label} must be a positive safe integer; received ${describe(value)}`,
      value,
    );
  }
  return value;
}

/** Short, safe rendering of an arbitrary value for error messages. */
function describe(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
  return String(value);
}

/**
 * Validate the paging options and resolve their defaults.
 *
 * Called before the first `fetchPage`, so a misconfigured caller fails without
 * issuing a single RPC request.
 *
 * @throws {PaginationError} when any option is out of range or of the wrong type.
 */
export function resolvePaginationOptions<T>(
  options: PaginateContractQueryOptions<T>,
): Required<
  Pick<
    PaginateContractQueryOptions<T>,
    'pageSize' | 'maxPageSize' | 'mode' | 'maxPages'
  >
> & { startCursor: PageCursor; maxItems?: number; fetchPage: PaginateContractQueryOptions<T>['fetchPage']; signal?: AbortSignal } {
  if (typeof options?.fetchPage !== 'function') {
    throw new PaginationError(
      'invalid_fetch_page',
      'fetchPage must be a function that resolves to a page of results',
      options?.fetchPage,
    );
  }

  const maxPageSize =
    options.maxPageSize === undefined
      ? DEFAULT_QUERY_MAX_PAGE_SIZE
      : assertPositiveInteger(options.maxPageSize, 'invalid_max_page_size', 'maxPageSize');

  const requested =
    options.pageSize === undefined
      ? Math.min(DEFAULT_QUERY_PAGE_SIZE, maxPageSize)
      : assertPositiveInteger(options.pageSize, 'invalid_page_size', 'pageSize');

  // A page size above the ceiling is clamped rather than rejected: callers
  // commonly take the size from configuration, and the ceiling exists to bound
  // the RPC response, not to fail the query.
  const pageSize = Math.min(requested, maxPageSize);

  const maxPages =
    options.maxPages === undefined
      ? DEFAULT_QUERY_MAX_PAGES
      : assertPositiveInteger(options.maxPages, 'invalid_max_pages', 'maxPages');

  const mode = options.mode ?? 'offset';
  if (mode !== 'offset' && mode !== 'cursor') {
    throw new PaginationError(
      'invalid_page',
      `mode must be 'offset' or 'cursor'; received ${describe(mode)}`,
      mode,
    );
  }

  const startCursor = options.startCursor ?? (mode === 'offset' ? 0 : '');
  if (mode === 'offset') {
    if (typeof startCursor !== 'number' || !Number.isSafeInteger(startCursor) || startCursor < 0) {
      throw new PaginationError(
        'invalid_start_cursor',
        `offset mode requires a non-negative safe integer startCursor; received ${describe(startCursor)}`,
        startCursor,
      );
    }
  } else if (typeof startCursor !== 'string' && typeof startCursor !== 'number') {
    throw new PaginationError(
      'invalid_start_cursor',
      `cursor mode requires a string or number startCursor; received ${describe(startCursor)}`,
      startCursor,
    );
  }

  let maxItems: number | undefined;
  if (options.maxItems !== undefined) {
    maxItems = assertPositiveInteger(options.maxItems, 'invalid_max_pages', 'maxItems');
  }

  return {
    fetchPage: options.fetchPage,
    pageSize,
    maxPageSize,
    mode,
    startCursor,
    maxPages,
    maxItems,
    signal: options.signal,
  };
}

/** Normalize a `fetchPage` return value into a {@link PageResult}. */
function normalizePage<T>(raw: PageResult<T> | readonly T[]): PageResult<T> {
  const result: PageResult<T> = Array.isArray(raw)
    ? { items: raw as readonly T[] }
    : (raw as PageResult<T>);

  if (result === null || typeof result !== 'object' || !Array.isArray(result.items)) {
    throw new PaginationError(
      'invalid_page',
      'fetchPage must resolve to an array of items, or to an object with an items array',
      raw,
    );
  }

  if (result.total !== undefined) {
    if (typeof result.total !== 'number' || !Number.isSafeInteger(result.total) || result.total < 0) {
      throw new PaginationError(
        'invalid_page',
        `page total must be a non-negative safe integer; received ${describe(result.total)}`,
        result.total,
      );
    }
  }

  return { ...result, items: result.items };
}

/** True when a cursor value means "there is no next page". */
function isTerminalCursor(cursor: PageCursor | null | undefined): boolean {
  return cursor === null || cursor === undefined || cursor === '';
}

/**
 * Iterate the pages of a contract query result.
 *
 * The returned iterable can be consumed more than once; each `for await` starts
 * a fresh iteration from `startCursor`.
 *
 * Normal behavior:
 * - Pages are yielded in contract order, each carrying its index, the cursor
 *   that produced it, and the running item count.
 * - Offset mode advances the cursor by the number of items returned.
 * - A short or empty page ends the iteration when the source does not say
 *   `hasMore` explicitly.
 *
 * Boundary behavior:
 * - `pageSize` is clamped to `maxPageSize`.
 * - An empty first page yields nothing and finishes with `complete: true`.
 * - `maxPages` and `maxItems` stop the iteration with `complete: false`.
 * - A full final page costs one extra request unless the source sets
 *   `hasMore: false`.
 *
 * Failure behavior:
 * - Invalid options throw {@link PaginationError} before any page is fetched.
 * - A page that is not an array throws {@link PaginationError} with code
 *   `invalid_page`.
 * - A source that reports more data but never advances the cursor throws
 *   {@link PaginationError} with code `stalled_cursor` instead of looping
 *   forever.
 * - An aborted `signal` throws {@link PaginationError} with code `aborted`.
 * - Errors thrown by `fetchPage` propagate unchanged.
 *
 * @throws {PaginationError} for invalid options, malformed pages, a stalled
 *   cursor, or an aborted signal.
 */
export function paginateContractQuery<T>(
  options: PaginateContractQueryOptions<T>,
): AsyncIterable<IteratedPage<T>> {
  const resolved = resolvePaginationOptions(options);

  return {
    [Symbol.asyncIterator](): PaginatedIterator<T> {
      let cursor: PageCursor = resolved.startCursor;
      let pageIndex = 0;
      let itemCount = 0;
      let finished = false;
      let stoppedBy: PaginationSummary['stoppedBy'] = 'exhausted';
      let lastTotal: number | undefined;
      let previousCursor: PageCursor | undefined;
      let hasFetched = false;

      const iterator: PaginatedIterator<T> = {
        async next(): Promise<IteratorResult<IteratedPage<T>>> {
          if (finished) {
            return { done: true, value: undefined };
          }

          if (resolved.signal?.aborted) {
            finished = true;
            throw new PaginationError(
              'aborted',
              `pagination aborted after ${pageIndex} page(s)`,
              resolved.signal.reason,
            );
          }

          if (pageIndex >= resolved.maxPages) {
            finished = true;
            stoppedBy = 'max_pages';
            return { done: true, value: undefined };
          }

          // The consumer's own break is reported as 'consumer'; reaching this
          // check means maxItems was satisfied by an earlier page.
          if (resolved.maxItems !== undefined && itemCount >= resolved.maxItems) {
            finished = true;
            stoppedBy = 'max_items';
            return { done: true, value: undefined };
          }

          // A source that keeps reporting more data without ever moving the
          // cursor would otherwise spin forever. The event listener guards the
          // same anomaly for `getEvents`; here it is enforced for every query.
          // Reaching this point means the previous page said there was more,
          // because a source that does not say so ends the iteration.
          if (hasFetched && cursor === previousCursor) {
            finished = true;
            throw new PaginationError(
              'stalled_cursor',
              `pagination stalled: the source reported more data but the cursor stayed at ${describe(cursor)} after ${pageIndex} page(s)`,
              cursor,
            );
          }

          let raw: PageResult<T> | readonly T[];
          try {
            raw = await resolved.fetchPage({
              limit: resolved.pageSize,
              cursor,
              pageIndex,
            });
          } catch (error) {
            // The underlying failure belongs to the caller, not to pagination.
            finished = true;
            throw error;
          }

          const page = normalizePage(raw);
          const items = Array.from(page.items);
          const currentCursor = cursor;

          if (page.total !== undefined) {
            lastTotal = page.total;
          }

          itemCount += items.length;

          // Decide what comes next, before yielding, so the page can report it.
          let nextCursor: PageCursor | null;
          let hasMore: boolean;

          if (resolved.mode === 'cursor') {
            nextCursor = isTerminalCursor(page.nextCursor)
              ? null
              : (page.nextCursor as PageCursor);
            hasMore = page.hasMore ?? nextCursor !== null;
            if (!hasMore) {
              nextCursor = null;
            }
          } else {
            const next = (currentCursor as number) + items.length;
            hasMore = page.hasMore ?? items.length >= resolved.pageSize;
            nextCursor = hasMore ? next : null;

            // Offset paging advances by the number of items received, so a
            // source that claims there is more but hands back nothing can never
            // terminate: the offset stays put and the same request is repeated
            // forever. That is an RPC/contract anomaly, so fail loudly.
            if (hasMore && items.length === 0) {
              finished = true;
              throw new PaginationError(
                'stalled_cursor',
                `pagination stalled: the source reported more data but returned an empty page at offset ${describe(currentCursor)} after ${pageIndex} page(s)`,
                currentCursor,
              );
            }
          }

          previousCursor = currentCursor;
          hasFetched = true;

          const iterated: IteratedPage<T> = {
            items,
            pageIndex,
            cursor: currentCursor,
            nextCursor,
            itemCount,
            ...(lastTotal !== undefined ? { total: lastTotal } : {}),
          };

          pageIndex += 1;
          cursor = nextCursor ?? currentCursor;

          if (!hasMore) {
            finished = true;
            stoppedBy = 'exhausted';
          } else if (
            resolved.maxItems !== undefined &&
            itemCount >= resolved.maxItems
          ) {
            // The threshold was crossed by the page just yielded, and the source
            // still has more. Record it now so `summary()` is accurate as soon
            // as the consumer stops reading, without needing another `next()`.
            stoppedBy = 'max_items';
          } else if (pageIndex >= resolved.maxPages) {
            stoppedBy = 'max_pages';
          }

          return { done: false, value: iterated };
        },
        async return(): Promise<IteratorResult<IteratedPage<T>>> {
          // Reached when the caller breaks out of `for await`.
          if (!finished) {
            finished = true;
            stoppedBy = 'consumer';
          }
          return { done: true, value: undefined };
        },
        async throw(error: unknown): Promise<IteratorResult<IteratedPage<T>>> {
          finished = true;
          throw error;
        },
        summary(): PaginationSummary {
          return {
            pagesRead: pageIndex,
            itemCount,
            complete: stoppedBy === 'exhausted',
            stoppedBy,
            ...(lastTotal !== undefined ? { total: lastTotal } : {}),
          };
        },
      };

      return iterator;
    },
  };
}

/** Read the summary off an already-consumed iterator, when it exposes one. */
function summaryOf<T>(
  iterator: AsyncIterator<IteratedPage<T>>,
): PaginationSummary | undefined {
  const summary = (iterator as Partial<PaginatedIterator<T>>).summary;
  return typeof summary === 'function' ? summary.call(iterator) : undefined;
}

/**
 * Read a paginated contract query to completion.
 *
 * The convenience wrapper most callers want: it consumes
 * {@link paginateContractQuery} and returns every item together with the
 * summary, so a caller can tell a complete result from a truncated one instead
 * of silently displaying partial data.
 *
 * ```ts
 * const result = await collectPages(
 *   paginateContractQuery({ fetchPage: (req) => client.getHistoryPage(req.limit, Number(req.cursor)) }),
 * );
 * if (!result.complete) {
 *   console.warn(`only ${result.itemCount} of ${result.total ?? 'unknown'} entries read`);
 * }
 * ```
 *
 * @throws {PaginationError} for invalid options, malformed pages, a stalled
 *   cursor, or an aborted signal.
 */
export async function collectPages<T>(
  pages: AsyncIterable<IteratedPage<T>>,
): Promise<CollectedPages<T>> {
  const items: T[] = [];
  const collected: IteratedPage<T>[] = [];

  // Drive the iterator by hand rather than with `for await` so the summary can
  // be read from the very iterator that produced these pages.
  const iterator = pages[Symbol.asyncIterator]();
  let finished = false;

  try {
    for (;;) {
      const step = await iterator.next();
      if (step.done) {
        finished = true;
        break;
      }
      collected.push(step.value);
      items.push(...step.value.items);
    }
  } finally {
    if (!finished && typeof iterator.return === 'function') {
      await iterator.return();
    }
  }

  // The iterator produced by `paginateContractQuery` knows why it stopped, so
  // prefer its summary: `maxItems` and a caller's `break` are both invisible in
  // the last page alone. Any other async iterable gets a summary derived from
  // the pages it actually yielded.
  const reported = summaryOf(iterator);
  if (reported) {
    return { items, pages: collected, ...reported, itemCount: items.length };
  }

  const last = collected[collected.length - 1];
  const total = last?.total;
  const exhausted =
    collected.length === 0 || last?.nextCursor === null || last?.nextCursor === undefined;

  return {
    items,
    pages: collected,
    pagesRead: collected.length,
    itemCount: items.length,
    complete: exhausted,
    stoppedBy: exhausted ? 'exhausted' : 'max_pages',
    ...(total !== undefined ? { total } : {}),
  };
}

/**
 * Read a paginated contract query and return only the items.
 *
 * Use {@link collectPages} instead when the caller needs to know whether the
 * result was complete.
 */
export async function collectItems<T>(
  pages: AsyncIterable<IteratedPage<T>>,
): Promise<T[]> {
  const { items } = await collectPages(pages);
  return items;
}

/**
 * Page an array that has already been fetched, using the same cursor rules as
 * {@link paginateContractQuery}.
 *
 * `GovernanceSDK` reads the whole proposal history in one sweep and slices it
 * for display; this keeps that surface on the shared iterator without changing
 * its existing `getProposalPage()` / `paginateProposals()` results.
 *
 * @throws {PaginationError} when `items` is not an array, or when any option is
 *   out of range.
 */
export function paginateArray<T>(
  items: readonly T[],
  options: Omit<PaginateContractQueryOptions<T>, 'fetchPage' | 'mode'> = {},
): AsyncIterable<IteratedPage<T>> {
  if (!Array.isArray(items)) {
    throw new PaginationError(
      'invalid_page',
      'paginateArray requires an array of items',
      items,
    );
  }

  const source = items.slice();
  return paginateContractQuery<T>({
    ...options,
    mode: 'offset',
    fetchPage: ({ limit, cursor }) => {
      const start = cursor as number;
      const slice = source.slice(start, start + limit);
      return {
        items: slice,
        hasMore: start + slice.length < source.length,
        total: source.length,
      };
    },
  });
}
