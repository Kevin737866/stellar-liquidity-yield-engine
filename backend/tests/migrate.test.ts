import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import * as ts from 'typescript';
import {
  MIGRATION_ADMIN_ROLE,
  MigrationError,
  formatMigrationReport,
  loadMigrations,
  openSqliteDatabase,
  runMigrations,
  type MigrationDatabase,
  type MigrationErrorCode,
  type RunMigrationsOptions,
} from '../src/db/migrate';

const MIGRATIONS_DIR = path.join(__dirname, '../src/db/migrations');
const BASELINE_SQL = fs.readFileSync(
  path.join(MIGRATIONS_DIR, '0001_legacy_pact_baseline.sql'),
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

function makeMigrations(files: Record<string, string>): string {
  const dir = path.join(makeTempDir('pact-migrations-'), 'migrations');
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, sql] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), sql, 'utf8');
  }
  return dir;
}

function run(
  db: MigrationDatabase,
  migrationsDir: string,
  overrides: Partial<RunMigrationsOptions> = {},
) {
  return runMigrations(db, {
    migrationsDir,
    authorization: AUTH,
    now: fixedNow,
    ...overrides,
  });
}

async function expectMigrationError(
  promise: Promise<unknown>,
  code: MigrationErrorCode,
): Promise<MigrationError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(MigrationError);
    const migrationError = err as MigrationError;
    expect(migrationError.code).toBe(code);
    return migrationError;
  }
  throw new Error(`expected MigrationError ${code}`);
}

function schemaObjectNames(db: MigrationDatabase): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

describe('runMigrations', () => {
  it('applies the baseline and additive payment migrations in order on a fresh database', async () => {
    const db = openSqliteDatabase(':memory:');

    const report = await run(db, MIGRATIONS_DIR);
    expect(report.status).toBe('migrated');
    expect(report.previousVersion).toBe(0);
    expect(report.currentVersion).toBe(3);
    expect(report.applied.map((item) => item.version)).toEqual([1, 2, 3]);
    expect(report.applied.map((item) => item.name)).toEqual([
      'legacy_pact_baseline',
      'create_payments_table',
      'create_payment_audit_tables',
    ]);
    expect(report.skipped).toEqual([]);
    expect(report.completedAt).toBe('2026-02-01T00:00:00.000Z');

    const metadata = db
      .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version')
      .all() as Array<{
      version: number;
      name: string;
      checksum: string;
      applied_at: string;
    }>;
    expect(metadata).toHaveLength(3);
    expect(metadata[0]).toEqual({
      version: 1,
      name: 'legacy_pact_baseline',
      checksum: report.applied[0].checksum,
      applied_at: '2026-02-01T00:00:00.000Z',
    });
    expect(metadata.every((row) => /^[0-9a-f]{64}$/.test(row.checksum))).toBe(true);

    expect(schemaObjectNames(db)).toEqual(
      expect.arrayContaining([
        'pacts',
        'payments',
        'payment_attempts',
        'payment_events',
        'pact_payment_summaries',
        'schema_migrations',
      ]),
    );

    const safeReport = formatMigrationReport(report);
    expect(safeReport).toContain('status=migrated');
    expect(safeReport).toContain('previous=0 current=3');
    expect(safeReport).not.toMatch(/CREATE TABLE|INSERT INTO|ALTER TABLE|DROP TABLE/i);
    expect(safeReport).not.toContain('PRIVATE-SENTINEL');
    db.close();
  });

  it('is idempotent: a second run applies nothing and reports up_to_date', async () => {
    const db = openSqliteDatabase(':memory:');
    await run(db, MIGRATIONS_DIR);

    const second = await run(db, MIGRATIONS_DIR);
    expect(second.status).toBe('up_to_date');
    expect(second.previousVersion).toBe(3);
    expect(second.currentVersion).toBe(3);
    expect(second.applied).toEqual([]);
    expect(second.skipped.map((item) => item.version)).toEqual([1, 2, 3]);

    const count = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as {
      count: number;
    };
    expect(count.count).toBe(3);
    db.close();
  });

  it('fails closed without touching the database when authorization is missing or not migration_admin', async () => {
    const db = openSqliteDatabase(':memory:');
    const attempts: Array<Record<string, unknown>> = [
      { migrationsDir: MIGRATIONS_DIR, now: fixedNow },
      { migrationsDir: MIGRATIONS_DIR, now: fixedNow, authorization: null },
      { migrationsDir: MIGRATIONS_DIR, now: fixedNow, authorization: { actor: '   ', role: MIGRATION_ADMIN_ROLE } },
      { migrationsDir: MIGRATIONS_DIR, now: fixedNow, authorization: { actor: 'reader', role: 'read_only' } },
      { migrationsDir: MIGRATIONS_DIR, now: fixedNow, authorization: { actor: 'reader', role: undefined } },
    ];

    for (const options of attempts) {
      const error = await expectMigrationError(
        runMigrations(db, options as unknown as RunMigrationsOptions),
        'UNAUTHORIZED',
      );
      expect(error.message).toContain(MIGRATION_ADMIN_ROLE);
      expect(error.message).not.toContain('read_only');
    }

    const objects = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
      .all();
    expect(objects).toEqual([]);
    db.close();
  });

  it('rejects malformed migration inputs before opening a transaction', async () => {
    const missing = path.join(makeTempDir('pact-missing-'), 'nope');
    expect(() => loadMigrations(missing)).toThrow(MigrationError);
    try {
      loadMigrations(missing);
    } catch (err) {
      expect((err as MigrationError).code).toBe('INVALID_MIGRATIONS_DIR');
    }

    const cases: Array<{ name: string; files: Record<string, string>; code: MigrationErrorCode }> = [
      { name: 'empty directory', files: {}, code: 'INVALID_MIGRATIONS_DIR' },
      { name: 'invalid filename', files: { '1_bad.sql': 'CREATE TABLE x (id INTEGER);' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'uppercase name', files: { '0001_Bad.sql': 'CREATE TABLE x (id INTEGER);' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'zero version', files: { '0000_zero.sql': 'CREATE TABLE x (id INTEGER);' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'empty file', files: { '0001_empty.sql': '   \n' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'comment only', files: { '0001_comment.sql': '-- nothing here\n/* still nothing */' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'unterminated comment', files: { '0001_open.sql': 'CREATE TABLE x (id INTEGER); /* open' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'unterminated string', files: { '0001_quote.sql': "CREATE TABLE x (id TEXT DEFAULT 'open);" }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'NUL byte', files: { '0001_nul.sql': 'CREATE TABLE x (id INTEGER);\u0000' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'transaction control', files: { '0001_commit.sql': 'CREATE TABLE x (id INTEGER); COMMIT;' }, code: 'INVALID_MIGRATION_FILE' },
      { name: 'transaction begin', files: { '0001_begin.sql': 'BEGIN; CREATE TABLE x (id INTEGER);' }, code: 'INVALID_MIGRATION_FILE' },
      {
        name: 'duplicate version',
        files: {
          '0001_first.sql': 'CREATE TABLE x (id INTEGER);',
          '0001_second.sql': 'CREATE TABLE y (id INTEGER);',
        },
        code: 'DUPLICATE_MIGRATION_VERSION',
      },
      {
        name: 'gap',
        files: {
          '0001_first.sql': 'CREATE TABLE x (id INTEGER);',
          '0003_third.sql': 'CREATE TABLE y (id INTEGER);',
        },
        code: 'MIGRATION_GAP',
      },
    ];

    for (const testCase of cases) {
      const dir = makeMigrations(testCase.files);
      const db = openSqliteDatabase(':memory:');
      const error = await expectMigrationError(run(db, dir), testCase.code);
      expect(error.message.length).toBeGreaterThan(0);
      const objects = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
        .all();
      expect(objects).toEqual([]);
      db.close();
    }
  });

  it('refuses a changed historical migration checksum before applying new migrations', async () => {
    const dir = path.join(makeTempDir('pact-tamper-'), 'migrations');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '0001_baseline.sql'), BASELINE_SQL, 'utf8');

    const db = openSqliteDatabase(':memory:');
    const first = await run(db, dir);
    expect(first.currentVersion).toBe(1);

    // A historical file is edited after it was applied. The runner must stop
    // before applying 0002.
    fs.writeFileSync(
      path.join(dir, '0001_baseline.sql'),
      `${BASELINE_SQL}\n-- edited after apply\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, '0002_payments.sql'),
      'CREATE TABLE should_not_exist (id INTEGER);',
      'utf8',
    );

    const error = await expectMigrationError(run(db, dir), 'MIGRATION_INTEGRITY_MISMATCH');
    expect(error.version).toBe(1);
    expect(schemaObjectNames(db)).not.toContain('should_not_exist');
    const metadata = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as {
      count: number;
    };
    expect(metadata.count).toBe(1);
    db.close();
  });

  it('refuses a database ahead of the migration files instead of downgrading', async () => {
    const db = openSqliteDatabase(':memory:');
    await run(db, MIGRATIONS_DIR);

    const older = makeMigrations({
      '0001_legacy_pact_baseline.sql': BASELINE_SQL,
      '0002_create_payments_table.sql': fs.readFileSync(
        path.join(MIGRATIONS_DIR, '0002_create_payments_table.sql'),
        'utf8',
      ),
    });

    const error = await expectMigrationError(run(db, older), 'MIGRATION_DRIFT');
    expect(error.version).toBe(3);
    expect(error.message).toContain('downgrade');

    const version = db
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number };
    expect(version.version).toBe(3);
    expect(schemaObjectNames(db)).toContain('payment_events');
    db.close();
  });

  it('rolls back a failing migration, keeps earlier migrations, and recovers after a forward fix', async () => {
    const dir = makeMigrations({
      '0001_legacy_pact_baseline.sql': BASELINE_SQL,
      '0002_failing_payment.sql': [
        '-- PRIVATE-SENTINEL-DO-NOT-LOG',
        'CREATE TABLE half_applied (id TEXT PRIMARY KEY);',
        "INSERT INTO pacts (id, network, status, asset, amount_stroops, created_at, updated_at) VALUES ('bad-pact', 'testnet', 'active', 'XLM', 'PRIVATE-SENTINEL-VALUE', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');",
      ].join('\n'),
    });

    const db = openSqliteDatabase(':memory:');
    const error = await expectMigrationError(run(db, dir), 'MIGRATION_FAILED');
    expect(error.version).toBe(2);
    expect(error.migrationName).toBe('failing_payment');
    expect(error.appliedVersions).toEqual([1]);
    expect(error.message).not.toContain('PRIVATE-SENTINEL');
    expect(JSON.stringify(error)).not.toContain('PRIVATE-SENTINEL');
    expect(error.message).not.toMatch(/CREATE TABLE|INSERT INTO/i);

    // Migration 1 is committed; migration 2's partial table and bad row rolled back.
    const names = schemaObjectNames(db);
    expect(names).toContain('pacts');
    expect(names).not.toContain('half_applied');
    const versions = (
      db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
        version: number;
      }>
    ).map((row) => row.version);
    expect(versions).toEqual([1]);

    // A pending migration that failed was never recorded, so fixing it forward is allowed.
    fs.writeFileSync(
      path.join(dir, '0002_failing_payment.sql'),
      'CREATE TABLE recovered_payment (id TEXT PRIMARY KEY);',
      'utf8',
    );
    const recovery = await run(db, dir);
    expect(recovery.status).toBe('migrated');
    expect(recovery.previousVersion).toBe(1);
    expect(recovery.currentVersion).toBe(2);
    expect(recovery.applied.map((item) => item.version)).toEqual([2]);
    expect(schemaObjectNames(db)).toContain('recovered_payment');
    db.close();
  });

  it('rolls back a failing first migration completely on a fresh database', async () => {
    const dir = makeMigrations({
      '0001_broken.sql': 'CREATE TABLE partial (id INTEGER); INSERT INTO missing_table VALUES (1);',
    });
    const db = openSqliteDatabase(':memory:');
    const error = await expectMigrationError(run(db, dir), 'MIGRATION_FAILED');
    expect(error.version).toBe(1);
    expect(error.appliedVersions).toEqual([]);
    expect(schemaObjectNames(db)).toEqual([]);
    db.close();
  });

  it('fails closed on pre-existing untracked tables instead of guessing a baseline', async () => {
    const db = openSqliteDatabase(':memory:');
    db.exec(BASELINE_SQL);
    const before = db
      .prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")
      .all();

    const error = await expectMigrationError(run(db, MIGRATIONS_DIR), 'MIGRATION_FAILED');
    expect(error.version).toBe(1);

    const after = db
      .prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")
      .all();
    expect(after).toEqual(before);
    db.close();
  });

  it('rejects malformed schema_migrations metadata and modified recorded checksums', async () => {
    const db = openSqliteDatabase(':memory:');
    await run(db, MIGRATIONS_DIR);

    db.exec("UPDATE schema_migrations SET checksum = '" + 'a'.repeat(64) + "' WHERE version = 1");
    const mismatch = await expectMigrationError(run(db, MIGRATIONS_DIR), 'MIGRATION_INTEGRITY_MISMATCH');
    expect(mismatch.version).toBe(1);

    db.exec("UPDATE schema_migrations SET name = '' WHERE version = 1");
    const malformed = await expectMigrationError(run(db, MIGRATIONS_DIR), 'INVALID_MIGRATION_METADATA');
    expect(malformed.message).not.toContain('schema_migrations schema');
    db.close();
  });

  it('times out with a diagnosable error when a concurrent writer holds the lock', async () => {
    const dir = makeTempDir('pact-lock-');
    const dbPath = path.join(dir, 'locked.sqlite');
    const holder = openSqliteDatabase(dbPath);
    const contender = openSqliteDatabase(dbPath);

    holder.exec('BEGIN IMMEDIATE');
    try {
      const error = await expectMigrationError(
        run(contender, MIGRATIONS_DIR, { lockTimeoutMs: 40 }),
        'LOCK_TIMEOUT',
      );
      expect(error.message).toContain('40 ms');
    } finally {
      holder.exec('ROLLBACK');
    }

    const queued = await run(contender, MIGRATIONS_DIR);
    expect(queued.status).toBe('migrated');
    expect(queued.currentVersion).toBe(3);
    holder.close();
    contender.close();
  });

  it('serializes concurrent runner processes on one database without duplicate work', async () => {
    const workDir = makeTempDir('pact-concurrency-');
    const dbPath = path.join(workDir, 'shared.sqlite');

    const source = fs.readFileSync(path.join(__dirname, '../src/db/migrate.ts'), 'utf8');
    const compiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText;
    const compiledPath = path.join(workDir, 'migrate.js');
    fs.writeFileSync(compiledPath, compiled, 'utf8');

    const workerPath = path.join(workDir, 'worker.js');
    fs.writeFileSync(
      workerPath,
      `
const mod = require(process.argv[2]);
const dbPath = process.argv[3];
const dir = process.argv[4];
const startAt = Number(process.argv[5]);
const db = mod.openSqliteDatabase(dbPath);
const delay = Math.max(0, startAt - Date.now());
setTimeout(async () => {
  try {
    const report = await mod.runMigrations(db, {
      migrationsDir: dir,
      authorization: { actor: 'worker', role: 'migration_admin' },
      lockTimeoutMs: 5000,
      now: () => new Date('2026-02-01T00:00:00.000Z'),
    });
    process.stdout.write(JSON.stringify(report));
    db.close();
    process.exit(0);
  } catch (err) {
    process.stderr.write(String(err && err.stack ? err.stack : err));
    try { db.close(); } catch (_) {}
    process.exit(1);
  }
}, delay);
`,
      'utf8',
    );

    const startAt = Date.now() + 250;
    const workers = [0, 1, 2].map(
      () =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
          const child = spawn(
            process.execPath,
            [workerPath, compiledPath, dbPath, MIGRATIONS_DIR, String(startAt)],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk) => {
            stdout += String(chunk);
          });
          child.stderr.on('data', (chunk) => {
            stderr += String(chunk);
          });
          child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err) }));
          child.on('close', (code) => resolve({ code, stdout, stderr }));
        }),
    );

    const results = await Promise.all(workers);
    for (const result of results) {
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
    }

    const reports = results.map((result) => JSON.parse(result.stdout));
    const appliedVersions = reports
      .flatMap((report) => report.applied.map((item: { version: number }) => item.version))
      .sort((a: number, b: number) => a - b);
    expect(appliedVersions).toEqual([1, 2, 3]);

    const db = openSqliteDatabase(dbPath);
    const metadata = db
      .prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version')
      .all() as Array<{ version: number; name: string; checksum: string }>;
    expect(metadata.map((row) => row.version)).toEqual([1, 2, 3]);
    expect(metadata.every((row) => /^[0-9a-f]{64}$/.test(row.checksum))).toBe(true);
    expect(schemaObjectNames(db)).toEqual(
      expect.arrayContaining(['pacts', 'payments', 'payment_attempts', 'payment_events']),
    );
    db.close();
  }, 30000);
});
