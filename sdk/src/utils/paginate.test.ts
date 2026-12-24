/**
 * Tests for the shared pagination iterator for contract query results (#419).
 *
 * The module under test is `sdk/src/utils/paginate.ts`. It is the single place
 * the SDK's contract query loops decide when to stop, so these tests pin the
 * normal, boundary and failure behaviour of that contract.
 */

import {
  DEFAULT_QUERY_MAX_PAGES,
  DEFAULT_QUERY_MAX_PAGE_SIZE,
  DEFAULT_QUERY_PAGE_SIZE,
  PaginationError,
  collectItems,
  collectPages,
  paginateArray,
  paginateContractQuery,
  resolvePaginationOptions,
  type PageRequest,
  type PageResult,
} from './paginate';

/** A source backed by a plain array, recording every request it receives. */
function arraySource<T>(data: T[]) {
  const requests: PageRequest[] = [];
  const fetchPage = async ({ limit, cursor, pageIndex }: PageRequest): Promise<PageResult<T>> => {
    requests.push({ limit, cursor, pageIndex });
    const start = Number(cursor);
    return {
      items: data.slice(start, start + limit),
      hasMore: start + Math.min(limit, Math.max(data.length - start, 0)) < data.length,
      total: data.length,
    };
  };
  return { fetchPage, requests };
}

/** A source that always reports more data, for stall and maxPages tests. */
function endlessSource<T>(make: (index: number) => T, pageSize = 2) {
  let offset = 0;
  return async ({ limit }: PageRequest): Promise<PageResult<T>> => {
    const items = Array.from({ length: Math.min(limit, pageSize) }, (_, i) => make(offset + i));
    offset += items.length;
    return { items, hasMore: true };
  };
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

describe('paginateContractQuery (#419)', () => {
  describe('normal behaviour', () => {
    it('walks every page of an offset-paged source in order', async () => {
      const { fetchPage, requests } = arraySource(range(7));

      const result = await collectPages(paginateContractQuery({ fetchPage, pageSize: 3 }));

      expect(result.items).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(result.pagesRead).toBe(3);
      expect(result.complete).toBe(true);
      expect(result.stoppedBy).toBe('exhausted');
      expect(result.total).toBe(7);
      expect(requests.map((r) => r.cursor)).toEqual([0, 3, 6]);
      expect(requests.map((r) => r.pageIndex)).toEqual([0, 1, 2]);
      expect(requests.every((r) => r.limit === 3)).toBe(true);
    });

    it('yields pages carrying their index, cursor, and running item count', async () => {
      const { fetchPage } = arraySource(range(5));
      const pages = [];

      for await (const page of paginateContractQuery({ fetchPage, pageSize: 2 })) {
        pages.push(page);
      }

      expect(pages.map((p) => p.pageIndex)).toEqual([0, 1, 2]);
      expect(pages.map((p) => p.cursor)).toEqual([0, 2, 4]);
      expect(pages.map((p) => p.itemCount)).toEqual([2, 4, 5]);
      expect(pages.map((p) => p.items)).toEqual([[1, 2], [3, 4], [5]]);
      expect(pages[0].nextCursor).toBe(2);
      expect(pages[pages.length - 1].nextCursor).toBeNull();
    });

    it('accepts a bare array from fetchPage as a page of items', async () => {
      const data = range(4);
      const result = await collectPages(
        paginateContractQuery({
          pageSize: 2,
          fetchPage: ({ limit, cursor }) => data.slice(Number(cursor), Number(cursor) + limit),
        }),
      );

      expect(result.items).toEqual([1, 2, 3, 4]);
      // A full final page costs one extra request when the source does not say
      // `hasMore`, and that short page ends the iteration.
      expect(result.pagesRead).toBe(3);
      expect(result.complete).toBe(true);
    });

    it('accepts a synchronous fetchPage', async () => {
      const result = await collectItems(
        paginateContractQuery({
          pageSize: 2,
          fetchPage: ({ limit, cursor }) => ({
            items: range(3).slice(Number(cursor), Number(cursor) + limit),
            hasMore: Number(cursor) + limit < 3,
          }),
        }),
      );

      expect(result).toEqual([1, 2, 3]);
    });

    it('follows nextCursor in cursor mode', async () => {
      const pagesByCursor: Record<string, { items: string[]; nextCursor: string | null }> = {
        '': { items: ['a', 'b'], nextCursor: 'c1' },
        c1: { items: ['c'], nextCursor: 'c2' },
        c2: { items: ['d'], nextCursor: null },
      };
      const requests: PageRequest[] = [];

      const result = await collectPages(
        paginateContractQuery<string>({
          mode: 'cursor',
          pageSize: 2,
          fetchPage: (request) => {
            requests.push(request);
            const page = pagesByCursor[String(request.cursor)];
            return { items: page.items, nextCursor: page.nextCursor };
          },
        }),
      );

      expect(result.items).toEqual(['a', 'b', 'c', 'd']);
      expect(result.complete).toBe(true);
      expect(requests.map((r) => r.cursor)).toEqual(['', 'c1', 'c2']);
    });

    it('treats an empty-string nextCursor as the end of a cursor-mode source', async () => {
      const result = await collectPages(
        paginateContractQuery<string>({
          mode: 'cursor',
          fetchPage: () => ({ items: ['only'], nextCursor: '' }),
        }),
      );

      expect(result.items).toEqual(['only']);
      expect(result.pagesRead).toBe(1);
      expect(result.complete).toBe(true);
    });

    it('can be iterated more than once, restarting from startCursor', async () => {
      const { fetchPage, requests } = arraySource(range(3));
      const pages = paginateContractQuery({ fetchPage, pageSize: 3 });

      const first = await collectItems(pages);
      const second = await collectItems(pages);

      expect(first).toEqual([1, 2, 3]);
      expect(second).toEqual([1, 2, 3]);
      expect(requests.map((r) => r.cursor)).toEqual([0, 0]);
    });

    it('starts from a supplied startCursor', async () => {
      const { fetchPage, requests } = arraySource(range(6));

      const items = await collectItems(
        paginateContractQuery({ fetchPage, pageSize: 2, startCursor: 4 }),
      );

      expect(items).toEqual([5, 6]);
      expect(requests[0].cursor).toBe(4);
    });
  });

  describe('boundary behaviour', () => {
    it('uses the documented defaults', async () => {
      expect(DEFAULT_QUERY_PAGE_SIZE).toBe(50);
      expect(DEFAULT_QUERY_MAX_PAGE_SIZE).toBe(1000);
      expect(DEFAULT_QUERY_MAX_PAGES).toBe(10_000);

      const { fetchPage, requests } = arraySource(range(1));
      await collectPages(paginateContractQuery({ fetchPage }));

      expect(requests[0].limit).toBe(DEFAULT_QUERY_PAGE_SIZE);
      expect(requests[0].cursor).toBe(0);
    });

    it('yields nothing and reports a complete result for an empty source', async () => {
      const { fetchPage, requests } = arraySource<number>([]);

      const result = await collectPages(paginateContractQuery({ fetchPage, pageSize: 5 }));

      // The source is still asked once, and the empty page is yielded so callers
      // keep seeing the reported total rather than an ambiguous empty result.
      expect(result.items).toEqual([]);
      expect(result.pages).toHaveLength(1);
      expect(result.pages[0]).toMatchObject({ items: [], pageIndex: 0, cursor: 0 });
      expect(result.pagesRead).toBe(1);
      expect(result.itemCount).toBe(0);
      expect(result.complete).toBe(true);
      expect(result.stoppedBy).toBe('exhausted');
      expect(result.total).toBe(0);
      expect(requests).toHaveLength(1);
    });

    it('clamps pageSize to maxPageSize instead of rejecting it', async () => {
      const { fetchPage, requests } = arraySource(range(5));

      await collectPages(paginateContractQuery({ fetchPage, pageSize: 900, maxPageSize: 2 }));

      expect(requests[0].limit).toBe(2);
    });

    it('clamps the default page size when maxPageSize is smaller', async () => {
      const { fetchPage, requests } = arraySource(range(5));

      await collectPages(paginateContractQuery({ fetchPage, maxPageSize: 3 }));

      expect(requests[0].limit).toBe(3);
    });

    it('reports a complete result when the source is exactly one full page', async () => {
      const { fetchPage } = arraySource(range(4));

      const result = await collectPages(paginateContractQuery({ fetchPage, pageSize: 4 }));

      expect(result.items).toEqual([1, 2, 3, 4]);
      expect(result.pagesRead).toBe(1);
      expect(result.complete).toBe(true);
    });

    it('stops at maxPages and reports the result as incomplete', async () => {
      const result = await collectPages(
        paginateContractQuery({
          pageSize: 2,
          maxPages: 3,
          fetchPage: endlessSource((i) => i),
        }),
      );

      expect(result.pagesRead).toBe(3);
      expect(result.itemCount).toBe(6);
      expect(result.complete).toBe(false);
      expect(result.stoppedBy).toBe('max_pages');
    });

    it('stops once maxItems is reached without truncating the page', async () => {
      const result = await collectPages(
        paginateContractQuery({
          pageSize: 2,
          maxItems: 3,
          fetchPage: endlessSource((i) => i),
        }),
      );

      // The page that crosses the threshold is yielded whole: 2 + 2 = 4 items.
      expect(result.itemCount).toBe(4);
      expect(result.pagesRead).toBe(2);
      expect(result.complete).toBe(false);
      expect(result.stoppedBy).toBe('max_items');
    });

    it('reports a complete result when the source is exhausted on the maxItems page', async () => {
      const { fetchPage } = arraySource(range(4));

      const result = await collectPages(
        paginateContractQuery({ fetchPage, pageSize: 2, maxItems: 4 }),
      );

      expect(result.items).toEqual([1, 2, 3, 4]);
      expect(result.complete).toBe(true);
      expect(result.stoppedBy).toBe('exhausted');
    });

    it("reports 'consumer' when the caller breaks out of the loop", async () => {
      const { fetchPage } = arraySource(range(10));
      const iterator = paginateContractQuery({ fetchPage, pageSize: 2 })[
        Symbol.asyncIterator
      ]();

      await iterator.next();
      await iterator.return?.();

      expect(iterator.summary!()).toMatchObject({
        pagesRead: 1,
        itemCount: 2,
        complete: false,
        stoppedBy: 'consumer',
      });
    });

    it('advances by the number of items received, even when a page exceeds the limit', async () => {
      // A contract may return more items than asked for. The offset follows the
      // items actually received, so no entry is skipped.
      const calls: number[] = [];
      const result = await collectPages(
        paginateContractQuery<number>({
          pageSize: 2,
          fetchPage: ({ cursor }) => {
            const offset = Number(cursor);
            calls.push(offset);
            return offset === 0
              ? { items: [1, 2, 3, 4], hasMore: true }
              : { items: [5], hasMore: false };
          },
        }),
      );

      expect(result.items).toEqual([1, 2, 3, 4, 5]);
      expect(calls).toEqual([0, 4]);
      expect(result.complete).toBe(true);
    });

    it('keeps the reported total from the source', async () => {
      const { fetchPage } = arraySource(range(7));

      const result = await collectPages(paginateContractQuery({ fetchPage, pageSize: 3 }));

      expect(result.total).toBe(7);
    });
  });

  describe('failure behaviour', () => {
    it.each([
      ['pageSize', { pageSize: 0 }, 'invalid_page_size'],
      ['pageSize (fractional)', { pageSize: 1.5 }, 'invalid_page_size'],
      ['pageSize (NaN)', { pageSize: Number.NaN }, 'invalid_page_size'],
      ['pageSize (Infinity)', { pageSize: Number.POSITIVE_INFINITY }, 'invalid_page_size'],
      ['pageSize (negative)', { pageSize: -5 }, 'invalid_page_size'],
      ['maxPageSize', { maxPageSize: 0 }, 'invalid_max_page_size'],
      ['maxPageSize (fractional)', { maxPageSize: 2.5 }, 'invalid_max_page_size'],
      ['maxPages', { maxPages: 0 }, 'invalid_max_pages'],
      ['maxPages (negative)', { maxPages: -1 }, 'invalid_max_pages'],
      ['maxItems', { maxItems: 0 }, 'invalid_max_pages'],
      ['startCursor (negative offset)', { startCursor: -1 }, 'invalid_start_cursor'],
      ['startCursor (fractional offset)', { startCursor: 1.5 }, 'invalid_start_cursor'],
    ])('rejects an invalid %s before any page is fetched', (_label, options, code) => {
      const fetchPage = jest.fn().mockResolvedValue({ items: [] });

      let thrown: unknown;
      try {
        paginateContractQuery({ fetchPage, ...(options as object) });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(PaginationError);
      expect((thrown as PaginationError).code).toBe(code);
      expect((thrown as PaginationError).name).toBe('PaginationError');
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it('rejects a non-function fetchPage', () => {
      expect(() =>
        paginateContractQuery({ fetchPage: undefined as never }),
      ).toThrow(PaginationError);
      expect(() => paginateContractQuery({} as never)).toThrow(/fetchPage must be a function/);
    });

    it('rejects a non-array page', async () => {
      const pages = paginateContractQuery({
        fetchPage: () => ({ items: 'not-an-array' } as never),
      });

      await expect(collectPages(pages)).rejects.toMatchObject({
        name: 'PaginationError',
        code: 'invalid_page',
      });
    });

    it('rejects a null page', async () => {
      const pages = paginateContractQuery({ fetchPage: () => null as never });

      await expect(collectPages(pages)).rejects.toMatchObject({ code: 'invalid_page' });
    });

    it('rejects a malformed total', async () => {
      const pages = paginateContractQuery({
        fetchPage: () => ({ items: [1], hasMore: false, total: -1 }),
      });

      await expect(collectPages(pages)).rejects.toMatchObject({ code: 'invalid_page' });
    });

    it('throws instead of looping forever when an offset source never advances', async () => {
      let calls = 0;
      const pages = paginateContractQuery<number>({
        pageSize: 2,
        fetchPage: () => {
          calls += 1;
          // Claims there is more data but hands back nothing, so the offset
          // can never advance and the same request would repeat forever.
          return { items: [], hasMore: true };
        },
      });

      await expect(collectPages(pages)).rejects.toMatchObject({
        name: 'PaginationError',
        code: 'stalled_cursor',
      });
      // The stall is detected on the first page, not after spinning.
      expect(calls).toBe(1);
    });

    it('throws instead of looping forever when the offset source repeats a page without an end', async () => {
      let calls = 0;
      const pages = paginateContractQuery<number>({
        pageSize: 2,
        maxPages: 5,
        fetchPage: () => {
          calls += 1;
          // Every page is full and always reports more data. maxPages is the
          // backstop that stops this instead of running forever.
          return { items: [1, 2], hasMore: true };
        },
      });

      const result = await collectPages(pages);

      expect(result.pagesRead).toBe(5);
      expect(result.complete).toBe(false);
      expect(result.stoppedBy).toBe('max_pages');
      expect(calls).toBe(5);
    });

    it('detects a stalled cursor in cursor mode too', async () => {
      let calls = 0;
      const pages = paginateContractQuery<string>({
        mode: 'cursor',
        fetchPage: () => {
          calls += 1;
          return { items: ['x'], nextCursor: 'always-the-same' };
        },
      });

      await expect(collectPages(pages)).rejects.toMatchObject({ code: 'stalled_cursor' });
      expect(calls).toBe(2);
    });

    it('propagates an error from fetchPage unchanged', async () => {
      const rpcFailure = new Error('Simulation failed: host unavailable');
      const pages = paginateContractQuery({
        fetchPage: () => Promise.reject(rpcFailure),
      });

      await expect(collectPages(pages)).rejects.toBe(rpcFailure);
    });

    it('propagates an error raised on a later page unchanged', async () => {
      const rpcFailure = new Error('rpc timeout');
      let call = 0;
      const pages = paginateContractQuery({
        pageSize: 2,
        fetchPage: ({ cursor }) => {
          call += 1;
          if (call > 1) return Promise.reject(rpcFailure);
          return Promise.resolve({ items: [1, 2], hasMore: true });
        },
      });

      const seen: number[] = [];
      await expect(
        (async () => {
          for await (const page of pages) {
            seen.push(...page.items);
          }
        })(),
      ).rejects.toBe(rpcFailure);
      expect(seen).toEqual([1, 2]);
    });

    it('throws when the signal is already aborted, without fetching a page', async () => {
      const controller = new AbortController();
      controller.abort(new Error('operator cancelled'));
      const fetchPage = jest.fn().mockResolvedValue({ items: [] });

      const pages = paginateContractQuery({ fetchPage, signal: controller.signal });

      await expect(collectPages(pages)).rejects.toMatchObject({
        name: 'PaginationError',
        code: 'aborted',
      });
      expect(fetchPage).not.toHaveBeenCalled();
    });

    it('throws when the signal aborts between pages', async () => {
      const controller = new AbortController();
      let calls = 0;

      const pages = paginateContractQuery<number>({
        pageSize: 1,
        signal: controller.signal,
        fetchPage: () => {
          calls += 1;
          if (calls === 2) controller.abort();
          return { items: [calls], hasMore: true };
        },
      });

      await expect(collectPages(pages)).rejects.toMatchObject({ code: 'aborted' });
      expect(calls).toBe(2);
    });
  });

  describe('resolvePaginationOptions', () => {
    it('resolves defaults for a minimal configuration', () => {
      const resolved = resolvePaginationOptions({ fetchPage: () => ({ items: [] }) });

      expect(resolved).toMatchObject({
        pageSize: DEFAULT_QUERY_PAGE_SIZE,
        maxPageSize: DEFAULT_QUERY_MAX_PAGE_SIZE,
        mode: 'offset',
        startCursor: 0,
        maxPages: DEFAULT_QUERY_MAX_PAGES,
      });
    });

    it('defaults the start cursor to an empty string in cursor mode', () => {
      const resolved = resolvePaginationOptions({
        mode: 'cursor',
        fetchPage: () => ({ items: [] }),
      });

      expect(resolved.startCursor).toBe('');
    });

    it('rejects an unknown mode', () => {
      expect(() =>
        resolvePaginationOptions({ mode: 'sideways' as never, fetchPage: () => ({ items: [] }) }),
      ).toThrow(PaginationError);
    });

    it('rejects a non-numeric startCursor in offset mode', () => {
      expect(() =>
        resolvePaginationOptions({
          startCursor: 'abc' as never,
          fetchPage: () => ({ items: [] }),
        }),
      ).toThrow(/non-negative safe integer startCursor/);
    });

    it('rejects a non-string, non-number startCursor in cursor mode', () => {
      expect(() =>
        resolvePaginationOptions({
          mode: 'cursor',
          startCursor: {} as never,
          fetchPage: () => ({ items: [] }),
        }),
      ).toThrow(/string or number startCursor/);
    });
  });

  describe('paginateArray', () => {
    it('pages an already-fetched array with the shared rules', async () => {
      const result = await collectPages(paginateArray(range(5), { pageSize: 2 }));

      expect(result.items).toEqual([1, 2, 3, 4, 5]);
      expect(result.pagesRead).toBe(3);
      expect(result.total).toBe(5);
      expect(result.complete).toBe(true);
    });

    it('handles an empty array', async () => {
      const result = await collectPages(paginateArray([], { pageSize: 2 }));

      expect(result.items).toEqual([]);
      expect(result.complete).toBe(true);
    });

    it('does not mutate the input array', async () => {
      const input = range(4);
      await collectPages(paginateArray(input, { pageSize: 2 }));

      expect(input).toEqual([1, 2, 3, 4]);
    });

    it('rejects a non-array input', () => {
      expect(() => paginateArray(undefined as never)).toThrow(PaginationError);
      expect(() => paginateArray('nope' as never)).toThrow(/requires an array of items/);
    });
  });

  describe('collectPages with a foreign async iterable', () => {
    it('derives a summary when the iterator is not one of ours', async () => {
      const foreign: AsyncIterable<{ items: number[]; pageIndex: number; cursor: number; nextCursor: number | null; itemCount: number }> = {
        async *[Symbol.asyncIterator]() {
          yield { items: [1, 2], pageIndex: 0, cursor: 0, nextCursor: null, itemCount: 2 };
        },
      };

      const result = await collectPages(foreign as never);

      expect(result.items).toEqual([1, 2]);
      expect(result.pagesRead).toBe(1);
      expect(result.complete).toBe(true);
      expect(result.stoppedBy).toBe('exhausted');
    });

    it('reports truncation when a foreign iterable ends with a next cursor', async () => {
      const foreign: AsyncIterable<{ items: number[]; pageIndex: number; cursor: number; nextCursor: number | null; itemCount: number }> = {
        async *[Symbol.asyncIterator]() {
          yield { items: [1], pageIndex: 0, cursor: 0, nextCursor: 1, itemCount: 1 };
        },
      };

      const result = await collectPages(foreign as never);

      expect(result.complete).toBe(false);
      expect(result.stoppedBy).toBe('max_pages');
    });
  });
});
