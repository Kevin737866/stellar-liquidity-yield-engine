import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useWalletPrompt } from '../hooks/useWalletPrompt';
'use client';

import React, { useState, useEffect, useMemo, useCallback, useId, useRef } from 'react';
import {
    PieChart,
    Pie,
    Cell,
    ResponsiveContainer,
    Tooltip,
    Legend
} from 'recharts';
import {
    FaCoins,
    FaSync,
    FaDownload,
    FaCog,
    FaExclamationTriangle,
    FaCheck,
    FaClock,
    FaExchangeAlt,
    FaUndo,
    FaChartPie,
    FaHistory,
    FaCog as FaSettings,
    FaChevronDown,
    FaChevronUp,
    FaInfoCircle
} from 'react-icons/fa';
import { EmptyState } from './EmptyState';
import { isTimestampInDateRange } from '../lib/dateRange';
import { buildTokenShareView } from '../lib/chartSummary';
import { ChartSummary } from './ui/chart-summary';

// Types
interface RewardStream {
    index: number;
    token: string;
    tokenSymbol: string;
    ratePerSecond: string;
    totalDistributed: string;
    lastUpdate: number;
    isActive: boolean;
    decimals: number;
}

interface PendingReward {
    token: string;
    tokenSymbol: string;
    amount: string;
    amountNormalized: number;
    usdValue: number;
    priceUsd: number;
}

interface AutoCompoundConfig {
    token: string;
    reinvestPercentage: number;
    enabled: boolean;
}

interface RewardHistoryEntry {
    timestamp: number;
    streamIndex: number;
    token: string;
    tokenSymbol: string;
    amount: string;
    amountUsd: number;
    transactionHash: string;
    type: 'claim' | 'auto_compound' | 'reinvest';
}

export interface SwapQuote {
    inputToken: string;
    outputToken: string;
    inputAmount: string;
    expectedOutput: string;
    minimumOutput: string;
    priceImpactBps: number;
    protocolFee: string;
}

/** A reward amount selected for conversion. */
export interface SwapQuoteInput {
    token: string;
    amount: string;
}

interface ClaimResult {
    success: boolean;
    transactionHash?: string;
    error?: string;
}

// Token colors for pie chart
const TOKEN_COLORS: Record<string, string> = {
    'USDC': '#2775CA',
    'XLM': '#14B6E7',
    'GOV': '#6B5B95',
    'USDT': '#26A17B',
    'BTC': '#F7931A',
    'ETH': '#627EEA',
    'EUR': '#003399',
    'default': '#8884d8'
};

// Chart configuration
const CHART_CONFIG = {
    innerRadius: 60,
    outerRadius: 100,
    paddingAngle: 2,
    cornerRadius: 4
};

const NO_REWARDS: PendingReward[] = [];

export const RewardDashboard: React.FC<RewardDashboardProps> = ({
    user,
    vault,
    rewardStreams,
    pendingRewards = NO_REWARDS,
    rewardsError,
    rewardsLoading = false,
    onRetryRewards,
    onClaim,
    onSetAutoCompound,
    onClaimAndConvert,
    onEmergencyWithdraw,
    horizonServer,
    networkPassphrase,
    onGetQuote,
    vaultFeeRateBps,
    vaultFeesEarnedUsd,
}) => {
    // State
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const { isWalletPromptActive } = useWalletPrompt();
    const [showConvertModal, setShowConvertModal] = useState<boolean>(false);
    const [showAutoCompoundPanel, setShowAutoCompoundPanel] = useState<boolean>(false);
    const [showHistoryPanel, setShowHistoryPanel] = useState<boolean>(false);
    const [selectedStreams, setSelectedStreams] = useState<Set<number>>(new Set());
    const rewardsHeading = useRef<HTMLHeadingElement>(null);

    // Drop the selection with the list, so nothing can be claimed that is not on screen.
    const listHidden = Boolean(rewardsError) || pendingRewards.length === 0;
    useEffect(() => {
        if (!listHidden) return;
        setSelectedStreams(new Set());
        setShowConvertModal(false);
    }, [listHidden]);

    // The selection is by row number. After a refresh, keep a row only if it still holds the same token.
    const shownRewards = useRef(pendingRewards);
    useEffect(() => {
        const before = shownRewards.current;
        shownRewards.current = pendingRewards;
        setSelectedStreams((selected) => {
            const kept = Array.from(selected).filter(
                (row) => pendingRewards[row] !== undefined && pendingRewards[row].token === before[row]?.token,
            );
            return kept.length === selected.size ? selected : new Set(kept);
        });
    }, [pendingRewards]);

    /** The retry button goes away while loading, so move focus to the heading first. */
    const retryRewards = () => {
        rewardsHeading.current?.focus();
        onRetryRewards?.();
    };
    const [convertToToken, setConvertToToken] = useState<string>('USDC');
    const [autoCompoundConfigs, setAutoCompoundConfigs] = useState<Map<string, AutoCompoundConfig>>(new Map());
    const [rewardHistory, setRewardHistory] = useState<RewardHistoryEntry[]>([]);
    const [historyStartDate, setHistoryStartDate] = useState('');
    const [historyEndDate, setHistoryEndDate] = useState('');
    const historyId = useId();
    const pieSummaryId = useId();
    const [error, setError] = useState<string | null>(null);
    const [success, setSuccess] = useState<string | null>(null);
    const [swapQuote, setSwapQuote] = useState<SwapQuote | null>(null);
    const [isLoadingQuote, setIsLoadingQuote] = useState<boolean>(false);
    const [quoteError, setQuoteError] = useState<string | null>(null);

    const filteredRewardHistory = useMemo(
        () =>
            rewardHistory.filter(entry =>
                isTimestampInDateRange(entry.timestamp, {
                    startDate: historyStartDate,
                    endDate: historyEndDate
                })
            ),
        [rewardHistory, historyStartDate, historyEndDate]
    );
    const invalidHistoryRange =
        Boolean(historyStartDate && historyEndDate) && historyStartDate > historyEndDate;

    // Calculate total USD value
    const totalUsdValue = useMemo(() => {
        return pendingRewards.reduce((sum, reward) => sum + reward.usdValue, 0);
    }, [pendingRewards]);

    // An empty list means "no rewards" only after a successful load, and after a
    // failed one the last totals may be out of date, so neither is shown as current.
    const rewardsUnknown = Boolean(rewardsError) || (rewardsLoading && pendingRewards.length === 0);
    const noRewardsText = rewardsError
        ? 'Rewards unavailable'
        : rewardsLoading
            ? 'Loading rewards...'
            : 'No pending rewards';

    // Prepare pie chart data
    const pieChartData = useMemo(() => {
        return pendingRewards
            .filter(reward => reward.amountNormalized > 0)
            .map(reward => ({
                name: reward.tokenSymbol,
                value: reward.amountNormalized,
                usdValue: reward.usdValue,
                token: reward.token,
                fill: TOKEN_COLORS[reward.tokenSymbol] || TOKEN_COLORS.default
            }));
    }, [pendingRewards]);

    // Text summary and percent per token, from the same values the pie draws
    const pieView = useMemo(
        () => buildTokenShareView('Reward distribution', pieChartData),
        [pieChartData]
    );
    // `sharePercent` is per entry; recharts reserves the name `percent`
    const pieData = useMemo(
        () => pieChartData.map((entry, index) => ({ ...entry, sharePercent: pieView.percents[index] })),
        [pieChartData, pieView]
    );

    // Handle stream selection
    const handleStreamToggle = useCallback((index: number) => {
        setSelectedStreams(prev => {
            const newSet = new Set(prev);
            if (newSet.has(index)) {
                newSet.delete(index);
            } else {
                newSet.add(index);
            }
            return newSet;
        });
    }, []);

    // Handle select all
    const handleSelectAll = useCallback(() => {
        if (selectedStreams.size === pendingRewards.length) {
            setSelectedStreams(new Set());
        } else {
            setSelectedStreams(new Set(pendingRewards.map((_, idx) => idx)));
        }
    }, [pendingRewards, selectedStreams]);

    // Handle claim
    const handleClaim = useCallback(async () => {
        if (selectedStreams.size === 0) return;

        setIsLoading(true);
        setError(null);
        setSuccess(null);

        try {
            const streamIndices = Array.from(selectedStreams);
            const result = await onClaim(streamIndices);

            if (result.success) {
                setSuccess(`Successfully claimed rewards! Tx: ${result.transactionHash?.slice(0, 8)}...`);
                setSelectedStreams(new Set());
            } else {
                setError(result.error || 'Failed to claim rewards');
            }
        } catch (err: any) {
            setError(err.message || 'An error occurred while claiming rewards');
        } finally {
            setIsLoading(false);
        }
    }, [selectedStreams, onClaim]);

    // Handle claim and convert
    const handleClaimAndConvert = useCallback(async () => {
        if (selectedStreams.size === 0 || !convertToToken) return;

        setIsLoading(true);
        setError(null);
        setSuccess(null);

        try {
            const streamIndices = Array.from(selectedStreams);
            const result = await onClaimAndConvert(streamIndices, convertToToken);

            if (result.success) {
                setSuccess(`Successfully claimed and converted to ${convertToToken}! Tx: ${result.transactionHash?.slice(0, 8)}...`);
                setSelectedStreams(new Set());
                setShowConvertModal(false);
            } else {
                setError(result.error || 'Failed to claim and convert rewards');
            }
        } catch (err: any) {
            setError(err.message || 'An error occurred while claiming rewards');
        } finally {
            setIsLoading(false);
        }
    }, [selectedStreams, convertToToken, onClaimAndConvert]);

    // Get swap quote
    const handleGetQuote = useCallback(async (targetToken: string) => {
        if (selectedStreams.size === 0) return;

        // Without a quote provider there is no real conversion data, so no
        // estimate is shown - an input-amount echo would misrepresent the swap.
        if (!onGetQuote) {
            setSwapQuote(null);
            setQuoteError(null);
            return;
        }

        setIsLoadingQuote(true);
        setSwapQuote(null);
        setQuoteError(null);
        try {
            const selected: SwapQuoteInput[] = pendingRewards
                .filter((_, idx) => selectedStreams.has(idx))
                .map(reward => ({ token: reward.tokenSymbol, amount: reward.amount }));

            const quote = await onGetQuote(selected, targetToken);
            setSwapQuote(quote);
        } catch (err: any) {
            setQuoteError(err?.message || 'Failed to fetch swap quote');
        } finally {
            setIsLoadingQuote(false);
        }
    }, [selectedStreams, pendingRewards, onGetQuote]);

    // Handle auto-compound config change
    const handleAutoCompoundChange = useCallback(async (token: string, percentage: number, enabled: boolean) => {
        try {
            await onSetAutoCompound(token, percentage, enabled);

            setAutoCompoundConfigs(prev => {
                const newMap = new Map(prev);
                newMap.set(token, { token, reinvestPercentage: percentage, enabled });
                return newMap;
            });

            setSuccess(`Auto-compound settings updated for ${token}`);
        } catch (err: any) {
            setError(err.message || 'Failed to update auto-compound settings');
        }
    }, [onSetAutoCompound]);

    // Handle emergency withdrawal
    const handleEmergencyWithdraw = useCallback(async () => {
        if (!confirm('Are you sure you want to emergency withdraw? This will forfeit any pending rewards.')) {
            return;
        }

        setIsLoading(true);
        setError(null);

        try {
            const result = await onEmergencyWithdraw();

            if (result.success) {
                setSuccess(`Emergency withdrawal successful! Tx: ${result.transactionHash?.slice(0, 8)}...`);
            } else {
                setError(result.error || 'Failed to emergency withdraw');
            }
        } catch (err: any) {
            setError(err.message || 'An error occurred');
        } finally {
            setIsLoading(false);
        }
    }, [onEmergencyWithdraw]);

    // Export history to CSV
    const handleExportCSV = useCallback(() => {
        const headers = [
            'Timestamp',
            'Date',
            'Stream Index',
            'Token',
            'Token Symbol',
            'Amount',
            'USD Value',
            'Transaction Hash',
            'Type'
        ];

        const rows = filteredRewardHistory.map(entry => [
            entry.timestamp.toString(),
            new Date(entry.timestamp).toISOString(),
            entry.streamIndex.toString(),
            entry.token,
            entry.tokenSymbol,
            entry.amount,
            entry.amountUsd.toFixed(2),
            entry.transactionHash,
            entry.type
        ]);

        const csv = [
            headers.join(','),
            ...rows.map(row => row.map(cell => `"${cell}"`).join(','))
        ].join('\n');

        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `reward-history-${user}-${Date.now()}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }, [filteredRewardHistory, user]);

    // Format amount
    const formatAmount = useCallback((amount: string | number, decimals: number = 7) => {
        const num = typeof amount === 'string' ? parseFloat(amount) : amount;
        return num.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: decimals > 7 ? 8 : 2
        });
    }, []);

    // Format USD
    const formatUsd = useCallback((value: number) => {
        return value.toLocaleString(undefined, {
            style: 'currency',
            currency: 'USD',
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }, []);

    return (
        <div className="reward-dashboard">
            {/* Header */}
            <div className="dashboard-header">
                <div className="header-title">
                    <FaCoins className="header-icon" />
                    <h2>Reward Dashboard</h2>
                </div>
                <div className="header-actions">
                    <button
                        className="btn btn-secondary"
                        onClick={() => setShowAutoCompoundPanel(!showAutoCompoundPanel)}
                    >
                        <FaCog />
                        Auto-Compound
                    </button>
                    <button
                        className="btn btn-secondary"
                        onClick={() => setShowHistoryPanel(!showHistoryPanel)}
                    >
                        <FaHistory />
                        History
                    </button>
                    <button
                        className="btn btn-danger"
                        onClick={handleEmergencyWithdraw}
                        disabled={isLoading || isWalletPromptActive}
                    >
                        <FaExclamationTriangle />
                        Emergency Withdraw
                    </button>
                </div>
            </div>

            {/* Error/Success Messages */}
            {error && (
                <div className="alert alert-error">
                    <FaExclamationTriangle />
                    {error}
                    <button onClick={() => setError(null)}>×</button>
                </div>
            )}
            {success && (
                <div className="alert alert-success">
                    <FaCheck />
                    {success}
                    <button onClick={() => setSuccess(null)}>×</button>
                </div>
            )}

            <section className="card vault-fee-reward-report" aria-labelledby="vault-fee-reward-heading">
                <div className="card-header">
                    <h3 id="vault-fee-reward-heading">Vault fee &amp; reward breakdown</h3>
                    <span className="text-muted">Vault: {vault}</span>
                </div>
                <div className="summary-grid">
                    <div className="summary-item">
                        <span className="summary-label">Vault fee rate</span>
                        <strong>{typeof vaultFeeRateBps === 'number' && Number.isFinite(vaultFeeRateBps)
                            ? (vaultFeeRateBps / 100).toFixed(2) + '%'
                            : 'Unavailable'}</strong>
                    </div>
                    <div className="summary-item">
                        <span className="summary-label">Fees earned (USD)</span>
                        <strong>{typeof vaultFeesEarnedUsd === 'number' && Number.isFinite(vaultFeesEarnedUsd)
                            ? formatUsd(vaultFeesEarnedUsd)
                            : 'Not reported'}</strong>
                    </div>
                    <div className="summary-item">
                        <span className="summary-label">Pending rewards (USD)</span>
                        <strong>{rewardsUnknown ? noRewardsText : formatUsd(totalUsdValue)}</strong>
                    </div>
                </div>
                <h4>Pending rewards by token</h4>
                {listHidden ? (
                    <p className="no-rewards">
                        {rewardsUnknown ? noRewardsText : 'No pending rewards for this vault.'}
                    </p>
                ) : (
                    <div className="rewards-table-container">
                        <table className="rewards-table">
                            <thead><tr><th scope="col">Token</th><th scope="col">Amount</th><th scope="col">USD value</th></tr></thead>
                            <tbody>
                                {pendingRewards.map((reward) => (
                                    <tr key={reward.token}>
                                        <td>{reward.tokenSymbol}</td>
                                        <td>{formatAmount(reward.amountNormalized)}</td>
                                        <td>{formatUsd(reward.usdValue)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <div className="dashboard-content">
                {/* Left Column - Pie Chart and Summary */}
                <div className="dashboard-left">
                    {/* Pie Chart */}
                    <div className="card chart-card">
                        <div className="card-header">
                            <FaChartPie />
                            <h3>Reward Distribution</h3>
                        </div>
                        <div className="chart-container">
                            {pieChartData.length > 0 && !rewardsError ? (
                                <>
                                <div
                                    role="img"
                                    aria-label="Donut chart of pending rewards by token."
                                    aria-describedby={pieSummaryId}
                                >
                                <ResponsiveContainer width="100%" height={250}>
                                    <PieChart>
                                        <Pie
                                            data={pieData}
                                            cx="50%"
                                            cy="50%"
                                            innerRadius={CHART_CONFIG.innerRadius}
                                            outerRadius={CHART_CONFIG.outerRadius}
                                            paddingAngle={CHART_CONFIG.paddingAngle}
                                            dataKey="value"
                                            label={({ payload }: { payload: { name: string; sharePercent: number } }) =>
                                                `${payload.name} ${payload.sharePercent}%`
                                            }
                                        >
                                            {pieData.map((entry, index) => (
                                                <Cell
                                                    key={`cell-${index}`}
                                                    fill={entry.fill}
                                                    stroke="#fff"
                                                    strokeWidth={2}
                                                />
                                            ))}
                                        </Pie>
                                        <Tooltip
                                            formatter={(value: any, name: string, props: any) => [
                                                `${formatAmount(value)} ${name}`,
                                                formatUsd(props.payload.usdValue)
                                            ]}
                                            contentStyle={{
                                                backgroundColor: '#1a1a2e',
                                                border: '1px solid #333',
                                                borderRadius: '8px'
                                            }}
                                        />
                                        <Legend
                                            verticalAlign="bottom"
                                            height={36}
                                            formatter={(value, entry: any) => (
                                                <span style={{ color: '#fff' }}>
                                                    {value} {entry.payload.sharePercent}% ({formatUsd(entry.payload.usdValue)})
                                                </span>
                                            )}
                                        />
                                    </PieChart>
                                </ResponsiveContainer>
                                </div>
                                <ChartSummary
                                    id={pieSummaryId}
                                    summary={pieView.summary}
                                    style={{ color: 'inherit' }}
                                    table={{
                                        caption: 'Pending rewards by token',
                                        headers: ['Token', 'Share', 'Amount', 'Value'],
                                        rows: pieView.rows.map(row => ({
                                            header: row.name,
                                            cells: [
                                                `${row.percent}%`,
                                                `${formatAmount(row.value)} ${row.name}`,
                                                formatUsd(row.usdValue)
                                            ]
                                        }))
                                    }}
                                />
                                </>
                            ) : (
                                <div className="no-rewards">
                                    <FaCoins aria-hidden="true" />
                                    <p>{noRewardsText}</p>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Total Summary */}
                    <div className="card summary-card">
                        <div className="card-header">
                            <FaCoins />
                            <h3>Total Pending Rewards</h3>
                        </div>
                        <div className="summary-content">
                            <div className="total-usd">
                                {rewardsUnknown ? '—' : formatUsd(totalUsdValue)}
                            </div>
                            <div className="reward-count">
                                {rewardsUnknown
                                    ? noRewardsText
                                    : `${pendingRewards.length} active stream${pendingRewards.length !== 1 ? 's' : ''}`}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Right Column - Reward Streams Table */}
                <div className="dashboard-right">
                    <div className="card rewards-card">
                        <div className="card-header">
                            <FaCoins />
                            <h3 ref={rewardsHeading} tabIndex={-1} style={{ outline: 'none' }}>Pending Rewards by Stream</h3>
                            <div className="header-actions-inline">
                                <button
                                    className="btn btn-small"
                                    onClick={handleSelectAll}
                                    disabled={listHidden}
                                >
                                    {!listHidden && selectedStreams.size === pendingRewards.length ? 'Deselect All' : 'Select All'}
                                </button>
                            </div>
                        </div>

                        {rewardsError && (
                            <EmptyState
                                variant="error"
                                className="reward-empty-state"
                                icon={<FaExclamationTriangle />}
                                title="Failed to load rewards"
                                description={rewardsError}
                                actionLabel="Retry loading rewards"
                                onAction={onRetryRewards && retryRewards}
                            />
                        )}
                        {/* Always on the page: screen readers only announce changes inside a region they already know. */}
                        <div role="status" aria-live="polite">
                            {rewardsError || pendingRewards.length > 0 ? null : rewardsLoading ? (
                                <p className="reward-empty-state">Loading rewards...</p>
                            ) : (
                                <EmptyState
                                    announce={false}
                                    className="reward-empty-state"
                                    icon={<FaCoins />}
                                    title="No pending rewards"
                                    description="Rewards from your vault positions will appear here once they accrue."
                                />
                            )}
                        </div>
                        {!listHidden && (
                        <div className="rewards-table-container">
                            <table className="rewards-table">
                                <thead>
                                    <tr>
                                        <th className="checkbox-col"></th>
                                        <th>Token</th>
                                        <th>Amount</th>
                                        <th>USD Value</th>
                                        <th>Rate/sec</th>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pendingRewards.map((reward, index) => (
                                        <tr
                                            key={reward.token}
                                            className={selectedStreams.has(index) ? 'selected' : ''}
                                        >
                                            <td className="checkbox-col">
                                                <input
                                                    type="checkbox"
                                                    checked={selectedStreams.has(index)}
                                                    onChange={() => handleStreamToggle(index)}
                                                />
                                            </td>
                                            <td>
                                                <div className="token-cell">
                                                    <span
                                                        className="token-badge"
                                                        style={{ backgroundColor: TOKEN_COLORS[reward.tokenSymbol] || TOKEN_COLORS.default }}
                                                    >
                                                        {reward.tokenSymbol}
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="amount-cell">
                                                {formatAmount(reward.amountNormalized)} {reward.tokenSymbol}
                                            </td>
                                            <td className="usd-cell">
                                                {formatUsd(reward.usdValue)}
                                            </td>
                                            <td className="rate-cell">
                                                {reward.priceUsd > 0
                                                    ? `${(reward.priceUsd / 86400 * 10000000 / 1e7).toFixed(6)}/sec`
                                                    : 'N/A'
                                                }
                                            </td>
                                            <td className="actions-cell">
                                                <button
                                                    className="btn btn-small btn-icon"
                                                    title="Claim"
                                                    onClick={() => {
                                                        setSelectedStreams(new Set([index]));
                                                    }}
                                                >
                                                    <FaCoins />
                                                </button>
                                                <button
                                                    className="btn btn-small btn-icon"
                                                    title="Claim & Convert"
                                                    onClick={() => {
                                                        setSelectedStreams(new Set([index]));
                                                        setShowConvertModal(true);
                                                    }}
                                                >
                                                    <FaExchangeAlt />
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        )}

                        {/* Claim Actions */}
                        {selectedStreams.size > 0 && !listHidden && (
                            <div className="claim-actions">
                                <div className="selected-summary">
                                    {selectedStreams.size} stream{selectedStreams.size !== 1 ? 's' : ''} selected
                                </div>
                                <div className="action-buttons">
                                    <button
                                        className="btn btn-primary"
                                        onClick={handleClaim}
                                        disabled={isLoading || isWalletPromptActive}
                                    >
                                        {isLoading ? 'Claiming...' : 'Claim Selected'}
                                    </button>
                                    <button
                                        className="btn btn-secondary"
                                        onClick={() => setShowConvertModal(true)}
                                        disabled={isLoading || isWalletPromptActive}
                                    >
                                        <FaExchangeAlt />
                                        Claim & Convert
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Auto-Compound Panel */}
            {showAutoCompoundPanel && (
                <div className="modal-overlay">
                    <div className="modal auto-compound-panel">
                        <div className="modal-header">
                            <FaCog />
                            <h3>Auto-Compound Configuration</h3>
                            <button className="close-btn" onClick={() => setShowAutoCompoundPanel(false)}>×</button>
                        </div>
                        <div className="modal-content">
                            <p className="info-text">
                                <FaInfoCircle />
                                Configure automatic reinvestment for each reward token.
                                Set percentage to reinvest (remaining is claimed).
                            </p>

                            <div className="auto-compound-list">
                                {rewardStreams.map(stream => {
                                    const config = autoCompoundConfigs.get(stream.token) || {
                                        token: stream.token,
                                        reinvestPercentage: 0,
                                        enabled: false
                                    };

                                    return (
                                        <div key={stream.token} className="auto-compound-item">
                                            <div className="token-info">
                                                <span
                                                    className="token-badge"
                                                    style={{ backgroundColor: TOKEN_COLORS[stream.tokenSymbol] || TOKEN_COLORS.default }}
                                                >
                                                    {stream.tokenSymbol}
                                                </span>
                                            </div>
                                            <div className="slider-container">
                                                <input
                                                    type="range"
                                                    min="0"
                                                    max="100"
                                                    value={config.reinvestPercentage / 100}
                                                    onChange={(e) => handleAutoCompoundChange(
                                                        stream.token,
                                                        parseInt(e.target.value) * 100,
                                                        config.enabled
                                                    )}
                                                    disabled={!config.enabled}
                                                />
                                                <span className="slider-value">
                                                    {config.reinvestPercentage / 100}% reinvest
                                                </span>
                                            </div>
                                            <div className="toggle-container">
                                                <label className="toggle">
                                                    <input
                                                        type="checkbox"
                                                        checked={config.enabled}
                                                        onChange={(e) => handleAutoCompoundChange(
                                                            stream.token,
                                                            config.reinvestPercentage,
                                                            e.target.checked
                                                        )}
                                                    />
                                                    <span className="slider"></span>
                                                </label>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Convert Modal */}
            {showConvertModal && !listHidden && (
                <div className="modal-overlay">
                    <div className="modal convert-modal">
                        <div className="modal-header">
                            <FaExchangeAlt />
                            <h3>Claim & Convert Rewards</h3>
                            <button className="close-btn" onClick={() => setShowConvertModal(false)}>×</button>
                        </div>
                        <div className="modal-content">
                            <div className="convert-summary">
                                <div className="summary-row">
                                    <span>Selected Streams:</span>
                                    <span>{selectedStreams.size}</span>
                                </div>
                                <div className="summary-row">
                                    <span>Total Value:</span>
                                    <span>
                                        {formatUsd(
                                            pendingRewards
                                                .filter((_, idx) => selectedStreams.has(idx))
                                                .reduce((sum, r) => sum + r.usdValue, 0)
                                        )}
                                    </span>
                                </div>
                            </div>

                            <div className="target-token-select">
                                <label>Convert to:</label>
                                <select
                                    value={convertToToken}
                                    onChange={(e) => {
                                        setConvertToToken(e.target.value);
                                        handleGetQuote(e.target.value);
                                    }}
                                >
                                    <option value="USDC">USDC</option>
                                    <option value="XLM">XLM</option>
                                    <option value="USDT">USDT</option>
                                </select>
                            </div>

                            {!onGetQuote && (
                                <div className="quote-unavailable">
                                    <FaInfoCircle />
                                    Swap estimate unavailable - no quote provider configured.
                                </div>
                            )}

                            {onGetQuote && isLoadingQuote && (
                                <div className="quote-unavailable">
                                    Fetching swap estimate...
                                </div>
                            )}

                            {quoteError && (
                                <div className="quote-error">
                                    <FaExclamationTriangle />
                                    {quoteError}
                                </div>
                            )}

                            {swapQuote && !isLoadingQuote && (
                                <div className="quote-details">
                                    <div className="quote-row">
                                        <span>Expected Output:</span>
                                        <span>{formatAmount(swapQuote.expectedOutput)} {convertToToken}</span>
                                    </div>
                                    <div className="quote-row">
                                        <span>Minimum Output:</span>
                                        <span>{formatAmount(swapQuote.minimumOutput)} {convertToToken}</span>
                                    </div>
                                    <div className="quote-row fee">
                                        <span>Protocol Fee (0.25%):</span>
                                        <span>{formatAmount(swapQuote.protocolFee)} {swapQuote.inputToken}</span>
                                    </div>
                                    <div className="quote-row">
                                        <span>Price Impact:</span>
                                        <span>{swapQuote.priceImpactBps / 100}%</span>
                                    </div>
                                </div>
                            )}

                            <div className="modal-actions">
                                <button
                                    className="btn btn-secondary"
                                    onClick={() => setShowConvertModal(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="btn btn-primary"
                                    onClick={handleClaimAndConvert}
                                    disabled={isLoading || isWalletPromptActive}
                                >
                                    {isLoading ? 'Processing...' : 'Confirm & Convert'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* History Panel */}
            {showHistoryPanel && (
                <div className="modal-overlay">
                    <div className="modal history-panel">
                        <div className="modal-header">
                            <FaHistory />
                            <h3>Reward History</h3>
                            <button className="close-btn" onClick={() => setShowHistoryPanel(false)}>×</button>
                        </div>
                        <div className="modal-content">
                            <div className="history-date-range">
                                <div>
                                    <label htmlFor={`${historyId}-start`}>Start date</label>
                                    <input
                                        id={`${historyId}-start`}
                                        type="date"
                                        value={historyStartDate}
                                        max={historyEndDate || undefined}
                                        onChange={event => setHistoryStartDate(event.target.value)}
                                    />
                                </div>
                                <div>
                                    <label htmlFor={`${historyId}-end`}>End date</label>
                                    <input
                                        id={`${historyId}-end`}
                                        type="date"
                                        value={historyEndDate}
                                        min={historyStartDate || undefined}
                                        onChange={event => setHistoryEndDate(event.target.value)}
                                    />
                                </div>
                                <button
                                    className="btn btn-secondary"
                                    type="button"
                                    onClick={() => {
                                        setHistoryStartDate('');
                                        setHistoryEndDate('');
                                    }}
                                    disabled={!historyStartDate && !historyEndDate}
                                >
                                    Clear dates
                                </button>
                            </div>
                            {invalidHistoryRange ? (
                                <p role="alert" className="history-range-error">
                                    End date must be on or after the start date.
                                </p>
                            ) : (
                                <p className="history-range-summary" aria-live="polite">
                                    Showing {filteredRewardHistory.length} of {rewardHistory.length} reward entries.
                                </p>
                            )}
                            <div className="history-actions">
                                <button
                                    className="btn btn-secondary"
                                    onClick={handleExportCSV}
                                    disabled={filteredRewardHistory.length === 0 || invalidHistoryRange}
                                >
                                    <FaDownload />
                                    Export CSV
                                </button>
                            </div>

                            <div className="history-table-container">
                                <table className="history-table">
                                    <thead>
                                        <tr>
                                            <th>Date</th>
                                            <th>Type</th>
                                            <th>Token</th>
                                            <th>Amount</th>
                                            <th>USD Value</th>
                                            <th>Tx Hash</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rewardHistory.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} className="no-history">
                                                    No reward history available
                                                </td>
                                            </tr>
                                        ) : filteredRewardHistory.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} className="no-history">
                                                    No reward entries match the selected date range
                                                </td>
                                            </tr>
                                        ) : (
                                            filteredRewardHistory.map((entry, idx) => (
                                                <tr key={idx}>
                                                    <td>{new Date(entry.timestamp).toLocaleDateString()}</td>
                                                    <td>
                                                        <span className={`type-badge ${entry.type}`}>
                                                            {entry.type.replace('_', ' ')}
                                                        </span>
                                                    </td>
                                                    <td>{entry.tokenSymbol}</td>
                                                    <td>{formatAmount(entry.amount)}</td>
                                                    <td>{formatUsd(entry.amountUsd)}</td>
                                                    <td>
                                                        <a
                                                            href={`https://stellar.expert/explorer/testnet/tx/${entry.transactionHash}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                        >
                                                            {entry.transactionHash.slice(0, 8)}...
                                                        </a>
                                                    </td>
                                                </tr>
                                            ))
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Loading Overlay */}
            {isLoading && (
                <div className="loading-overlay">
                    <div className="spinner"></div>
                    <p>Processing...</p>
                </div>
            )}

            {/* Set as HTML: the server would escape the quotes in these rules, and the page would fail to hydrate. */}
            <style dangerouslySetInnerHTML={{ __html: `
        .reward-dashboard {
          padding: 24px;
          background: #0f0f1a;
          min-height: 100vh;
          color: #fff;
        }

        .dashboard-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: 24px;
          padding-bottom: 16px;
          border-bottom: 1px solid #333;
        }

        .header-title {
          display: flex;
          align-items: center;
          gap: 12px;
        }

        .header-title h2 {
          margin: 0;
          font-size: 24px;
          font-weight: 600;
        }

        .header-icon {
          font-size: 28px;
          color: #ffd700;
        }

        .header-actions {
          display: flex;
          gap: 12px;
        }

        .btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          padding: 10px 16px;
          border: none;
          border-radius: 8px;
          font-size: 14px;
          font-weight: 500;
          cursor: pointer;
          transition: all 0.2s;
        }

        .btn-primary {
          background: #4c1d95;
          color: #fff;
        }

        .btn-primary:hover {
          background: #6d28d9;
        }

        .btn-secondary {
          background: #374151;
          color: #fff;
        }

        .btn-secondary:hover {
          background: #4b5563;
        }

        .btn-danger {
          background: #dc2626;
          color: #fff;
        }

        .btn-danger:hover {
          background: #ef4444;
        }

        .btn-small {
          padding: 6px 12px;
          font-size: 12px;
        }

        .btn-icon {
          padding: 6px;
        }

        .btn:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .alert {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 12px 16px;
          border-radius: 8px;
          margin-bottom: 16px;
        }

        .alert-error {
          background: rgba(220, 38, 38, 0.2);
          border: 1px solid #dc2626;
          color: #fca5a5;
        }

        .alert-success {
          background: rgba(16, 185, 129, 0.2);
          border: 1px solid #10b981;
          color: #6ee7b7;
        }

        .alert button {
          margin-left: auto;
          background: none;
          border: none;
          color: inherit;
          font-size: 18px;
          cursor: pointer;
        }

        .dashboard-content {
          display: grid;
          grid-template-columns: 350px 1fr;
          gap: 24px;
        }

        .dashboard-left {
          display: flex;
          flex-direction: column;
          gap: 24px;
        }

        .card {
          background: #1a1a2e;
          border-radius: 12px;
          padding: 20px;
          border: 1px solid #333;
        }

        .card-header {
          display: flex;
          align-items: center;
          gap: 10px;
          margin-bottom: 16px;
          padding-bottom: 12px;
          border-bottom: 1px solid #333;
        }

        .card-header h3 {
          margin: 0;
          font-size: 16px;
          font-weight: 600;
        }

        .chart-container {
          min-height: 250px;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .reward-empty-state {
          background: rgba(255, 255, 255, 0.05);
          border-color: #333;
          color: #9ca3af;
        }

        .reward-empty-state[role="alert"] {
          background: rgba(220, 38, 38, 0.2);
          border-color: #dc2626;
          color: #fca5a5;
        }

        .no-rewards {
          text-align: center;
          color: #888;
        }

        .no-rewards svg {
          font-size: 48px;
          margin-bottom: 12px;
        }

        .summary-content {
          text-align: center;
        }

        .total-usd {
          font-size: 32px;
          font-weight: 700;
          color: #ffd700;
          margin-bottom: 8px;
        }

        .reward-count {
          color: #888;
          font-size: 14px;
        }

        .rewards-table-container {
          overflow-x: auto;
        }

        .rewards-table {
          width: 100%;
          border-collapse: collapse;
        }

        .rewards-table th,
        .rewards-table td {
          padding: 12px;
          text-align: left;
          border-bottom: 1px solid #333;
        }

        .rewards-table th {
          font-size: 12px;
          font-weight: 600;
          color: #888;
          text-transform: uppercase;
        }

        .rewards-table tr:hover {
          background: rgba(255, 255, 255, 0.05);
        }

        .rewards-table tr.selected {
          background: rgba(76, 29, 149, 0.3);
        }

        .checkbox-col {
          width: 40px;
        }

        .token-cell {
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .token-badge {
          display: inline-block;
          padding: 4px 8px;
          border-radius: 4px;
          font-size: 12px;
          font-weight: 600;
          color: #fff;
        }

        .amount-cell {
          font-weight: 600;
        }

        .usd-cell {
          color: #10b981;
        }

        .rate-cell {
          color: #888;
          font-size: 12px;
        }

        .claim-actions {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 16px;
          margin-top: 16px;
          background: rgba(76, 29, 149, 0.2);
          border-radius: 8px;
        }

        .selected-summary {
          color: #888;
        }

        .action-buttons {
          display: flex;
          gap: 12px;
        }

        .modal-overlay {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0, 0, 0, 0.7);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1000;
        }

        .modal {
          background: #1a1a2e;
          border-radius: 12px;
          padding: 24px;
          width: 90%;
          max-width: 500px;
          max-height: 80vh;
          overflow-y: auto;
          border: 1px solid #333;
        }

        .modal-header {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-bottom: 20px;
          padding-bottom: 16px;
          border-bottom: 1px solid #333;
        }

        .modal-header h3 {
          margin: 0;
          flex: 1;
        }

        .close-btn {
          background: none;
          border: none;
          color: #888;
          font-size: 24px;
          cursor: pointer;
        }

        .close-btn:hover {
          color: #fff;
        }

        .info-text {
          display: flex;
          align-items: flex-start;
          gap: 8px;
          padding: 12px;
          background: rgba(59, 130, 246, 0.1);
          border-radius: 8px;
          font-size: 14px;
          color: #93c5fd;
          margin-bottom: 20px;
        }

        .auto-compound-list {
          display: flex;
          flex-direction: column;
          gap: 16px;
        }

        .auto-compound-item {
          display: flex;
          align-items: center;
          gap: 16px;
          padding: 16px;
          background: rgba(255, 255, 255, 0.05);
          border-radius: 8px;
        }

        .slider-container {
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .slider-container input[type="range"] {
          width: 100%;
        }

        .slider-value {
          font-size: 14px;
          color: #888;
        }

        .toggle {
          position: relative;
          display: inline-block;
          width: 48px;
          height: 24px;
        }

        .toggle input {
          opacity: 0;
          width: 0;
          height: 0;
        }

        .toggle .slider {
          position: absolute;
          cursor: pointer;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background-color: #374151;
          transition: 0.3s;
          border-radius: 24px;
        }

        .toggle .slider:before {
          position: absolute;
          content: "";
          height: 18px;
          width: 18px;
          left: 3px;
          bottom: 3px;
          background-color: white;
          transition: 0.3s;
          border-radius: 50%;
        }

        .toggle input:checked + .slider {
          background-color: #4c1d95;
        }

        .toggle input:checked + .slider:before {
          transform: translateX(24px);
        }

        .convert-summary {
          background: rgba(255, 255, 255, 0.05);
          padding: 16px;
          border-radius: 8px;
          margin-bottom: 20px;
        }

        .summary-row {
          display: flex;
          justify-content: space-between;
          margin-bottom: 8px;
        }

        .summary-row:last-child {
          margin-bottom: 0;
        }

        .target-token-select {
          margin-bottom: 20px;
        }

        .target-token-select label {
          display: block;
          margin-bottom: 8px;
          font-weight: 500;
        }

        .target-token-select select {
          width: 100%;
          padding: 12px;
          background: #374151;
          border: 1px solid #4b5563;
          border-radius: 8px;
          color: #fff;
          font-size: 16px;
        }

        .quote-details {
          background: rgba(76, 29, 149, 0.2);
          padding: 16px;
          border-radius: 8px;
          margin-bottom: 20px;
        }

        .quote-row {
          display: flex;
          justify-content: space-between;
          margin-bottom: 8px;
        }

        .quote-row.fee {
          color: #f59e0b;
        }

        .quote-unavailable {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 12px;
          background: rgba(255, 255, 255, 0.05);
          border-radius: 8px;
          margin-bottom: 20px;
          font-size: 14px;
          color: #9ca3af;
        }

        .quote-error {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 12px;
          background: rgba(220, 38, 38, 0.2);
          border: 1px solid #dc2626;
          border-radius: 8px;
          margin-bottom: 20px;
          font-size: 14px;
          color: #fca5a5;
        }

        .modal-actions {
          display: flex;
          gap: 12px;
          justify-content: flex-end;
        }

        .history-actions {
          margin-bottom: 16px;
        }

        .history-date-range {
          display: flex;
          flex-wrap: wrap;
          align-items: flex-end;
          gap: 12px;
          margin-bottom: 12px;
        }

        .history-date-range label {
          display: block;
          margin-bottom: 6px;
          font-size: 13px;
        }

        .history-date-range input {
          padding: 8px;
          background: #1f2937;
          border: 1px solid #4b5563;
          border-radius: 6px;
          color: #fff;
        }

        .history-range-summary,
        .history-range-error {
          margin-bottom: 12px;
          font-size: 13px;
        }

        .history-range-summary {
          color: #9ca3af;
        }

        .history-range-error {
          color: #fca5a5;
        }

        .history-table-container {
          overflow-x: auto;
        }

        .history-table {
          width: 100%;
          border-collapse: collapse;
        }

        .history-table th,
        .history-table td {
          padding: 12px;
          text-align: left;
          border-bottom: 1px solid #333;
        }

        .type-badge {
          display: inline-block;
          padding: 4px 8px;
          border-radius: 4px;
          font-size: 11px;
          text-transform: uppercase;
        }

        .type-badge.claim {
          background: rgba(16, 185, 129, 0.2);
          color: #10b981;
        }

        .type-badge.auto_compound {
          background: rgba(59, 130, 246, 0.2);
          color: #3b82f6;
        }

        .type-badge.reinvest {
          background: rgba(245, 158, 11, 0.2);
          color: #f59e0b;
        }

        .no-history {
          text-align: center;
          color: #888;
        }

        .loading-overlay {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0, 0, 0, 0.8);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          z-index: 2000;
        }

        .spinner {
          width: 48px;
          height: 48px;
          border: 4px solid #333;
          border-top-color: #4c1d95;
          border-radius: 50%;
          animation: spin 1s linear infinite;
        }

        @keyframes spin {
          to { transform: rotate(360deg); }
        }

        .loading-overlay p {
          margin-top: 16px;
          color: #fff;
        }

        @media (max-width: 768px) {
          .dashboard-content {
            grid-template-columns: 1fr;
          }
        }
      ` }} />
        </div>
    );
};

export interface RewardDashboardProps {
    user: string;
    vault: string;
    rewardStreams: RewardStream[];
    /** Treated as empty when omitted. */
    pendingRewards?: PendingReward[];
    /** When set, a failure state (role="alert") replaces the list, and totals are hidden. Clear it when a retry starts. */
    rewardsError?: string | null;
    /** While true, no empty state is shown (data may still arrive); a loading note is shown instead. */
    rewardsLoading?: boolean;
    /** Optional. When provided, the failure state shows a retry button that calls it. */
    onRetryRewards?: () => void;
    onClaim: (streamIndices: number[]) => Promise<ClaimResult>;
    onSetAutoCompound: (token: string, percentage: number, enabled: boolean) => Promise<void>;
    onClaimAndConvert: (streamIndices: number[], targetToken: string) => Promise<ClaimResult>;
    onEmergencyWithdraw: () => Promise<ClaimResult>;
    horizonServer: any;
    networkPassphrase: string;
    /**
     * Optional quote provider. When omitted, the dashboard hides swap
     * estimates instead of displaying fabricated 1:1 conversions.
     */
    onGetQuote?: (input: SwapQuoteInput[], targetToken: string) => Promise<SwapQuote>;
    /** Vault fee rate in basis points, supplied from on-chain vault info. */
    vaultFeeRateBps?: number;
    /** Realized fee revenue in USD; omitted when the data source cannot report it. */
    vaultFeesEarnedUsd?: number;
}

export default RewardDashboard;
