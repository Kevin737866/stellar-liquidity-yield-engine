'use client';

import { ReceiptsPanel } from './ReceiptsPanel';
import { sampleReceipts } from './fixtures';
import { useWalletStatus } from './useWalletStatus';

export function ReceiptsExperience() {
  const { status, refresh } = useWalletStatus();

  return (
    <div className="min-h-screen bg-slate-50">
      <header role="banner" className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-4">
          <p className="text-lg font-semibold text-slate-900">Stellar Liquidity Yield Engine</p>
          <a
            href="/"
            className="text-sm font-medium text-slate-600 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2"
          >
            Back to dashboard
          </a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-8">
        <ReceiptsPanel
          receipts={sampleReceipts}
          walletStatus={status}
          onRefreshWallet={() => {
            void refresh();
          }}
        />
      </main>
    </div>
  );
}
