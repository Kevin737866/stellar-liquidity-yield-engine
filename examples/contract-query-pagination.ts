/**
 * Shared pagination iterator for contract query results (#419).
 *
 * Demonstrates the two contract paging shapes the SDK sees, both driven by the
 * same `paginateContractQuery` iterator:
 *
 *   - offset paging, as exposed by `get_history_paginated` /
 *     `get_performance_history_page`;
 *   - cursor paging, as exposed by `getEvents`-style RPC responses.
 *
 * Run with: npx ts-node examples/contract-query-pagination.ts
 */
import {
  PaginationError,
  collectPages,
  paginateContractQuery,
  type PageRequest,
  type PageResult,
} from '../sdk/src';

/** Stand-in for a contract that pages a list by (limit, offset). */
const HISTORY = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, apy: 100 + i }));

async function fetchHistoryPage({ limit, cursor }: PageRequest): Promise<PageResult<{ id: number; apy: number }>> {
  const offset = Number(cursor);
  const items = HISTORY.slice(offset, offset + limit);
  return { items, hasMore: offset + items.length < HISTORY.length, total: HISTORY.length };
}

async function offsetPaging(): Promise<void> {
  console.log('--- offset paging ---');

  // Page by page: each page carries its index, cursor and running item count.
  for await (const page of paginateContractQuery({ pageSize: 3, fetchPage: fetchHistoryPage })) {
    console.log(`page ${page.pageIndex} @ cursor ${page.cursor}:`, page.items.map((i) => i.id));
  }

  // Or read it all, and find out whether the result was complete.
  const result = await collectPages(
    paginateContractQuery({ pageSize: 3, fetchPage: fetchHistoryPage }),
  );
  console.log(`read ${result.itemCount} of ${result.total}, complete=${result.complete}`);
}

/** Stand-in for an RPC that pages by an opaque cursor. */
const EVENT_PAGES: Record<string, { items: string[]; nextCursor: string | null }> = {
  '': { items: ['deposit', 'withdraw'], nextCursor: 'cursor-1' },
  'cursor-1': { items: ['harvest'], nextCursor: null },
};

async function cursorPaging(): Promise<void> {
  console.log('--- cursor paging ---');

  const result = await collectPages(
    paginateContractQuery<string>({
      mode: 'cursor',
      pageSize: 2,
      fetchPage: ({ cursor }) => EVENT_PAGES[String(cursor)] ?? { items: [], nextCursor: null },
    }),
  );

  console.log(`events: ${result.items.join(', ')} (complete=${result.complete})`);
}

/** Boundary and failure behaviour is explicit rather than silent. */
async function boundariesAndFailures(): Promise<void> {
  console.log('--- boundaries and failures ---');

  // Truncation is reported, not hidden. The page that crosses the threshold is
  // yielded whole, so maxItems=4 with pageSize=3 reads 6 items rather than
  // cutting a page in half.
  const truncated = await collectPages(
    paginateContractQuery({ pageSize: 3, maxItems: 4, fetchPage: fetchHistoryPage }),
  );
  console.log(`maxItems=4 -> read ${truncated.itemCount}, complete=${truncated.complete}, stoppedBy=${truncated.stoppedBy}`);

  // Invalid options fail before any page is requested.
  try {
    paginateContractQuery({ pageSize: 0, fetchPage: fetchHistoryPage });
  } catch (error) {
    if (error instanceof PaginationError) {
      console.log(`rejected: ${error.code} — ${error.message}`);
    }
  }

  // A source that never advances the cursor fails loudly instead of looping.
  try {
    await collectPages(
      paginateContractQuery({
        pageSize: 2,
        fetchPage: () => ({ items: [], hasMore: true }),
      }),
    );
  } catch (error) {
    if (error instanceof PaginationError) {
      console.log(`stalled source rejected: ${error.code}`);
    }
  }
}

async function main(): Promise<void> {
  await offsetPaging();
  await cursorPaging();
  await boundariesAndFailures();
}

void main().catch((error: unknown) => {
  console.error('Pagination demo failed:', error);
  process.exitCode = 1;
});
