/**
 * Plain-text chart summaries.
 *
 * Charts must not depend on color alone, so every chart gets a sentence or two
 * built from the same data it draws. These helpers are pure (no React) so they
 * can be tested directly and reused by any chart.
 */

export interface TrendPoint {
  x: string;
  y: number;
}

export interface ShareItem {
  name: string;
  value: number;
}

export interface ShareRow {
  /** Position of this item in the input array. */
  index: number;
  name: string;
  value: number;
  /** Whole percent. All rows of one result add up to exactly 100. */
  percent: number;
}

export interface SummarizeTrendInput {
  label: string;
  points: TrendPoint[];
  format: (value: number) => string;
  /** Word between a value and its x label, for example "on" for days. Defaults to "at". */
  at?: string;
  /**
   * Use "changed from X to Y" instead of "rose" or "fell". For values where up
   * or down is not good or bad in the usual way, such as negative losses.
   */
  neutral?: boolean;
}

export interface SummarizeSharesInput {
  label: string;
  items: ShareItem[];
}

function skippedNote(skipped: number): string {
  if (skipped <= 0) return '';
  return skipped === 1 ? ' 1 value could not be shown.' : ` ${skipped} values could not be shown.`;
}

function noData(label: string, skipped: number): string {
  return `No data available for ${label}.${skippedNote(skipped)}`;
}

/** Remove the minus sign from a formatted zero, so "-0.00%" reads "0.00%". */
function withoutNegativeZero(text: string): string {
  return text.replace(/(^|[^\d.])-(?=0(?:\.0*)?(?![\d.]))/g, '$1');
}

/**
 * Describe a series over time or another ordered axis: start, end, direction,
 * highest and lowest. Points whose y value is not a finite number are skipped
 * and counted. On ties the first point wins for both highest and lowest.
 *
 * Wording is decided on the formatted text, not the raw numbers: two values
 * that the reader sees as the same number are never described as different.
 */
export function summarizeTrend({
  label,
  points,
  format,
  at = 'at',
  neutral = false,
}: SummarizeTrendInput): string {
  const show = (value: number) => withoutNegativeZero(format(value));
  const valid = points.filter((point) => Number.isFinite(point.y));
  const skipped = points.length - valid.length;

  if (valid.length === 0) return noData(label, skipped);

  if (valid.length === 1) {
    const only = valid[0];
    return `${label} has one value: ${show(only.y)} ${at} ${only.x}.${skippedNote(skipped)}`;
  }

  const first = valid[0];
  const last = valid[valid.length - 1];
  let high = first;
  let low = first;
  for (const point of valid) {
    if (point.y > high.y) high = point;
    if (point.y < low.y) low = point;
  }

  const startText = show(first.y);
  const endText = show(last.y);
  const highText = show(high.y);
  const lowText = show(low.y);
  const endsMatch = startText === endText;
  const rangeMatches = highText === lowText;

  const highLow = ` The highest value was ${highText} ${at} ${high.x} and the lowest was ${lowText} ${at} ${low.x}.`;

  let text: string;
  if (endsMatch && rangeMatches) {
    text = `${label} stayed at ${startText} from ${first.x} to ${last.x}.`;
  } else if (endsMatch) {
    text = `${label} started and ended at ${startText} (${first.x} to ${last.x}).${highLow}`;
  } else {
    const verb = neutral ? 'changed' : last.y > first.y ? 'rose' : 'fell';
    text = `${label} ${verb} from ${startText} ${at} ${first.x} to ${endText} ${at} ${last.x}.`;
    if (!rangeMatches) text += highLow;
  }

  return `${text}${skippedNote(skipped)}`;
}

/**
 * Turn items into whole-percent shares of their total, largest first.
 * Negative and non-finite values are skipped and counted.
 *
 * Rounding rule (largest remainder): every share is rounded down to a whole
 * percent, then the missing points are given one each to the shares with the
 * biggest dropped fraction (earlier item wins a tie). The shares therefore add
 * up to exactly 100 and the text never claims a total above 100%, which plain
 * rounding can do (for example three shares of 33.5%).
 */
export function computeShares(items: ShareItem[]): { rows: ShareRow[]; skipped: number } {
  const valid = items
    .map((item, index) => ({ ...item, index }))
    .filter((item) => Number.isFinite(item.value) && item.value >= 0);
  const skipped = items.length - valid.length;
  const total = valid.reduce((sum, item) => sum + item.value, 0);

  if (valid.length === 0 || !(total > 0) || !Number.isFinite(total)) {
    return { rows: [], skipped };
  }

  // Array.prototype.sort is stable, so equal values keep their input order.
  const sorted = [...valid].sort((a, b) => b.value - a.value);
  const exact = sorted.map((item) => (item.value / total) * 100);
  const floors = exact.map((value) => Math.floor(value));
  let missing = 100 - floors.reduce((sum, value) => sum + value, 0);

  const order = exact
    .map((value, index) => ({ index, remainder: value - floors[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let i = 0; missing > 0 && order.length > 0; i = (i + 1) % order.length) {
    floors[order[i].index] += 1;
    missing -= 1;
  }

  return {
    rows: sorted.map((item, i) => ({ index: item.index, name: item.name, value: item.value, percent: floors[i] })),
    skipped,
  };
}

/** Describe how a total splits between named items, largest first. */
export function summarizeShares({ label, items }: SummarizeSharesInput): string {
  const { rows, skipped } = computeShares(items);

  if (rows.length === 0) return noData(label, skipped);

  if (rows.length === 1) {
    return `${label}: ${rows[0].name} is the only item, at 100%.${skippedNote(skipped)}`;
  }

  const list = rows.map((row) => `${row.name} ${row.percent}%`).join(', ');
  return `${label}: ${rows[0].name} is the largest share at ${rows[0].percent}%. Shares: ${list}.${skippedNote(skipped)}`;
}

export interface TokenShareInput {
  name: string;
  value: number;
  usdValue: number;
}

export interface TokenShareView {
  summary: string;
  /** Whole percent for each input entry, by input position (0 for skipped entries). */
  percents: number[];
  /** Largest first, with the percent and the USD value kept with each entry. */
  rows: Array<{ index: number; name: string; value: number; usdValue: number; percent: number }>;
}

/**
 * Everything a share chart (such as the rewards pie) needs to show its data as
 * text. Works per entry, not per name, because one token symbol can appear in
 * more than one entry.
 */
export function buildTokenShareView(label: string, entries: TokenShareInput[]): TokenShareView {
  const items = entries.map((entry) => ({ name: entry.name, value: entry.value }));
  const { rows } = computeShares(items);
  const percents = entries.map(() => 0);
  for (const row of rows) percents[row.index] = row.percent;
  return {
    summary: summarizeShares({ label, items }),
    percents,
    rows: rows.map((row) => ({ ...row, usdValue: entries[row.index].usdValue })),
  };
}
