import { render, screen, within } from '@testing-library/react';
import { Dashboard } from '@/components/Dashboard';

describe('dashboard yield trend summary', () => {
  it('shows a visible summary that matches the chart data', () => {
    render(<Dashboard />);
    const summary = screen.getByText(/^Net APY rose from 6\.8% on Monday to 8\.4% on Sunday\./);
    expect(summary).toBeVisible();
    expect(summary).toHaveTextContent(
      'The highest value was 8.4% on Sunday and the lowest was 6.8% on Monday.',
    );
  });

  it('names the chart from the data and describes it with the summary', () => {
    render(<Dashboard />);
    const chart = screen.getByRole('img', { name: /bar chart of net apy/i });
    expect(chart).toHaveAccessibleName('Bar chart of net APY from 6.8% on Monday to 8.4% on Sunday.');
    const describedBy = chart.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent(/^Net APY rose from/);
  });

  it('keeps a data table with one row per day', () => {
    render(<Dashboard />);
    const table = screen.getByRole('table', { name: 'Net APY by day' });
    expect(within(table).getAllByRole('rowheader').map((h) => h.textContent)).toEqual([
      'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun',
    ]);
    expect(within(table).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      '6.8%', '7.1%', '7.4%', '7.2%', '7.9%', '8.2%', '8.4%',
    ]);
  });
});
