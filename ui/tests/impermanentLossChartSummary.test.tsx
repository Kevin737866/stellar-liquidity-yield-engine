import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The chart height comes from the browser layout, which jsdom does not have.
// Give recharts a fixed size instead.
jest.mock('recharts', () => {
  const actual = jest.requireActual('recharts');
  const React = require('react');
  // Draw lines and areas at once so their final attributes can be read.
  actual.Line.defaultProps = { ...actual.Line.defaultProps, isAnimationActive: false };
  actual.Area.defaultProps = { ...actual.Area.defaultProps, isAnimationActive: false };
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement }) =>
      React.cloneElement(children, { width: 800, height: 400 }),
  };
});

// A small stand-in for the SDK calculator: loss grows with distance from the start ratio.
// next/jest turns the tsconfig path alias for the SDK into a relative path, so mock that path.
jest.mock(
  '../../sdk/src',
  () => ({
    YieldCalculator: {
      calculateImpermanentLoss: (initial: number, current: number) => ({
        initialPriceRatio: initial,
        currentPriceRatio: current,
        ilPercent: -Math.abs(current - initial) * 2,
      }),
      calculateImpermanentLossBreakdown: (initial: number, current: number, closed: number[] = []) => ({
        initialPriceRatio: initial,
        currentPriceRatio: current,
        openPriceRatio: closed.length ? closed[closed.length - 1] : initial,
        realizedIlPercent: closed.reduce((total, ratio, index) => total - Math.abs(ratio - (index ? closed[index - 1] : initial)) * 2, 0),
        unrealizedIlPercent: -Math.abs(current - (closed.length ? closed[closed.length - 1] : initial)) * 2,
        totalIlPercent: -Math.abs(current - (closed.length ? closed[closed.length - 1] : initial)) * 2,
        closedPriceRatios: closed,
        skippedPriceRatios: [],
        timeElapsed: 0,
      }),
      simulateImpermanentLoss: jest.fn(),
      computeHistoricalImpermanentLoss: jest.fn(),
    },
  }),
  { virtual: true },
);

import { ImpermanentLossChart, IL_AREA_SERIES, IL_SERIES } from '@/components/ImpermanentLossChart';

describe('ImpermanentLossChart text summaries', () => {
  it('gives each line a different dash pattern and dot shape', () => {
    const dashes = Object.values(IL_SERIES).map((s) => s.dash);
    expect(new Set(dashes).size).toBe(dashes.length);
    const areaDashes = Object.values(IL_AREA_SERIES).map((s) => s.dash);
    expect(new Set(areaDashes).size).toBe(areaDashes.length);
  });

  it('renders three lines with distinct strokeDasharray and a legend naming each', async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpermanentLossChart />);
    await user.click(screen.getByRole('tab', { name: 'IL Chart' }));

    const readDashes = () =>
      Array.from(container.querySelectorAll('path.recharts-line-curve')).map((p) =>
        p.getAttribute('stroke-dasharray'),
      );
    expect(readDashes()).toEqual(Object.values(IL_SERIES).map((s) => s.dash));
    expect(new Set(readDashes()).size).toBe(3);

    const legend = container.querySelector('.recharts-legend-wrapper') as HTMLElement;
    for (const series of Object.values(IL_SERIES)) {
      expect(within(legend).getByText(series.name)).toBeInTheDocument();
    }
  });

  it('draws legend icons with each line dash pattern, not color swatches', async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpermanentLossChart />);
    await user.click(screen.getByRole('tab', { name: 'IL Chart' }));

    const icons = Array.from(container.querySelectorAll('.recharts-legend-item line.recharts-legend-icon'));
    expect(icons.map((i) => i.getAttribute('stroke-dasharray'))).toEqual(
      Object.values(IL_SERIES).map((s) => s.dash),
    );
  });

  it('draws the two area outlines with distinct dash patterns and no dots', async () => {
    const user = userEvent.setup();
    const { container } = render(<ImpermanentLossChart initialPriceRatio={1} currentPriceRatio={2} />);
    await user.click(screen.getByRole('tab', { name: /timeline/i }));

    const curves = Array.from(container.querySelectorAll('path.recharts-area-curve'));
    expect(curves.map((c) => c.getAttribute('stroke-dasharray'))).toEqual(
      Object.values(IL_AREA_SERIES).map((s) => s.dash),
    );
    expect(container.querySelectorAll('.recharts-area-dots')).toHaveLength(0);
    const icons = Array.from(container.querySelectorAll('.recharts-legend-item line.recharts-legend-icon'));
    expect(icons.map((i) => i.getAttribute('stroke-dasharray'))).toEqual(
      Object.values(IL_AREA_SERIES).map((s) => s.dash),
    );
  });

  it('shows a visible summary and table for the price-ratio chart, wired with aria-describedby', async () => {
    const user = userEvent.setup();
    render(<ImpermanentLossChart />);
    await user.click(screen.getByRole('tab', { name: 'IL Chart' }));

    const chart = screen.getByRole('img', { name: /line chart of impermanent loss/i });
    const summary = document.getElementById(chart.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(summary).toBeVisible();
    expect(summary).toHaveTextContent('Impermanent loss changed from');
    expect(summary).toHaveTextContent('Hold strategy value stayed at 100.00%');
    expect(summary).not.toHaveTextContent(/Impermanent loss (rose|fell)/);

    const table = screen.getByRole('table', { name: /by price ratio/i });
    expect(within(table).getAllByRole('columnheader')).toHaveLength(4);
    expect(within(table).getAllByRole('rowheader').length).toBeGreaterThan(20);
  });

  it('shows a visible summary and table for the timeline chart', async () => {
    const user = userEvent.setup();
    render(<ImpermanentLossChart initialPriceRatio={1} currentPriceRatio={2} />);
    await user.click(screen.getByRole('tab', { name: /timeline/i }));

    const chart = screen.getByRole('img', { name: /area chart/i });
    const summary = document.getElementById(chart.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(summary).toHaveTextContent('Impermanent loss changed from 0.00% at day 0');
    expect(summary).toHaveTextContent('Cumulative effect');
    expect(screen.getByRole('table', { name: /by day/i })).toBeInTheDocument();
  });
});
