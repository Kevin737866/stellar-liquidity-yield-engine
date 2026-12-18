/**
 * Forward-only payment-schema migration runner.
 *
 * Boundaries:
 * - Migration files are `NNNN_lowercase_name.sql`, contiguous from 0001.
 * - Applied migrations are immutable. The runner stores each file's SHA-256
 *   checksum in `schema_migrations` and fails closed if an applied file changes.
 * - There are no down migrations. Recovery is a snapshot restore or a new
 *   forward migration. A database that is ahead of this code is refused.
 * - Each pending migration and its metadata row commit in one transaction. A
 *   failing migration rolls back its own work; earlier migrations stay applied.
 * - Concurrent runners share SQLite's `BEGIN IMMEDIATE` write lock and retry
 *   until `lockTimeoutMs` expires.
 * - Applying migrations requires the explicit `migration_admin` role at this
 *   service boundary. Authentication is owned by the caller (PACT-009).
 * - Reports and errors never include SQL text or row data.
 *
 * Uses the built-in `node:sqlite` module. Node.js >= 22.5 is required for this
 * backend module (the root SDK still targets Node >= 18).
 */

import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

export const MIGRATION_ADMIN_ROLE = 'migration_admin';
export const MIGRATION_FILE_PATTERN = /^(\d{4})_([a-z][a-z0-9]*(?:_[a-z0-9]+)*)\.sql$/;

const METADATA_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
);
`;

const INSERT_METADATA_SQL = `
INSERT INTO schema_migrations (version, name, checksum, applied_at)
VALUES (?, ?, ?, ?);
`;

const TRANSACTION_CONTROL_PATTERN = /\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
const CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/** Minimal SQLite surface the runner needs. `node:sqlite` satisfies it. */
export type SqlValue = string | number | bigint | null;

export interface MigrationStatement {
  run(...params: SqlValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
}

export interface MigrationDatabase {
  exec(sql: string): void;
  prepare(sql: string): MigrationStatement;
  close(): void;
}

export interface MigrationAuthorization {
  /** Authenticated operator identity supplied by the service boundary. */
  actor: string;
  /** Must be `migration_admin`; other roles are read-only for migrations. */
  role: string;
}

export interface LoadedMigration {
  version: number;
  name: string;
  filename: string;
  checksum: string;
  /** Raw SQL text. Never include this in logs or reports. */
  sql: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

export interface MigrationReport {
  status: 'migrated' | 'up_to_date';
  previousVersion: number;
  currentVersion: number;
  skipped: AppliedMigration[];
  applied: AppliedMigration[];
  completedAt: string;
}

export interface RunMigrationsOptions {
  /** Directory of forward-only `.sql` files. Defaults to this module's migrations/. */
  migrationsDir?: string;
  /** Caller-supplied authorization. Missing or non-admin values fail closed. */
  authorization: MigrationAuthorization;
  /** How long to wait for a concurrent runner's write lock. Default 5000 ms. */
  lockTimeoutMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => Date;
}

export type MigrationErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_OPTIONS'
  | 'INVALID_DATABASE'
  | 'INVALID_MIGRATIONS_DIR'
  | 'INVALID_MIGRATION_FILE'
  | 'DUPLICATE_MIGRATION_VERSION'
  | 'MIGRATION_GAP'
  | 'INVALID_MIGRATION_METADATA'
  | 'MIGRATION_INTEGRITY_MISMATCH'
  | 'MIGRATION_DRIFT'
  | 'LOCK_TIMEOUT'
  | 'MIGRATION_FAILED'
  | 'DATABASE_ERROR'
  | 'SNAPSHOT_FAILED'
  | 'INVALID_SNAPSHOT';

export interface MigrationErrorDetails {
  version?: number;
  migrationName?: string;
  appliedVersions?: number[];
}

/** Diagnosable migration failure. Messages contain no SQL text or row data. */
export class MigrationError extends Error {
  readonly code: MigrationErrorCode;
  readonly version?: number;
  readonly migrationName?: string;
  readonly appliedVersions?: number[];

  constructor(code: MigrationErrorCode, message: string, details: MigrationErrorDetails = {}) {
    super(message);
    this.name = 'MigrationError';
    this.code = code;
    if (details.version !== undefined) this.version = details.version;
    if (details.migrationName !== undefined) this.migrationName = details.migrationName;
    if (details.appliedVersions !== undefined) this.appliedVersions = [...details.appliedVersions];
  }
}

interface SqliteModule {
  DatabaseSync: new (location: string) => MigrationDatabase;
}

function loadSqlite(): SqliteModule {
  // CommonJS require keeps this module compatible with the repo's @types/node 20.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('node:sqlite') as SqliteModule;
}

/**
 * Open a SQLite database with synchronous busy waiting disabled.
 *
 * The runner retries `BEGIN IMMEDIATE` asynchronously, so two runners in one
 * Node process can interleave instead of blocking the event loop inside SQLite.
 */
export function openSqliteDatabase(
  databasePath: string,
  options: { timeoutMs?: number } = {},
): MigrationDatabase {
  if (typeof databasePath !== 'string' || databasePath.trim().length === 0) {
    throw new MigrationError('INVALID_DATABASE', 'database path must be a non-empty string');
  }
  const timeoutMs = options.timeoutMs ?? 0;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
    throw new MigrationError('INVALID_OPTIONS', 'timeoutMs must be a non-negative integer');
  }

  let db: MigrationDatabase;
  try {
    const { DatabaseSync } = loadSqlite();
    db = new DatabaseSync(databasePath);
  } catch (err) {
    throw new MigrationError(
      'DATABASE_ERROR',
      `unable to open SQLite database: ${sanitizeError(err)}`,
    );
  }

  try {
    db.exec(`PRAGMA busy_timeout = ${timeoutMs}`);
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore close failures while reporting the original problem.
    }
    throw new MigrationError(
      'DATABASE_ERROR',
      `unable to configure SQLite connection: ${sanitizeError(err)}`,
    );
  }
  return db;
}

function readNow(now: () => Date): Date {
  const value = now();
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new MigrationError('INVALID_OPTIONS', 'now() must return a valid Date');
  }
  return value;
}

function formatTimestamp(date: Date): string {
  return date.toISOString();
}

function sanitizeError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'unknown error';
  const collapsed = raw.replace(/\s+/g, ' ').trim().slice(0, 200) || 'unknown error';
  // Redact string literals so a malformed migration or constraint error cannot
  // echo customer data or private pact terms into logs.
  return collapsed.replace(/'[^']*'/g, "'<redacted>'");
}

function isLockBusyError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { errcode?: unknown; errstr?: unknown; message?: unknown };
  if (candidate.errcode === 5 || candidate.errcode === 6) return true;
  const text = [
    typeof candidate.message === 'string' ? candidate.message : '',
    typeof candidate.errstr === 'string' ? candidate.errstr : '',
  ].join(' ');
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(text);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertAuthorized(authorization: unknown): asserts authorization is MigrationAuthorization {
  if (typeof authorization !== 'object' || authorization === null) {
    throw new MigrationError(
      'UNAUTHORIZED',
      `migration authorization failed: ${MIGRATION_ADMIN_ROLE} role with a non-empty actor is required`,
    );
  }
  const candidate = authorization as Partial<MigrationAuthorization>;
  if (typeof candidate.actor !== 'string' || candidate.actor.trim().length === 0) {
    throw new MigrationError(
      'UNAUTHORIZED',
      `migration authorization failed: ${MIGRATION_ADMIN_ROLE} role with a non-empty actor is required`,
    );
  }
  if (candidate.role !== MIGRATION_ADMIN_ROLE) {
    throw new MigrationError(
      'UNAUTHORIZED',
      `migration authorization failed: ${MIGRATION_ADMIN_ROLE} role is required`,
    );
  }
}

/**
 * Remove SQL comments and quoted contents before checking for transaction
 * control or empty migrations. Returns `malformed: true` for unclosed quotes
 * or block comments so the caller can fail closed.
 */
function analyzeSql(sql: string): { text: string; malformed: boolean } {
  let out = '';
  let i = 0;
  let malformed = false;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) malformed = true;
      out += ' ';
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) malformed = true;
      out += quote === "'" ? "''" : '""';
      continue;
    }

    out += ch;
    i += 1;
  }

  return { text: out, malformed };
}

/**
 * Load, validate, and checksum every forward-only migration file.
 *
 * Fails closed on a missing directory, malformed filename, empty/quote-broken
 * file, transaction control statements, duplicate versions, or gaps.
 */
export function loadMigrations(migrationsDir: string): LoadedMigration[] {
  if (typeof migrationsDir !== 'string' || migrationsDir.trim().length === 0) {
    throw new MigrationError('INVALID_MIGRATIONS_DIR', 'migrations directory must be a non-empty path');
  }

  let stats: fs.Stats;
  try {
    stats = fs.statSync(migrationsDir);
  } catch {
    throw new MigrationError('INVALID_MIGRATIONS_DIR', 'migrations directory does not exist or is not readable');
  }
  if (!stats.isDirectory()) {
    throw new MigrationError('INVALID_MIGRATIONS_DIR', 'migrations path is not a directory');
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(migrationsDir, { withFileTypes: true });
  } catch {
    throw new MigrationError('INVALID_MIGRATIONS_DIR', 'migrations directory could not be read');
  }

  const loaded: LoadedMigration[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) continue;

    const match = MIGRATION_FILE_PATTERN.exec(entry.name);
    if (!match) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        'invalid migration filename; expected NNNN_lowercase_name.sql',
      );
    }

    const version = Number(match[1]);
    const name = match[2];
    if (!Number.isInteger(version) || version < 1 || version > 9999) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration version must be between 0001 and 9999`,
        { migrationName: name },
      );
    }

    let sql: string;
    try {
      sql = fs.readFileSync(path.join(migrationsDir, entry.name), 'utf8');
    } catch {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration ${entry.name} could not be read`,
        { version, migrationName: name },
      );
    }

    if (sql.includes('\u0000')) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration ${entry.name} contains a NUL byte`,
        { version, migrationName: name },
      );
    }

    const analysis = analyzeSql(sql);
    if (analysis.malformed) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration ${entry.name} has an unterminated comment or string literal`,
        { version, migrationName: name },
      );
    }
    if (analysis.text.trim().length === 0) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration ${entry.name} contains no SQL statements`,
        { version, migrationName: name },
      );
    }
    if (TRANSACTION_CONTROL_PATTERN.test(analysis.text)) {
      throw new MigrationError(
        'INVALID_MIGRATION_FILE',
        `migration ${entry.name} must not contain transaction control statements; the runner owns the transaction`,
        { version, migrationName: name },
      );
    }

    const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
    loaded.push({ version, name, filename: entry.name, checksum, sql });
  }

  if (loaded.length === 0) {
    throw new MigrationError('INVALID_MIGRATIONS_DIR', 'no .sql migration files found');
  }

  loaded.sort((a, b) => a.version - b.version);
  for (let i = 0; i < loaded.length; i += 1) {
    const expected = i + 1;
    const current = loaded[i];
    if (i > 0 && current.version === loaded[i - 1].version) {
      throw new MigrationError(
        'DUPLICATE_MIGRATION_VERSION',
        `duplicate migration version ${String(current.version).padStart(4, '0')}`,
        { version: current.version, migrationName: current.name },
      );
    }
    if (current.version !== expected) {
      throw new MigrationError(
        'MIGRATION_GAP',
        `migration versions must be contiguous from 0001; expected ${String(expected).padStart(4, '0')} but found ${current.filename}`,
        { version: expected },
      );
    }
  }

  return loaded;
}

function readAppliedMigrations(db: MigrationDatabase): AppliedMigration[] {
  const rows = db
    .prepare('SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version ASC')
    .all();
  const applied: AppliedMigration[] = [];
  let expected = 1;

  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null) {
      throw new MigrationError(
        'INVALID_MIGRATION_METADATA',
        'schema_migrations contains a malformed record; refusing to continue',
      );
    }
    const row = raw as Record<string, unknown>;
    const version = row.version;
    const name = row.name;
    const checksum = row.checksum;
    const appliedAt = row.applied_at;
    if (
      typeof version !== 'number' ||
      !Number.isInteger(version) ||
      version !== expected ||
      typeof name !== 'string' ||
      name.length === 0 ||
      typeof checksum !== 'string' ||
      !CHECKSUM_PATTERN.test(checksum) ||
      typeof appliedAt !== 'string' ||
      appliedAt.length === 0
    ) {
      throw new MigrationError(
        'INVALID_MIGRATION_METADATA',
        'schema_migrations contains a malformed or non-contiguous record; refusing to continue',
      );
    }
    applied.push({ version, name, checksum });
    expected += 1;
  }

  return applied;
}

function validateAppliedAgainstFiles(
  applied: readonly AppliedMigration[],
  migrations: readonly LoadedMigration[],
): void {
  for (const record of applied) {
    const file = migrations.find((migration) => migration.version === record.version);
    if (!file) {
      throw new MigrationError(
        'MIGRATION_DRIFT',
        `database has applied migration version ${record.version} that is not present in the migration directory; refusing to run a downgrade`,
        { version: record.version },
      );
    }
    if (file.name !== record.name || file.checksum !== record.checksum) {
      throw new MigrationError(
        'MIGRATION_INTEGRITY_MISMATCH',
        `applied migration ${record.version} does not match the historical migration file; applied migrations are immutable`,
        { version: record.version, migrationName: file.name },
      );
    }
  }
}

async function withMigrationLock<T>(
  db: MigrationDatabase,
  timeoutMs: number,
  operation: () => T,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  for (;;) {
    try {
      db.exec('BEGIN IMMEDIATE');
      break;
    } catch (err) {
      if (!isLockBusyError(err)) {
        throw new MigrationError(
          'DATABASE_ERROR',
          `unable to begin migration transaction: ${sanitizeError(err)}`,
        );
      }
      if (Date.now() >= deadline) {
        throw new MigrationError(
          'LOCK_TIMEOUT',
          `migration lock was not available within ${timeoutMs} ms`,
        );
      }
      attempt += 1;
      await sleep(10 + (attempt % 5) * 5);
    }
  }

  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already be closed by SQLite after an error.
    }
    throw err;
  }
}

interface MigrationStep {
  applied: AppliedMigration | null;
  existing: AppliedMigration[];
  currentVersion: number;
}

/**
 * Apply pending forward-only migrations to the database.
 *
 * The call is idempotent: a second call with the same files applies nothing.
 * A database with a missing/changed applied migration is refused before any
 * pending migration runs. Authorization is checked before the database is read.
 */
export async function runMigrations(
  db: MigrationDatabase,
  options: RunMigrationsOptions,
): Promise<MigrationReport> {
  assertAuthorized(options?.authorization);

  if (
    !db ||
    typeof db.exec !== 'function' ||
    typeof db.prepare !== 'function' ||
    typeof db.close !== 'function'
  ) {
    throw new MigrationError('INVALID_DATABASE', 'a migration database connection is required');
  }

  const lockTimeoutMs = options.lockTimeoutMs ?? 5000;
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw new MigrationError('INVALID_OPTIONS', 'lockTimeoutMs must be a non-negative integer');
  }
  const migrationsDir = options.migrationsDir ?? path.join(__dirname, 'migrations');
  const now = options.now ?? (() => new Date());
  readNow(now);

  const migrations = loadMigrations(migrationsDir);
  const applied: AppliedMigration[] = [];
  let initialApplied: AppliedMigration[] | null = null;
  let previousVersion = 0;
  let currentVersion = 0;

  for (;;) {
    const step = await withMigrationLock<MigrationStep>(db, lockTimeoutMs, () => {
      let existing: AppliedMigration[];
      try {
        db.exec(METADATA_TABLE_SQL);
        existing = readAppliedMigrations(db);
      } catch (err) {
        if (err instanceof MigrationError) throw err;
        throw new MigrationError(
          'DATABASE_ERROR',
          `unable to read migration state: ${sanitizeError(err)}`,
        );
      }

      validateAppliedAgainstFiles(existing, migrations);
      if (initialApplied === null) initialApplied = existing;

      const lastApplied = existing.length > 0 ? existing[existing.length - 1].version : 0;
      const next = migrations.find((migration) => migration.version > lastApplied);
      if (!next) {
        return { applied: null, existing, currentVersion: lastApplied };
      }

      const timestamp = formatTimestamp(readNow(now));
      try {
        db.exec(next.sql);
        db.prepare(INSERT_METADATA_SQL).run(
          next.version,
          next.name,
          next.checksum,
          timestamp,
        );
      } catch (err) {
        throw new MigrationError(
          'MIGRATION_FAILED',
          `migration ${next.filename} (version ${next.version}) failed and was rolled back: ${sanitizeError(err)}`,
          {
            version: next.version,
            migrationName: next.name,
            appliedVersions: applied.map((item) => item.version),
          },
        );
      }

      return {
        applied: { version: next.version, name: next.name, checksum: next.checksum },
        existing,
        currentVersion: next.version,
      };
    });

    if (step.applied === null) {
      currentVersion = step.currentVersion;
      break;
    }

    applied.push(step.applied);
    currentVersion = step.currentVersion;
  }

  // TypeScript does not see assignments made inside the transaction closure.
  const initial = (initialApplied ?? []) as AppliedMigration[];
  previousVersion = initial.length > 0 ? initial[initial.length - 1].version : 0;

  return {
    status: applied.length > 0 ? 'migrated' : 'up_to_date',
    previousVersion,
    currentVersion,
    skipped: initial.map((item) => ({ ...item })),
    applied,
    completedAt: formatTimestamp(readNow(now)),
  };
}

/** Safe one-line report for logs. Contains no SQL text or row data. */
export function formatMigrationReport(report: MigrationReport): string {
  const applied =
    report.applied.length > 0
      ? ` (${report.applied
          .map(
            (item) =>
              `${String(item.version).padStart(4, '0')}:${item.name}@${item.checksum.slice(0, 12)}`,
          )
          .join(', ')})`
      : '';
  return `migration report: status=${report.status} previous=${report.previousVersion} current=${report.currentVersion} skipped=${report.skipped.length} applied=${report.applied.length}${applied}`;
}

function assertPath(value: unknown, code: MigrationErrorCode, message: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new MigrationError(code, message);
  }
  return path.resolve(value);
}

/**
 * Write a consistent SQLite snapshot of the current database.
 *
 * Used before applying a batch or as a recovery point. Refuses to overwrite an
 * existing snapshot file. The database must not be inside a transaction.
 */
export function createSchemaSnapshot(db: MigrationDatabase, snapshotPath: string): void {
  if (!db || typeof db.exec !== 'function') {
    throw new MigrationError('INVALID_DATABASE', 'a migration database connection is required');
  }
  const resolved = assertPath(
    snapshotPath,
    'SNAPSHOT_FAILED',
    'snapshot path must be a non-empty string',
  );

  if (fs.existsSync(resolved)) {
    throw new MigrationError(
      'SNAPSHOT_FAILED',
      'refusing to overwrite an existing snapshot file',
    );
  }

  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    db.exec(`VACUUM INTO '${resolved.replace(/'/g, "''")}'`);
  } catch (err) {
    throw new MigrationError(
      'SNAPSHOT_FAILED',
      `unable to create schema snapshot: ${sanitizeError(err)}`,
    );
  }

  try {
    const header = Buffer.alloc(SQLITE_HEADER.length);
    const fd = fs.openSync(resolved, 'r');
    try {
      fs.readSync(fd, header, 0, header.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!header.equals(SQLITE_HEADER)) {
      throw new Error('snapshot is not a SQLite database');
    }
  } catch (err) {
    try {
      fs.rmSync(resolved, { force: true });
    } catch {
      // Best-effort cleanup of the invalid snapshot.
    }
    throw new MigrationError(
      'SNAPSHOT_FAILED',
      `created snapshot failed verification: ${sanitizeError(err)}`,
    );
  }
}

/**
 * Restore a SQLite snapshot over a database path using write-then-rename.
 *
 * All connections to `databasePath` must be closed by the caller first. The
 * snapshot header is validated before the current database is touched.
 */
export function restoreSchemaSnapshot(snapshotPath: string, databasePath: string): void {
  const resolvedSnapshot = assertPath(
    snapshotPath,
    'INVALID_SNAPSHOT',
    'snapshot path must be a non-empty string',
  );
  const resolvedDatabase = assertPath(
    databasePath,
    'SNAPSHOT_FAILED',
    'database path must be a non-empty string',
  );

  let header: Buffer;
  try {
    const fd = fs.openSync(resolvedSnapshot, 'r');
    try {
      const buffer = Buffer.alloc(SQLITE_HEADER.length);
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, 0);
      header = buffer.subarray(0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    throw new MigrationError('INVALID_SNAPSHOT', 'snapshot file is missing or unreadable');
  }
  if (!header.equals(SQLITE_HEADER)) {
    throw new MigrationError(
      'INVALID_SNAPSHOT',
      'snapshot file is not a SQLite database; refusing to restore',
    );
  }

  const tempPath = `${resolvedDatabase}.restore-${process.pid}-${Date.now()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(resolvedDatabase), { recursive: true });
    fs.copyFileSync(resolvedSnapshot, tempPath);
    fs.renameSync(tempPath, resolvedDatabase);
  } catch (err) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup; the existing database file is untouched.
    }
    throw new MigrationError(
      'SNAPSHOT_FAILED',
      `unable to restore snapshot: ${sanitizeError(err)}`,
    );
  }
}
