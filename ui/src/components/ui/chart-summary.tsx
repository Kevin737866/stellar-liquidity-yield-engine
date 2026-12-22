import * as React from 'react';

export interface ChartSummaryRow {
  /** Row header, for example the day or token name. */
  header: string;
  /** One cell per value column. */
  cells: string[];
}

export interface ChartSummaryTable {
  caption: string;
  /** Header for the row-header column, then one per value column. */
  headers: string[];
  rows: ChartSummaryRow[];
}

export interface ChartSummaryProps extends Omit<React.HTMLAttributes<HTMLParagraphElement>, 'id'> {
  /** Id for the visible summary. Point the chart wrapper's `aria-describedby` at it. */
  id: string;
  /** Text from `summarizeTrend` or `summarizeShares`. */
  summary: string;
  /** Optional screen-reader table built from the same data as the chart. */
  table?: ChartSummaryTable;
}

/**
 * Visible text summary of a chart, plus an optional screen-reader data table.
 * Render it next to the chart and set `aria-describedby={id}` on the chart.
 */
export function ChartSummary({ id, summary, table, className, ...props }: ChartSummaryProps) {
  return (
    <>
      <p id={id} className={['mt-3 text-sm text-slate-700', className].filter(Boolean).join(' ')} {...props}>
        {summary}
      </p>
      {table ? (
        <table className="sr-only">
          <caption>{table.caption}</caption>
          <thead>
            <tr>
              {table.headers.map((header, index) => (
                <th key={`${header}-${index}`} scope="col">
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => (
              <tr key={`${row.header}-${rowIndex}`}>
                <th scope="row">{row.header}</th>
                {row.cells.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}
