import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { YieldVaultCard } from '@/components/YieldVaultCard';
import { useYieldVault } from '../src/hooks/useYieldVault';

// The card imports ../lib/freighter, which does not parse on main today; the
// deposit review does not use it, so it is replaced here.
jest.mock('../src/lib/freighter', () => ({
  shortenAddress: (a: string) => a,
}));
// Both hooks are replaced with factories. On main, useTxStatus imports
// '../../sdk/src/txStatusStorage' (resolves to ui/sdk/, which does not exist) and
// useYieldVault calls an undefined `networkConfigFor`, so neither real file loads.
// The useTxStatus mock keeps the real lifecycle: submitting -> confirmed | failed.
jest.mock('../src/hooks/useTxStatus', () => {
  const { useState, useCallback } = jest.requireActual('react');
  return {
    useTxStatus: () => {
      const [txStatus, setTxStatus] = useState('idle');
      const [txHash, setTxHash] = useState(null);
      const [txError, setTxError] = useState(null);
      const resetTx = useCallback(() => {
        setTxStatus('idle');
        setTxHash(null);
        setTxError(null);
      }, []);
      const runTx = useCallback(
        async (action: () => Promise<{ hash: string; success: boolean; error?: string }>) => {
          setTxStatus('submitting');
          setTxHash(null);
          setTxError(null);
          try {
            const result = await action();
            if (result.hash) setTxHash(result.hash);
            if (result.success) {
              setTxStatus('confirmed');
            } else {
              setTxError(result.error ?? 'Transaction failed');
              setTxStatus('failed');
            }
          } catch (err) {
            setTxError(err instanceof Error ? err.message : 'Unknown error');
            setTxStatus('failed');
          }
        },
        [],
      );
      return { txStatus, txHash, txError, setTxStatus, setTxHash, setTxError, runTx, resetTx };
    },
  };
});
// The card reads vault performance alongside the vault itself, so the factory
// has to supply both hooks with the shapes the component destructures.
jest.mock('../src/hooks/useYieldVault', () => ({
  useYieldVault: jest.fn(),
  useVaultPerformance: jest.fn(() => ({
    performanceData: { apyHistory: [], tvlHistory: [], timestamps: [] },
    loading: false,
    error: null,
    trackPerformance: jest.fn(),
  })),
}));

const mockedHook = useYieldVault as jest.Mock;
const deposit = jest.fn();
const withdraw = jest.fn();

const hookValue = (overrides: Record<string, unknown> = {}) => ({
  vaultInfo: {
    name: 'USDC/XLM Vault',
    tokenA: 'CTOKENA',
    tokenB: 'CTOKENB',
    poolId: 'CPOOL',
    strategyId: 1,
    feeRate: 100,
    harvestFee: 0,
    withdrawalFee: 0,
  },
  vaultMetrics: {
    totalShares: 1000n,
    totalAmountA: 600n,
    totalAmountB: 400n,
    apy: 500,
    tvl: 1000n,
    lastHarvest: 0,
  },
  userPosition: { shares: 10n, lastHarvest: 0, depositedAmountA: 0n, depositedAmountB: 0n },
  isPaused: false,
  loading: false,
  error: null,
  metricsLoading: false,
  positionLoading: false,
  metricsError: null,
  positionError: null,
  refresh: jest.fn(),
  deposit,
  withdraw,
  harvest: jest.fn(),
  walletAddress: 'GWALLET',
  walletConnected: true,
  connecting: false,
  connect: jest.fn(),
  disconnect: jest.fn(),
  ...overrides,
});

// The card's labels are not linked to their inputs, so find the input next to the label text.
const field = (label: string) =>
  screen.getByText(label).parentElement!.querySelector('input') as HTMLInputElement;

const renderCard = () =>
  render(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);

const fill = async (user: ReturnType<typeof userEvent.setup>, a: string, b: string) => {
  await user.type(field('Token A Amount'), a);
  await user.type(field('Token B Amount'), b);
};

beforeEach(() => {
  window.localStorage.clear();
  deposit.mockReset().mockResolvedValue({ hash: 'abc123', success: true });
  withdraw.mockReset().mockResolvedValue({ hash: 'w1', success: true });
  mockedHook.mockReset().mockReturnValue(hookValue());
});

describe('deposit review step', () => {
  it('opens the review without signing', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));

    const group = screen.getByRole('group', { name: 'Review deposit' });
    expect(within(group).getByText('USDC/XLM Vault')).toBeInTheDocument();
    expect(within(group).getByText('Estimated shares')).toBeInTheDocument();
    // 150 * 1000 / 1000
    expect(within(group).getByText('150')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review deposit' })).toHaveFocus();
    expect(deposit).not.toHaveBeenCalled();
  });

  it('confirms once with the exact reviewed amounts and zero minimum shares', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deposit' }));

    await waitFor(() => expect(deposit).toHaveBeenCalledTimes(1));
    expect(deposit).toHaveBeenCalledWith(100n, 50n, 0n);
  });

  it('shows full addresses so the user can check what they sign', async () => {
    const user = userEvent.setup();
    render(
      <YieldVaultCard
        vaultAddress="CVAULTFULLADDRESS0000000000000000000000000000000000000001"
        userAddress="GUSER"
        network="testnet"
      />,
    );
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    const group = screen.getByRole('group', { name: 'Review deposit' });
    expect(
      within(group).getByText('CVAULTFULLADDRESS0000000000000000000000000000000000000001'),
    ).toBeInTheDocument();
  });

  it('returns focus to Review deposit after confirming', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deposit' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review deposit' })).toHaveFocus(),
    );
  });

  it('does not submit twice on a double click', async () => {
    let release: (v: unknown) => void = () => {};
    deposit.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    const confirm = screen.getByRole('button', { name: 'Confirm deposit' });
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    await user.dblClick(confirm);

    expect(deposit).toHaveBeenCalledTimes(1);
    await act(async () => release({ hash: 'h', success: true }));
  });

  it('disables the amount inputs while the review is open', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    expect(field('Token A Amount')).toBeDisabled();
    expect(field('Token B Amount')).toBeDisabled();
  });

  it('goes back without submitting, keeps amounts and restores focus', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.click(screen.getByRole('button', { name: 'Back to edit' }));

    expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument();
    expect(deposit).not.toHaveBeenCalled();
    expect(field('Token A Amount')).toHaveValue(100);
    expect(field('Token A Amount')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Review deposit' })).toHaveFocus();
  });

  it('treats Escape as Back', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument();
    expect(deposit).not.toHaveBeenCalled();
  });

  it('shows an alert and no review for invalid input', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '1.5', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));

    expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument();
    const alerts = screen.getAllByRole('alert');
    expect(alerts.some((el) => /Token A amount: Enter a whole number/.test(el.textContent ?? ''))).toBe(
      true,
    );
    expect(deposit).not.toHaveBeenCalled();
  });

  it('disables Confirm with a reason when the vault is paused after opening', async () => {
    const user = userEvent.setup();
    const { rerender } = renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));

    mockedHook.mockReturnValue(hookValue({ isPaused: true }));
    rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);

    expect(screen.getByRole('button', { name: 'Confirm deposit' })).toBeDisabled();
    // Scoped to the review panel: the card also reports the paused state next to
    // the deposit and harvest buttons, and this test is about Confirm's reason.
    expect(
      within(screen.getByRole('group', { name: 'Review deposit' })).getByText(/vault is paused/i),
    ).toBeInTheDocument();
    expect(deposit).not.toHaveBeenCalled();
  });

  it('disables Confirm when the signer goes away', async () => {
    const user = userEvent.setup();
    const { rerender } = renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));

    mockedHook.mockReturnValue(hookValue({ walletConnected: false, walletAddress: null }));
    rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);

    expect(screen.getByRole('button', { name: 'Confirm deposit' })).toBeDisabled();
    expect(screen.getByText(/signer is no longer available/i)).toBeInTheDocument();
  });

  it('clears the amounts and closes the review on success', async () => {
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deposit' }));

    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument(),
    );
    expect(field('Token A Amount')).toHaveValue(null);
    expect(field('Token B Amount')).toHaveValue(null);
  });

  it('keeps the amounts on failure and Retry reopens the review', async () => {
    deposit.mockResolvedValue({ hash: '', success: false, error: 'Rejected by network' });
    const user = userEvent.setup();
    renderCard();
    await fill(user, '100', '50');
    await user.click(screen.getByRole('button', { name: 'Review deposit' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deposit' }));

    await screen.findByText('Rejected by network');
    expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument();
    expect(field('Token A Amount')).toHaveValue(100);
    expect(field('Token B Amount')).toHaveValue(50);

    await user.click(screen.getByRole('button', { name: 'Retry transaction' }));
    expect(screen.getByRole('group', { name: 'Review deposit' })).toBeInTheDocument();
    expect(deposit).toHaveBeenCalledTimes(1);
  });

  it('keeps withdraw submitting directly', async () => {
    const user = userEvent.setup();
    renderCard();
    await user.type(field('Shares to Withdraw'), '5');
    await user.click(screen.getByRole('button', { name: 'Withdraw' }));

    await waitFor(() => expect(withdraw).toHaveBeenCalledTimes(1));
    expect(withdraw).toHaveBeenCalledWith(5n, 0n, 0n);
    expect(screen.queryByRole('group', { name: 'Review deposit' })).not.toBeInTheDocument();
  });

  describe('review target and live data', () => {
    const CHANGED =
      'The vault, network or signer changed after you reviewed this deposit. Go back and review it again.';

    const openReview = async () => {
      const user = userEvent.setup();
      const view = renderCard();
      await fill(user, '100', '50');
      await user.click(screen.getByRole('button', { name: 'Review deposit' }));
      return { user, ...view };
    };

    it.each([
      ['vault address', { vaultAddress: 'COTHER' }, {}],
      ['network', { network: 'mainnet' as const }, {}],
      ['signer address', {}, { walletAddress: 'GOTHER' }],
    ])('disables Confirm when the %s changes after review', async (_name, props, hook) => {
      const { user, rerender } = await openReview();
      mockedHook.mockReturnValue(hookValue(hook));
      rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" {...props} />);

      const confirm = screen.getByRole('button', { name: 'Confirm deposit' });
      expect(confirm).toBeDisabled();
      expect(screen.getByText(CHANGED)).toBeInTheDocument();
      await user.click(confirm);
      expect(deposit).not.toHaveBeenCalled();
      // The panel keeps showing what was reviewed.
      expect(
        within(screen.getByRole('group', { name: 'Review deposit' })).getByText('GWALLET'),
      ).toBeInTheDocument();
    });

    it('shows the estimate from live metrics and updates it on refresh', async () => {
      const { rerender } = await openReview();
      const group = screen.getByRole('group', { name: 'Review deposit' });
      expect(within(group).getByText('150')).toBeInTheDocument();

      mockedHook.mockReturnValue(
        hookValue({
          vaultMetrics: { ...hookValue().vaultMetrics, totalShares: 2000n },
        }),
      );
      rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);
      expect(within(group).getByText('300')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Confirm deposit' })).toBeEnabled();
    });

    it('disables Confirm when live metrics make the estimate 0 shares', async () => {
      const { rerender } = await openReview();
      mockedHook.mockReturnValue(
        hookValue({
          vaultMetrics: { ...hookValue().vaultMetrics, totalAmountA: 0n, totalAmountB: 0n },
        }),
      );
      rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);
      expect(screen.getByRole('button', { name: 'Confirm deposit' })).toBeDisabled();
      expect(screen.getByText(/would receive 0 shares/)).toBeInTheDocument();
    });

    it('describes the disabled Confirm button with its reason', async () => {
      const { rerender } = await openReview();
      mockedHook.mockReturnValue(hookValue({ isPaused: true }));
      rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" network="testnet" />);
      expect(screen.getByRole('button', { name: 'Confirm deposit' })).toHaveAccessibleDescription(
        'The vault is paused. Deposits are not accepted right now.',
      );
    });

    it('clears the old failure banner when Retry reopens the review', async () => {
      deposit.mockResolvedValue({ hash: '', success: false, error: 'Rejected by network' });
      const { user } = await openReview();
      await user.click(screen.getByRole('button', { name: 'Confirm deposit' }));
      await screen.findByText('Rejected by network');
      await user.click(screen.getByRole('button', { name: 'Retry transaction' }));

      expect(screen.getByRole('group', { name: 'Review deposit' })).toBeInTheDocument();
      expect(screen.queryByText('Rejected by network')).not.toBeInTheDocument();
    });
  });
});
