export type DashboardDataState = 'loading' | 'empty' | 'stale' | 'fresh' | 'unknown';

export function getDashboardDataState(
  value: unknown,
  updatedAt: number | null | undefined,
  options: { now?: number; staleAfterMs?: number; loading?: boolean } = {},
): DashboardDataState {
  const { now = Date.now(), staleAfterMs = 5 * 60 * 1000, loading = false } = options;
  if (loading) return 'loading';
  if (value === null || value === undefined || value === '') return 'empty';
  if (updatedAt === null || updatedAt === undefined || !Number.isFinite(updatedAt)) return 'unknown';
  if (updatedAt > now || now - updatedAt > staleAfterMs) return 'stale';
  return 'fresh';
}

export interface VaultActionAvailability {
  paused: boolean;
  walletAvailable: boolean;
  transactionInFlight: boolean;
  depositAmountA?: string;
  depositAmountB?: string;
  userShares?: bigint;
  withdrawShares?: string;
}

export function getVaultActionDisabledReason(
  action: 'deposit' | 'withdraw' | 'harvest',
  state: VaultActionAvailability,
): string | null {
  if (state.paused) return 'This vault is paused. Actions are unavailable until it is resumed.';
  if (state.transactionInFlight) return 'A transaction is already being processed. Wait for it to finish.';
  if (!state.walletAvailable) return 'Connect Freighter or configure a signing keypair to continue.';

  if (action === 'deposit') {
    const amountA = Number(state.depositAmountA);
    const amountB = Number(state.depositAmountB);
    if (!state.depositAmountA || !state.depositAmountB) return 'Enter an amount for both Token A and Token B.';
    if (!Number.isFinite(amountA) || !Number.isFinite(amountB) || amountA <= 0 || amountB <= 0) {
      return 'Both deposit amounts must be valid numbers greater than zero.';
    }
  }

  if (action === 'withdraw') {
    const shares = Number(state.withdrawShares);
    if (!state.withdrawShares || !Number.isFinite(shares) || shares <= 0) {
      return 'Enter a valid number of shares greater than zero.';
    }
    if ((state.userShares ?? 0n) <= 0n) return 'There are no shares available to withdraw.';
    try {
      if (BigInt(state.withdrawShares) > (state.userShares ?? 0n)) {
        return 'The requested withdrawal exceeds your available shares.';
      }
    } catch {
      return 'Enter a whole-number share amount.';
    }
  }

  return null;
}

export interface VaultPerformanceSnapshotInput {
  vaultAddress: string;
  apyHistory: number[];
  tvlHistory: bigint[];
  timestamps: number[];
}

export function createVaultPerformanceSnapshot(
  input: VaultPerformanceSnapshotInput,
  exportedAt = new Date().toISOString(),
) {
  const samples = input.timestamps.map((timestamp, index) => ({
    capturedAt: new Date(timestamp).toISOString(),
    apy: input.apyHistory[index] ?? null,
    tvl: input.tvlHistory[index]?.toString() ?? null,
  }));

  return {
    schemaVersion: 1,
    vaultAddress: input.vaultAddress,
    exportedAt,
    sampleCount: samples.length,
    samples,
  };
}
