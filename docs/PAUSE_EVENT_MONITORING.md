# Pause Event Monitoring Guide

This guide explains how monitors and dashboards can consume pause events with reason categories to track and alert on vault and rebalance engine pauses.

## Overview

Pause events now include structured reason categories that help monitoring systems understand why a system was paused. This enables:

- **Targeted alerts**: Different alert thresholds for different pause reasons
- **Dashboard filtering**: Group and visualize pauses by cause
- **Automated responses**: Trigger different actions based on pause reason
- **Audit trails**: Maintain detailed records of why pauses occurred

## Pause Reason Categories

Operators can replace the on-chain catalog at any time through the admin-only
`set_pause_reason_catalog` entrypoint on the rebalance engine and umbrella
engine. Each entry has a stable numeric `code` and a display `label`; labels
must be non-empty and no longer than 64 UTF-8 bytes, and a catalog may contain
at most 16 entries. `pause_with_reason(admin, code)` rejects codes that are not
in the current catalog. Existing `pause(admin)` callers remain valid and
produce an uncategorized pause. Unpausing clears the active category.

Use `get_pause_reason_catalog()` to render the current operator configuration
and `get_pause_reason()` to inspect the category attached to the active pause.

| Reason | Description | Typical Use Case |
|--------|-------------|----------------|
| `security` | Security concern detected (exploit, suspicious activity) | Critical alerts, immediate investigation |
| `circuit_breaker` | Circuit breaker triggered (high volatility, large slippage) | High-priority alerts, risk monitoring |
| `slippage_protection` | Price deviation exceeded threshold | Medium-priority alerts, market conditions |
| `maintenance` | Scheduled maintenance or upgrade | Informational, planned downtime |
| `governance` | Governance decision or protocol vote | Informational, protocol changes |
| `liquidity_issue` | Insufficient liquidity in pool | Medium-priority alerts, liquidity monitoring |
| `emergency` | Emergency situation requiring immediate pause | Critical alerts, immediate response |
| `manual` | Manual administrative pause | Informational, admin action |

## Emergency multisig actions

The vault's multisig `emergency_pause` and `emergency_unpause` entrypoints
require a reason string in addition to the signer set. The reason is published
with the event, so a monitor can tell why the vault was paused or resumed
without reconstructing the multisig session:

```text
topics: ("emergency_pause",)
data:   (contract_address, reason)
```

```text
topics: ("emergency_unpause",)
data:   (contract_address, reason)
```

- The reason must be non-empty and at most 256 bytes. An empty reason fails
  with `EmergencyReasonRequired` (20); an over-long one fails with
  `EmergencyReasonTooLong` (21). Neither failure changes the paused state.
- The 256-byte limit is a byte length, not a character count. A UTF-8 reason
  with multi-byte characters consumes more than one byte per character.
- Read the reason from the second element of the event data to display or
  alert on it. The first element remains the emitting vault address, so
  existing address-based filters keep working.

## Consuming Pause Events

### VaultClient Example

```typescript
import { VaultClient, PauseReason } from '@stellar-liquidity-yield-engine/sdk';

const vaultClient = new VaultClient(vaultAddress, networkConfig);

// Listen for pause events
vaultClient.on('pause', (event) => {
  console.log(`Vault paused at ${new Date(event.timestamp * 1000).toISOString()}`);
  console.log(`Reason: ${event.reason}`);
  console.log(`Details: ${event.reasonDetails || 'No details provided'}`);

  // Take action based on reason
  switch (event.reason) {
    case 'security':
      // Trigger critical alert
      alertSecurityTeam(event);
      break;
    case 'circuit_breaker':
      // Log to risk monitoring system
      logRiskEvent(event);
      break;
    case 'maintenance':
      // Update dashboard with planned downtime
      updateMaintenanceStatus(event);
      break;
    default:
      // Log informational event
      logInfo(event);
  }
});

// Listen for unpause events
vaultClient.on('unpause', (event) => {
  console.log(`Vault unpaused at ${new Date(event.timestamp * 1000).toISOString()}`);
  // Clear alerts, resume monitoring
});

// Listen for all vault events
vaultClient.on('vaultEvent', (event) => {
  // Central event handler for all vault events
  sendToMonitoringDashboard(event);
});
```

### RebalancerClient Example

```typescript
import { RebalancerClient, PauseReason } from '@stellar-liquidity-yield-engine/sdk';

const rebalancerClient = new RebalancerClient(networkConfig);

// Listen for pause events
rebalancerClient.on('pause', (event) => {
  console.log(`Rebalance engine paused at ${new Date(event.timestamp * 1000).toISOString()}`);
  console.log(`Reason: ${event.reason}`);
  console.log(`Details: ${event.reasonDetails || 'No details provided'}`);

  // Route to appropriate monitoring channel
  if (event.reason === 'security' || event.reason === 'emergency') {
    sendToCriticalAlerts(event);
  } else if (event.reason === 'circuit_breaker' || event.reason === 'slippage_protection') {
    sendToRiskMonitoring(event);
  } else {
    sendToOperationalLogs(event);
  }
});

// Listen for unpause events
rebalancerClient.on('unpause', (event) => {
  console.log(`Rebalance engine unpaused at ${new Date(event.timestamp * 1000).toISOString()}`);
  // Resume rebalancing operations
});
```

## Dashboard Integration

### Example: Pause Reason Dashboard

```typescript
// Aggregate pause events by reason for dashboard display
const pauseStats = {
  security: 0,
  circuit_breaker: 0,
  slippage_protection: 0,
  maintenance: 0,
  governance: 0,
  liquidity_issue: 0,
  emergency: 0,
  manual: 0
};

vaultClient.on('pause', (event) => {
  if (event.reason) {
    pauseStats[event.reason]++;
    updateDashboardCharts(pauseStats);
  }
});

// Display pause events in a timeline
const pauseTimeline: Array<{
  timestamp: number;
  reason: PauseReason;
  details?: string;
}> = [];

vaultClient.on('pause', (event) => {
  pauseTimeline.push({
    timestamp: event.timestamp,
    reason: event.reason!,
    details: event.reasonDetails
  });
  renderTimeline(pauseTimeline);
});
```

### Example: Alert Routing

```typescript
interface AlertConfig {
  reason: PauseReason;
  severity: 'critical' | 'high' | 'medium' | 'low';
  channels: string[];
  autoResponse?: () => void;
}

const alertConfigs: AlertConfig[] = [
  {
    reason: 'security',
    severity: 'critical',
    channels: ['pagerduty', 'slack-security', 'email-oncall'],
    autoResponse: () => emergencyShutdown()
  },
  {
    reason: 'emergency',
    severity: 'critical',
    channels: ['pagerduty', 'slack-ops', 'email-oncall'],
    autoResponse: () => initiateEmergencyProtocol()
  },
  {
    reason: 'circuit_breaker',
    severity: 'high',
    channels: ['slack-risk', 'email-risk-team']
  },
  {
    reason: 'slippage_protection',
    severity: 'medium',
    channels: ['slack-ops']
  },
  {
    reason: 'liquidity_issue',
    severity: 'medium',
    channels: ['slack-ops', 'email-liquidity-team']
  },
  {
    reason: 'maintenance',
    severity: 'low',
    channels: ['slack-ops']
  },
  {
    reason: 'governance',
    severity: 'low',
    channels: ['slack-governance']
  },
  {
    reason: 'manual',
    severity: 'low',
    channels: ['slack-ops']
  }
];

function handlePauseEvent(event: { reason?: PauseReason; reasonDetails?: string }) {
  if (!event.reason) return;

  const config = alertConfigs.find(c => c.reason === event.reason);
  if (config) {
    sendAlert({
      severity: config.severity,
      channels: config.channels,
      message: `Pause event: ${event.reason} - ${event.reasonDetails || 'No details'}`,
      timestamp: Date.now()
    });

    if (config.autoResponse) {
      config.autoResponse();
    }
  }
}
```

## Monitoring Best Practices

1. **Separate alert channels**: Route different pause reasons to appropriate teams
   - Security/emergency → On-call team
   - Circuit breaker/slippage → Risk team
   - Maintenance → Operations team
   - Governance → Protocol team

2. **Set appropriate thresholds**: Not all pauses require immediate action
   - Critical: security, emergency
   - High: circuit_breaker
   - Medium: slippage_protection, liquidity_issue
   - Low: maintenance, governance, manual

3. **Track pause frequency**: Monitor for repeated pauses of the same type
   - Frequent circuit_breaker pauses may indicate market instability
   - Repeated security pauses may require protocol review

4. **Correlate with other metrics**: Combine pause events with
   - TVL changes
   - APY fluctuations
   - Gas price spikes
   - Network congestion

5. **Maintain audit trail**: Store all pause events with reasons for
   - Regulatory compliance
   - Post-incident analysis
   - Protocol governance

## Emergency Audit History

Emergency interventions are recorded in an append-only audit history. Once an emergency event is recorded, it cannot be edited, rewritten, or reordered. This preserves an immutable record of emergency interventions and prevents cover-ups.

### Invariants

- **Append-only**: New emergency events are added to the end of the history. Existing entries are never mutated or removed.
- **Order preserved**: Entries remain in the sequence they were recorded; the history is not sorted or reordered after the fact.
- **Non-editable**: There is no public API to modify or delete a recorded emergency event.
- **Append only via recording**: Emergency events enter the history only through the emergency action path, not through general history mutation methods.

### Consuming the Audit History

```typescript
import { VaultClient } from '@stellar-liquidity-yield-engine/sdk';

const vaultClient = new VaultClient(vaultAddress, networkConfig);

// Read the append-only emergency audit history
const history = await vaultClient.getEmergencyAuditHistory();

for (const entry of history) {
  console.log(`[${entry.sequence}] ${new Date(entry.timestamp * 1000).toISOString()} ${entry.action}`);
  console.log(`Reason: ${entry.reason || 'not provided'}`);
  console.log(`Details: ${entry.details || 'not provided'}`);
}
```

### Verifying Integrity

To verify that the history has not been tampered with, check that sequence numbers are strictly increasing and that timestamps are non-decreasing. Any gap, duplicate, or out-of-order entry indicates an integrity violation.

```typescript
function assertAppendOnly(history: Array<{ sequence: number; timestamp: number }>) {
  for (let i = 1; i < history.length; i++) {
    const prev = history[i - 1];
    const curr = history[i];
    if (curr.sequence !== prev.sequence + 1) {
      throw new Error(`Sequence gap at index ${i}`);
    }
    if (curr.timestamp < prev.timestamp) {
      throw new Error(`Timestamp regression at index ${i}`);
    }
  }
}
```

## Event Schema

### VaultEvent

```typescript
interface VaultEvent {
  type: 'deposit' | 'withdraw' | 'harvest' | 'pause' | 'unpause';
  vault: Address;
  user?: Address;
  amount?: bigint;
  timestamp: number; // Unix timestamp in seconds
  data?: any;
  reason?: PauseReason; // Only present for pause/unpause events
  reasonDetails?: string; // Additional context about the pause reason
}
```

### RebalanceEvent

```typescript
interface RebalanceEvent {
  type: 'proposal' | 'execution' | 'failure' | 'pause' | 'unpause';
  strategy: number;
  fromPool?: Address;
  toPool?: Address;
  amount?: bigint;
  timestamp: number; // Unix timestamp in seconds
  data?: any;
  reason?: PauseReason; // Only present for pause/unpause events
  reasonDetails?: string; // Additional context about the pause reason
}
```

### EmergencyAuditEntry

```typescript
interface EmergencyAuditEntry {
  sequence: number; // Strictly increasing, assigned on append
  timestamp: number; // Unix timestamp in seconds
  action: string; // Emergency action taken
  reason?: PauseReason;
  details?: string;
  actor?: Address; // Address that initiated the action
}
```

## Testing Event Consumption

See `sdk/src/pauseEvents.test.ts` for comprehensive tests covering:
- All pause reason categories
- Event emission with and without details
- Both VaultClient and RebalancerClient
- Event listener registration
- Type validation

See `sdk?src/emergencyAuditHistory.test.ts` for audit-history integrity tests covering:
- Append-only behavior: existing entries are unchanged after new emergency events
- Sequence numbers remain strictly increasing and in recorded order
- Timestamps are non-decreasing
- No public mutation path exists for recorded entries

Run tests with:
```bash
npm test -- pauseEvents.test.ts
npm test -- emergencyAuditHistory.test.ts
```

## Contract Pause & Unpause Verification

See `tests/pause_unpause_tests.rs` for Rust integration tests verifying pause and unpause behavior across every mutating contract entrypoint:

- **`StellarLiquidityYieldEngine`**: `update_strategy_registry` and `update_reward_distributor` are blocked when paused or when the circuit breaker is tripped, and restored on `unpause` / `reset_circuit_breaker`.
- **`YieldVault`**: `deposit`, `withdraw`, and `harvest` are blocked on `pause` or multisig `emergency_pause`, and restored on `unpause` or `emergency_unpause` (including cross-recovery).
- **`RebalanceEngine`**: `create_strategy`, `update_strategy`, `analyze_rebalance_opportunities`, `execute_rebalance`, `update_pool_apy`, `record_feed_validation_failure`, `record_feed_validation_success`, `scan_opportunities`, and `execute_flash_rebalance` are blocked while paused and restored on `unpause`.
- **`StrategyRegistry`**: `register_strategy`, `update_strategy`, and `record_performance` are blocked while paused and restored on `unpause`; admin governance actions (`approve_strategy`, `deactivate_strategy`) remain available.
- **`MultiRewardDistributor`**: `add_reward_stream` and `claim_rewards` are blocked while paused and restored on `unpause`; `emergency_withdraw` remains available.
- **`SwapRouter`**: `update_pool_reserves` is blocked on `pause_oracle` and restored on `unpause_oracle`.

Run the contract pause/unpause tests with:
```bash
cargo test --test pause_unpause_tests
```
