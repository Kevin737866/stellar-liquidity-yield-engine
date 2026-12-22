# Dashboard Chart Summaries

The four dashboard charts listed below each have a text summary and a data table, so its meaning does not depend on color or on seeing the drawing.

## What users get

- A visible sentence or two under the chart that states the main result.
- A screen-reader data table (`<caption>`, column headers, row headers) with every value the chart draws.
- A chart wrapper with `role="img"`, a short name, and `aria-describedby` pointing at the summary. For the yield chart the name is built from the data (for example "Bar chart of net APY from 6.8% on Monday to 8.4% on Sunday.").
- Because the summary is both visible and the chart's description, a screen reader can read it twice in browse mode. This is expected.
- Series that differ by more than color: each line and area outline has its own dash pattern, lines also have their own dot shape, and the legend icons draw the dash pattern.

## Which charts

| Chart | File | What it shows |
|---|---|---|
| Yield trend (bars) | `ui/src/components/Dashboard.tsx` | Net APY by day. Name and summary come from `yieldTrend`. |
| Impermanent loss by price ratio (lines) | `ui/src/components/ImpermanentLossChart.tsx` | Three lines: loss (dash-dot, circles), LP value (long dash, squares), hold value (short dash, triangles). Their summaries say "changed from" because losses are negative numbers. |
| Impermanent loss over time (areas) | `ui/src/components/ImpermanentLossChart.tsx` | Two areas with different outline dashes. |
| Rewards by token (pie) | `ui/src/components/RewardDashboard.tsx` | Slice and legend text show token name and whole percent. Two rewards with the same symbol stay separate entries. Each list row already shows the token symbol next to its color. |

## Summary rules

Code: `ui/src/lib/chartSummary.ts` (pure functions, no React).

`summarizeTrend({ label, points, format, at? })`:

- Gives start and end values with their x labels, and says the series rose, fell, or stayed at one value. With `neutral: true` it says "changed from" instead of rose or fell.
- Decides the wording on the formatted text: values that look the same after formatting count as equal. If start and end look the same but the series varies, it says "started and ended at X" and still names the highest and lowest. A formatted negative zero ("-0.00%") shows as "0.00%".
- Adds the highest and lowest points with their x labels. On ties the first point wins. This sentence is skipped when they look the same.
- Skips values that are not finite numbers (`NaN`, `Infinity`) and adds "N values could not be shown."
- One point: "<label> has one value: ...".
- No usable points: "No data available for <label>."

`summarizeShares({ label, items })` and `computeShares(items)`:

- Shows each item as a whole percent of the total, largest first, and names the largest. Equal values keep input order.
- Skips negative and non-finite values and counts them.
- Total of 0 or no items: "No data available for <label>." One item: 100%.
- Rounding: each share is rounded down, then the missing points go to the shares with the largest dropped fraction. The shares add up to exactly 100, so rounding never shows a total above 100%.

`buildTokenShareView(label, entries)` wraps the share rules for the rewards pie. It works per entry (not per token name) and returns the summary, a percent for each input entry, and table rows.

Shares are based on the same values the chart draws. In the rewards pie these are token amounts, as before.

## Add it to a new chart

1. Build the summary text with `summarizeTrend` or `summarizeShares` from the same data array the chart uses.
2. Create an id with `useId()`.
3. Put `role="img"`, an `aria-label` built from the data, and `aria-describedby={id}` on the chart wrapper. Keep the summary outside the wrapper so it stays readable.
4. Render `<ChartSummary id={id} summary={text} table={{ caption, headers, rows }} />` from `ui/src/components/ui/chart-summary.tsx` next to the chart.
5. If the chart has several series, give each a different `strokeDasharray` and dot shape, and put the look in the series name.

No new configuration or operational steps are needed.

## Tests

From `ui/`:

```bash
npx jest tests/chartSummary.test.ts tests/chartSummaryComponent.test.tsx \
  tests/dashboardChartSummary.test.tsx tests/impermanentLossChartSummary.test.tsx \
  tests/rewardDashboardChartSummary.test.tsx
```

- `chartSummary.test.ts`: summary rules, edge cases, rounding.
- `chartSummaryComponent.test.tsx`: visible text, table, `aria-describedby`.
- `dashboardChartSummary.test.tsx`: yield summary and chart name match the data.
- `impermanentLossChartSummary.test.tsx`: summaries, tables, distinct dash patterns on lines, areas and legend icons (the SDK module and the chart container size are mocked).
- `rewardDashboardChartSummary.test.tsx`: pie summary, chart name, table, and slice and legend text, including two entries with one symbol (`react-icons/fa`, which is not installed, is stubbed).
