# Payment-schema migration baseline

Issue: [#399](https://github.com/LynxXProtocol/Pactum/issues/399) ("Establish an additive
payment-schema migration baseline").

This repository has no Pactum backend yet (`backend/src/db/migrations` and
`backend/src/db/migrate.ts` did not exist). PACT-009 (authorization/service boundary)
and PACT-013 (payment data model) are also absent. This change establishes the payment
schema baseline under `backend/src/db/` and documents the fixture interfaces those
dependencies must keep:

- **PACT-013 interface:** `0001_legacy_pact_baseline.sql` is the frozen pre-payment
  agreement schema. `pacts` is its table and `pact_id` is the payment foreign key. The
  fixture `backend/tests/fixtures/prior_v1_snapshot.sql` is a deterministic captured
  snapshot at schema version 1 with synthetic rows and no private pact terms.
- **PACT-009 interface:** `runMigrations` requires an authenticated
  `MigrationAuthorization` with role `migration_admin`. The service boundary owns
  authentication and role mapping; the migration module fails closed for any other
  role, blank actor, or missing authorization. It is not an HTTP endpoint.

When the real Pactum backend is available, keep `0001` and the version-1 fixture
unchanged and add new numbered migrations. Do not copy or edit the historical schema
inside a new migration.

## Migration boundaries

| Rule | Enforcement |
| --- | --- |
| Files are named `NNNN_lowercase_name.sql`, versions are contiguous from `0001` | `loadMigrations` rejects malformed names, duplicates, and gaps |
| Applied migrations are immutable | `schema_migrations` records name and SHA-256 checksum; a changed historical file fails with `MIGRATION_INTEGRITY_MISMATCH` before any pending migration runs |
| Forward-only, no down migrations | The runner never removes or reverts an applied migration; a database with applied versions missing from the directory fails with `MIGRATION_DRIFT` |
| Each migration is atomic | One transaction per pending migration includes the SQL and its `schema_migrations` row; a failure rolls back that migration and keeps earlier ones |
| Runner owns transaction boundaries | Migration SQL containing `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, or `RELEASE` is rejected |
| Additive payment baseline | `0002` and `0003` only add tables, indexes, and a view. Tests compare legacy DDL, columns, indexes, and rows before and after migration |

If a pending migration fails, it was never recorded, so fixing that pending file
forward and rerunning is safe. Once a migration is committed, change it only with a
new migration. Recovery from a bad applied migration uses a snapshot restore.

## Schema

| Migration | Objects | Notes |
| --- | --- | --- |
| `0001_legacy_pact_baseline` | `pacts`, `idx_pacts_status_created_at` | Frozen historical schema; no payment columns |
| `0002_create_payments_table` | `payments`, `idx_payments_pact_created_at`, `idx_payments_status` | New payment table: `pact_id` FK, per-pact unique `idempotency_key`, non-negative integer `amount_stroops` as text, status check (`pending`, `submitted`, `confirmed`, `failed`, `cancelled`), optional 64-hex `tx_hash`, and `confirmed_at` required exactly when status is `confirmed` |
| `0003_create_payment_audit_tables` | `payment_attempts`, `payment_events`, `pact_payment_summaries` | Attempt numbers unique per payment; uppercase `error_code` only; event idempotency key unique per payment; read-only view returns `NULL` `latest_payment_status` for legacy pacts without payments |

All timestamps are ISO-8601 text. Amounts stay exact text integers; no floating point
is introduced. Payment/attempt/event rows are additive, and foreign keys are enforced
by the SQLite connection.

### Legacy-read compatibility

- Old callers can keep reading `pacts` with the same columns, index, and rows.
  `backend/src/db/legacyRead.ts::readLegacyPact` uses only `0001` columns; tests assert
  identical results before and after `0002`/`0003`.
- New callers use `readPactPaymentSummary` (or `pact_payment_summaries`) and get
  `latestPaymentStatus: null` for a legacy pact with no payment row. No backfill is
  required.
- A database that already has `pacts` but has no `schema_migrations` row is not
  guessed or adopted automatically. The baseline migration fails with
  `MIGRATION_FAILED`, rolls back its own metadata table, and leaves the existing
  schema untouched.

## Runner contract

`runMigrations(db, { migrationsDir, authorization, lockTimeoutMs?, now? })` returns a
`MigrationReport` with `status` (`migrated` or `up_to_date`), `previousVersion`,
`currentVersion`, `skipped`, `applied`, and `completedAt`.

- **Authorization:** checked before any database or file read. `role` must be
  `migration_admin` and `actor` must be non-empty.
- **Idempotency:** a second run returns `up_to_date` with `applied: []`; the primary
  key on `schema_migrations.version` prevents duplicate rows.
- **Concurrency:** each step takes `BEGIN IMMEDIATE` and retries asynchronously while
  the lock is busy. Waiters re-read `schema_migrations` under the lock, so concurrent
  runners apply each pending version once. Timeout returns `LOCK_TIMEOUT` without
  changes.
- **Malformed input:** missing directory, empty directory, bad filename, empty or
  comment-only file, NUL byte, unterminated quote/comment, transaction control,
  malformed/non-contiguous metadata, changed historical checksum, and database drift
  all fail closed before pending work is applied.
- **Diagnostics:** `MigrationError` exposes a stable `code`, optional `version`,
  `migrationName`, and `appliedVersions`. Error messages and `formatMigrationReport`
  contain no SQL text or row data; quoted literals in SQLite error messages are
  redacted to `<redacted>`.
- **Runtime:** the runner uses Node's built-in `node:sqlite` module. Node.js >= 22.5
  is required for this backend module; the root SDK and UI keep their existing Node
  targets. No new dependency or lockfile change is added.

### Error codes

| Code | Meaning |
| --- | --- |
| `UNAUTHORIZED` | Missing authorization, blank actor, or role other than `migration_admin` |
| `INVALID_OPTIONS` / `INVALID_DATABASE` | Bad options or database connection |
| `INVALID_MIGRATIONS_DIR` / `INVALID_MIGRATION_FILE` | Missing/empty directory or malformed/unsafe migration file |
| `DUPLICATE_MIGRATION_VERSION` / `MIGRATION_GAP` | Migration numbering is not contiguous forward-only order |
| `INVALID_MIGRATION_METADATA` | `schema_migrations` contains a malformed or non-contiguous record |
| `MIGRATION_INTEGRITY_MISMATCH` | A recorded applied migration differs from the historical file |
| `MIGRATION_DRIFT` | Database has an applied version not present in this migration set; downgrade refused |
| `LOCK_TIMEOUT` | Another writer held the migration lock past `lockTimeoutMs` |
| `MIGRATION_FAILED` | Migration SQL or metadata write failed and rolled back; `appliedVersions` lists earlier committed versions |
| `DATABASE_ERROR` | SQLite error outside migration execution |
| `SNAPSHOT_FAILED` / `INVALID_SNAPSHOT` | Snapshot creation/restore problem or invalid snapshot header |

## Recovery procedure

1. **Pending migration failed.** The runner rolled back that migration. Inspect the
   safe error (`code`, `version`, `migrationName`, `appliedVersions`). Fix the pending
   SQL file forward and run `runMigrations` again; earlier committed versions stay
   applied.
2. **Applied migration is bad or data must roll back.** Restore the snapshot taken
   before the batch:
   ```ts
   import {
     createSchemaSnapshot,
     restoreSchemaSnapshot,
     openSqliteDatabase,
     runMigrations,
   } from './backend/src/db';

   // Before migrating, while the database is not in a transaction:
   createSchemaSnapshot(db, './state/prior-v1.snapshot.sqlite');

   // Recovery: close all connections to the database first.
   restoreSchemaSnapshot('./state/prior-v1.snapshot.sqlite', './state/pacts.sqlite');
   const restored = openSqliteDatabase('./state/pacts.sqlite');
   await runMigrations(restored, {
     migrationsDir: './backend/src/db/migrations',
     authorization: { actor: 'operator-id', role: 'migration_admin' },
   });
   ```
   `createSchemaSnapshot` uses `VACUUM INTO` and refuses to overwrite an existing
   snapshot. `restoreSchemaSnapshot` validates the SQLite header before replacing the
   database with a write-then-rename copy, so an invalid snapshot leaves the current
   database file unchanged. The integration test proves this path against the captured
   version-1 fixture.
3. **Never delete the `schema_migrations` row for an applied migration.** That creates
   metadata drift and is refused or risks re-running historical DDL. Use a snapshot
   restore or a new forward migration.

## Validation evidence

Commands run in this workspace (Node v24.22.1):

```text
npm run typecheck:backend   # tsc -p backend/tsconfig.json --noEmit -> exit 0
npm run test:backend        # jest --config backend/jest.config.js --runInBand -> exit 0
                            # 2 suites, 17 tests passed
```

`pnpm` is not installed in this repository and there is no `check` script, so the
repository's npm scripts are used. Backend tests cover:

- authorization failure (missing, blank, non-admin) with no database writes;
- fresh apply and idempotent rerun;
- malformed directory/filenames/content/quoting/transaction control/duplicates/gaps;
- changed historical checksum, database drift, malformed metadata, untracked baseline;
- failed migration rollback, forward-fix recovery, and snapshot restore recovery;
- real multi-process concurrency on one SQLite file (three workers, each version
  applied once);
- lock timeout when another connection holds `BEGIN IMMEDIATE`;
- legacy DDL/columns/indexes/rows and legacy reader compatibility before/after;
- payment/attempt/event constraints, idempotency keys, foreign keys, malformed values;
- no private sentinel text in errors, serialized errors, or safe reports;
- snapshot overwrite refusal and invalid snapshot restore refusal.

Deterministic fixtures:

- `backend/tests/fixtures/prior_v1_snapshot.sql` — captured version-1 schema with three
  synthetic legacy pacts and the frozen `0001` checksum
  (`d4de2c5f79c8612ac7892c98bd0cc10a3131fef43cfc13ce710659ec34e58c6c`).
- `backend/tests/migrate.test.ts` creates temporary migration directories with fixed
  SQL for every failure case; no production data, credentials, keys, or seed phrases
  are used.
