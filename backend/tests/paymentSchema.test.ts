import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  MIGRATION_ADMIN_ROLE,
  MigrationError,
  createSchemaSnapshot,
  loadMigrations,
  openSqliteDatabase,
  restoreSchemaSnapshot,
  runMigrations,
  type MigrationDatabase,
} from '../src/db/migrate';
import { readLegacyPact, readPactPaymentSummary } from '../src/db/legacyRead';

const MIGRATIONS_DIR = path.join(__dirname, '../src/db/migrations');
const FIXTURE_SQL = fs.readFileSync(
  path.join(__dirname, 'fixtures/prior_v1_snapshot.sql'),
  'utf8',
);
const AUTH = { actor: 'operator-test', role: MIGRATION_ADMIN_ROLE };
const fixedNow = () => new Date('2026-02-01T00:00:00.000Z');

let tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openPriorSnapshot() {
  const dir = makeTempDir('pact-payment-schema-');
  const dbPath = path.join(dir, 'pacts.sqlite');
  const db = openSqliteDatabase(dbPath);
  db.exec(FIXTURE_SQL);
  return { dir, dbPath, db };
}

function expectSqlFailure(db: MigrationDatabase, sql: string): void {
  let failed = false;
  try {
    db.exec(sql);
  } catch {
    failed = true;
  }
  expect(failed).toBe(true);
}

function schemaRows(db: MigrationDatabase): Array<{ type: string; name: string; sql: string | null }> {
  return db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'view') ORDER BY type, name")
    .all() as Array<{ type: string; name: string; sql: string | null }>;
}

function legacyRows(db: MigrationDatabase) {
  return db
    .prepare(
      `SELECT id, network, status, asset, amount_stroops, created_at, updated_at
       FROM pacts ORDER BY id`,
    )
    .all();
}

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe('payment schema baseline', () => {
  it('keeps the frozen baseline fixture aligned with the historical migration', () => {
    const migrations = loadMigrations(MIGRATIONS_DIR);
    expect(migrations.map((item) => item.version)).toEqual([1, 2, 3]);
    expect(migrations[0].name).toBe('legacy_pact_baseline');

    const db = openSqliteDatabase(':memory:');
    db.exec(FIXTURE_SQL);
    const metadata = db
      .prepare('SELECT version, name, checksum FROM schema_migrations')
      .all() as Array<{ version: number; name: string; checksum: string }>;
    expect(metadata).toEqual([
      {
        version: 1,
        name: migrations[0].name,
        checksum: migrations[0].checksum,
      },
    ]);
    db.close();
  });

  it('adds payment tables without changing legacy tables, indexes, rows, or legacy reads', async () => {
    const { db } = openPriorSnapshot();

    const pactsDdlBefore = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pacts'")
      .get();
    const pactsIndexBefore = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_pacts_status_created_at'")
      .get();
    const pactsColumnsBefore = db.prepare('PRAGMA table_info(pacts)').all();
    const rowsBefore = legacyRows(db);
    const legacyReadBefore = readLegacyPact(db, 'pact-legacy-testnet-001');
    expect(legacyReadBefore).toEqual({
      id: 'pact-legacy-testnet-001',
      network: 'testnet',
      status: 'active',
      asset: 'XLM',
      amountStroops: '25000000',
      createdAt: '2026-01-10T09:00:00.000Z',
      updatedAt: '2026-01-12T09:00:00.000Z',
    });

    const report = await runMigrations(db, {
      migrationsDir: MIGRATIONS_DIR,
      authorization: AUTH,
      now: fixedNow,
    });
    expect(report.status).toBe('migrated');
    expect(report.previousVersion).toBe(1);
    expect(report.currentVersion).toBe(3);
    expect(report.applied.map((item) => item.version)).toEqual([2, 3]);
    expect(report.skipped.map((item) => item.version)).toEqual([1]);

    expect(
      db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pacts'").get(),
    ).toEqual(pactsDdlBefore);
    expect(
      db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_pacts_status_created_at'",
        )
        .get(),
    ).toEqual(pactsIndexBefore);
    expect(db.prepare('PRAGMA table_info(pacts)').all()).toEqual(pactsColumnsBefore);
    expect(legacyRows(db)).toEqual(rowsBefore);
    expect(readLegacyPact(db, 'pact-legacy-testnet-001')).toEqual(legacyReadBefore);

    const viewRows = db
      .prepare(
        `SELECT pact_id, pact_status, asset, amount_stroops, latest_payment_status
         FROM pact_payment_summaries ORDER BY pact_id`,
      )
      .all() as Array<Record<string, unknown>>;
    expect(viewRows).toHaveLength(3);
    expect(viewRows.every((row) => row.latest_payment_status === null)).toBe(true);
    expect(readPactPaymentSummary(db, 'pact-legacy-testnet-001')).toEqual({
      pactId: 'pact-legacy-testnet-001',
      pactStatus: 'active',
      asset: 'XLM',
      amountStroops: '25000000',
      latestPaymentStatus: null,
    });
    expect(readPactPaymentSummary(db, 'missing-pact')).toBeNull();

    const objectNames = schemaRows(db).map((row) => row.name);
    expect(objectNames).toEqual(
      expect.arrayContaining([
        'payments',
        'payment_attempts',
        'payment_events',
        'pact_payment_summaries',
        'idx_payments_pact_created_at',
        'idx_payments_status',
      ]),
    );
    db.close();
  });

  it('enforces payment, attempt, event, idempotency, and foreign-key constraints', async () => {
    const { db } = openPriorSnapshot();
    await runMigrations(db, {
      migrationsDir: MIGRATIONS_DIR,
      authorization: AUTH,
      now: fixedNow,
    });

    db.exec(`
      INSERT INTO payments (
        id, pact_id, idempotency_key, asset, amount_stroops, status, tx_hash,
        created_at, updated_at, confirmed_at
      ) VALUES (
        'pay-001', 'pact-legacy-testnet-001', 'idem-001', 'XLM', '25000000', 'pending', NULL,
        '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', NULL
      );
      INSERT INTO payment_attempts (
        id, payment_id, attempt_number, status, error_code, created_at, updated_at
      ) VALUES (
        'att-001', 'pay-001', 1, 'submitted', NULL,
        '2026-02-01T00:00:01.000Z', '2026-02-01T00:00:01.000Z'
      );
      INSERT INTO payment_events (
        payment_id, event_type, idempotency_key, occurred_at
      ) VALUES (
        'pay-001', 'created', 'evt-created', '2026-02-01T00:00:00.000Z'
      );
    `);

    expect(readPactPaymentSummary(db, 'pact-legacy-testnet-001')?.latestPaymentStatus).toBe('pending');

    // Idempotency is scoped per pact for payments and per payment for events.
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at)
       VALUES ('pay-dup', 'pact-legacy-testnet-001', 'idem-001', 'XLM', '25000000', 'pending', 't', 't')`,
    );
    db.exec(`
      INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at)
      VALUES ('pay-002', 'pact-legacy-testnet-003', 'idem-001', 'USDC', '5000000', 'pending', '2026-02-01T00:00:02.000Z', '2026-02-01T00:00:02.000Z')
    `);
    expectSqlFailure(
      db,
      `INSERT INTO payment_events (payment_id, event_type, idempotency_key, occurred_at)
       VALUES ('pay-001', 'submitted', 'evt-created', '2026-02-01T00:00:02.000Z')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payment_attempts (id, payment_id, attempt_number, status, created_at, updated_at)
       VALUES ('att-dup', 'pay-001', 1, 'submitted', 't', 't')`,
    );

    // Malformed values fail closed at the schema boundary.
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at)
       VALUES ('pay-bad-amount', 'pact-legacy-testnet-001', 'idem-bad-amount', 'XLM', '12.5', 'pending', 't', 't')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, tx_hash, created_at, updated_at)
       VALUES ('pay-bad-hash', 'pact-legacy-testnet-001', 'idem-bad-hash', 'XLM', '1', 'pending', 'abc', 't', 't')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at, confirmed_at)
       VALUES ('pay-bad-confirmed', 'pact-legacy-testnet-001', 'idem-bad-confirmed', 'XLM', '1', 'confirmed', 't', 't', NULL)`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at, confirmed_at)
       VALUES ('pay-bad-pending', 'pact-legacy-testnet-001', 'idem-bad-pending', 'XLM', '1', 'pending', 't', 't', '2026-02-01T00:00:00.000Z')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at)
       VALUES ('pay-bad-status', 'pact-legacy-testnet-001', 'idem-bad-status', 'XLM', '1', 'settled', 't', 't')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payments (id, pact_id, idempotency_key, asset, amount_stroops, status, created_at, updated_at)
       VALUES ('pay-bad-fk', 'missing-pact', 'idem-bad-fk', 'XLM', '1', 'pending', 't', 't')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payment_attempts (id, payment_id, attempt_number, status, error_code, created_at, updated_at)
       VALUES ('att-bad-code', 'pay-001', 2, 'failed', 'lowercase code', 't', 't')`,
    );
    expectSqlFailure(
      db,
      `INSERT INTO payment_attempts (id, payment_id, attempt_number, status, created_at, updated_at)
       VALUES ('att-bad-number', 'pay-001', 0, 'pending', 't', 't')`,
    );

    db.exec(`
      INSERT INTO payments (
        id, pact_id, idempotency_key, asset, amount_stroops, status, tx_hash,
        created_at, updated_at, confirmed_at
      ) VALUES (
        'pay-confirmed', 'pact-legacy-mainnet-002', 'idem-confirmed', 'USDC', '1000000000', 'confirmed',
        '${'a'.repeat(64)}', '2026-02-01T00:00:05.000Z', '2026-02-01T00:00:05.000Z', '2026-02-01T00:00:05.000Z'
      );
    `);
    expect(readPactPaymentSummary(db, 'pact-legacy-mainnet-002')?.latestPaymentStatus).toBe('confirmed');
    db.close();
  });

  it('recovers the prior snapshot after a bad migration and reruns cleanly', async () => {
    const { dir, dbPath, db } = openPriorSnapshot();
    const rowsBefore = legacyRows(db);
    const legacyReadBefore = readLegacyPact(db, 'pact-legacy-testnet-001');

    const snapshotPath = path.join(dir, 'prior-v1.snapshot.sqlite');
    createSchemaSnapshot(db, snapshotPath);
    expect(fs.existsSync(snapshotPath)).toBe(true);

    await runMigrations(db, {
      migrationsDir: MIGRATIONS_DIR,
      authorization: AUTH,
      now: fixedNow,
    });
    expect(schemaRows(db).map((row) => row.name)).toContain('payments');

    db.close();
    restoreSchemaSnapshot(snapshotPath, dbPath);
    const restored = openSqliteDatabase(dbPath);
    const restoredMetadata = restored
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number }>;
    expect(restoredMetadata.map((row) => row.version)).toEqual([1]);
    expect(schemaRows(restored).map((row) => row.name)).not.toContain('payments');
    expect(legacyRows(restored)).toEqual(rowsBefore);
    expect(readLegacyPact(restored, 'pact-legacy-testnet-001')).toEqual(legacyReadBefore);

    const rerun = await runMigrations(restored, {
      migrationsDir: MIGRATIONS_DIR,
      authorization: AUTH,
      now: fixedNow,
    });
    expect(rerun.status).toBe('migrated');
    expect(rerun.previousVersion).toBe(1);
    expect(rerun.currentVersion).toBe(3);
    expect(schemaRows(restored).map((row) => row.name)).toContain('payments');
    expect(legacyRows(restored)).toEqual(rowsBefore);
    expect(readLegacyPact(restored, 'pact-legacy-testnet-001')).toEqual(legacyReadBefore);
    restored.close();
  });

  it('refuses to overwrite snapshots or restore invalid snapshot files', async () => {
    const { dir, dbPath, db } = openPriorSnapshot();
    const snapshotPath = path.join(dir, 'snapshot.sqlite');
    createSchemaSnapshot(db, snapshotPath);

    let overwriteError: MigrationError | null = null;
    try {
      createSchemaSnapshot(db, snapshotPath);
    } catch (err) {
      overwriteError = err as MigrationError;
    }
    expect(overwriteError?.code).toBe('SNAPSHOT_FAILED');
    expect(overwriteError?.message).toContain('overwrite');

    const invalidSnapshot = path.join(dir, 'not-a-database.sqlite');
    fs.writeFileSync(invalidSnapshot, 'this is not a SQLite database', 'utf8');
    const bytesBefore = fs.readFileSync(dbPath);

    for (const candidate of [invalidSnapshot, path.join(dir, 'missing.sqlite')]) {
      let restoreError: MigrationError | null = null;
      try {
        restoreSchemaSnapshot(candidate, dbPath);
      } catch (err) {
        restoreError = err as MigrationError;
      }
      expect(restoreError).toBeInstanceOf(MigrationError);
      expect(restoreError?.code).toBe('INVALID_SNAPSHOT');
    }
    expect(fs.readFileSync(dbPath).equals(bytesBefore)).toBe(true);
    db.close();
  });
});
