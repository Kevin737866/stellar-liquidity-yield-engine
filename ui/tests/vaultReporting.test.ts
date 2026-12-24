import {
  createVaultPerformanceSnapshot,
  getDashboardDataState,
  getVaultActionDisabledReason,
} from '../src/lib/vaultReporting';

describe('getDashboardDataState', () => {
  const now = 1_800_000_000_000;

  it('distinguishes empty, loading, unknown, fresh, and stale values', () => {
    expect(getDashboardDataState(null, now, { now })).toBe('empty');
    expect(getDashboardDataState(10, now, { now, loading: true })).toBe('loading');
    expect(getDashboardDataState(10, null, { now })).toBe('unknown');
    expect(getDashboardDataState(10, now - 1_000, { now })).toBe('fresh');
    expect(getDashboardDataState(10, now - 600_000, { now })).toBe('stale');
    expect(getDashboardDataState(10, now + 1_000, { now })).toBe('stale');
  });
});

describe('getVaultActionDisabledReason', () => {
  const available = {
    paused: false,
    walletAvailable: true,
    transactionInFlight: false,
    depositAmountA: '2',
    depositAmountB: '3',
    userShares: 10n,
    withdrawShares: '4',
  };

  it('explains common vault action blockers', () => {
    expect(getVaultActionDisabledReason('deposit', { ...available, paused: true })).toMatch(/paused/i);
    expect(getVaultActionDisabledReason('harvest', { ...available, walletAvailable: false })).toMatch(/connect/i);
    expect(getVaultActionDisabledReason('withdraw', { ...available, transactionInFlight: true })).toMatch(/process(ed|ing)?/i);
    expect(getVaultActionDisabledReason('deposit', { ...available, depositAmountA: '0' })).toMatch(/greater than zero/i);
    expect(getVaultActionDisabledReason('withdraw', { ...available, withdrawShares: '11' })).toMatch(/exceeds/i);
    expect(getVaultActionDisabledReason('withdraw', { ...available, userShares: 0n })).toMatch(/no shares/i);
    expect(getVaultActionDisabledReason('deposit', available)).toBeNull();
  });
});

describe('createVaultPerformanceSnapshot', () => {
  it('serializes bigint TVL values as strings and keeps timestamps aligned', () => {
    const snapshot = createVaultPerformanceSnapshot({
      vaultAddress: 'CVAULT',
      apyHistory: [825],
      tvlHistory: [12345678901234567890n],
      timestamps: [1_800_000_000_000],
    }, '2026-12-18T12:00:00.000Z');

    expect(snapshot).toEqual({
      schemaVersion: 1,
      vaultAddress: 'CVAULT',
      exportedAt: '2026-12-18T12:00:00.000Z',
      sampleCount: 1,
      samples: [{
        capturedAt: '2027-01-15T08:00:00.000Z',
        apy: 825,
        tvl: '12345678901234567890',
      }],
    });
    expect(() => JSON.stringify(snapshot)).not.toThrow();
  });
});
