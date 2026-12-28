import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dashboard } from '@/components/Dashboard';
import { EmptyState } from '@/components/EmptyState';
import { RewardDashboard } from '@/components/RewardDashboard';
import { YieldVaultCard } from '@/components/YieldVaultCard';

// react-icons is not an installed dependency of the UI package; stub the icons used by RewardDashboard.
jest.mock(
  'react-icons/fa',
  () =>
    new Proxy(
      {},
      {
        get: (_target, name) =>
          name === '__esModule' ? true : (props: Record<string, unknown>) => <svg data-icon={String(name)} {...props} />,
      },
    ),
  { virtual: true },
);

// recharts needs ResizeObserver, which jsdom lacks; the chart itself is not under test.
jest.mock('recharts', () => {
  const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    ResponsiveContainer: Stub,
    PieChart: Stub,
    Pie: Stub,
    Cell: () => null,
    Tooltip: () => null,
    Legend: () => null,
  };
});

const mockUseYieldVault = jest.fn();
jest.mock('@/hooks/useYieldVault', () => ({
  useYieldVault: (...args: unknown[]) => mockUseYieldVault(...args),
  useVaultPerformance: () => ({
    performanceData: { apyHistory: [], tvlHistory: [], timestamps: [] },
    loading: false,
    error: null,
    trackPerformance: jest.fn(),
  }),
}));
jest.mock('@/hooks/useTxStatus', () => ({
  useTxStatus: () => ({
    txStatus: 'idle',
    txHash: null,
    txError: null,
    runTx: jest.fn(),
    resetTx: jest.fn(),
  }),
}));
jest.mock('@/lib/freighter', () => ({ shortenAddress: (a: string) => a }));

const rewardProps = {
  user: 'GUSER',
  vault: 'CVAULT',
  rewardStreams: [],
  onClaim: jest.fn(),
  onSetAutoCompound: jest.fn(),
  onClaimAndConvert: jest.fn(),
  onEmergencyWithdraw: jest.fn(),
  horizonServer: {},
  networkPassphrase: 'Test',
};
const oneReward = {
  token: 'CUSDC',
  tokenSymbol: 'USDC',
  amount: '100',
  amountNormalized: 100,
  usdValue: 100,
  priceUsd: 1,
};

const hookState = (overrides: Record<string, unknown> = {}) => ({
  vaultInfo: null,
  vaultMetrics: null,
  userPosition: null,
  isPaused: false,
  loading: false,
  error: null,
  metricsLoading: false,
  positionLoading: false,
  metricsError: null,
  positionError: null,
  refresh: jest.fn(),
  deposit: jest.fn(),
  withdraw: jest.fn(),
  harvest: jest.fn(),
  walletAddress: null,
  walletConnected: false,
  connecting: false,
  connect: jest.fn(),
  disconnect: jest.fn(),
  ...overrides,
});

describe('EmptyState', () => {
  it('announces an empty state politely and hides the decorative icon', () => {
    render(<EmptyState title="Nothing here" description="Add one." icon={<svg data-testid="icon" />} />);

    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Nothing here');
    expect(screen.getByTestId('icon').parentElement).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('announces a failure as an alert and calls the retry handler', async () => {
    const onAction = jest.fn();
    render(<EmptyState variant="error" title="Failed" description="Network down" actionLabel="Retry now" onAction={onAction} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Network down');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry now' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('leaves the announcement to the surrounding region when announce is false', () => {
    render(<EmptyState title="Nothing here" announce={false} />);
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows no retry button when no handler is given', () => {
    render(<EmptyState variant="error" title="Failed" actionLabel="Retry now" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Dashboard positions panel', () => {
  // The metric cards have their own status notes, so look inside this panel only.
  const panel = () => within(screen.getByRole('region', { name: 'Positions' }));
  const position = (pool: string) => ({ pool, allocation: 50, apy: 5, status: 'healthy' as const, value: '$1' });

  it('normal: shows the table and no empty state with default data', () => {
    render(<Dashboard />);
    expect(panel().getByRole('table', { name: /active liquidity positions/i })).toBeInTheDocument();
    expect(panel().getByRole('status')).toHaveTextContent('Selected vault: XLM / USDC');
    expect(panel().queryByText(/no active positions/i)).not.toBeInTheDocument();
    expect(panel().queryByRole('alert')).not.toBeInTheDocument();
  });

  it('boundary: undefined positions keep the default data', () => {
    render(<Dashboard positions={undefined} />);
    expect(panel().getByRole('table', { name: /active liquidity positions/i })).toBeInTheDocument();
  });

  it('boundary: an empty array shows only the empty state, without the table or its keyboard hint', () => {
    render(<Dashboard positions={[]} />);
    expect(panel().getByRole('status')).toHaveTextContent(/no active positions/i);
    expect(panel().queryByRole('table')).not.toBeInTheDocument();
    expect(panel().queryByText(/use the arrow keys/i)).not.toBeInTheDocument();
  });

  it('boundary: no empty state while loading', () => {
    render(<Dashboard positions={[]} positionsLoading />);
    expect(panel().getByRole('status')).toHaveTextContent(/loading positions/i);
    expect(panel().queryByText(/no active positions/i)).not.toBeInTheDocument();
  });

  it('boundary: a refresh keeps the current rows on screen', () => {
    render(<Dashboard positions={[position('A / B')]} positionsLoading />);
    expect(panel().getByRole('row', { name: /A \/ B/ })).toBeInTheDocument();
    expect(panel().queryByText(/loading positions/i)).not.toBeInTheDocument();
  });

  it('boundary: one vault stays selected and reachable when the list fills or changes', async () => {
    const { rerender } = render(<Dashboard positions={[]} />);
    rerender(<Dashboard positions={[position('A / B'), position('C / D')]} />);
    expect(panel().getByRole('row', { name: /A \/ B/ })).toHaveAttribute('tabindex', '0');

    await userEvent.setup().click(panel().getByRole('row', { name: /C \/ D/ }));
    rerender(<Dashboard positions={[position('E / F'), position('C / D')]} />);
    expect(panel().getByRole('row', { name: /C \/ D/ })).toHaveAttribute('tabindex', '0');

    rerender(<Dashboard positions={[position('E / F')]} />);
    expect(panel().getByRole('row', { name: /E \/ F/ })).toHaveAttribute('tabindex', '0');
    expect(panel().getByRole('status')).toHaveTextContent('Selected vault: E / F');
  });

  it('failure: shows an alert with the message and retries on click', async () => {
    const onRetry = jest.fn();
    render(<Dashboard positions={[]} positionsError="RPC timeout" onRetryPositions={onRetry} />);

    expect(panel().getByRole('alert')).toHaveTextContent('RPC timeout');
    expect(panel().getByRole('status')).toBeEmptyDOMElement();
    await userEvent.setup().click(panel().getByRole('button', { name: /retry loading positions/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps one status region through loading, empty and filled, so each change is announced', () => {
    const { rerender } = render(<Dashboard positions={[]} positionsLoading />);
    const region = panel().getByRole('status');
    rerender(<Dashboard positions={[]} />);
    expect(panel().getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(/no active positions/i);
    rerender(<Dashboard positions={[position('A / B')]} />);
    expect(panel().getByRole('status')).toBe(region);
    expect(region).toHaveTextContent('Selected vault: A / B');
  });

  it('failure: retry keeps keyboard focus in the panel', async () => {
    const { rerender } = render(<Dashboard positions={[]} positionsError="RPC timeout" onRetryPositions={jest.fn()} />);
    await userEvent.setup().click(panel().getByRole('button', { name: /retry loading positions/i }));
    rerender(<Dashboard positions={[]} positionsLoading />);
    expect(panel().getByRole('heading', { name: 'Positions' })).toHaveFocus();
  });

  it('failure: omits the retry button when no handler is given, and hides rows it cannot confirm', () => {
    render(<Dashboard positionsError="RPC timeout" />);
    expect(panel().getByRole('alert')).toHaveTextContent('RPC timeout');
    expect(panel().queryByRole('table')).not.toBeInTheDocument();
    expect(panel().queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });
});

describe('RewardDashboard rewards panel', () => {
  // The per-stream list is the only table with a rate column.
  const streamList = () => screen.queryByRole('columnheader', { name: 'Rate/sec' });

  it('normal: lists rewards with no empty or error state', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[oneReward]} />);
    expect(streamList()).toBeInTheDocument();
    expect(screen.queryByText(/no pending rewards/i)).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['an empty array', []],
    ['undefined', undefined],
  ])('boundary: %s announces the empty state once', (_label, pendingRewards) => {
    render(<RewardDashboard {...rewardProps} pendingRewards={pendingRewards} />);
    expect(screen.getByRole('status')).toHaveTextContent(/no pending rewards/i);
    expect(screen.getByText('No pending rewards for this vault.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select All' })).toBeDisabled();
  });

  it('boundary: while loading, no panel says there are no rewards or shows a zero total', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[]} rewardsLoading />);
    expect(screen.getByRole('status')).toHaveTextContent(/loading rewards/i);
    expect(screen.queryByText(/no pending rewards/i)).not.toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 active streams/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('boundary: a refresh keeps the current rewards on screen', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[oneReward]} rewardsLoading />);
    expect(streamList()).toBeInTheDocument();
    expect(screen.queryByText(/loading rewards/i)).not.toBeInTheDocument();
  });

  it('failure: shows an alert with the message and retries on click', async () => {
    const onRetryRewards = jest.fn();
    render(
      <RewardDashboard {...rewardProps} pendingRewards={[]} rewardsError="Horizon unreachable" onRetryRewards={onRetryRewards} />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Horizon unreachable');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await userEvent.setup().click(screen.getByRole('button', { name: /retry loading rewards/i }));
    expect(onRetryRewards).toHaveBeenCalledTimes(1);
  });

  it('failure: no panel says there are no rewards or shows a zero total', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[]} rewardsError="Horizon unreachable" />);
    expect(screen.queryByText(/no pending rewards/i)).not.toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 active streams/i)).not.toBeInTheDocument();
  });

  it.each([
    ['fail to load', { pendingRewards: [oneReward], rewardsError: 'Horizon unreachable' }],
    ['are loading', { pendingRewards: [], rewardsLoading: true }],
    ['are gone', { pendingRewards: [] }],
  ])('failure: a reward selected earlier cannot be claimed once the rewards %s', async (_label, next) => {
    const user = userEvent.setup();
    const { rerender } = render(<RewardDashboard {...rewardProps} pendingRewards={[oneReward]} />);
    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Claim Selected' })).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Claim & Convert' })[0]);
    expect(screen.getByRole('button', { name: /confirm & convert/i })).toBeInTheDocument();

    rerender(<RewardDashboard {...rewardProps} {...next} />);
    expect(streamList()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /claim|convert/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select All' })).toBeDisabled();

    // The selection is by row number, so it must not come back on a new list.
    rerender(<RewardDashboard {...rewardProps} pendingRewards={[oneReward]} />);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.queryByRole('button', { name: /confirm & convert/i })).not.toBeInTheDocument();
  });

  it('failure: earlier totals are not shown as current next to the alert', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[oneReward]} rewardsError="Horizon unreachable" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Horizon unreachable');
    expect(screen.queryByText('$100.00')).not.toBeInTheDocument();
    expect(screen.queryByText(/1 active stream/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('a refresh keeps a selected row only while it holds the same reward', async () => {
    const user = userEvent.setup();
    const onClaim = jest.fn().mockResolvedValue({});
    const second = { ...oneReward, token: 'CXLM', tokenSymbol: 'XLM' };
    const { rerender } = render(<RewardDashboard {...rewardProps} onClaim={onClaim} pendingRewards={[oneReward, second]} />);
    await user.click(screen.getByRole('button', { name: 'Select All' }));
    expect(screen.getByText('2 streams selected')).toBeInTheDocument();

    // New amounts for the same rewards: the selection stays.
    rerender(<RewardDashboard {...rewardProps} onClaim={onClaim} pendingRewards={[{ ...oneReward, usdValue: 101 }, second]} />);
    expect(screen.getByText('2 streams selected')).toBeInTheDocument();

    // The second reward is gone: only the first is still selected and claimed.
    rerender(<RewardDashboard {...rewardProps} onClaim={onClaim} pendingRewards={[oneReward]} />);
    expect(screen.getByText('1 stream selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Claim Selected' }));
    expect(onClaim).toHaveBeenCalledWith([0]);

    // Another reward takes the row: it was never selected.
    expect(screen.getByRole('checkbox')).toBeChecked();
    rerender(<RewardDashboard {...rewardProps} onClaim={onClaim} pendingRewards={[second]} />);
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('keeps one status region from loading to empty, so the change is announced', () => {
    const { rerender } = render(<RewardDashboard {...rewardProps} pendingRewards={[]} rewardsLoading />);
    const region = screen.getByRole('status');
    rerender(<RewardDashboard {...rewardProps} pendingRewards={[]} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(/no pending rewards/i);
  });

  it('failure: retry keeps keyboard focus in the panel', async () => {
    const { rerender } = render(
      <RewardDashboard {...rewardProps} pendingRewards={[]} rewardsError="Horizon unreachable" onRetryRewards={jest.fn()} />,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: /retry loading rewards/i }));
    rerender(<RewardDashboard {...rewardProps} pendingRewards={[]} rewardsLoading />);
    expect(screen.getByRole('heading', { name: 'Pending Rewards by Stream' })).toHaveFocus();
  });

  it('failure: omits the retry button when no handler is given', () => {
    render(<RewardDashboard {...rewardProps} pendingRewards={[]} rewardsError="Horizon unreachable" />);
    expect(screen.queryByRole('button', { name: /retry loading rewards/i })).not.toBeInTheDocument();
  });
});

describe('YieldVaultCard vault panel', () => {
  beforeEach(() => mockUseYieldVault.mockReset());

  // The real hook builds a contract client from the address, and that throws for an empty one.
  it.each(['', '   '])('boundary: vault address "%s" shows the empty state without calling the vault hook', (vaultAddress) => {
    render(<YieldVaultCard vaultAddress={vaultAddress} userAddress="GUSER" />);
    expect(screen.getByRole('status')).toHaveTextContent(/no vault selected/i);
    expect(mockUseYieldVault).not.toHaveBeenCalled();
  });

  it('boundary: choosing a vault later loads it', () => {
    mockUseYieldVault.mockReturnValue(hookState({ error: 'RPC down' }));
    const { rerender } = render(<YieldVaultCard vaultAddress="" userAddress="GUSER" />);
    rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" />);
    expect(screen.queryByText(/no vault selected/i)).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('RPC down');
  });

  it('failure: a failed load shows an alert and retry calls refresh', async () => {
    const refresh = jest.fn();
    mockUseYieldVault.mockReturnValue(hookState({ error: 'RPC down', refresh }));
    render(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" />);

    expect(screen.getByRole('alert')).toHaveTextContent('RPC down');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('failure: retry keeps keyboard focus in the panel while it loads', async () => {
    mockUseYieldVault.mockReturnValue(hookState({ error: 'RPC down' }));
    const { rerender } = render(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    mockUseYieldVault.mockReturnValue(hookState({ loading: true }));
    rerender(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" />);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Yield vault' })).toHaveFocus();
  });

  it('boundary: spaces around a vault address are removed before it is used', () => {
    mockUseYieldVault.mockReturnValue(hookState({ error: 'RPC down' }));
    render(<YieldVaultCard vaultAddress=" CVAULT " userAddress="GUSER" />);
    expect(mockUseYieldVault).toHaveBeenCalledWith(expect.objectContaining({ vaultAddress: 'CVAULT' }));
  });

  it('normal: loaded vault data shows no empty state', () => {
    mockUseYieldVault.mockReturnValue(
      hookState({
        vaultInfo: { feeRate: 100 },
        vaultMetrics: { apy: 500, tvl: 5000000n, totalShares: 1000n },
      }),
    );
    render(<YieldVaultCard vaultAddress="CVAULT" userAddress="GUSER" />);
    expect(screen.getByText('Performance snapshots')).toBeInTheDocument();
    expect(screen.queryByText(/no vault selected/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
