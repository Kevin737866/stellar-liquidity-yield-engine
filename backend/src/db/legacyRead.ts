/**
 * Legacy-read compatibility helpers for the payment schema baseline.
 *
 * `readLegacyPact` is the shape old callers used before the payment tables
 * existed. It reads only 0001 columns, so it returns the same result before and
 * after migrations 0002/0003.
 *
 * `readPactPaymentSummary` is the new read shape. It uses the additive view
 * from 0003 and returns `latestPaymentStatus: null` for legacy pacts that have
 * no payment row, so historical rows need no backfill.
 */

import type { MigrationDatabase } from './migrate';

export interface LegacyPactRecord {
  id: string;
  network: string;
  status: string;
  asset: string;
  amountStroops: string;
  createdAt: string;
  updatedAt: string;
}

export interface PactPaymentSummary {
  pactId: string;
  pactStatus: string;
  asset: string;
  amountStroops: string;
  latestPaymentStatus: string | null;
}

function assertPactId(pactId: string): void {
  if (typeof pactId !== 'string' || pactId.trim().length === 0) {
    throw new TypeError('pactId must be a non-empty string');
  }
}

export function readLegacyPact(db: MigrationDatabase, pactId: string): LegacyPactRecord | null {
  assertPactId(pactId);
  const row = db
    .prepare(
      `SELECT id, network, status, asset, amount_stroops, created_at, updated_at
       FROM pacts
       WHERE id = ?`,
    )
    .get(pactId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    network: String(row.network),
    status: String(row.status),
    asset: String(row.asset),
    amountStroops: String(row.amount_stroops),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function readPactPaymentSummary(
  db: MigrationDatabase,
  pactId: string,
): PactPaymentSummary | null {
  assertPactId(pactId);
  const row = db
    .prepare(
      `SELECT pact_id, pact_status, asset, amount_stroops, latest_payment_status
       FROM pact_payment_summaries
       WHERE pact_id = ?`,
    )
    .get(pactId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    pactId: String(row.pact_id),
    pactStatus: String(row.pact_status),
    asset: String(row.asset),
    amountStroops: String(row.amount_stroops),
    latestPaymentStatus:
      row.latest_payment_status === null || row.latest_payment_status === undefined
        ? null
        : String(row.latest_payment_status),
  };
}
