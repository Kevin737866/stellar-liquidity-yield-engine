# Stellar Liquidity and Yield Optimization Engine

A comprehensive DeFi yield optimization platform built on Stellar's Soroban smart contracts, featuring auto-compounding vaults, intelligent rebalancing, and advanced risk management tools.

## 🚀 Features

### Core Functionality
- **Auto-compounding Yield Vaults**: Automatically harvest and reinvest rewards for maximum yield
- **Smart Rebalancing Engine**: Move liquidity between pools based on APY and impermanent loss metrics
- **Multi-token Reward Distribution**: Support for XLM, USDC, and native reward tokens
- **Plug-in Strategy System**: Customizable yield farming strategies with risk levels
- **Emergency Controls**: Pause functionality and admin controls for security

### Advanced Features
- **Impermanent Loss Calculation**: Real-time IL tracking and historical analysis
- **Risk Assessment**: Comprehensive risk scoring and scenario analysis
- **Performance Analytics**: Detailed metrics, Sharpe ratios, and drawdown analysis
- **Automated Bots**: Harvest and rebalancing bots with configurable parameters
- **React UI Components**: Modern interface for vault management and monitoring

## 📋 Architecture

```
stellar-liquidity-yield-engine/
├── src/                          # Soroban Contracts (Rust)
│   ├── lib.rs                   # Main contract exports
│   ├── yield_vault.rs           # Auto-compounding vault logic
│   ├── rebalance_engine.rs      # Smart liquidity rebalancing
│   ├── reward_distributor.rs    # Multi-token reward distribution
│   └── strategy_registry.rs     # Strategy management system
├── sdk/src/                     # TypeScript SDK
│   ├── vaultClient.ts           # Vault interaction client
│   ├── rebalancer.ts            # Rebalancing execution client
│   ├── yieldCalculator.ts       # Risk and yield calculations
│   ├── types.ts                 # TypeScript interfaces
│   └── index.ts                 # SDK exports
├── ui/src/components/           # React Components
│   ├── YieldVaultCard.tsx       # Vault display and controls
│   ├── RebalancePanel.tsx       # Rebalancing visualization
│   ├── ImpermanentLossChart.tsx # IL analysis charts
│   ├── StrategySelector.tsx     # Strategy selection interface
│   └── hooks/useYieldVault.ts   # React hooks for vault data
└── examples/                    # Example Scripts
    ├── auto-compound-setup.ts   # Auto-compounding configuration
    ├── cross-pool-rebalance.ts  # Cross-pool rebalancing
    ├── yield-harvest-bot.ts     # Automated harvesting bot
    └── risk-analysis.ts         # Risk analysis tools
```

## 🛠️ Installation

### Prerequisites
- Rust 1.70+ with Soroban CLI
- Node.js 18+
- TypeScript 5+
- Stellar SDK

### Build Contracts
```bash
# Install Rust and Soroban
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install soroban-cli

# Build contracts (run from the repository root — Cargo.toml lives there)
cargo build --target wasm32-unknown-unknown --release
```

### Install SDK
```bash
cd sdk/
npm install
npm run build
```

### SDK releases

The SDK uses Semantic Versioning and has a documented release, prerelease,
backward-compatibility, rollback, and publishing policy. See
[docs/SDK_RELEASE_AND_SEMVER.md](docs/SDK_RELEASE_AND_SEMVER.md) before
changing the package version.

### Setup UI
```bash
cd ui/
npm install
npm run build
npm run dev
```

Before starting or building the dashboard, copy `ui/.env.example` to
`ui/.env.local` and set only the values needed for the target deployment.
The dashboard's complete variable reference, precedence rules, public-value
constraints, and missing-contract behavior are documented in
[Dashboard environment variables](docs/DASHBOARD_ENVIRONMENT.md).

## 🔧 Quick Start

### 1. Deploy Contracts

See the full [Contract Deployment](#contract-deployment) section below for
the actual build/deploy/initialize commands and current build caveats.

### 2. Create a Yield Vault

```typescript
import { VaultClient, TESTNET_CONFIG } from 'stellar-liquidity-yield-engine-sdk';

const vaultClient = new VaultClient('VAULT_ADDRESS', TESTNET_CONFIG);

// Initialize vault
await vaultClient.initialize(
  adminKeyPair,
  'USDC-XLM Vault',
  USDC_ADDRESS,
  XLM_ADDRESS,
  POOL_ADDRESS,
  STRATEGY_ID,
  100,  // 1% fee rate
  50,   // 0.5% harvest fee
  100   // 1% withdrawal fee
);
```

### 3. Deposit Liquidity

```typescript
// Deposit tokens
const result = await vaultClient.deposit(userKeyPair, {
  amountA: BigInt(1000000),  // 1 USDC
  amountB: BigInt(5000000),  // 5 XLM
  minShares: BigInt(950000)
});
```

### 4. Enable Auto-compounding

```typescript
// Configure auto-compounding
const autoCompoundManager = new AutoCompoundManager(vaultAddress, TESTNET_CONFIG);

// Start monitoring (every hour)
autoCompoundManager.startMonitoring(userKeyPair, 60);
```

## 📊 Vault Strategies

### Conservative Strategy
- **Risk Level**: Low (1/3)
- **Target APY**: 8-12%
- **Max IL Risk**: 10%
- **Suitable For**: Risk-averse users, stable assets

### Balanced Strategy
- **Risk Level**: Medium (2/3)
- **Target APY**: 12-20%
- **Max IL Risk**: 20%
- **Suitable For**: Balanced risk-return profile

### Aggressive Strategy
- **Risk Level**: High (3/3)
- **Target APY**: 20-35%
- **Max IL Risk**: 30%
- **Suitable For**: High risk tolerance, volatile assets

### Per-vault harvest cadence

Vault admins can tune harvest timing without redeploying via
`set_harvest_interval(admin, interval_seconds)`. A zero interval (the default)
keeps harvesting permissionless; a positive interval rejects early harvests with
`HarvestTooEarly`. `get_harvest_interval`, `get_seconds_until_next_harvest` and
`can_harvest` expose the configuration to keepers, with matching SDK methods on
`VaultClient`.

### Share accounting and governance limits

Share minting and redemption truncate towards zero, so rounding remainders stay
in the vault. The performance fee supports two cost-basis methods
(`AverageCost`, the default, and `Fifo`), selectable through the timelock with
`propose_set_cost_basis_method`, and each deposit leg can be capped for
concentration control with `propose_set_max_deposit_amounts` (zero means no cap).
Read-only queries are safe before the first deposit and return zeroed defaults.
See [docs/VAULT_SHARE_ACCOUNTING.md](docs/VAULT_SHARE_ACCOUNTING.md) for the
rounding policy, the storage impact of each cost-basis method, and the
cold-start behaviour.

## 🔄 Rebalancing System

The rebalancing engine automatically optimizes liquidity allocation:

### Features
- **Multi-pool Analysis**: Monitor performance across all vault pools
- **APY Thresholds**: Rebalance when APY gaps exceed thresholds
- **IL Risk Assessment**: Consider impermanent loss in decisions
- **Gas Optimization**: Batch transactions for cost efficiency
- **Slippage Protection**: Maximum slippage tolerance settings

### Arbitrage profitability and round-trip costs

The SDK compares one year of expected APY-difference returns against a
round-trip estimate for the configured investment amount. The estimate must
cover both entering the destination pool and exiting it, and must report
network, execution, and protocol costs in the same asset and base units as the
investment. The scanner exposes `gross_profit` before these fees,
`round_trip_cost` for their sum, and `net_profit` after fees. Opportunities with
zero or negative net profit are excluded; remaining opportunities are ranked by
net return with the existing impermanent-loss risk adjustment. IL risk remains
a separate routing check and is deducted by the profitability simulation.

Provide an `ArbitrageScanner` `roundTripCostEstimator` (and pass the investment
amount, asset, and source pool to `findOpportunities`) to enable cost-aware
recommendations. `AutoRebalancer` accepts the same estimator and an
`investmentAsset` for its `maxPositionSize`. The estimator must convert fees
such as XLM-denominated network charges into the investment asset using a
trustworthy quote source, return all three cost components, and return `null`
if a component or conversion is unavailable. Missing, negative, malformed, or
wrong-asset estimates are logged and excluded; the SDK never treats unknown
fees as zero. The same round-trip estimate is reused by ranking, profitability
calculation, and simulation rather than charged again at each step.

There is currently no built-in network-fee, execution-fee, or protocol-fee
oracle/converter for this arbitrage path. Until an estimator is configured,
arbitrage opportunities are intentionally not recommended. APY differences are
annualized, so the comparison assumes a one-year holding period; shorter
holding periods and unmodeled costs must be handled by the configured estimator
or a separate strategy constraint.

### Configuration
```typescript
const rebalancerClient = new RebalancerClient(TESTNET_CONFIG);

// Create rebalancing strategy
const strategyId = await rebalancerClient.createStrategy(
  adminKeyPair,
  'Dynamic Yield Optimization',
  2, // Balanced risk
  1000, // 10% minimum APY
  1500, // 15% max IL risk
  86400, // Rebalance every 24 hours
  allocations
);
```

## 💰 Reward Distribution

Multi-token reward system supporting:

- **XLM**: Native Stellar token
- **USDC**: Stablecoin rewards
- **Native Tokens**: Project-specific reward tokens
- **Merkle Distribution**: Efficient off-chain calculation
- **Claim Deadlines**: Time-limited reward claims — each stream carries a
  `claim_deadline` (Unix seconds) set in `add_reward_stream` and adjustable with
  `set_claim_deadline`; `claim_rewards` rejects a stream once the ledger passes
  it. A deadline of `0` means the stream never expires.
- **Fee Structure**: Performance and management fees

### Claiming Rewards
```typescript
const rewardClient = new RewardDistributorClient(TESTNET_CONFIG);

// Claim rewards
const claimed = await rewardClient.claimRewards(
  userKeyPair,
  userAddress,
  vaultAddress,
  rewards,
  merkleProof
);
```

## 📈 Risk Management

### Impermanent Loss Analysis
```typescript
import { YieldCalculator } from 'stellar-liquidity-yield-engine-sdk';

// Calculate current IL
const il = YieldCalculator.calculateImpermanentLoss(
  1.0,    // Initial price ratio
  1.5,    // Current price ratio
  30      // Days elapsed
);

console.log(`Current IL: ${il.ilPercent.toFixed(2)}%`);
```

### Risk Metrics
- **Value at Risk (VaR)**: 95% confidence level
- **Conditional VaR (CVaR)**: Expected loss beyond VaR
- **Maximum Drawdown**: Historical peak-to-trough loss
- **Sharpe Ratio**: Risk-adjusted return measure
- **Volatility Analysis**: Asset and portfolio volatility

### Scenario Analysis
```typescript
// Run Monte Carlo simulation
const simulation = YieldCalculator.simulateImpermanentLoss(
  1.0,    // Initial price ratio
  0.25,   // 25% volatility
  30,     // 30 days
  1000    // 1000 simulations
);

console.log(`Average IL: ${simulation.averageIl.toFixed(2)}%`);
console.log(`Worst case IL: ${simulation.worstCaseIl.toFixed(2)}%`);
```

## 🤖 Automated Bots

### Harvest Bot
Automated reward harvesting with intelligent timing:

```typescript
import { YieldHarvestBot } from './examples/yield-harvest-bot';

const bot = new YieldHarvestBot(BOT_CONFIG, BOT_KEYPAIR, TESTNET_CONFIG);

// Start bot
await bot.start();

// Force harvest specific vault
await bot.forceHarvest('VAULT_ADDRESS');
```

### Bot Configuration
- **Check Interval**: Monitoring frequency (15-60 minutes)
- **Reward Thresholds**: Minimum rewards for harvesting
- **Gas Price Limits**: Maximum acceptable gas costs
- **Cooldown Periods**: Minimum time between harvests
- **Execution Budgets**: Optional per-strategy cap on keeper execution attempts
  per time window; see [docs/KEEPER_RECOVERY.md](docs/KEEPER_RECOVERY.md)
- **Performance Tracking**: Detailed harvest statistics

### Surviving Restarts and Outages
Keepers can checkpoint their position so a restart resumes exactly where the
previous process stopped without gaps when the checkpoint is saved
successfully. A crash after a handler's external side effect but before the
checkpoint save can replay that event, so handlers should be idempotent. Pass
a `CheckpointStore` to the event listener, the RPC lag monitor, and/or the
auto-rebalancer:

```typescript
import { ContractEventListener, FileCheckpointStore } from 'stellar-liquidity-yield-engine-sdk';

const store = new FileCheckpointStore('./state/keeper.json');
const listener = new ContractEventListener(server, {
  startLedger: 0,        // fallback; the checkpoint wins when present
  store,
});

listener.start(5_000);   // restores from the checkpoint, then catches up
```

See [docs/KEEPER_RECOVERY.md](docs/KEEPER_RECOVERY.md) for the full recovery
model and `examples/restart-during-outage.ts` for a runnable demonstration:

```bash
npx ts-node examples/restart-during-outage.ts
```

### SDK hardening for keepers and wallets
The SDK ships the safety rails long-running bots and browser flows need:

- [Safe ledger sequence parsing](docs/LEDGER_SEQUENCE_PARSING.md) —
  `parseLedgerSequence` rejects `NaN`, fractions, precision loss, and
  out-of-range values instead of coercing them.
- [Bounded SDK caches](docs/BOUNDED_CACHES.md) — `BoundedCache` caps the
  scanner pool cache and the rewards per-vault client cache, with configurable
  capacity and TTL.
- [Wallet account and network guards](docs/WALLET_GUARDS.md) —
  `guardWalletSigner` checks the connected account and network before the
  wallet prompt opens.
- [Keeper readiness checks](docs/KEEPER_READINESS.md) —
  `checkKeeperReadiness()` reports RPC reachability and signer configuration
  before a write-capable keeper starts.
- [Contract event schema versioning](docs/EVENT_SCHEMA_VERSIONING.md) —
  every delivered event carries a `schemaVersion`, with strict or lenient
  handling of unknown versions.
- [Shared contract query pagination](docs/CONTRACT_QUERY_PAGINATION.md) —
  `paginateContractQuery` walks multi-page contract results (offset or cursor
  paged) with one shared rule set, reports `complete: false` instead of
  silently truncating, and fails loudly when an RPC stops advancing rather than
  looping forever.
For on-call recovery steps, checkpoint inspection, and failure handling, see
the [indexer checkpoint recovery runbook](docs/INDEXER_CHECKPOINT_RECOVERY.md).

### Event Listener Operations

The event listener also exposes operational APIs for running a keeper:

- **Payload validation** — `maxEventPayloadBytes` (default 64 KiB) drops
  oversized events before they are decoded or dispatched.
- **Bounded replay** — `listener.replay({ fromLedger, toLedger })` re-delivers
  a closed ledger range without moving the live cursor or checkpoint.
- **Health status** — `listener.getHealth()` returns the subscription status,
  cursor, recent errors, and poll/event counters for `/health` endpoints and
  dashboards.

```typescript
const health = listener.getHealth();
console.log(health.status, health.events.processed, health.lastError);
```

See [docs/EVENT_LISTENER_OPERATIONS.md](docs/EVENT_LISTENER_OPERATIONS.md) for
the full behaviour and boundary rules, and
[docs/EVENT_ORDERING_GUARANTEES.md](docs/EVENT_ORDERING_GUARANTEES.md) for the
event delivery order and at-least-once model.

## 🎛️ React Components

Selection controls are keyboard operable: `Tab` enters a selection group,
arrow keys move between options (selection follows focus), `Home`/`End` jump
to the first/last option, and `Enter`/`Space` selects. This applies to the
dashboard's vault rows, the strategy selector, and shared radio groups.

### YieldVaultCard
Complete vault interface with deposit/withdraw functionality:

```tsx
import { YieldVaultCard } from '@/components/YieldVaultCard';

<YieldVaultCard
  vaultAddress="VAULT_ADDRESS"
  userAddress="USER_ADDRESS"
  network="testnet"
/>
```

### RebalancePanel
Visual rebalancing interface with strategy management:

```tsx
import { RebalancePanel } from '@/components/RebalancePanel';

<RebalancePanel network="testnet" />
```

### Wallet prompt duplicate-click protection

Dashboard transaction surfaces share a single wallet-prompt lock. Only one
Freighter connect or sign request can be open at a time across all mounted
components. A second click does not open another wallet prompt; it is rejected
with the message "A wallet prompt is already open. Approve or reject it before
starting another transaction." Transaction buttons and inputs also disable
while a prompt or transaction is in flight, then re-enable when it settles.

Rejected wallet prompts release the lock immediately, so the user can retry.
No configuration is required.

### ImpermanentLossChart
Interactive IL analysis and visualization:

```tsx
import { ImpermanentLossChart } from '@/components/ImpermanentLossChart';

<ImpermanentLossChart
  initialPriceRatio={1.0}
  currentPriceRatio={1.5}
  timeElapsed={30}
/>
```

### Persistent transaction status

`useTxStatus` mirrors the current lifecycle snapshot to `localStorage` under
`stellar-liquidity-yield:pending-tx`, so navigating between dashboard views (or
refreshing) restores the hash and status instead of showing an idle state.
Stale `submitting` entries are normalized on read and `resetTx()` returns the
snapshot to idle. The serialization helpers live in
`sdk/src/txStatusStorage.ts` and are covered by SDK tests.

## 🔒 Security Features

### Contract Security
- **In-place Upgrades**: Every contract exposes admin-only `upgrade(admin, new_wasm_hash)`,
  `migrate(admin)` and `get_storage_version()` so deployed state can be fixed
  without changing the contract address — see [docs/UPGRADING.md](docs/UPGRADING.md)
- **Release Provenance**: Admin-only `record_release(...)` stores the published
  artifact's SHA-256 checksum, release version and source commit on-chain; anyone
  can read it back with `get_release_record()`
- **Failed-Upgrade Recovery**: A triage runbook for an upgrade that did not
  land, landed on the wrong schema, or needs a rollback — see
  [docs/RUNBOOK_FAILED_UPGRADE.md](docs/RUNBOOK_FAILED_UPGRADE.md) and
  `planUpgradeRecovery()` in the SDK
- **Storage-Migration Compatibility**: `checkMigrationCompatibility()` runs a
  captured storage fixture through a migration ladder and blocks the upgrade on
  gaps, dropped keys, downgrades and non-idempotent work before the wasm ships —
  see [docs/STORAGE_MIGRATION_COMPATIBILITY.md](docs/STORAGE_MIGRATION_COMPATIBILITY.md)
- **Staged Upgrade Validation**: `planStagedUpgrade()` gates a promotion on
  installed wasm, simulation, a verified staging copy, approvals and a written
  rollback plan, and refuses to advance until each stage is complete —   see [docs/STAGED_UPGRADE_VALIDATION.md](docs/STAGED_UPGRADE_VALIDATION.md)

- **Emergency Pause**: Admin can pause all operations
- **Access Control**: Role-based permissions
- **Input Validation**: Comprehensive parameter checks
- **Reentrancy Protection**: Prevent recursive calls
- **Overflow Protection**: Safe arithmetic operations

### Risk Mitigation
- **Slippage Protection**: Maximum acceptable price impact
- **Position Limits**: Maximum exposure per vault
- **Time Locks**: Delays for sensitive operations
- **Multi-signature**: Enhanced admin security
- **Audit Trail**: Complete operation logging

#### Swap-router slippage tolerance

`max_slippage_bps` and the router's `default_slippage` are integer basis
points (`100` = 1%). They accept values from `0` through `100` inclusive.
Values above `100` are rejected with `InvalidSlippage`; an invalid admin update
does not replace the previously configured value. Supplying no per-quote value
uses the validated configured default.

## 📊 Performance Metrics

### Key Performance Indicators
- **APY**: Annual percentage yield after fees
- **TVL**: Total value locked across all vaults
- **Harvest Efficiency**: Rewards harvested per gas spent
- **IL Impact**: Average impermanent loss experienced

#### Yield metric annualization

`YieldCalculator.calculateYieldFarmingMetrics` reports `baseApy`, `rewardApy`,
and `totalApy` in basis points. These are simple annualized snapshots using a
365-day year: the current daily trading-fee and reward rates are multiplied by
365 and divided by total liquidity. The calculation does not compound returns
and does not forecast changes in token prices, liquidity, volume, fee rates, or
reward emissions. The returned `annualization` object exposes these assumptions
(`daysPerYear`, `compounding`, and the caller-supplied `periodDays`) so a UI can
display them next to the APY instead of presenting the value as a guarantee.
- **User Retention**: User engagement and retention rates

### Analytics Dashboard
Real-time monitoring of:
- Vault performance and rankings
- Strategy effectiveness
- Risk metrics and alerts
- Gas usage and optimization
- User activity patterns

The `/transactions` history includes expandable [transaction confirmation details](docs/TRANSACTION_CONFIRMATION_DETAILS.md) showing the vault and pool selected for each transaction.

## 🌐 Network Support

### Testnet
- **RPC**: `https://soroban-testnet.stellar.org`
- **Horizon**: `https://horizon-testnet.stellar.org`
- **Network Passphrase**: `Test SDF Network ; September 2015`

### Mainnet
- **RPC**: `https://soroban.stellar.org`
- **Horizon**: `https://horizon.stellar.org`
- **Network Passphrase**: `Public Global Stellar Network ; September 2015`

### Supported Wallet Providers

The SDK and UI interact with user wallets only through the signing interface
exposed by the connected provider. Permissions are granted per request; the
SDK never stores private keys.

| Provider | Networks | Permissions Requested | Notes |
|----------|----------|------------------------|-------|
| Freighter | Testnet, Mainnet | Read account address, sign transactions | Browser extension; user approves each signature |
| Albedo | Testnet, Mainnet | Read account address, sign transactions | Web-based signer; no extension required |
| Keypair (`Keypair` from Stellar SDK) | Testnet, Mainnet | Sign transactions locally | Server-side bots only; the key must be supplied via environment configuration |

Behavior by case:
- **Normal**: the provider returns a public address and signs requested transactions after user approval.
- **Boundary**: a wallet on a network different from the configured `STELLAR_NETWORK` is rejected before any transaction is built.
- **Failure**: if a provider is missing, denies a permission, or returns a malformed signature, the operation fails with an explicit error and no transaction is submitted.

## 🔧 Configuration

### Environment Variables
Copy [`.env.example`](.env.example) to `.env` and fill in real values:

```bash
cp .env.example .env
```

```bash
# Network configuration
STELLAR_NETWORK=testnet
SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
HORIZON_URL=https://horizon-testnet.stellar.org

# Contract addresses
YIELD_ENGINE_ADDRESS=...
REWARD_DISTRIBUTOR_ADDRESS=...
REBALANCE_ENGINE_ADDRESS=...
STRATEGY_REGISTRY_ADDRESS=...

# Bot configuration
BOT_PRIVATE_KEY=...
HARVEST_THRESHOLD=1000
CHECK_INTERVAL=300000
```

`.env.example` also lists governance-related addresses
(`GOVERNANCE_CONTRACT`, `VOTING_ESCROW_CONTRACT`, etc.) read by
`sdk/src/governance.ts`. There is no working contract to deploy for those
yet — see [GOVERNANCE_STATUS.md](GOVERNANCE_STATUS.md). The SDK history reader
does support bounded pages via `getProposalPage()` / `paginateProposals()` for
keepers and UI callers, plus a per-account reporting surface through
`getParticipationSummary()` / `summarizeGovernanceParticipation()` (proposals
voted, for/against split, voting power used and participation rate).

### Optional Network Configuration Behavior

When optional network configuration fields or environment variables are omitted
(or contain only whitespace), the SDK resolves deterministic defaults via
`resolveNetworkConfig()` (and the preset `TESTNET_CONFIG` / `MAINNET_CONFIG`
objects):

- **Default network:** Omitting `network` defaults to `'testnet'`
  (`DEFAULT_NETWORK`).
- **Default endpoints:** Omitting `horizonUrl` / `sorobanRpcUrl` checks the
  matching network environment variables (`HORIZON_URL` / `SOROBAN_RPC_URL` for
  testnet, `MAINNET_HORIZON_URL` / `MAINNET_SOROBAN_RPC_URL` for mainnet,
  `FUTURENET_HORIZON_URL` / `FUTURENET_SOROBAN_RPC_URL` for futurenet) and falls
  back to the public Stellar endpoints in `DEFAULT_NETWORK_ENDPOINTS`.
- **Optional client config:**
  - `createVaultClient(vaultAddress)` defaults to `'testnet'` and does not
    require contract environment variables to construct.
  - `createGovernanceClient()` defaults to `'testnet'`, starts read-only when
    `keypair` is omitted, and reports unconfigured contracts via
    `isContractConfigured(...) === false`.
  - `StrategyRegistryClient` falls back to built-in default strategies when
    `contracts.strategyRegistry` is empty or unavailable.
- **Explicit failure cases:**
  - Passing an unsupported network name throws `NetworkConfigError`
    (`INVALID_NETWORK`) rather than silently targeting mainnet.
  - Supplying a malformed or non-`http(s)` endpoint URL (via config or env)
    throws `NetworkConfigError` (`INVALID_ENDPOINT_URL`).
  - Accessing an unset or whitespace-only contract ID on
    `TESTNET_CONFIG.contracts.*` / `MAINNET_CONFIG.contracts.*` throws
    `NetworkConfigError` (`MISSING_CONTRACT_ID`) naming the missing variable,
    and constructing `RebalancerClient` without a `rebalanceEngine` contract ID
    throws `RebalanceError` (`MISSING_CONTRACT_ID`).

Protocol parameter changes (fees, rebalance threshold, insurance reserve)
follow [docs/CONFIG_MIGRATION_CHECKLIST.md](docs/CONFIG_MIGRATION_CHECKLIST.md)
and `buildConfigMigrationChecklist()` in the SDK. A change that alters a stored
shape also needs the version bump and migration described in
[docs/UPGRADING.md](docs/UPGRADING.md).

### Dashboard environment variables

For the Next.js dashboard, use `ui/.env.example` as the source of truth.
Dashboard variables use the `NEXT_PUBLIC_` prefix because Next.js exposes
their values to browser code. Copy it to `ui/.env.local` for local
development; deployment platforms should set the variables in their
environment. Values are inlined at build time, so rebuild/redeploy after a
change.

Precedence, from highest to lowest, is:

1. existing shell or deployment-platform environment
2. `ui/.env.local`
3. `ui/.env.development.local` or `ui/.env.production.local`
4. `ui/.env.development` or `ui/.env.production`
5. `ui/.env`
6. built-in public testnet defaults, or an empty contract ID

An invalid or unknown `NEXT_PUBLIC_STELLAR_NETWORK` value defaults to
`testnet`. Blank or unset endpoint variables use the public endpoint for the
selected network, while blank or unset contract IDs remain empty and produce
an actionable unconfigured-contract error. Never put private keys or seed
phrases in dashboard variables. Full details and the variable table are in
[Dashboard environment variables](docs/DASHBOARD_ENVIRONMENT.md).

### Contract Deployment

There is no `scripts/` directory in this repo — deploy with the `soroban`
CLI directly. All commands below run from the **repository root** (that's
where `Cargo.toml` lives; the crate is *not* under `src/`).

> **One contract per wasm.** Soroban exports a contract's entrypoints under
> their plain function names, so two contracts cannot live in the same wasm
> binary — they collide on shared names such as `initialize` or `pause`. Each
> contract is behind a Cargo feature; build the one you are deploying with
> `--no-default-features --features <contract>`. A default `cargo build`
> (every feature) is for host builds and tests only. `src/governance.rs` is
> not part of the crate and is still incomplete — see
> [GOVERNANCE_STATUS.md](GOVERNANCE_STATUS.md).

Deployable contracts: `engine` (the umbrella `StellarLiquidityYieldEngine`),
`yield-vault`, `rebalance-engine`, `reward-distributor`, `strategy-registry`,
`il-insurance`, `actuary`.

```bash
# 0. One-time setup: install the wasm target and create/fund a testnet identity
rustup target add wasm32-unknown-unknown
soroban keys generate deployer --network testnet
soroban keys fund deployer --network testnet

# 1. Build one contract's wasm
cargo build --target wasm32-unknown-unknown --release \
  --no-default-features --features yield-vault
# -> target/wasm32-unknown-unknown/release/stellar_liquidity_yield_engine.wasm
# Repeat with a different --features value for each contract you deploy.

# 2. (Optional) Optimize the wasm binary size
soroban contract optimize \
  --wasm target/wasm32-unknown-unknown/release/stellar_liquidity_yield_engine.wasm

# 3. Deploy — prints the deployed CONTRACT_ID
soroban contract deploy \
  --wasm target/wasm32-unknown-unknown/release/stellar_liquidity_yield_engine.wasm \
  --source deployer \
  --network testnet

# 4. Initialize the deployed contract (use the CONTRACT_ID from step 3)
soroban contract invoke \
  --id CONTRACT_ID \
  --source deployer \
  --network testnet \
  -- \
  initialize \
  --admin $(soroban keys address deployer) \
  --strategy_registry STRATEGY_REGISTRY_ADDRESS \
  --reward_distributor REWARD_DISTRIBUTOR_ADDRESS

# 5. Verify it deployed correctly by reading back a value
soroban contract invoke \
  --id CONTRACT_ID \
  --source deployer \
  --network testnet \
  -- \
  get_admin
```

Save the resulting `CONTRACT_ID` into your `.env` file as
`YIELD_ENGINE_ADDRESS` (and repeat steps 3–4 for any other addresses you
need, such as `STRATEGY_REGISTRY_ADDRESS` and `REWARD_DISTRIBUTOR_ADDRESS`,
before running step 4 above).

Deployed instances, Wasm code and persistent entries also need periodic TTL
renewal; see [Soroban TTL renewal operations](docs/SOROBAN_TTL_RENEWAL.md).

## 🧪 Testing

For reproducible randomized swap path and quote tests, including seed replay
and known router limitations, see [Router fuzzing](docs/ROUTER_FUZZING.md).

For model-based `YieldVault` share accounting sequence tests (comparing
`deposit`, `withdraw`, and `harvest` sequences against a reference state
machine), run:
```bash
cargo test --test vault_share_model_tests
```

### Unit Tests
```bash
# Run contract tests (run from the repository root)
cargo test

# Run focused authorization role-change integration tests
cargo test --test authorization_role_change_tests
# Run token amount boundary tests (zero, minimum, maximum)
cargo test --test token_amount_boundary_tests

# Run SDK tests
cd sdk/
npm test

# Run component tests
cd ui/
npm test
```

For TTL renewal across repeated contract writes, see
[Storage TTL testing](docs/STORAGE_TTL_TESTING.md).

### Integration Tests
```bash
# Run full integration suite
npm run test:integration

# Run performance benchmarks
npm run test:performance
```

## 📚 API Reference

### Centralized SDK client options

SDK clients accept a single typed `SdkClientOptions` object for network and
RPC configuration (`network`, `horizonUrl`, `sorobanRpcUrl`, and `contracts`),
confirmation timing, telemetry, RPC health checks, signers, and cache hooks.
The positional constructors and factory signatures remain supported for
backward compatibility:

```typescript
import {
  createGovernanceClient,
  createRebalancerClient,
  createVaultClient,
} from 'stellar-liquidity-yield-engine-sdk';

const options = {
  network: 'testnet',
  contracts: { yieldEngine: 'C...', rebalanceEngine: 'C...' },
  confirmationTimeoutMs: 30_000,
  cache: { onInvalidate: (event) => clearReadCache(event) },
} as const;

const vault = createVaultClient('C...', options);
const rebalancer = createRebalancerClient(options);
const governance = createGovernanceClient({
  ...options,
  contracts: { governance: 'C...' },
});
```

Non-empty contract IDs are validated as Stellar contract (`C...`) addresses
before a client is constructed; malformed IDs throw `NetworkConfigError` with
code `INVALID_CONTRACT_ID`. Clients expose `getSupportedMethodVersions()` and
`supportsMethodVersion(method, version?)` so integrations can inspect the
contract ABI versions understood by the installed SDK build. `onCacheInvalidate`
registers a post-write hook (also configurable via `cache.onInvalidate`) that is
invoked only after a successful write, with hook failures isolated from the
transaction result.

### VaultClient
```typescript
class VaultClient {
  constructor(vaultAddress: Address, networkConfig: NetworkConfig, options?: VaultClientOptions)

  // Core operations
  deposit(keypair: any, params: DepositParams, options?: TransactionOptions): Promise<TransactionResult>
  withdraw(keypair: any, params: WithdrawParams, options?: TransactionOptions): Promise<TransactionResult>
  harvest(keypair: any, options?: TransactionOptions): Promise<TransactionResult>
  
  // Queries
  getVaultInfo(): Promise<VaultInfo>
  getMetrics(): Promise<VaultMetrics>
  getUserPosition(address: Address): Promise<UserPosition>
  getAPY(): Promise<number>
  getTVL(): Promise<bigint>
  
  // Admin functions
  pause(keypair: any, reason?: PauseReason, reasonDetails?: string, options?: TransactionOptions): Promise<TransactionResult>
  unpause(keypair: any, options?: TransactionOptions): Promise<TransactionResult>
}
```
Write calls (`VaultClient`, `RebalancerClient`, and
`GovernanceSDK.submitTransaction`) coordinate duplicate in-flight submissions by
semantic transaction intent and accept configurable confirmation polling
timeouts via `confirmationTimeoutMs` / `confirmationPollIntervalMs` (or
`timeoutMs` / `pollIntervalMs` on `GovernanceSDK.submitTransaction`). Values
must be positive finite numbers. Submission results include the inclusion
ledger, fee details, fee-bump information, XDRs, return values, and normalized
metadata when the RPC provides them. See
[Transaction lifecycle](docs/TRANSACTION_LIFECYCLE.md) for the full behavior and
explicit timeout result shapes.

### RebalancerClient
```typescript
class RebalancerClient {
  // Strategy management
  createStrategy(keypair: any, ...params): Promise<number>
  updateStrategy(keypair: any, ...params): Promise<void>
  getStrategies(): Promise<RebalanceStrategy[]>
  
  // Rebalancing
  analyzeRebalanceOpportunities(strategyId: number): Promise<RebalanceProposal[]>
  executeRebalance(keypair: any, proposal: RebalanceProposal): Promise<boolean>
  
  // Analytics
  getHistory(limit: number): Promise<RebalanceHistory[]>
  calculateImpermanentLoss(poolId: Address, ...): Promise<number>

  // Paginated history (shared iterator, see docs/CONTRACT_QUERY_PAGINATION.md)
  getHistoryPage(limit: number, offset: number): Promise<RebalanceHistory[]>
  getHistoryCount(): Promise<number>
  iterateHistory(options?: IterateHistoryOptions): AsyncIterable<IteratedPage<RebalanceHistory>>
  getAllHistoryPage(options?: IterateHistoryOptions): Promise<CollectedPages<RebalanceHistory>>
  getAllHistory(options?: IterateHistoryOptions): Promise<RebalanceHistory[]>
}
```

Paginated contract queries share one iterator, so callers do not hand-roll
offset loops:

```typescript
import { collectPages, paginateContractQuery } from 'stellar-liquidity-yield-engine-sdk';

const history = await rebalancerClient.getAllHistoryPage({ pageSize: 50 });
if (!history.complete) {
  console.warn(`truncated (${history.stoppedBy}) after ${history.itemCount} entries`);
}
```

`GovernanceSDK.iterateProposalPages()` / `getAllProposalsPage()` expose the
same behaviour for the proposal history. See
[Shared contract query pagination](docs/CONTRACT_QUERY_PAGINATION.md) for the
option reference and the boundary and failure rules.

### YieldCalculator
```typescript
class YieldCalculator {
  // Impermanent loss
  static calculateImpermanentLoss(initialRatio: number, currentRatio: number, timeElapsed: number): ImpermanentLossData
  static simulateImpermanentLoss(initialRatio: number, volatility: number, timePeriod: number, simulations: number): SimulationResult
  
  // Yield calculations
  static projectApy(historicalApy: number[], marketConditions: MarketConditions, timeHorizon: number): ApyProjection
  static estimateFeeRevenue(tvl: bigint, ...): FeeRevenue
  
  // Risk metrics
  static calculateSharpeRatio(returns: number[], riskFreeRate: number): number
  static calculateMaxDrawdown(values: number[]): MaxDrawdownData
}
```

## SDK Error and Retry API

For domain error types, retry options, transient-error detection, RPC wrapper behavior, and write-retry safety guidance, see [SDK Error and Retry API Reference](docs/SDK_ERROR_RETRY_API.md).

## 🤝 Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

### Development Workflow
1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests for new functionality
5. Submit a pull request

### Code Standards
- Rust: `cargo fmt` and `cargo clippy`
- TypeScript: ESLint and Prettier
- React: Component testing with Jest
- Documentation: Updated README and API docs

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🆘 Support

- **Documentation**: [GitHub Repository](https://github.com/Kevin737866/stellar-liquidity-yield-engine)
- **Discord**: [Stellar Yield Community](https://discord.gg/stellar-yield)
- **Issues**: [GitHub Issues](https://github.com/Kevin737866/stellar-liquidity-yield-engine/issues)
- **Email**: support@stellar-yield.com

## 🗺️ Roadmap

### Q1 2024
- [x] Core vault functionality
- [x] Auto-compounding system
- [x] Basic rebalancing engine
- [x] React UI components

### Q2 2024
- [ ] Advanced strategy system
- [ ] Cross-chain support
- [ ] Mobile app
- [ ] Governance features (in-progress scaffolding exists in `src/governance.rs` but does not compile or work yet — see [GOVERNANCE_STATUS.md](GOVERNANCE_STATUS.md))

### Q3 2024
- [ ] DeFi integrations
- [ ] Advanced analytics
- [ ] Insurance products
- [ ] Layer 2 optimization

### Q4 2024
- [ ] AI-powered optimization
- [ ] Social trading
- [ ] Enterprise features
- [ ] Regulatory compliance

## 📊 Performance Benchmarks

### Vault Operations
- **Deposit**: ~50,000 gas
- **Withdraw**: ~60,000 gas
- **Harvest**: ~45,000 gas
- **Rebalance**: ~80,000 gas

### SDK Performance
- **Vault Query**: <100ms
- **Strategy Analysis**: <500ms
- **Risk Calculation**: <200ms
- **Batch Operations**: <1s

### UI Metrics
- **Initial Load**: <2s
- **Transaction Response**: <500ms
- **Chart Rendering**: <300ms
- **Real-time Updates**: <100ms

## 🔍 Audits

### Security Audits
This project has not yet undergone a third-party security audit. Do not use in production
or with real funds until an audit has been completed. This section will be updated with
audit firm names, dates, and report links once an audit is performed.

### Reporting a Vulnerability
There is no bug bounty program at this time. If you discover a security issue, please
open a GitHub issue or contact the maintainers directly rather than disclosing it publicly.

---

**Built with ❤️ for the Stellar ecosystem**
