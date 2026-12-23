import { buildTokenShareView, computeShares, summarizeShares, summarizeTrend } from '@/lib/chartSummary';

const pct = (n: number) => `${n}%`;
const pts = (ys: number[]) => ys.map((y, i) => ({ x: `d${i + 1}`, y }));

describe('summarizeTrend', () => {
  it('describes a rising series with start, end, highest and lowest', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([1, 3, 2, 5]), format: pct })).toBe(
      'APY rose from 1% at d1 to 5% at d4. The highest value was 5% at d4 and the lowest was 1% at d1.',
    );
  });

  it('describes a falling series', () => {
    const text = summarizeTrend({ label: 'APY', points: pts([5, 4, 1]), format: pct });
    expect(text).toContain('APY fell from 5% at d1 to 1% at d3.');
    expect(text).toContain('highest value was 5% at d1');
    expect(text).toContain('lowest was 1% at d3');
  });

  it('says a flat series stayed at one value', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([4, 4, 4]), format: pct })).toBe(
      'APY stayed at 4% from d1 to d3.',
    );
  });

  it('says a varied series that ends where it started "started and ended at" and names the peak', () => {
    const text = summarizeTrend({ label: 'APY', points: pts([2, 9, 2]), format: pct });
    expect(text).toBe(
      'APY started and ended at 2% (d1 to d3). The highest value was 9% at d2 and the lowest was 2% at d1.',
    );
    expect(text).not.toContain('stayed at');
  });

  it('treats values that format the same as flat', () => {
    const two = (n: number) => `${n.toFixed(2)}%`;
    expect(summarizeTrend({ label: 'L', points: pts([0.001, 0.004]), format: two })).toBe(
      'L stayed at 0.00% from d1 to d2.',
    );
  });

  it('keeps differences that show in the formatted text', () => {
    const two = (n: number) => `${n.toFixed(2)}%`;
    const text = summarizeTrend({ label: 'L', points: pts([0.001, 0.02]), format: two });
    expect(text).toBe(
      'L rose from 0.00% at d1 to 0.02% at d2. The highest value was 0.02% at d2 and the lowest was 0.00% at d1.',
    );
  });

  it('omits the highest and lowest sentence when they format the same', () => {
    const two = (n: number) => `${n.toFixed(2)}%`;
    const text = summarizeTrend({ label: 'L', points: pts([1.001, 1.004, 1.003]), format: two });
    expect(text).toBe('L stayed at 1.00% from d1 to d3.');
  });

  it('shows a formatted negative zero without the minus sign', () => {
    const two = (n: number) => `${n.toFixed(2)}%`;
    expect(two(-0.001)).toBe('-0.00%');
    const text = summarizeTrend({ label: 'L', points: pts([-0.001, -5]), format: two });
    expect(text).toContain('from 0.00% at d1');
    expect(text).not.toContain('-0.00');
    expect(summarizeTrend({ label: 'L', points: pts([-0.001]), format: two })).toBe('L has one value: 0.00% at d1.');
    expect(summarizeTrend({ label: 'L', points: pts([-0.5, -0.4]), format: two })).toContain('-0.50%');
  });

  it('uses neutral wording when asked', () => {
    const two = (n: number) => `${n.toFixed(2)}%`;
    const text = summarizeTrend({ label: 'Loss', points: pts([-5, -1]), format: two, neutral: true });
    expect(text).toContain('Loss changed from -5.00% at d1 to -1.00% at d2.');
    expect(text).not.toMatch(/rose|fell/);
    const down = summarizeTrend({ label: 'Loss', points: pts([-1, -5]), format: two, neutral: true });
    expect(down).toContain('Loss changed from -1.00%');
  });

  it('uses a custom word before the x label', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([1, 2]), format: pct, at: 'on' })).toBe(
      'APY rose from 1% on d1 to 2% on d2. The highest value was 2% on d2 and the lowest was 1% on d1.',
    );
    expect(summarizeTrend({ label: 'APY', points: pts([1]), format: pct, at: 'on' })).toBe('APY has one value: 1% on d1.');
  });

  it('handles one point', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([7]), format: pct })).toBe('APY has one value: 7% at d1.');
  });

  it('handles empty input', () => {
    expect(summarizeTrend({ label: 'APY', points: [], format: pct })).toBe('No data available for APY.');
  });

  it('handles all-invalid input and counts the skipped values', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([NaN, Infinity]), format: pct })).toBe(
      'No data available for APY. 2 values could not be shown.',
    );
  });

  it('skips NaN and Infinity values and counts them', () => {
    const text = summarizeTrend({ label: 'APY', points: pts([1, NaN, 3, -Infinity, Infinity]), format: pct });
    expect(text).toContain('rose from 1% at d1 to 3% at d3.');
    expect(text.endsWith(' 3 values could not be shown.')).toBe(true);
  });

  it('uses singular wording for one skipped value', () => {
    const text = summarizeTrend({ label: 'APY', points: pts([1, NaN, 3]), format: pct });
    expect(text.endsWith(' 1 value could not be shown.')).toBe(true);
  });

  it('keeps the skipped count for a single remaining point', () => {
    expect(summarizeTrend({ label: 'APY', points: pts([NaN, 2]), format: pct })).toBe(
      'APY has one value: 2% at d2. 1 value could not be shown.',
    );
  });

  it('names the first point on ties for highest and lowest', () => {
    const text = summarizeTrend({ label: 'APY', points: pts([3, 9, 1, 9, 1, 5]), format: pct });
    expect(text).toContain('highest value was 9% at d2');
    expect(text).toContain('lowest was 1% at d3');
  });

  it('uses the custom format for every value', () => {
    const text = summarizeTrend({
      label: 'Price',
      points: pts([1, 2]),
      format: (n) => `$${n.toFixed(2)}`,
    });
    expect(text).toBe('Price rose from $1.00 at d1 to $2.00 at d2. The highest value was $2.00 at d2 and the lowest was $1.00 at d1.');
  });

  it('handles negative values', () => {
    const text = summarizeTrend({ label: 'Loss', points: pts([-1, -3]), format: pct });
    expect(text).toContain('Loss fell from -1% at d1 to -3% at d2.');
  });
});

describe('summarizeShares', () => {
  it('lists shares largest first and names the largest', () => {
    expect(
      summarizeShares({
        label: 'Rewards',
        items: [
          { name: 'B', value: 30 },
          { name: 'A', value: 50 },
          { name: 'C', value: 20 },
        ],
      }),
    ).toBe('Rewards: A is the largest share at 50%. Shares: A 50%, B 30%, C 20%.');
  });

  it('handles empty input', () => {
    expect(summarizeShares({ label: 'Rewards', items: [] })).toBe('No data available for Rewards.');
  });

  it('handles a zero total', () => {
    expect(
      summarizeShares({
        label: 'Rewards',
        items: [
          { name: 'A', value: 0 },
          { name: 'B', value: 0 },
        ],
      }),
    ).toBe('No data available for Rewards.');
  });

  it('skips negative and non-finite values and counts them', () => {
    const text = summarizeShares({
      label: 'Rewards',
      items: [
        { name: 'A', value: 10 },
        { name: 'B', value: -5 },
        { name: 'C', value: NaN },
        { name: 'D', value: Infinity },
        { name: 'E', value: 10 },
      ],
    });
    expect(text).toContain('Shares: A 50%, E 50%.');
    expect(text.endsWith(' 3 values could not be shown.')).toBe(true);
  });

  it('reports no data when every value is invalid', () => {
    expect(summarizeShares({ label: 'Rewards', items: [{ name: 'A', value: -1 }] })).toBe(
      'No data available for Rewards. 1 value could not be shown.',
    );
  });

  it('shows one item as 100%', () => {
    expect(summarizeShares({ label: 'Rewards', items: [{ name: 'A', value: 3 }] })).toBe(
      'Rewards: A is the only item, at 100%.',
    );
  });

  it('keeps zero-value items at 0%', () => {
    const { rows } = computeShares([
      { name: 'A', value: 5 },
      { name: 'B', value: 0 },
    ]);
    expect(rows.map((r) => [r.name, r.percent])).toEqual([
      ['A', 100],
      ['B', 0],
    ]);
  });

  it('never lets rounded shares add up to more than 100', () => {
    // Plain rounding gives 34 + 34 + 34 = 102 here.
    const thirds = computeShares([
      { name: 'A', value: 1 },
      { name: 'B', value: 1 },
      { name: 'C', value: 1 },
    ]);
    expect(thirds.rows.reduce((s, r) => s + r.percent, 0)).toBe(100);

    // Plain rounding gives 17 x 6 = 102 here (16.67 rounds to 17).
    const sixths = computeShares(Array.from({ length: 6 }, (_, i) => ({ name: `T${i}`, value: 1 })));
    expect(sixths.rows.reduce((s, r) => s + r.percent, 0)).toBe(100);

    // 33.5 + 33.5 + 33 rounds to 34 + 34 + 33 = 101.
    const half = computeShares([
      { name: 'A', value: 67 },
      { name: 'B', value: 67 },
      { name: 'C', value: 66 },
    ]);
    expect(half.rows.reduce((s, r) => s + r.percent, 0)).toBe(100);
  });

  it('sums to 100 for many random splits', () => {
    let seed = 12345;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let run = 0; run < 200; run += 1) {
      const items = Array.from({ length: 1 + Math.floor(next() * 12) }, (_, i) => ({
        name: `T${i}`,
        value: next() * 1000 + 0.001,
      }));
      const total = computeShares(items).rows.reduce((s, r) => s + r.percent, 0);
      expect(total).toBe(100);
    }
  });

  it('keeps input order for equal values', () => {
    const { rows } = computeShares([
      { name: 'A', value: 1 },
      { name: 'B', value: 1 },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['A', 'B']);
    expect(rows.map((r) => r.percent)).toEqual([50, 50]);
  });
});

describe('buildTokenShareView', () => {
  const entries = [
    { name: 'XLM', value: 20, usdValue: 2 },
    { name: 'USDC', value: 60, usdValue: 60 },
    { name: 'AQUA', value: 20, usdValue: 1 },
  ];

  it('gives a summary, percent per entry and rows with USD values, largest first', () => {
    const view = buildTokenShareView('Reward distribution', entries);
    expect(view.summary).toBe(
      'Reward distribution: USDC is the largest share at 60%. Shares: USDC 60%, XLM 20%, AQUA 20%.',
    );
    expect(view.percents).toEqual([20, 60, 20]);
    expect(view.rows).toEqual([
      { index: 1, name: 'USDC', value: 60, usdValue: 60, percent: 60 },
      { index: 0, name: 'XLM', value: 20, usdValue: 2, percent: 20 },
      { index: 2, name: 'AQUA', value: 20, usdValue: 1, percent: 20 },
    ]);
  });

  it('keeps entries that share a token symbol apart', () => {
    const view = buildTokenShareView('R', [
      { name: 'XLM', value: 30, usdValue: 3 },
      { name: 'USDC', value: 10, usdValue: 10 },
      { name: 'XLM', value: 60, usdValue: 6 },
    ]);
    expect(view.percents).toEqual([30, 10, 60]);
    expect(view.percents.reduce((a, b) => a + b, 0)).toBe(100);
    const xlm = view.rows.filter((r) => r.name === 'XLM');
    expect(xlm.map((r) => [r.index, r.percent, r.usdValue])).toEqual([
      [2, 60, 6],
      [0, 30, 3],
    ]);
    expect(view.rows).toHaveLength(3);
  });

  it('handles no rewards', () => {
    const view = buildTokenShareView('Reward distribution', []);
    expect(view.summary).toBe('No data available for Reward distribution.');
    expect(view.rows).toEqual([]);
    expect(view.percents).toEqual([]);
  });

  it('gives skipped entries 0% and keeps the rest at 100 in total', () => {
    const view = buildTokenShareView('R', [
      { name: 'A', value: -1, usdValue: 1 },
      ...[1, 1, 1].map((v, i) => ({ name: `T${i}`, value: v, usdValue: v })),
    ]);
    expect(view.percents[0]).toBe(0);
    expect(view.percents.reduce((a, b) => a + b, 0)).toBe(100);
  });
});
