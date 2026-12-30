/**
 * Tests for the shared pagination iterator as used by the SDK's contract query
 * surfaces (#419): `RebalancerClient.iterateHistory()` / `getAllHistory()` and
 * `GovernanceSDK.iterateProposalPages()` / `getAllProposalsPage()`.
 *
 * These complement `utils/paginate.test.ts`, which covers the iterator itself.
 */

import { Account, nativeToScVal } from 'stellar-sdk';
import { RebalancerClient } from './rebalancer';
import { GovernanceSDK, ProposalState, type GovernanceProposal } from './governance';
import { PaginationError } from './utils/paginate';

const REBALANCER_CONFIG = {
  network: 'testnet' as const,
  horizonUrl: 'https://horizon-testnet.stellar.org',
  sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
  contracts: {
    yieldEngine: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    rewardDistributor: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    rebalanceEngine: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    strategyRegistry: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
  },
};

/** A client whose contract history reads are served from an in-memory array. */
function createClientWithHistory(entries: number[]) {
  const client = new RebalancerClient(REBALANCER_CONFIG);
  const calls: Array<{ limit: number; offset: number }> = [];

  jest
    .spyOn(client, 'getHistoryPage')
    .mockImplementation(async (limit: number = 100, offset: number = 0) => {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
        const { RebalanceError } = await import('./types');
        throw new RebalanceError(
          'History page limit must be an integer between 1 and 1000',
          'INVALID_PAGINATION',
        );
      }
      calls.push({ limit, offset });
      return entries.slice(offset, offset + limit).map((id) => ({ id }) as never);
    });

  return { client, calls };
}

describe('RebalancerClient history iteration (#419)', () => {
  it('walks every history page in chronological order', async () => {
    const { client, calls } = createClientWithHistory([1, 2, 3, 4, 5]);

    const result = await client.getAllHistoryPage({ pageSize: 2 });

    expect(result.items).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }]);
    expect(result.complete).toBe(true);
    expect(result.stoppedBy).toBe('exhausted');
    expect(calls).toEqual([
      { limit: 2, offset: 0 },
      { limit: 2, offset: 2 },
      { limit: 2, offset: 4 },
    ]);
  });

  it('exposes page boundaries to for await consumers', async () => {
    const { client } = createClientWithHistory([1, 2, 3]);

    const pages: number[][] = [];
    for await (const page of client.iterateHistory({ pageSize: 2 })) {
      pages.push(page.items.map((entry: any) => entry.id));
    }

    expect(pages).toEqual([[1, 2], [3]]);
  });

  it('returns just the entries from getAllHistory', async () => {
    const { client } = createClientWithHistory([1, 2, 3]);

    await expect(client.getAllHistory({ pageSize: 2 })).resolves.toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
  });

  it('handles an empty history without extra requests beyond the first', async () => {
    const { client, calls } = createClientWithHistory([]);

    const result = await client.getAllHistoryPage({ pageSize: 10 });

    expect(result.items).toEqual([]);
    expect(result.itemCount).toBe(0);
    expect(result.complete).toBe(true);
    expect(calls).toEqual([{ limit: 10, offset: 0 }]);
  });

  it('reports truncation instead of silently returning a partial history', async () => {
    const { client, calls } = createClientWithHistory([1, 2, 3, 4, 5, 6]);

    const result = await client.getAllHistoryPage({ pageSize: 2, maxItems: 3 });

    expect(result.itemCount).toBe(4);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy).toBe('max_items');
    expect(calls).toHaveLength(2);
  });

  it('stops at maxPages', async () => {
    const { client } = createClientWithHistory([1, 2, 3, 4, 5, 6, 7, 8]);

    const result = await client.getAllHistoryPage({ pageSize: 2, maxPages: 2 });

    expect(result.pagesRead).toBe(2);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy).toBe('max_pages');
  });

  it('clamps the page size to the contract u32 ceiling', async () => {
    const { client, calls } = createClientWithHistory([1, 2]);

    await client.getAllHistoryPage({ pageSize: 5000 });

    expect(calls[0].limit).toBe(1000);
  });

  it('rejects invalid pagination options before any contract call', async () => {
    const { client, calls } = createClientWithHistory([1, 2]);

    await expect(client.getAllHistoryPage({ pageSize: 0 })).rejects.toMatchObject({
      name: 'PaginationError',
      code: 'invalid_page_size',
    });
    await expect(client.getAllHistoryPage({ maxPages: 0 })).rejects.toBeInstanceOf(
      PaginationError,
    );
    expect(calls).toHaveLength(0);
  });

  it('propagates a contract failure as the usual RebalanceError', async () => {
    const client = new RebalancerClient(REBALANCER_CONFIG);
    const { RebalanceError } = await import('./types');
    const failure = new RebalanceError(
      'Failed to get history page: host unavailable',
      'GET_HISTORY_PAGE_ERROR',
    );
    jest.spyOn(client, 'getHistoryPage').mockRejectedValue(failure);

    await expect(client.getAllHistoryPage({ pageSize: 2 })).rejects.toBe(failure);
  });

  it('does not change the existing getHistoryPage/getHistoryCount surface', async () => {
    const client = new RebalancerClient(REBALANCER_CONFIG);
    const server = {
      getAccount: jest
        .fn()
        .mockResolvedValue(new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '1')),
      simulateTransaction: jest.fn().mockResolvedValue({
        result: { retval: nativeToScVal(0, { type: 'u32' }) },
      }),
    };
    (client as any).server = server;
    jest.spyOn(client as any, 'parseHistory').mockReturnValue([]);

    await expect(client.getHistoryPage(25, 50)).resolves.toEqual([]);
    expect(server.simulateTransaction).toHaveBeenCalledTimes(1);
  });
});

const makeProposal = (id: number): GovernanceProposal => ({
  id,
  proposer: `G${id}`,
  description: `proposal ${id}`,
  callData: [],
  votesFor: BigInt(id),
  votesAgainst: 0n,
  eta: 0,
  startTime: 0,
  endTime: 0,
  snapshotBlock: id,
  state: ProposalState.Active,
  forVoters: {},
  againstVoters: {},
  quorumReached: false,
  passed: false,
});

describe('GovernanceSDK proposal iteration (#419)', () => {
  function createSdk(proposals: GovernanceProposal[]) {
    const sdk = new GovernanceSDK(
      'https://127.0.0.1:8080',
      'Test SDF Network ; September 2015',
    );
    const getAll = jest.spyOn(sdk, 'getAllProposals').mockResolvedValue(proposals);
    return { sdk, getAll };
  }

  const proposals = Array.from({ length: 7 }, (_, index) => makeProposal(index + 1));

  it('iterates the proposal history in pages', async () => {
    const { sdk } = createSdk(proposals);

    const pages: number[][] = [];
    for await (const page of sdk.iterateProposalPages({ pageSize: 3 })) {
      pages.push(page.items.map((p) => p.id));
    }

    expect(pages).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
  });

  it('reports a complete history and its total', async () => {
    const { sdk } = createSdk(proposals);

    const result = await sdk.getAllProposalsPage({ pageSize: 3 });

    expect(result.items.map((p) => p.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(result.pagesRead).toBe(3);
    expect(result.complete).toBe(true);
    expect(result.total).toBe(7);
  });

  it('reports truncation when maxPages cuts the history short', async () => {
    const { sdk } = createSdk(proposals);

    const result = await sdk.getAllProposalsPage({ pageSize: 3, maxPages: 1 });

    expect(result.items.map((p) => p.id)).toEqual([1, 2, 3]);
    expect(result.complete).toBe(false);
    expect(result.stoppedBy).toBe('max_pages');
  });

  it('handles an empty proposal history', async () => {
    const { sdk } = createSdk([]);

    const result = await sdk.getAllProposalsPage({ pageSize: 3 });

    expect(result.items).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it('clamps the page size to GOVERNANCE_MAX_PAGE_SIZE', async () => {
    const { sdk } = createSdk(proposals);

    const pages: number[] = [];
    for await (const page of sdk.iterateProposalPages({ pageSize: 5000 })) {
      pages.push(page.items.length);
    }

    expect(pages).toEqual([7]);
  });

  it('rejects invalid pagination options before reading the history', async () => {
    const { sdk, getAll } = createSdk(proposals);

    expect(() => sdk.iterateProposalPages({ pageSize: 0 })).toThrow(PaginationError);
    expect(() => sdk.iterateProposalPages({ maxPages: -1 })).toThrow(PaginationError);
    expect(() => sdk.iterateProposalPages({ maxProposals: 0 })).toThrow(RangeError);
    expect(getAll).not.toHaveBeenCalled();
  });

  it('bounds the history scan with maxProposals', async () => {
    const { sdk, getAll } = createSdk(proposals);

    await sdk.getAllProposalsPage({ pageSize: 3, maxProposals: 42 });

    expect(getAll).toHaveBeenCalledWith(42);
  });

  it('propagates an RPC failure from the history reader', async () => {
    const sdk = new GovernanceSDK(
      'https://127.0.0.1:8080',
      'Test SDF Network ; September 2015',
    );
    const failure = new Error('rpc unreachable');
    jest.spyOn(sdk, 'getAllProposals').mockRejectedValue(failure);

    await expect(sdk.getAllProposalsPage({ pageSize: 3 })).rejects.toBe(failure);
  });

  it('leaves getProposalPage and paginateProposals behaviour unchanged', async () => {
    const { sdk } = createSdk(proposals);

    const page = await sdk.getProposalPage(2, 3);
    expect(page.items.map((p) => p.id)).toEqual([4, 5, 6]);
    expect(page.total).toBe(7);
    expect(page.totalPages).toBe(3);
    expect(page.hasNext).toBe(true);
    expect(page.hasPrevious).toBe(true);
  });
});
