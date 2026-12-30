'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/EmptyState';
import {
  TrendingUp,
  TrendingDown,
  DollarSign,
  Lock,
  Unlock,
  Wallet,
  Loader2,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Key
} from 'lucide-react';
import { useYieldVault, useVaultPerformance } from '../hooks/useYieldVault';
import { createVaultPerformanceSnapshot, getVaultActionDisabledReason } from '../lib/vaultReporting';
import { useTxStatus } from '../hooks/useTxStatus';
import { useWalletPrompt } from '../hooks/useWalletPrompt';
import { shortenAddress } from '../lib/freighter';
import { TRANSACTION_ALREADY_IN_FLIGHT_MESSAGE } from '../lib/walletPromptLock';
import { buildDepositReview, estimateShares, type DepositReview as DepositReviewData } from '../lib/depositReview';
import { DepositReview } from './DepositReview';

interface YieldVaultCardProps {
  vaultAddress: string;
  userAddress: string;
  network?: 'testnet' | 'mainnet';
  keypair?: any;
  signer?: any;
}

export const YieldVaultSkeleton: React.FC = () => {
  return (
    <Card className="w-full max-w-2xl mx-auto animate-pulse" data-testid="yield-vault-skeleton">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="h-6 w-48 bg-gray-200 rounded"></div>
          <div className="h-6 w-16 bg-gray-200 rounded-full"></div>
        </div>
        <div className="flex items-center justify-between border-t pt-3 mt-2">
          <div className="h-8 w-36 bg-gray-200 rounded"></div>
          <div className="h-4 w-44 bg-gray-200 rounded"></div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="text-center p-3 rounded-lg bg-gray-50 border border-gray-100">
              <div className="h-7 w-20 bg-gray-200 rounded mx-auto mb-2"></div>
              <div className="h-4 w-14 bg-gray-200 rounded mx-auto"></div>
            </div>
          ))}
        </div>
        <div className="border-t pt-4">
          <div className="h-5 w-32 bg-gray-200 rounded mb-3"></div>
          <div className="grid grid-cols-2 gap-4">
            <div className="p-3 bg-gray-50 rounded-lg">
              <div className="h-4 w-16 bg-gray-200 rounded mb-2"></div>
              <div className="h-6 w-24 bg-gray-200 rounded"></div>
            </div>
            <div className="p-3 bg-gray-50 rounded-lg">
              <div className="h-4 w-16 bg-gray-200 rounded mb-2"></div>
              <div className="h-6 w-24 bg-gray-200 rounded"></div>
            </div>
          </div>
        </div>
        <div className="border-t pt-4 space-y-3">
          <div className="h-5 w-24 bg-gray-200 rounded"></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="h-10 bg-gray-200 rounded"></div>
            <div className="h-10 bg-gray-200 rounded"></div>
          </div>
          <div className="h-10 bg-gray-200 rounded"></div>
        </div>
      </CardContent>
    </Card>
  );
};

/** Shows an empty state until a vault is chosen. The vault hooks need a valid address, so they only run after that. */
export const YieldVaultCard: React.FC<YieldVaultCardProps> = (props) => {
  const vaultAddress = props.vaultAddress?.trim();
  const panel = useRef<HTMLDivElement>(null);

  // The panel stays on the page while its content changes, so Retry can leave keyboard focus here.
  return (
    <div ref={panel} role="group" aria-label="Yield vault" tabIndex={-1} className="w-full focus:outline-none">
      {vaultAddress ? (
        <SelectedVaultCard {...props} vaultAddress={vaultAddress} onRetryLoad={() => panel.current?.focus()} />
      ) : (
        <NoVaultCard />
      )}
    </div>
  );
};

const NoVaultCard: React.FC = () => {
  return (
    <Card className="w-full max-w-2xl mx-auto">
      <CardHeader>
        <CardTitle className="text-xl font-bold text-gray-800">Yield Vault</CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        <EmptyState
          icon={<Wallet className="h-8 w-8" />}
          title="No vault selected"
          description="Choose a vault to see its metrics and your position."
        />
      </CardContent>
    </Card>
  );
};

const SelectedVaultCard: React.FC<YieldVaultCardProps & { onRetryLoad: () => void }> = ({
  vaultAddress,
  userAddress,
  network = 'testnet',
  keypair,
  signer,
  onRetryLoad,
}) => {
  const [depositAmountA, setDepositAmountA] = useState('');
  const [depositAmountB, setDepositAmountB] = useState('');
  const [withdrawShares, setWithdrawShares] = useState('');
  const [lastTxAction, setLastTxAction] = useState<'deposit' | 'withdraw' | 'harvest' | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [depositErrors, setDepositErrors] = useState<string[]>([]);
  const [review, setReview] = useState<DepositReviewData | null>(null);
  const submittingDeposit = useRef(false);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusToReview = useRef(false);

  const { txStatus, isTxInFlight, txHash, txError, runTx, resetTx } = useTxStatus();
  const { isWalletPromptActive } = useWalletPrompt();
  const { txStatus, txHash, txError, runTx, resetTx } = useTxStatus();
  const { performanceData, loading: performanceLoading, error: performanceError, trackPerformance } = useVaultPerformance(vaultAddress, network);

  const {
    vaultInfo,
    vaultMetrics,
    userPosition,
    isPaused,
    loading,
    error: hookError,
    metricsLoading,
    positionLoading,
    metricsError,
    positionError,
    refresh,
    deposit,
    withdraw,
    harvest,
    walletAddress,
    walletConnected,
    connecting,
    isTxInFlight: isVaultWriteInFlight,
    connect,
    disconnect,
  } = useYieldVault({
    vaultAddress,
    userAddress,
    network,
    autoRefresh: true,
    refreshInterval: 30000,
    keypair,
    signer,
  });

  const isBusy = isTxInFlight || isVaultWriteInFlight || connecting || isWalletPromptActive;

  React.useEffect(() => {
    if (hookError) {
      setError(hookError);
    }
  }, [hookError]);

  const handleDeposit = async () => {
    if (!depositAmountA || !depositAmountB) return;
    setError(null);

    const accepted = await runTx(async () => {
      const result = await deposit(BigInt(depositAmountA), BigInt(depositAmountB), 0n);
      setDepositAmountA('');
      setDepositAmountB('');
      return result;
    });
    if (!accepted) setError(TRANSACTION_ALREADY_IN_FLIGHT_MESSAGE);
  // Back to edit: once the review has unmounted, return focus to its opener.
  useEffect(() => {
    if (review === null && returnFocusToReview.current) {
      returnFocusToReview.current = false;
      reviewButtonRef.current?.focus();
    }
  }, [review]);

  const handleReviewDeposit = () => {
    const result = buildDepositReview({
      amountA: depositAmountA,
      amountB: depositAmountB,
      isPaused,
      hasSigner: walletConnected || Boolean(keypair),
      signerAddress: walletAddress,
      vaultLabel: vaultInfo?.name || 'Yield Vault',
      vaultAddress,
      network,
      tokenA: vaultInfo?.tokenA ?? null,
      tokenB: vaultInfo?.tokenB ?? null,
      metrics: vaultMetrics,
    });
    if (!result.ok) {
      setDepositErrors(result.errors);
      return;
    }
    setDepositErrors([]);
    setReview(result.review);
  };

  // Reason Confirm must not go ahead, or null when it may. Reads the latest render.
  function getConfirmBlockReason(): string | null {
    if (!review) return null;
    if (isPaused) return 'The vault is paused. Deposits are not accepted right now.';
    if (!walletConnected && !keypair) {
      return 'The signer is no longer available. Connect a wallet or configure a keypair.';
    }
    if (txStatus === 'submitting' || txStatus === 'pending') {
      return 'A transaction is already in progress.';
    }
    if (
      review.vaultAddress !== vaultAddress ||
      review.network !== network ||
      review.signerAddress !== walletAddress
    ) {
      return 'The vault, network or signer changed after you reviewed this deposit. Go back and review it again.';
    }
    if (vaultMetrics && estimateShares(review.amountA, review.amountB, vaultMetrics) === 0n) {
      return 'This deposit is too small, or the vault cannot price shares right now. It would receive 0 shares and the vault would reject it.';
    }
    return null;
  }

  const handleBackToEdit = () => {
    if (submittingDeposit.current) return;
    returnFocusToReview.current = true;
    setReview(null);
  };

  // Submits the reviewed snapshot, never the live input values.
  const handleConfirmDeposit = async () => {
    // Re-check right before signing: the live state must still match the review.
    if (!review || submittingDeposit.current || getConfirmBlockReason() !== null) return;
    submittingDeposit.current = true;
    const reviewed = review;
    setLastTxAction('deposit');
    resetTx();
    setError(null);

    try {
      await runTx(async () => {
        const result = await deposit(reviewed.amountA, reviewed.amountB, 0n);
        if (result?.success) {
          setDepositAmountA('');
          setDepositAmountB('');
        }
        return result;
      });
    } finally {
      submittingDeposit.current = false;
      // The review unmounts with focus on Confirm; hand focus back to its opener.
      returnFocusToReview.current = true;
      setReview(null);
    }
  };

  const handleWithdraw = async () => {
    if (!withdrawShares) return;
    setLastTxAction('withdraw');
    resetTx();
    setError(null);

    const accepted = await runTx(async () => {
      const result = await withdraw(BigInt(withdrawShares), 0n, 0n);
      setWithdrawShares('');
      return result;
    });
    if (!accepted) setError(TRANSACTION_ALREADY_IN_FLIGHT_MESSAGE);
  };

  const handleHarvest = async () => {
    setLastTxAction('harvest');
    resetTx();
    setError(null);

    const accepted = await runTx(async () => {
      const result = await harvest();
      return result;
    });
    if (!accepted) setError(TRANSACTION_ALREADY_IN_FLIGHT_MESSAGE);
  };

  const retryLastTransaction = () => {
    if (lastTxAction === 'deposit') {
      resetTx();
      handleReviewDeposit();
    }
    if (lastTxAction === 'withdraw') void handleWithdraw();
    if (lastTxAction === 'harvest') void handleHarvest();
  };

  if (loading && !vaultInfo && !vaultMetrics) {
    return <YieldVaultSkeleton />;
  }

  if (!vaultInfo && !vaultMetrics) {
    return (
      <Card className="w-full max-w-2xl mx-auto">
        <CardHeader>
          <CardTitle className="text-xl font-bold text-gray-800">Yield Vault</CardTitle>
        </CardHeader>
        <CardContent className="p-6">
          <EmptyState
            variant="error"
            icon={<AlertTriangle className="h-8 w-8" />}
            title="Failed to load vault information"
            description={error || hookError || 'Unable to connect to the Soroban RPC network to retrieve vault state.'}
            actionLabel="Retry"
            onAction={() => {
              onRetryLoad();
              setError(null);
              void refresh();
            }}
          />
        </CardContent>
      </Card>
    );
  }

  const apy = vaultMetrics ? vaultMetrics.apy / 100 : 0; // Convert from basis points
  const tvl = vaultMetrics ? Number(vaultMetrics.tvl) / 1000000 : 0; // Convert to millions (assuming 6 decimals)
  const userShares = userPosition?.shares || 0n;
  const userValue =
    userShares > 0n && vaultMetrics && vaultMetrics.totalShares > 0n
      ? (Number(userShares) / Number(vaultMetrics.totalShares)) * Number(vaultMetrics.tvl)
      : 0;

  const hasKeypair = Boolean(keypair);
  const actionAvailability = {
    paused: isPaused,
    walletAvailable: walletConnected || hasKeypair,
    transactionInFlight: isTxInFlight,
    depositAmountA,
    depositAmountB,
    userShares,
    withdrawShares,
  };
  const depositDisabledReason = getVaultActionDisabledReason('deposit', actionAvailability);
  const withdrawDisabledReason = getVaultActionDisabledReason('withdraw', actionAvailability);
  const harvestDisabledReason = getVaultActionDisabledReason('harvest', actionAvailability);

  /*
   * The review panel shows a share estimate priced from the vault's *current*
   * metrics, not the ones captured when the review was opened, so a refresh
   * while the review is open updates the number the user is about to accept.
   * When metrics are unavailable we fall back to the reviewed snapshot.
   */
  const liveEstimate =
    review && vaultMetrics
      ? estimateShares(review.amountA, review.amountB, vaultMetrics)
      : (review?.estimatedShares ?? 0n);

  // Recomputed on every render so Confirm reflects live pause/signer/metric changes.
  const confirmDisabledReason = getConfirmBlockReason();

  const handleExportPerformance = () => {
    if (performanceData.timestamps.length === 0) return;
    const snapshot = createVaultPerformanceSnapshot({ vaultAddress, ...performanceData });
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `vault-performance-${vaultAddress.slice(0, 8)}-${Date.now()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Card className="w-full max-w-2xl mx-auto">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="text-xl font-bold">{vaultInfo?.name || 'Yield Vault'}</CardTitle>
          <div className="flex items-center gap-2">
            {isPaused ? (
              <Badge variant="destructive" className="flex items-center gap-1">
                <Lock className="h-3 w-3" />
                Paused
              </Badge>
            ) : (
              <Badge variant="default" className="flex items-center gap-1">
                <Unlock className="h-3 w-3" />
                Active
              </Badge>
            )}
          </div>
        </div>

        {/* Wallet / Keypair connection */}
        <div className="flex items-center justify-between border-t pt-3">
          {hasKeypair ? (
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="flex items-center gap-1">
                <Key className="h-3 w-3" />
                {shortenAddress(walletAddress || userAddress)}
              </Badge>
              <span className="text-xs text-green-700 font-medium">Keypair active</span>
            </div>
          ) : walletConnected ? (
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="flex items-center gap-1">
                <Wallet className="h-3 w-3" />
                {shortenAddress(walletAddress || '')}
              </Badge>
              <Button variant="ghost" size="sm" onClick={disconnect}>
                Disconnect
              </Button>
            </div>
          ) : (
            <Button
              onClick={connect}
              disabled={isBusy}
              variant="outline"
              size="sm"
              className="gap-1"
            >
              <Wallet className="h-4 w-4" />
              {connecting ? 'Connecting…' : 'Connect Freighter'}
            </Button>
          )}
          <div className="text-xs text-gray-500">
            {walletConnected || hasKeypair
              ? 'Transactions signed and sent on-chain'
              : 'Connect wallet to deposit, withdraw and harvest'}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* Error Banner */}
        {error && (
          <div className="rounded-lg bg-red-50 border border-red-200 p-3.5 text-red-800" role="alert">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-red-600 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <div className="font-semibold text-sm text-red-900">Vault Data Error</div>
                <div className="text-xs text-red-700 mt-0.5">{error}</div>
              </div>
              <div className="flex items-center gap-1 ml-auto">
                <Button
                  onClick={() => refresh()}
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs border-red-300 text-red-800 hover:bg-red-100 gap-1"
                >
                  <RefreshCw className="h-3 w-3" />
                  Retry
                </Button>
                <Button
                  onClick={() => setError(null)}
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-red-700 hover:bg-red-100"
                >
                  Dismiss
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Warning Banner for silent 0s / metrics failure */}
        {!error && (!vaultMetrics || (apy === 0 && tvl === 0)) && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-amber-800" role="alert">
            <div className="flex items-center gap-2 text-sm">
              <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0" />
              <span className="flex-1 text-xs">
                {metricsError
                  ? `Metrics fetch error: ${metricsError}`
                  : 'Vault APY and TVL are currently reporting 0. This may indicate uninitialized contract state or data fetch failure.'}
              </span>
              <Button
                onClick={() => refresh()}
                variant="ghost"
                size="sm"
                className="text-xs text-amber-800 hover:bg-amber-100 h-7 px-2 gap-1"
              >
                <RefreshCw className="h-3 w-3" />
                Refresh
              </Button>
            </div>
          </div>
        )}

        {/* Vault Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="text-center p-3 rounded-lg border bg-gray-50/50">
            {metricsLoading ? (
              <div className="h-8 w-16 bg-gray-200 animate-pulse rounded mx-auto my-1"></div>
            ) : (
              <div className="flex items-center justify-center gap-1 text-2xl font-bold text-green-600">
                {apy > 0 ? <TrendingUp className="h-5 w-5" /> : <TrendingDown className="h-5 w-5" />}
                {apy.toFixed(2)}%
              </div>
            )}
            <div className="text-sm text-gray-500">APY</div>
          </div>

          <div className="text-center p-3 rounded-lg border bg-gray-50/50">
            {metricsLoading ? (
              <div className="h-8 w-16 bg-gray-200 animate-pulse rounded mx-auto my-1"></div>
            ) : (
              <div className="flex items-center justify-center gap-1 text-2xl font-bold">
                <DollarSign className="h-5 w-5" />
                ${tvl.toFixed(2)}M
              </div>
            )}
            <div className="text-sm text-gray-500">TVL</div>
          </div>

          <div className="text-center p-3 rounded-lg border bg-gray-50/50">
            {metricsLoading ? (
              <div className="h-8 w-16 bg-gray-200 animate-pulse rounded mx-auto my-1"></div>
            ) : (
              <div className="text-2xl font-bold">
                {vaultMetrics ? Number(vaultMetrics.totalShares).toLocaleString() : '0'}
              </div>
            )}
            <div className="text-sm text-gray-500">Total Shares</div>
          </div>

          <div className="text-center p-3 rounded-lg border bg-gray-50/50">
            <div className="text-2xl font-bold">
              {vaultInfo ? vaultInfo.feeRate / 100 : 0}%
            </div>
            <div className="text-sm text-gray-500">Fee Rate</div>
          </div>
        </div>

        {/* User Position */}
        <div className="border-t pt-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-lg font-semibold">Your Position</h3>
            {positionError && (
              <span className="text-xs text-amber-600 flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                Position data unavailable
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="p-3 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Shares</div>
              {positionLoading ? (
                <div className="h-6 w-20 bg-gray-200 animate-pulse rounded mt-1"></div>
              ) : (
                <div className="text-xl font-bold">{Number(userShares).toLocaleString()}</div>
              )}
            </div>
            <div className="p-3 bg-gray-50 rounded-lg">
              <div className="text-sm text-gray-500">Value</div>
              {positionLoading ? (
                <div className="h-6 w-20 bg-gray-200 animate-pulse rounded mt-1"></div>
              ) : (
                <div className="text-xl font-bold">${(userValue / 1000000).toFixed(2)}</div>
              )}
            </div>
          </div>
        </div>

        {/* Deposit Section */}
        <div className="border-t pt-4">
          <h3 className="text-lg font-semibold mb-3">Deposit</h3>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm text-gray-500">Token A Amount</label>
                <Input
                  type="number"
                  placeholder="0"
                  value={depositAmountA}
                  onChange={(e) => setDepositAmountA(e.target.value)}
                  disabled={isPaused || isBusy}
                  onChange={(e) => {
                    setDepositAmountA(e.target.value);
                    setDepositErrors([]);
                  }}
                  disabled={isPaused || isTxInFlight || review !== null}
                />
              </div>
              <div>
                <label className="text-sm text-gray-500">Token B Amount</label>
                <Input
                  type="number"
                  placeholder="0"
                  value={depositAmountB}
                  onChange={(e) => setDepositAmountB(e.target.value)}
                  disabled={isPaused || isBusy}
                  onChange={(e) => {
                    setDepositAmountB(e.target.value);
                    setDepositErrors([]);
                  }}
                  disabled={isPaused || isTxInFlight || review !== null}
                />
              </div>
            </div>
            {depositErrors.length > 0 && (
              <div
                className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                role="alert"
              >
                <ul className="list-disc space-y-1 pl-4">
                  {depositErrors.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              </div>
            )}
            {review && (
              <DepositReview
                review={{ ...review, estimatedShares: liveEstimate }}
                confirmDisabled={confirmDisabledReason !== null}
                confirmDisabledReason={confirmDisabledReason}
                backDisabled={isTxInFlight}
                onConfirm={() => void handleConfirmDeposit()}
                onBack={handleBackToEdit}
              />
            )}
            <Button
              onClick={handleDeposit}
              disabled={!depositAmountA || !depositAmountB || isPaused || (!walletConnected && !hasKeypair) || isBusy}
              ref={reviewButtonRef}
              onClick={handleReviewDeposit}
              disabled={isPaused || (!walletConnected && !hasKeypair) || isTxInFlight || review !== null}
              className="w-full"
            >
              {isBusy ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Processing…</>
              ) : (
                'Review deposit'
              )}
            </Button>
            {depositDisabledReason && (
              <p className="text-xs text-amber-700" role="status">{depositDisabledReason}</p>
            )}
          </div>
        </div>

        {/* Withdraw Section */}
        <div className="border-t pt-4">
          <h3 className="text-lg font-semibold mb-3">Withdraw</h3>
          <div className="space-y-3">
            <div>
              <label className="text-sm text-gray-500">Shares to Withdraw</label>
              <Input
                type="number"
                placeholder="0"
                value={withdrawShares}
                onChange={(e) => setWithdrawShares(e.target.value)}
                disabled={isPaused || userShares === 0n || isBusy}
              />
            </div>
            <Button
              onClick={handleWithdraw}
              disabled={!withdrawShares || isPaused || userShares === 0n || (!walletConnected && !hasKeypair) || isBusy}
              variant="outline"
              className="w-full"
            >
              {isBusy ? (
                <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Processing…</>
              ) : (
                'Withdraw'
              )}
            </Button>
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-3">
          <Button
            onClick={handleHarvest}
            disabled={isPaused || (!walletConnected && !hasKeypair) || isBusy}
            variant="secondary"
            className="flex-1"
          >
            {isBusy ? (
              <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Processing…</>
            ) : (
              'Harvest Rewards'
            )}
          </Button>
          {harvestDisabledReason && (
            <p className="sr-only" role="status">{harvestDisabledReason}</p>
          )}
          <Button
            onClick={() => refresh()}
            variant="outline"
            className="flex-1 gap-1"
            disabled={isBusy}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>

        <section className="border-t pt-4 space-y-3" aria-labelledby="performance-export-heading">
          <div>
            <h3 id="performance-export-heading" className="text-sm font-semibold">Performance snapshots</h3>
            <p className="text-xs text-gray-500">Capture APY and TVL readings, then export the recorded history as JSON.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void trackPerformance()} disabled={performanceLoading}>
              {performanceLoading ? 'Capturing…' : 'Capture snapshot'}
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={handleExportPerformance} disabled={performanceData.timestamps.length === 0}>
              Export JSON ({performanceData.timestamps.length})
            </Button>
          </div>
          {performanceError && <p className="text-xs text-amber-700" role="status">Latest snapshot warning: {performanceError}</p>}
        </section>

        {/* Transaction Status Banner */}
        {txStatus !== 'idle' && (
          <div className={`rounded-md p-3 border text-sm ${
            txStatus === 'confirmed'
              ? 'bg-green-50 border-green-200 text-green-700'
              : txStatus === 'failed'
              ? 'bg-red-50 border-red-200 text-red-600'
              : 'bg-blue-50 border-blue-200 text-blue-700'
          }`}>
            <div className="flex items-center gap-2">
              {(txStatus === 'submitting' || txStatus === 'pending') && (
                <Loader2 className="h-4 w-4 animate-spin flex-shrink-0" />
              )}
              {txStatus === 'confirmed' && (
                <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
              )}
              {txStatus === 'failed' && (
                <XCircle className="h-4 w-4 flex-shrink-0" />
              )}

              <span className="font-medium">
                {txStatus === 'submitting' && 'Submitting transaction…'}
                {txStatus === 'pending' && 'Waiting for confirmation…'}
                {txStatus === 'confirmed' && 'Transaction confirmed'}
                {txStatus === 'failed' && (txError ?? 'Transaction failed')}
              </span>

              {txHash && (
                <span className="ml-auto font-mono text-xs truncate max-w-[160px]" title={txHash}>
                  {txHash.slice(0, 8)}…{txHash.slice(-6)}
                </span>
              )}

              {txStatus === 'failed' && !txHash && lastTxAction && (
                <Button
                  onClick={retryLastTransaction}
                  variant="outline"
                  size="sm"
                  className="ml-auto h-7"
                  type="button"
                >
                  Retry transaction
                </Button>
              )}

              {(txStatus === 'confirmed' || txStatus === 'failed') && (
                <button
                  onClick={resetTx}
                  className="ml-2 underline text-xs opacity-70 hover:opacity-100"
                  type="button"
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
