import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  ReceiptsPanel,
  type ReceiptsPanelProps,
} from '@/features/pacts/ReceiptsPanel';
import {
  SAMPLE_PRIVATE_MEMO,
  SAMPLE_PRIVATE_SIGNATURE,
  SAMPLE_PRIVATE_TERMS,
  SAMPLE_PRIVATE_XDR,
  sampleReceipts,
} from '@/features/pacts/fixtures';
import type { PactReceiptRecord } from '@/features/pacts/types';

const VALID_HASH = 'cd'.repeat(32);
const NOW = new Date('2026-12-18T12:00:00.000Z');

function makeReceipt(overrides: Partial<PactReceiptRecord> = {}): PactReceiptRecord {
  return {
    id: 'receipt-test',
    reference: 'PACT-TEST-001',
    operation: 'payment',
    amount: '1,250.50',
    asset: 'USDC',
    fee: { amount: '0.15', asset: 'USDC' },
    outcome: 'confirmed',
    recordedAt: '2026-12-17T14:32:00Z',
    transactionHash: VALID_HASH,
    ...overrides,
  };
}

function renderPanel(props: Partial<ReceiptsPanelProps> = {}) {
  return render(
    <ReceiptsPanel
      receipts={props.receipts ?? [makeReceipt()]}
      walletStatus={props.walletStatus ?? 'connected'}
      now={props.now ?? NOW}
      {...props}
    />,
  );
}

describe('ReceiptsPanel states', () => {
  it('shows an explicit loading state without receipt content', () => {
    renderPanel({ loading: true, walletStatus: 'disconnected' });

    expect(screen.getByText(/loading receipts/i)).toBeInTheDocument();
    expect(screen.getByText(/wallet not connected/i)).toBeInTheDocument();
    expect(screen.queryByText('PACT-TEST-001')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export receipt/i })).not.toBeInTheDocument();
  });

  it('shows an error alert and lets the user retry', async () => {
    const user = userEvent.setup();
    const onRetry = jest.fn();
    renderPanel({ receipts: [], error: 'RPC endpoint unavailable', onRetry });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/could not load receipts/i);
    expect(alert).toHaveTextContent('RPC endpoint unavailable');

    await user.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows an empty state when there are no receipts', () => {
    renderPanel({ receipts: [] });

    expect(screen.getByRole('heading', { name: /no receipts yet/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export receipt/i })).not.toBeInTheDocument();
  });

  it('shows explicit wallet checking, connected, and disconnected states', async () => {
    const user = userEvent.setup();
    const onRefreshWallet = jest.fn();
    const { rerender } = render(
      <ReceiptsPanel
        receipts={[makeReceipt()]}
        walletStatus="checking"
        onRefreshWallet={onRefreshWallet}
        now={NOW}
      />,
    );

    expect(screen.getByText(/checking wallet connection/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check wallet again/i })).toBeDisabled();

    rerender(
      <ReceiptsPanel
        receipts={[makeReceipt()]}
        walletStatus="connected"
        onRefreshWallet={onRefreshWallet}
        now={NOW}
      />,
    );
    expect(screen.getByText(/wallet connected/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /check wallet again/i })).toBeEnabled();

    rerender(
      <ReceiptsPanel
        receipts={[makeReceipt()]}
        walletStatus="disconnected"
        onRefreshWallet={onRefreshWallet}
        now={NOW}
      />,
    );
    expect(screen.getByText(/wallet not connected/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /check wallet again/i }));
    expect(onRefreshWallet).toHaveBeenCalledTimes(1);
  });

  it('shows a stale warning only when the data is older than the threshold', () => {
    const receipt = makeReceipt();
    const { rerender } = render(
      <ReceiptsPanel
        receipts={[receipt]}
        walletStatus="connected"
        lastUpdatedAt="2026-12-18T11:54:59.000Z"
        now={NOW}
      />,
    );
    expect(screen.getByText(/may be out of date/i)).toBeInTheDocument();

    rerender(
      <ReceiptsPanel
        receipts={[receipt]}
        walletStatus="connected"
        lastUpdatedAt="2026-12-18T11:58:00.000Z"
        now={NOW}
      />,
    );
    expect(screen.queryByText(/may be out of date/i)).not.toBeInTheDocument();
  });
});

describe('ReceiptsPanel receipt rendering and export', () => {
  it('renders amounts, fees, outcome, explorer link, and never shows private evidence', () => {
    const receipt: PactReceiptRecord & { signerSecret?: string } = {
      ...makeReceipt(),
      privateEvidence: {
        privateTerms: SAMPLE_PRIVATE_TERMS,
        memo: SAMPLE_PRIVATE_MEMO,
        signature: SAMPLE_PRIVATE_SIGNATURE,
        rawEnvelopeXdr: SAMPLE_PRIVATE_XDR,
      },
      signerSecret: 'PRIVATE-SECRET-SENTINEL',
    };

    renderPanel({ receipts: [receipt], walletStatus: 'disconnected' });

    expect(screen.getByRole('heading', { name: 'PACT-TEST-001' })).toBeInTheDocument();
    expect(screen.getByText('Payment')).toBeInTheDocument();
    expect(screen.getByText('1,250.50 USDC')).toBeInTheDocument();
    expect(screen.getByText('0.15 USDC')).toBeInTheDocument();
    expect(screen.getByText('2026-12-17 14:32 UTC', { exact: false })).toBeInTheDocument();
    expect(screen.getAllByText('Confirmed').length).toBeGreaterThan(0);
    expect(screen.getByText(/transaction confirmed on-chain/i)).toBeInTheDocument();

    const link = screen.getByRole('link', { name: /opens in a new tab/i });
    expect(link).toHaveAttribute(
      'href',
      `https://stellar.expert/explorer/testnet/tx/${VALID_HASH}`,
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    const bodyText = document.body.textContent ?? '';
    for (const sentinel of [
      SAMPLE_PRIVATE_TERMS,
      SAMPLE_PRIVATE_MEMO,
      SAMPLE_PRIVATE_SIGNATURE,
      SAMPLE_PRIVATE_XDR,
      'PRIVATE-SECRET-SENTINEL',
    ]) {
      expect(bodyText).not.toContain(sentinel);
    }
  });

  it('exports public fields as JSON and confirms the export accessibly', async () => {
    const user = userEvent.setup();
    const onDownload = jest.fn();
    const receipt: PactReceiptRecord = {
      ...makeReceipt(),
      privateEvidence: {
        privateTerms: SAMPLE_PRIVATE_TERMS,
        memo: SAMPLE_PRIVATE_MEMO,
        signature: SAMPLE_PRIVATE_SIGNATURE,
        rawEnvelopeXdr: SAMPLE_PRIVATE_XDR,
      },
    };

    renderPanel({ receipts: [receipt], onDownload });

    await act(async () => {
      await user.click(
        screen.getByRole('button', { name: /export receipt PACT-TEST-001 as JSON/i }),
      );
    });

    expect(onDownload).toHaveBeenCalledTimes(1);
    const [filename, content] = onDownload.mock.calls[0] as [string, string];
    expect(filename).toBe('receipt-pact-test-001.json');

    const payload = JSON.parse(content);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.kind).toBe('pact-receipt');
    expect(payload.exportedAt).toBe(NOW.toISOString());
    expect(payload.network).toBe('testnet');
    expect(payload.receipt.reference).toBe('PACT-TEST-001');
    expect(payload.receipt.amount).toEqual({ value: '1,250.50', asset: 'USDC' });
    expect(payload.receipt.fee).toEqual({ value: '0.15', asset: 'USDC' });
    expect(payload.receipt.outcome.code).toBe('confirmed');
    expect(payload.receipt.outcome.completed).toBe(true);
    expect(payload.receipt.explorer).toEqual({
      transactionHash: VALID_HASH,
      url: `https://stellar.expert/explorer/testnet/tx/${VALID_HASH}`,
    });
    expect(content).not.toContain(SAMPLE_PRIVATE_TERMS);
    expect(content).not.toContain(SAMPLE_PRIVATE_MEMO);
    expect(content).not.toContain(SAMPLE_PRIVATE_SIGNATURE);
    expect(content).not.toContain(SAMPLE_PRIVATE_XDR);
    expect(content).not.toContain('privateEvidence');

    expect(screen.getByText(/receipt PACT-TEST-001 exported/i)).toBeInTheDocument();
  });

  it('does not label a pending receipt as completed and exports it as non-completed', async () => {
    const user = userEvent.setup();
    const onDownload = jest.fn();
    const pending = makeReceipt({
      reference: 'PACT-PENDING-002',
      outcome: 'pending',
      fee: null,
    });

    renderPanel({ receipts: [pending], onDownload });

    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    expect(screen.getByText(/not completed yet/i)).toBeInTheDocument();
    expect(screen.queryByText('Completed')).not.toBeInTheDocument();

    await act(async () => {
      await user.click(
        screen.getByRole('button', { name: /export receipt PACT-PENDING-002 as JSON/i }),
      );
    });

    const payload = JSON.parse(onDownload.mock.calls[0][1] as string);
    expect(payload.receipt.outcome).toMatchObject({
      code: 'pending',
      label: 'Pending',
      completed: false,
      final: false,
    });
    expect(payload.receipt.fee).toBeNull();
  });

  it('shows failed outcome without a misleading link when the hash is invalid', () => {
    renderPanel({
      receipts: [
        makeReceipt({
          outcome: 'failed',
          transactionHash: '0x71c9…4f0b',
        }),
      ],
    });

    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.getByText(/not completed\. the transaction failed/i)).toBeInTheDocument();
    expect(screen.getByText(/not a valid stellar hash/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /opens in a new tab/i })).not.toBeInTheDocument();
  });

  it('explains when no transaction hash was recorded', () => {
    renderPanel({ receipts: [makeReceipt({ transactionHash: null })] });

    expect(screen.getByText(/no transaction hash was recorded/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /opens in a new tab/i })).not.toBeInTheDocument();
  });

  it('reports export failure without exposing record details', async () => {
    const user = userEvent.setup();
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const onDownload = jest.fn(() => {
      throw new Error('disk full');
    });
    const receipt: PactReceiptRecord = {
      ...makeReceipt(),
      privateEvidence: { privateTerms: SAMPLE_PRIVATE_TERMS },
    };

    renderPanel({ receipts: [receipt], onDownload });

    await act(async () => {
      await user.click(
        screen.getByRole('button', { name: /export receipt PACT-TEST-001 as JSON/i }),
      );
    });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/could not export this receipt/i);
    expect(alert.textContent).not.toContain(SAMPLE_PRIVATE_TERMS);
    expect(consoleSpy).toHaveBeenCalledWith('[receipt-export] export failed', {
      receiptId: 'receipt-test',
    });

    consoleSpy.mockRestore();
  });

  it('renders the deterministic fixture set with unique export actions', () => {
    renderPanel({ receipts: sampleReceipts });

    const exportButtons = screen.getAllByRole('button', { name: /export receipt/i });
    expect(exportButtons).toHaveLength(sampleReceipts.length);
    expect(new Set(exportButtons.map((button) => button.getAttribute('aria-label'))).size).toBe(
      sampleReceipts.length,
    );
    expect(screen.getByRole('heading', { name: 'PACT-2026-001' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'PACT-2026-003' })).toBeInTheDocument();
  });
});
