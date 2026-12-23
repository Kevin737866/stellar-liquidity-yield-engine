import { render, screen, within } from '@testing-library/react';
import { ChartSummary } from '@/components/ui/chart-summary';

const table = {
  caption: 'Net APY by day',
  headers: ['Day', 'Net APY'],
  rows: [
    { header: 'Mon', cells: ['6.8%'] },
    { header: 'Tue', cells: ['7.1%'] },
  ],
};

describe('ChartSummary', () => {
  it('shows the summary as visible text with the given id', () => {
    render(<ChartSummary id="sum-1" summary="Net APY rose from 6.8% to 7.1%." />);
    const text = screen.getByText('Net APY rose from 6.8% to 7.1%.');
    expect(text.tagName).toBe('P');
    expect(text).toHaveAttribute('id', 'sum-1');
    expect(text).not.toHaveClass('sr-only');
  });

  it('renders no table when none is given', () => {
    render(<ChartSummary id="sum-1" summary="Text." />);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('renders a screen-reader table with caption, column headers and row headers', () => {
    render(<ChartSummary id="sum-1" summary="Text." table={table} />);
    const grid = screen.getByRole('table', { name: 'Net APY by day' });
    expect(grid).toHaveClass('sr-only');
    expect(within(grid).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Day', 'Net APY']);
    const rowHeaders = within(grid).getAllByRole('rowheader');
    expect(rowHeaders.map((h) => h.textContent)).toEqual(['Mon', 'Tue']);
    expect(within(grid).getAllByRole('cell').map((c) => c.textContent)).toEqual(['6.8%', '7.1%']);
  });

  it('lets a chart wrapper point at the summary with aria-describedby', () => {
    render(
      <>
        <div role="img" aria-label="Chart" aria-describedby="sum-1" />
        <ChartSummary id="sum-1" summary="Net APY rose." />
      </>,
    );
    expect(screen.getByRole('img', { name: 'Chart' })).toHaveAccessibleDescription('Net APY rose.');
  });

  it('passes extra props to the summary paragraph', () => {
    render(<ChartSummary id="sum-1" summary="Text." className="extra" />);
    expect(screen.getByText('Text.')).toHaveClass('extra');
  });
});
