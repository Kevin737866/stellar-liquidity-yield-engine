import { render, screen, within } from '@testing-library/react';

// Same fixed-size container as the impermanent loss test; jsdom has no layout.
jest.mock('recharts', () => {
  const actual = jest.requireActual('recharts');
  const React = require('react');
  actual.Pie.defaultProps = { ...actual.Pie.defaultProps, isAnimationActive: false };
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 600, height: 250 }),
  };
});

// react-icons is not installed in this workspace; stand in plain icons.
jest.mock(
  'react-icons/fa',
  () =>
    new Proxy(
      { __esModule: true },
      {
        get: (target, key) =>
          key in target ? (target as Record<string | symbol, unknown>)[key] : () => null,
      },
    ),
  { virtual: true },
);

import { RewardDashboard } from '@/components/RewardDashboard';

const reward = (tokenSymbol: string, amountNormalized: number, usdValue: number) => ({
  token: `${tokenSymbol}-${amountNormalized}`,
  tokenSymbol,
  amount: String(amountNormalized * 1e7),
  amountNormalized,
  usdValue,
  priceUsd: usdValue / amountNormalized,
});

function renderDashboard(pendingRewards: ReturnType<typeof reward>[]) {
  const never = () => Promise.reject(new Error('not used'));
  return render(
    <RewardDashboard
      user="GUSER"
      vault="VAULT"
      rewardStreams={[]}
      pendingRewards={pendingRewards}
      onClaim={never}
      onSetAutoCompound={never}
      onClaimAndConvert={never}
      onEmergencyWithdraw={never}
      horizonServer={{}}
      networkPassphrase="Test"
    />,
  );
}

describe('RewardDashboard pie summary', () => {
  it('shows the summary, names the chart, and lists a table and slice and legend text with percents', () => {
    const { container } = renderDashboard([
      reward('XLM', 50, 5),
      reward('USDC', 30, 30),
      reward('AQUA', 20, 1),
    ]);

    const chart = screen.getByRole('img', { name: /donut chart of pending rewards/i });
    const summary = document.getElementById(chart.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(summary).toBeVisible();
    expect(summary).toHaveTextContent(
      'Reward distribution: XLM is the largest share at 50%. Shares: XLM 50%, USDC 30%, AQUA 20%.',
    );

    const table = screen.getByRole('table', { name: 'Pending rewards by token' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Token', 'Share', 'Amount', 'Value',
    ]);
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['XLM', 'USDC', 'AQUA']);
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('50%');

    const sliceLabels = Array.from(container.querySelectorAll('.recharts-pie-labels text')).map((t) => t.textContent);
    expect(sliceLabels).toEqual(['XLM 50%', 'USDC 30%', 'AQUA 20%']);
    const legend = container.querySelector('.recharts-legend-wrapper') as HTMLElement;
    expect(legend).toHaveTextContent('XLM 50%');
    expect(legend).toHaveTextContent('USDC 30%');
    expect(legend).toHaveTextContent('AQUA 20%');
  });

  it('keeps two entries with the same token symbol apart', () => {
    const { container } = renderDashboard([reward('XLM', 30, 3), reward('USDC', 10, 10), reward('XLM', 60, 6)]);

    const sliceLabels = Array.from(container.querySelectorAll('.recharts-pie-labels text')).map((t) => t.textContent);
    expect(sliceLabels).toEqual(['XLM 30%', 'USDC 10%', 'XLM 60%']);

    const table = screen.getByRole('table', { name: 'Pending rewards by token' });
    const bodyRows = within(table).getAllByRole('row').slice(1);
    expect(bodyRows).toHaveLength(3);
    expect(bodyRows[0]).toHaveTextContent(/XLM60%/);
    expect(bodyRows[1]).toHaveTextContent(/XLM30%/);
    expect(bodyRows[0]).toHaveTextContent('$6.00');
    expect(bodyRows[1]).toHaveTextContent('$3.00');
  });

  it('shows the empty state and no chart summary when nothing is pending', () => {
    renderDashboard([]);
    expect(screen.getByText('No pending rewards')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Pending rewards by token' })).not.toBeInTheDocument();
  });
});
