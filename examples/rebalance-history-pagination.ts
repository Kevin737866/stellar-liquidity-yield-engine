import { RebalancerClient, TESTNET_CONFIG } from '../sdk/src';

async function showHistoryPages(): Promise<void> {
  const client = new RebalancerClient(TESTNET_CONFIG);

  // The shared pagination iterator (#419) walks `get_history_paginated` for us:
  // it stops on the first short page, guards against an RPC that never advances,
  // and reports whether the whole history was read.
  for await (const page of client.iterateHistory({ pageSize: 50 })) {
    console.log(
      `Page ${page.pageIndex + 1}: entries ${page.itemCount - page.items.length + 1}-${page.itemCount}`,
      page.items,
    );
  }

  // Same data in one call, with an explicit completeness signal.
  const history = await client.getAllHistoryPage({ pageSize: 50 });
  if (!history.complete) {
    console.warn(`History was truncated (${history.stoppedBy}); read ${history.itemCount} entries`);
  }
}

void showHistoryPages().catch((error: unknown) => {
  console.error('Failed to load rebalance history:', error);
  process.exitCode = 1;
});
