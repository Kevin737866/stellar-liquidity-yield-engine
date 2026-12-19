/**
 * Wallet transaction attempt lifecycle (#420).
 *
 * Problem: closing or reloading a tab between signing and confirmation loses the
 * transaction's local state. The user cannot tell whether a payment was rejected,
 * pending, or already confirmed, and a naive "try again" button can request a
 * second payment.
 *
 * This module persists one attempt per canonical intent ID in browser storage and
 * models the states:
 *
 *   preparation -> signing -> submission -> confirmed
 *                       |          |  \-> failed
 *                       |          \-> unknown -> (resume via canonical RPC only)
 *                       \-> failed
 *
 * Resuming an attempt only performs a read-only canonical status check. It has no
 * signer or submit callback, so it cannot request a second payment automatically.
 * Only a definitive `FAILED` local rejection (with no transaction hash) can be
 * retried explicitly with `retryFailed: true`.
 *
 * Interface assumptions (PACT-053 / PACT-058 / PACT-036 are not present in this
 * repository): the caller supplies the canonical intent, the wallet signer, the
 * submission callback and a read-only status client. See
 * `docs/WALLET_TRANSACTION_ATTEMPTS.md` for the documented fixture contract.
 */

import {
  checkCanonicalTransactionStatus,
  normalizeTransactionHash,
  SorobanTxError,
  withTimeout,
  type CanonicalStatusClient,
  type CanonicalTransactionStatus,
} from './sorobanTxHelpers';

export const WALLET_ATTEMPT_STORAGE_KEY = 'stellar-liquidity-yield-engine.wallet-attempts.v1';
export const ATTEMPT_STORE_VERSION = 1 as const;
export const DEFAULT_SIGN_TIMEOUT_MS = 60_000;
export const DEFAULT_SUBMIT_TIMEOUT_MS = 60_000;

export type AttemptState =
  | 'preparation'
  | 'signing'
  | 'submission'
  | 'confirmed'
  | 'failed'
  | 'unknown';

export const ATTEMPT_STATES: readonly AttemptState[] = [
  'preparation',
  'signing',
  'submission',
  'confirmed',
  'failed',
  'unknown',
];

export type SupportedNetwork = 'testnet' | 'mainnet';

export const SUPPORTED_NETWORKS: readonly SupportedNetwork[] = ['testnet', 'mainnet'];

export const NETWORK_PASSPHRASES: Record<SupportedNetwork, string> = {
  testnet: 'Test SDF Network ; September 2015',
  mainnet: 'Public Global Stellar Network ; September 2015',
};

export type IntentOperation = 'payment' | 'deposit' | 'withdraw' | 'harvest' | 'claim';

export const SUPPORTED_OPERATIONS: readonly IntentOperation[] = [
  'payment',
  'deposit',
  'withdraw',
  'harvest',
  'claim',
];

export interface AssetDescriptor {
  /** Stellar asset code, or `XLM` for the native asset. */
  code: string;
  /** Issuer G-address. Must be omitted for native XLM. */
  issuer?: string;
}

export interface CanonicalAsset {
  code: string;
  issuer: string | null;
}

export interface TransactionIntent {
  /** Stable caller-owned id used to deduplicate and resume one intent. */
  intentId: string;
  network: SupportedNetwork;
  /** Source Stellar account (G-address). */
  account: string;
  operation: IntentOperation;
  asset: AssetDescriptor;
  /** Positive integer amount in the asset's base units (for example stroops). */
  amount: string;
  /** Destination Stellar account or contract address. */
  destination: string;
}

export interface CanonicalTransactionIntent {
  intentId: string;
  network: SupportedNetwork;
  account: string;
  operation: IntentOperation;
  asset: CanonicalAsset;
  amount: string;
  destination: string;
}

export interface AttemptHistoryEvent {
  at: string;
  state: AttemptState;
  code?: string;
}

export interface TransactionAttempt {
  version: typeof ATTEMPT_STORE_VERSION;
  intentId: string;
  attemptNumber: number;
  state: AttemptState;
  intent: CanonicalTransactionIntent;
  intentFingerprint: string;
  txHash: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** True only for a definitive local failure with no transaction hash. */
  retryable: boolean;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string | null;
  lastCanonicalStatus: CanonicalTransactionStatus | 'UNKNOWN' | null;
  history: AttemptHistoryEvent[];
}

export type AttemptErrorCode =
  | 'INVALID_INTENT'
  | 'UNSUPPORTED_NETWORK'
  | 'UNSUPPORTED_OPERATION'
  | 'UNSUPPORTED_ASSET'
  | 'INVALID_AMOUNT'
  | 'INVALID_DESTINATION'
  | 'INTENT_MISMATCH'
  | 'INTENT_CONFLICT'
  | 'DUPLICATE_ATTEMPT'
  | 'DUPLICATE_SUBMISSION'
  | 'TX_HASH_MISMATCH'
  | 'INVALID_TX_HASH'
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_CORRUPT'
  | 'ATTEMPT_NOT_FOUND'
  | 'INVALID_TRANSITION'
  | 'MISSING_TX_HASH'
  | 'WALLET_UNAVAILABLE'
  | 'WALLET_REJECTED'
  | 'SIGNING_TIMEOUT'
  | 'SIGNING_FAILED'
  | 'AUTHORIZATION_MISMATCH'
  | 'SUBMISSION_REJECTED'
  | 'SEQUENCE_MISMATCH'
  | 'INSUFFICIENT_FUNDS'
  | 'SUBMISSION_TIMEOUT'
  | 'SUBMISSION_UNKNOWN'
  | 'INTERRUPTED_BEFORE_SUBMISSION'
  | 'TRANSACTION_FAILED'
  | 'CANONICAL_NOT_FOUND'
  | 'CANONICAL_STATUS_TIMEOUT'
  | 'CANONICAL_STATUS_UNAVAILABLE';

export class WalletAttemptError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly cause?: unknown;

  constructor(
    code: AttemptErrorCode | string,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'WalletAttemptError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export interface AttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface AttemptStoreFile {
  version: typeof ATTEMPT_STORE_VERSION;
  attempts: TransactionAttempt[];
}

const G_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;
const C_ADDRESS_PATTERN = /^C[A-Z2-7]{55}$/;
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;
const MAX_I128 = (1n << 127n) - 1n;
const MAX_HISTORY_EVENTS = 50;
const SAFE_ERROR_CODE_PATTERN = /^[A-Za-z0-9_:-]{1,64}$/;

function isGAddress(value: unknown): value is string {
  return typeof value === 'string' && G_ADDRESS_PATTERN.test(value);
}

function isContractAddress(value: unknown): value is string {
  return typeof value === 'string' && C_ADDRESS_PATTERN.test(value);
}

function isSupportedNetwork(value: unknown): value is SupportedNetwork {
  return value === 'testnet' || value === 'mainnet';
}

function isIntentOperation(value: unknown): value is IntentOperation {
  return (
    typeof value === 'string' &&
    (SUPPORTED_OPERATIONS as readonly string[]).includes(value)
  );
}

/**
 * Validate and canonicalise an intent before it can be stored, signed or sent.
 *
 * Non-testnet/mainnet networks, unsupported or malformed assets, invalid
 * accounts/destinations and non-positive or non-integer amounts are rejected
 * before any attempt exists in storage.
 */
export function normalizeTransactionIntent(input: TransactionIntent): CanonicalTransactionIntent {
  if (!input || typeof input !== 'object') {
    throw new WalletAttemptError('INVALID_INTENT', 'Transaction intent must be an object.');
  }

  const intentId = input.intentId;
  if (
    typeof intentId !== 'string' ||
    intentId.length === 0 ||
    intentId.length > 128 ||
    intentId.trim() !== intentId ||
    /[\u0000-\u001f\u007f]/.test(intentId)
  ) {
    throw new WalletAttemptError(
      'INVALID_INTENT',
      'Intent ID must be 1-128 printable characters without leading or trailing whitespace.'
    );
  }

  if (!isSupportedNetwork(input.network)) {
    throw new WalletAttemptError(
      'UNSUPPORTED_NETWORK',
      `Unsupported network "${String(input.network)}". Supported networks: testnet, mainnet.`
    );
  }

  if (!isGAddress(input.account)) {
    throw new WalletAttemptError(
      'INVALID_INTENT',
      'Intent account must be a valid Stellar G address.'
    );
  }

  if (!isIntentOperation(input.operation)) {
    throw new WalletAttemptError(
      'UNSUPPORTED_OPERATION',
      `Unsupported operation "${String(input.operation)}".`
    );
  }

  const rawAsset = input.asset as { code?: unknown; issuer?: unknown } | undefined;
  if (!rawAsset || typeof rawAsset !== 'object') {
    throw new WalletAttemptError('UNSUPPORTED_ASSET', 'Asset descriptor must be an object.');
  }

  const code = rawAsset.code;
  if (typeof code !== 'string' || !ASSET_CODE_PATTERN.test(code)) {
    throw new WalletAttemptError(
      'UNSUPPORTED_ASSET',
      'Asset code must be 1-12 alphanumeric characters.'
    );
  }

  let issuer: string | null = null;
  if (code === 'XLM') {
    if (rawAsset.issuer !== undefined && rawAsset.issuer !== null && rawAsset.issuer !== '') {
      throw new WalletAttemptError(
        'UNSUPPORTED_ASSET',
        'Native XLM must not specify an issuer.'
      );
    }
  } else {
    if (!isGAddress(rawAsset.issuer)) {
      throw new WalletAttemptError(
        'UNSUPPORTED_ASSET',
        'Issued assets require a valid Stellar issuer G address.'
      );
    }
    issuer = rawAsset.issuer;
  }

  if (typeof input.amount !== 'string' || !/^[0-9]+$/.test(input.amount)) {
    throw new WalletAttemptError(
      'INVALID_AMOUNT',
      'Amount must be a positive integer string in base units.'
    );
  }

  let amountBigInt: bigint;
  try {
    amountBigInt = BigInt(input.amount);
  } catch {
    throw new WalletAttemptError(
      'INVALID_AMOUNT',
      'Amount must be a positive integer string in base units.'
    );
  }

  if (amountBigInt <= 0n) {
    throw new WalletAttemptError(
      'INVALID_AMOUNT',
      'Amount must be greater than zero.'
    );
  }
  if (amountBigInt > MAX_I128) {
    throw new WalletAttemptError(
      'INVALID_AMOUNT',
      'Amount exceeds the signed 128-bit Soroban integer range.'
    );
  }

  if (!isGAddress(input.destination) && !isContractAddress(input.destination)) {
    throw new WalletAttemptError(
      'INVALID_DESTINATION',
      'Destination must be a valid Stellar G account or C contract address.'
    );
  }

  return {
    intentId,
    network: input.network,
    account: input.account,
    operation: input.operation,
    asset: { code, issuer },
    amount: amountBigInt.toString(),
    destination: input.destination,
  };
}

/**
 * Stable fingerprint of the canonical intent. Field order is fixed so the same
 * canonical intent always produces the same string.
 */
export function intentFingerprint(
  intent: CanonicalTransactionIntent | TransactionIntent
): string {
  const canonical = normalizeTransactionIntent(intent as TransactionIntent);
  return JSON.stringify({
    intentId: canonical.intentId,
    network: canonical.network,
    account: canonical.account,
    operation: canonical.operation,
    asset: { code: canonical.asset.code, issuer: canonical.asset.issuer },
    amount: canonical.amount,
    destination: canonical.destination,
  });
}

function intentDifferences(
  canonical: CanonicalTransactionIntent,
  displayed: CanonicalTransactionIntent
): string[] {
  const differences: string[] = [];
  if (canonical.intentId !== displayed.intentId) differences.push('intentId');
  if (canonical.network !== displayed.network) differences.push('network');
  if (canonical.account !== displayed.account) differences.push('account');
  if (canonical.operation !== displayed.operation) differences.push('operation');
  if (canonical.asset.code !== displayed.asset.code) differences.push('asset.code');
  if (canonical.asset.issuer !== displayed.asset.issuer) differences.push('asset.issuer');
  if (canonical.amount !== displayed.amount) differences.push('amount');
  if (canonical.destination !== displayed.destination) differences.push('destination');
  return differences;
}

/**
 * Fail closed when the intent shown to the user differs from the canonical
 * transaction intent. Called before any attempt is stored, signed or submitted.
 */
export function assertDisplayedIntentMatches(
  canonical: CanonicalTransactionIntent,
  displayedInput: TransactionIntent
): void {
  const displayed = normalizeTransactionIntent(displayedInput);
  const differences = intentDifferences(canonical, displayed);
  if (differences.length > 0) {
    throw new WalletAttemptError(
      'INTENT_MISMATCH',
      `Displayed intent differs from the canonical transaction in: ${differences.join(', ')}.`
    );
  }
}

/**
 * Remove control characters and secret-looking values from diagnostic text.
 * Attempt records never intentionally store keys, seeds or signed XDR; this is a
 * second line of defence for provider messages that might echo sensitive data.
 */
export function sanitizeDiagnosticMessage(
  message: unknown,
  maxLength = 240
): string | null {
  if (typeof message !== 'string') return null;

  let safe = message
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  safe = safe
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[redacted]')
    .replace(/S[A-Z2-7]{55}/g, '[redacted-secret]')
    .replace(/[A-Za-z0-9+/=]{120,}/g, '[redacted]');

  if (safe.length > maxLength) {
    safe = `${safe.slice(0, Math.max(0, maxLength - 1))}…`;
  }

  return safe.length > 0 ? safe : null;
}

function normalizeErrorCode(code: unknown, fallback: string): string {
  if (typeof code !== 'string') return fallback;
  const trimmed = code.trim();
  if (!SAFE_ERROR_CODE_PATTERN.test(trimmed)) return fallback;
  return trimmed.toUpperCase();
}

function appendHistory(
  history: AttemptHistoryEvent[],
  event: AttemptHistoryEvent
): AttemptHistoryEvent[] {
  return [...history, event].slice(-MAX_HISTORY_EVENTS);
}

/** Public, non-secret one-line summary suitable for diagnostics or logs. */
export function describeAttempt(attempt: TransactionAttempt): string {
  const asset =
    attempt.intent.asset.issuer === null
      ? attempt.intent.asset.code
      : `${attempt.intent.asset.code}:${attempt.intent.asset.issuer}`;
  const parts = [
    `intent=${attempt.intentId}`,
    `attempt=${attempt.attemptNumber}`,
    `state=${attempt.state}`,
    `network=${attempt.intent.network}`,
    `operation=${attempt.intent.operation}`,
    `amount=${attempt.intent.amount}`,
    `asset=${asset}`,
  ];
  if (attempt.txHash) parts.push(`tx=${attempt.txHash}`);
  if (attempt.errorCode) parts.push(`code=${attempt.errorCode}`);
  return parts.join(' ');
}

export function createMemoryAttemptStorage(initial?: Record<string, string>): AttemptStorage {
  const values = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem(key: string) {
      return values.has(key) ? values.get(key)! : null;
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
    removeItem(key: string) {
      values.delete(key);
    },
  };
}

function resolveDefaultStorage(): AttemptStorage {
  if (typeof window !== 'undefined') {
    try {
      if (window.localStorage) return window.localStorage;
    } catch {
      // Access to localStorage can throw in locked-down browser contexts.
    }
  }
  throw new WalletAttemptError(
    'STORAGE_UNAVAILABLE',
    'Wallet attempt storage is not available. Pass an AttemptStorage implementation explicitly.'
  );
}

function isStoredAttempt(value: unknown): value is TransactionAttempt {
  if (!value || typeof value !== 'object') return false;
  const attempt = value as Partial<TransactionAttempt>;

  if (attempt.version !== ATTEMPT_STORE_VERSION) return false;
  if (typeof attempt.intentId !== 'string' || attempt.intentId.length === 0) return false;
  if (typeof attempt.attemptNumber !== 'number' || !Number.isInteger(attempt.attemptNumber) || attempt.attemptNumber < 1) {
    return false;
  }
  if (!ATTEMPT_STATES.includes(attempt.state as AttemptState)) return false;
  if (!attempt.intent || typeof attempt.intent !== 'object') return false;
  if (typeof attempt.intentFingerprint !== 'string') return false;
  if (attempt.txHash !== null && typeof attempt.txHash !== 'string') return false;
  if (attempt.errorCode !== null && typeof attempt.errorCode !== 'string') return false;
  if (attempt.errorMessage !== null && typeof attempt.errorMessage !== 'string') return false;
  if (typeof attempt.retryable !== 'boolean') return false;
  if (typeof attempt.createdAt !== 'string' || typeof attempt.updatedAt !== 'string') return false;
  if (attempt.lastCheckedAt !== null && typeof attempt.lastCheckedAt !== 'string') return false;
  if (
    attempt.lastCanonicalStatus !== null &&
    attempt.lastCanonicalStatus !== 'SUCCESS' &&
    attempt.lastCanonicalStatus !== 'FAILED' &&
    attempt.lastCanonicalStatus !== 'NOT_FOUND' &&
    attempt.lastCanonicalStatus !== 'UNKNOWN'
  ) {
    return false;
  }
  if (!Array.isArray(attempt.history)) return false;

  try {
    const canonical = normalizeTransactionIntent(attempt.intent as TransactionIntent);
    if (intentFingerprint(canonical) !== attempt.intentFingerprint) return false;
    if (canonical.intentId !== attempt.intentId) return false;
    if (attempt.txHash !== null) {
      normalizeTransactionHash(attempt.txHash);
      if (attempt.txHash !== normalizeTransactionHash(attempt.txHash)) return false;
    }
  } catch {
    return false;
  }

  return true;
}

function parseStore(raw: string | null): TransactionAttempt[] {
  if (raw === null) return [];
  if (raw.trim().length === 0) {
    throw new WalletAttemptError(
      'STORAGE_CORRUPT',
      'Stored wallet attempts are empty or malformed; refusing to sign or submit.'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WalletAttemptError(
      'STORAGE_CORRUPT',
      'Stored wallet attempts are not valid JSON; refusing to sign or submit.'
    );
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as AttemptStoreFile).version !== ATTEMPT_STORE_VERSION ||
    !Array.isArray((parsed as AttemptStoreFile).attempts)
  ) {
    throw new WalletAttemptError(
      'STORAGE_CORRUPT',
      'Stored wallet attempts have an unsupported or malformed shape; refusing to sign or submit.'
    );
  }

  const attempts = (parsed as AttemptStoreFile).attempts;
  if (!attempts.every(isStoredAttempt)) {
    throw new WalletAttemptError(
      'STORAGE_CORRUPT',
      'A stored wallet attempt is malformed or fails its integrity check; refusing to sign or submit.'
    );
  }

  return attempts;
}

export interface StartAttemptOptions {
  /** Intent exactly as displayed to the user; must match the canonical intent. */
  displayedIntent?: TransactionIntent;
  /** Explicitly retry a definitive local failure that has no transaction hash. */
  retryFailed?: boolean;
}

export interface ResumeResult {
  attempt: TransactionAttempt;
  changed: boolean;
  canonicalStatus: CanonicalTransactionStatus | 'UNKNOWN' | 'NOT_CHECKED';
}

interface MarkFailedOptions {
  retryable?: boolean;
  txHash?: string;
  canonicalStatus?: CanonicalTransactionStatus | null;
}

interface MarkUnknownOptions {
  txHash?: string;
  canonicalStatus?: CanonicalTransactionStatus | 'UNKNOWN' | null;
}

export interface ManagerOptions {
  storage?: AttemptStorage;
  now?: () => number;
}

/**
 * Durable attempt store and state machine keyed by intent ID.
 *
 * Each operation reads the current stored snapshot, validates it, applies one
 * transition and writes it back. Corrupt storage or storage failures throw before
 * a signature or submission can happen.
 */
export class TransactionAttemptManager {
  private readonly storage: AttemptStorage;
  private readonly now: () => number;

  constructor(options: ManagerOptions = {}) {
    this.storage = options.storage ?? resolveDefaultStorage();
    this.now = options.now ?? (() => Date.now());
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }

  private readAttempts(): TransactionAttempt[] {
    let raw: string | null;
    try {
      raw = this.storage.getItem(WALLET_ATTEMPT_STORAGE_KEY);
    } catch (error) {
      throw new WalletAttemptError(
        'STORAGE_UNAVAILABLE',
        'Wallet attempt storage could not be read; refusing to sign or submit.',
        { cause: error }
      );
    }
    return parseStore(raw);
  }

  private writeAttempts(attempts: TransactionAttempt[]): void {
    const payload: AttemptStoreFile = {
      version: ATTEMPT_STORE_VERSION,
      attempts,
    };
    try {
      this.storage.setItem(WALLET_ATTEMPT_STORAGE_KEY, JSON.stringify(payload));
    } catch (error) {
      throw new WalletAttemptError(
        'STORAGE_UNAVAILABLE',
        'Wallet attempt storage could not be written; refusing to sign or submit.',
        { cause: error }
      );
    }
  }

  private updateAttempt(
    intentId: string,
    updater: (attempt: TransactionAttempt, now: string) => TransactionAttempt
  ): TransactionAttempt {
    const attempts = this.readAttempts();
    const index = attempts.findIndex((attempt) => attempt.intentId === intentId);
    if (index < 0) {
      throw new WalletAttemptError(
        'ATTEMPT_NOT_FOUND',
        `No wallet attempt exists for intent ${intentId}.`
      );
    }
    const now = this.nowIso();
    const updated = updater(attempts[index], now);
    attempts[index] = updated;
    this.writeAttempts(attempts);
    return updated;
  }

  private requireTxHash(hash: string): string {
    try {
      return normalizeTransactionHash(hash);
    } catch (error) {
      if (error instanceof SorobanTxError) {
        throw new WalletAttemptError('INVALID_TX_HASH', error.message, { cause: error });
      }
      throw error;
    }
  }

  get(intentId: string): TransactionAttempt | null {
    return this.readAttempts().find((attempt) => attempt.intentId === intentId) ?? null;
  }

  list(): TransactionAttempt[] {
    return this.readAttempts();
  }

  startAttempt(
    intentInput: TransactionIntent,
    options: StartAttemptOptions = {}
  ): TransactionAttempt {
    const canonical = normalizeTransactionIntent(intentInput);
    if (options.displayedIntent !== undefined) {
      assertDisplayedIntentMatches(canonical, options.displayedIntent);
    }

    const fingerprint = intentFingerprint(canonical);
    const attempts = this.readAttempts();
    const existingIndex = attempts.findIndex(
      (attempt) => attempt.intentId === canonical.intentId
    );
    const now = this.nowIso();

    if (existingIndex >= 0) {
      const existing = attempts[existingIndex];
      if (existing.intentFingerprint !== fingerprint) {
        throw new WalletAttemptError(
          'INTENT_CONFLICT',
          `Intent ID ${canonical.intentId} is already bound to a different canonical intent.`
        );
      }

      if (
        options.retryFailed &&
        existing.state === 'failed' &&
        existing.retryable &&
        existing.txHash === null
      ) {
        const retried: TransactionAttempt = {
          ...existing,
          attemptNumber: existing.attemptNumber + 1,
          state: 'preparation',
          errorCode: null,
          errorMessage: null,
          retryable: false,
          updatedAt: now,
          lastCheckedAt: null,
          lastCanonicalStatus: null,
          history: appendHistory(existing.history, {
            at: now,
            state: 'preparation',
            code: 'retry_started',
          }),
        };
        attempts[existingIndex] = retried;
        this.writeAttempts(attempts);
        return retried;
      }

      throw new WalletAttemptError(
        'DUPLICATE_ATTEMPT',
        `An attempt already exists for intent ${canonical.intentId} in state ${existing.state}. Resume it instead of submitting again.`
      );
    }

    const attempt: TransactionAttempt = {
      version: ATTEMPT_STORE_VERSION,
      intentId: canonical.intentId,
      attemptNumber: 1,
      state: 'preparation',
      intent: canonical,
      intentFingerprint: fingerprint,
      txHash: null,
      errorCode: null,
      errorMessage: null,
      retryable: false,
      createdAt: now,
      updatedAt: now,
      lastCheckedAt: null,
      lastCanonicalStatus: null,
      history: [{ at: now, state: 'preparation', code: 'attempt_started' } satisfies AttemptHistoryEvent],
    };

    attempts.push(attempt);
    this.writeAttempts(attempts);
    return attempt;
  }

  markSigning(intentId: string): TransactionAttempt {
    return this.updateAttempt(intentId, (attempt, now) => {
      if (attempt.state !== 'preparation') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          `Cannot start signing from state ${attempt.state}.`
        );
      }
      return {
        ...attempt,
        state: 'signing',
        errorCode: null,
        errorMessage: null,
        updatedAt: now,
        history: appendHistory(attempt.history, {
          at: now,
          state: 'signing',
          code: 'signing_started',
        }),
      };
    });
  }

  markSubmission(intentId: string, txHash: string): TransactionAttempt {
    const hash = this.requireTxHash(txHash);
    return this.updateAttempt(intentId, (attempt, now) => {
      if (attempt.state === 'submission') {
        if (attempt.txHash === hash) return attempt;
        throw new WalletAttemptError(
          'DUPLICATE_SUBMISSION',
          'A different transaction hash is already recorded for this intent.'
        );
      }
      if (attempt.state !== 'signing') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          `Cannot record submission from state ${attempt.state}.`
        );
      }
      return {
        ...attempt,
        state: 'submission',
        txHash: hash,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        updatedAt: now,
        history: appendHistory(attempt.history, {
          at: now,
          state: 'submission',
          code: 'submitted',
        }),
      };
    });
  }

  markConfirmed(intentId: string, txHash?: string): TransactionAttempt {
    const providedHash = txHash === undefined ? null : this.requireTxHash(txHash);
    return this.updateAttempt(intentId, (attempt, now) => {
      if (attempt.state === 'confirmed') {
        if (providedHash && attempt.txHash && providedHash !== attempt.txHash) {
          throw new WalletAttemptError(
            'TX_HASH_MISMATCH',
            'Confirmation hash does not match the recorded submission hash.'
          );
        }
        return attempt;
      }
      if (attempt.state !== 'submission' && attempt.state !== 'unknown') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          `Cannot confirm an attempt from state ${attempt.state}.`
        );
      }
      const hash = providedHash ?? attempt.txHash;
      if (!hash) {
        throw new WalletAttemptError(
          'MISSING_TX_HASH',
          'Cannot confirm an attempt without a transaction hash.'
        );
      }
      if (attempt.txHash && attempt.txHash !== hash) {
        throw new WalletAttemptError(
          'TX_HASH_MISMATCH',
          'Confirmation hash does not match the recorded submission hash.'
        );
      }
      return {
        ...attempt,
        state: 'confirmed',
        txHash: hash,
        errorCode: null,
        errorMessage: null,
        retryable: false,
        updatedAt: now,
        lastCheckedAt: now,
        lastCanonicalStatus: 'SUCCESS',
        history: appendHistory(attempt.history, {
          at: now,
          state: 'confirmed',
          code: 'canonical_confirmed',
        }),
      };
    });
  }

  markFailed(
    intentId: string,
    code: string,
    message?: string,
    options: MarkFailedOptions = {}
  ): TransactionAttempt {
    const providedHash =
      options.txHash === undefined ? null : this.requireTxHash(options.txHash);
    return this.updateAttempt(intentId, (attempt, now) => {
      if (attempt.state === 'confirmed') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          'Cannot fail a confirmed attempt.'
        );
      }
      if (attempt.state === 'failed') {
        if (attempt.errorCode === code) return attempt;
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          `Attempt is already failed with code ${attempt.errorCode}.`
        );
      }
      if (attempt.txHash && providedHash && attempt.txHash !== providedHash) {
        throw new WalletAttemptError(
          'TX_HASH_MISMATCH',
          'Failure hash does not match the recorded submission hash.'
        );
      }

      const hash = providedHash ?? attempt.txHash;
      const retryable = hash === null ? options.retryable ?? false : false;
      const canonicalStatus = options.canonicalStatus ?? attempt.lastCanonicalStatus;

      return {
        ...attempt,
        state: 'failed',
        txHash: hash,
        errorCode: normalizeErrorCode(code, 'ATTEMPT_FAILED'),
        errorMessage: sanitizeDiagnosticMessage(message),
        retryable,
        updatedAt: now,
        lastCheckedAt: options.canonicalStatus ? now : attempt.lastCheckedAt,
        lastCanonicalStatus: canonicalStatus,
        history: appendHistory(attempt.history, {
          at: now,
          state: 'failed',
          code: normalizeErrorCode(code, 'ATTEMPT_FAILED'),
        }),
      };
    });
  }

  markUnknown(
    intentId: string,
    code: string,
    message?: string,
    options: MarkUnknownOptions = {}
  ): TransactionAttempt {
    const providedHash =
      options.txHash === undefined ? null : this.requireTxHash(options.txHash);
    return this.updateAttempt(intentId, (attempt, now) => {
      if (attempt.state === 'confirmed' || attempt.state === 'failed') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          `Cannot mark a ${attempt.state} attempt as unknown.`
        );
      }
      if (attempt.state === 'preparation') {
        throw new WalletAttemptError(
          'INVALID_TRANSITION',
          'Cannot mark an attempt unknown before signing starts.'
        );
      }
      if (attempt.txHash && providedHash && attempt.txHash !== providedHash) {
        throw new WalletAttemptError(
          'TX_HASH_MISMATCH',
          'Unknown-state hash does not match the recorded submission hash.'
        );
      }

      const hash = providedHash ?? attempt.txHash;
      const normalizedCode = normalizeErrorCode(code, 'ATTEMPT_UNKNOWN');
      const canonicalStatus =
        options.canonicalStatus === undefined
          ? attempt.lastCanonicalStatus
          : options.canonicalStatus;

      return {
        ...attempt,
        state: 'unknown',
        txHash: hash,
        errorCode: normalizedCode,
        errorMessage: sanitizeDiagnosticMessage(message),
        retryable: false,
        updatedAt: now,
        lastCheckedAt:
          options.canonicalStatus !== undefined ? now : attempt.lastCheckedAt,
        lastCanonicalStatus: canonicalStatus,
        history: appendHistory(attempt.history, {
          at: now,
          state: 'unknown',
          code: normalizedCode,
        }),
      };
    });
  }

  /**
   * Resume an attempt by checking the canonical chain status only.
   *
   * This method has no signer or submit callback. A `SUCCESS` or `FAILED` RPC
   * result corrects stale local state. `NOT_FOUND`, timeouts and provider errors
   * move the attempt to `unknown` and keep the recorded hash; nothing is
   * resubmitted. Preparation/signing attempts interrupted without a hash fail
   * closed as retryable local failures because no submission was recorded.
   */
  async resumeAttempt(
    intentId: string,
    statusClient: CanonicalStatusClient,
    options: { timeoutMs?: number } = {}
  ): Promise<ResumeResult> {
    const attempts = this.readAttempts();
    const existing = attempts.find((attempt) => attempt.intentId === intentId);
    if (!existing) {
      throw new WalletAttemptError(
        'ATTEMPT_NOT_FOUND',
        `No wallet attempt exists for intent ${intentId}.`
      );
    }

    if (existing.state === 'confirmed' || existing.state === 'failed') {
      return { attempt: existing, changed: false, canonicalStatus: 'NOT_CHECKED' };
    }

    if (existing.state === 'preparation' || existing.state === 'signing') {
      const failed = this.markFailed(
        intentId,
        'INTERRUPTED_BEFORE_SUBMISSION',
        'Attempt was interrupted before a transaction hash was recorded. No submission was recorded; verify wallet activity before an explicit retry.',
        { retryable: true }
      );
      return { attempt: failed, changed: true, canonicalStatus: 'NOT_CHECKED' };
    }

    const txHash = existing.txHash;
    if (!txHash) {
      const unknown = this.markUnknown(
        intentId,
        'MISSING_TX_HASH',
        'No transaction hash is stored for this attempt; canonical status cannot be checked. Do not resubmit automatically.',
        { canonicalStatus: 'UNKNOWN' }
      );
      return { attempt: unknown, changed: true, canonicalStatus: 'UNKNOWN' };
    }

    try {
      const result = await checkCanonicalTransactionStatus(statusClient, txHash, {
        timeoutMs: options.timeoutMs,
      });

      if (result.status === 'SUCCESS') {
        const confirmed = this.markConfirmed(intentId, result.hash);
        return { attempt: confirmed, changed: true, canonicalStatus: 'SUCCESS' };
      }

      if (result.status === 'FAILED') {
        const failed = this.markFailed(
          intentId,
          'TRANSACTION_FAILED',
          'Canonical status check returned FAILED.',
          { retryable: false, txHash: result.hash, canonicalStatus: 'FAILED' }
        );
        return { attempt: failed, changed: true, canonicalStatus: 'FAILED' };
      }

      const unknown = this.markUnknown(
        intentId,
        'CANONICAL_NOT_FOUND',
        'Canonical status check returned NOT_FOUND. The attempt was not resubmitted.',
        { txHash: result.hash, canonicalStatus: 'NOT_FOUND' }
      );
      return { attempt: unknown, changed: true, canonicalStatus: 'NOT_FOUND' };
    } catch (error) {
      const timeout =
        error instanceof SorobanTxError && error.code === 'STATUS_TIMEOUT';
      const code = timeout ? 'CANONICAL_STATUS_TIMEOUT' : 'CANONICAL_STATUS_UNAVAILABLE';
      const message =
        error instanceof Error
          ? error.message
          : 'Canonical status provider failed; the attempt was not resubmitted.';
      const unknown = this.markUnknown(intentId, code, message, {
        txHash,
        canonicalStatus: 'UNKNOWN',
      });
      return { attempt: unknown, changed: true, canonicalStatus: 'UNKNOWN' };
    }
  }
}

export type SignedTransaction = unknown;

export interface WalletSigner {
  getPublicKey(): Promise<string>;
  sign(
    intent: CanonicalTransactionIntent,
    context: { networkPassphrase: string; attempt: TransactionAttempt }
  ): Promise<SignedTransaction>;
}

export type SubmitResult =
  | { status: 'accepted' | 'pending'; hash: string }
  | { status: 'rejected'; code?: string; message?: string; retryable?: boolean }
  | { status: 'unknown'; hash?: string; code?: string; message?: string };

export interface ExecuteAttemptParams {
  manager: TransactionAttemptManager;
  intent: TransactionIntent;
  /** Intent exactly as displayed to the user. Must match `intent`. */
  displayedIntent?: TransactionIntent;
  signer: WalletSigner;
  submit: (
    signed: SignedTransaction,
    context: {
      intent: CanonicalTransactionIntent;
      attempt: TransactionAttempt;
      networkPassphrase: string;
    }
  ) => Promise<SubmitResult>;
  /** Explicitly retry a definitive local failure with no transaction hash. */
  retryFailed?: boolean;
  signTimeoutMs?: number;
  submitTimeoutMs?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown wallet error';
}

function classifySigningError(error: unknown): { code: AttemptErrorCode; retryable: boolean } {
  if (error instanceof WalletAttemptError && error.code === 'SIGNING_TIMEOUT') {
    return { code: 'SIGNING_TIMEOUT', retryable: true };
  }
  if (error instanceof WalletAttemptError && error.code === 'WALLET_UNAVAILABLE') {
    return { code: 'WALLET_UNAVAILABLE', retryable: true };
  }
  const message = errorMessage(error);
  if (/reject|denied|declin|cancel/i.test(message)) {
    return { code: 'WALLET_REJECTED', retryable: true };
  }
  return { code: 'SIGNING_FAILED', retryable: true };
}

function classifySubmissionError(error: unknown): {
  kind: 'failed' | 'unknown';
  code: string;
  retryable: boolean;
  txHash?: string;
} {
  const rawCode =
    error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? String((error as { code?: unknown }).code).toLowerCase()
      : '';
  const maybeHash =
    error && typeof error === 'object'
      ? (error as { txHash?: unknown }).txHash
      : undefined;

  let txHash: string | undefined;
  if (typeof maybeHash === 'string') {
    try {
      txHash = normalizeTransactionHash(maybeHash);
    } catch {
      txHash = undefined;
    }
  }

  if (rawCode === 'submission_rejected') {
    return { kind: 'failed', code: 'SUBMISSION_REJECTED', retryable: true };
  }
  if (
    rawCode === 'tx_bad_seq' ||
    rawCode === 'bad_seq' ||
    rawCode === 'sequence_mismatch'
  ) {
    return { kind: 'failed', code: 'SEQUENCE_MISMATCH', retryable: true };
  }
  if (
    rawCode === 'tx_insufficient_balance' ||
    rawCode === 'op_underfunded' ||
    rawCode === 'underfunded'
  ) {
    return { kind: 'failed', code: 'INSUFFICIENT_FUNDS', retryable: true };
  }
  if (
    rawCode === 'submission_timeout' ||
    (error instanceof WalletAttemptError && error.code === 'SUBMISSION_TIMEOUT')
  ) {
    return { kind: 'unknown', code: 'SUBMISSION_TIMEOUT', retryable: false, txHash };
  }
  return { kind: 'unknown', code: 'SUBMISSION_UNKNOWN', retryable: false, txHash };
}

function applySubmissionResult(
  manager: TransactionAttemptManager,
  intentId: string,
  result: SubmitResult
): TransactionAttempt {
  if (!result || typeof result !== 'object') {
    return manager.markUnknown(
      intentId,
      'SUBMISSION_UNKNOWN',
      'Submission returned an invalid response.'
    );
  }

  if (result.status === 'accepted' || result.status === 'pending') {
    let hash: string;
    try {
      hash = normalizeTransactionHash(result.hash);
    } catch {
      return manager.markUnknown(
        intentId,
        'SUBMISSION_UNKNOWN',
        'Submission response did not include a valid transaction hash.'
      );
    }
    return manager.markSubmission(intentId, hash);
  }

  if (result.status === 'rejected') {
    const code = normalizeErrorCode(result.code, 'SUBMISSION_REJECTED');
    return manager.markFailed(
      intentId,
      code,
      result.message ?? 'Submission was rejected.',
      { retryable: result.retryable ?? true }
    );
  }

  if (result.status === 'unknown') {
    let hash: string | undefined;
    if (result.hash !== undefined) {
      try {
        hash = normalizeTransactionHash(result.hash);
      } catch {
        hash = undefined;
      }
    }
    const code = normalizeErrorCode(result.code, 'SUBMISSION_UNKNOWN');
    return manager.markUnknown(
      intentId,
      code,
      result.message ?? 'Submission outcome is unknown.',
      { txHash: hash }
    );
  }

  return manager.markUnknown(
    intentId,
    'SUBMISSION_UNKNOWN',
    'Submission returned an unsupported status.'
  );
}

/**
 * Execute one payment attempt through preparation, signing and submission.
 *
 * Preconditions (intent validation, displayed/canonical match, duplicate guard,
 * storage availability) fail before the signer is called. Rejections and
 * timeouts move the persisted attempt to a terminal or `unknown` state and never
 * auto-resubmit. On success the returned attempt is in `submission` with a
 * transaction hash; call `manager.resumeAttempt` to check canonical status.
 */
export async function executeTransactionAttempt(
  params: ExecuteAttemptParams
): Promise<TransactionAttempt> {
  const {
    manager,
    intent,
    displayedIntent,
    signer,
    submit,
    retryFailed,
    signTimeoutMs = DEFAULT_SIGN_TIMEOUT_MS,
    submitTimeoutMs = DEFAULT_SUBMIT_TIMEOUT_MS,
  } = params;

  // Validates the canonical intent, displayed intent and duplicate guards before
  // any wallet interaction.
  const attempt = manager.startAttempt(intent, { displayedIntent, retryFailed });
  const canonical = attempt.intent;
  const intentId = canonical.intentId;
  const networkPassphrase = NETWORK_PASSPHRASES[canonical.network];

  let signerAccount: string;
  try {
    signerAccount = await withTimeout(
      Promise.resolve().then(() => {
        if (!signer || typeof signer.getPublicKey !== 'function' || typeof signer.sign !== 'function') {
          throw new WalletAttemptError(
            'WALLET_UNAVAILABLE',
            'A wallet signer with getPublicKey and sign is required.'
          );
        }
        return signer.getPublicKey();
      }),
      signTimeoutMs,
      () =>
        new WalletAttemptError(
          'SIGNING_TIMEOUT',
          'Wallet did not respond in time while resolving the account.'
        )
    );
  } catch (error) {
    const failure = classifySigningError(error);
    return manager.markFailed(intentId, failure.code, errorMessage(error), {
      retryable: failure.retryable,
    });
  }

  if (signerAccount !== canonical.account) {
    return manager.markFailed(
      intentId,
      'AUTHORIZATION_MISMATCH',
      'Wallet account does not match the canonical intent account.',
      { retryable: false }
    );
  }

  const signingAttempt = manager.markSigning(intentId);
  if (
    signingAttempt.intentFingerprint !== attempt.intentFingerprint ||
    intentFingerprint(signingAttempt.intent) !== signingAttempt.intentFingerprint
  ) {
    throw new WalletAttemptError(
      'INTENT_MISMATCH',
      'Stored attempt no longer matches the canonical intent before signing.'
    );
  }

  let signed: SignedTransaction;
  try {
    signed = await withTimeout(
      Promise.resolve().then(() =>
        signer.sign(canonical, { networkPassphrase, attempt: signingAttempt })
      ),
      signTimeoutMs,
      () =>
        new WalletAttemptError(
          'SIGNING_TIMEOUT',
          'Wallet did not finish signing in time.'
        )
    );
  } catch (error) {
    const failure = classifySigningError(error);
    return manager.markFailed(intentId, failure.code, errorMessage(error), {
      retryable: failure.retryable,
    });
  }

  // Re-check persisted state and canonical intent immediately before submission.
  const beforeSubmit = manager.get(intentId);
  if (
    !beforeSubmit ||
    beforeSubmit.state !== 'signing' ||
    beforeSubmit.intentFingerprint !== attempt.intentFingerprint ||
    intentFingerprint(beforeSubmit.intent) !== beforeSubmit.intentFingerprint
  ) {
    throw new WalletAttemptError(
      'INTENT_MISMATCH',
      'Attempt state or canonical intent changed before submission; refusing to submit.'
    );
  }

  let result: SubmitResult;
  try {
    result = await withTimeout(
      Promise.resolve().then(() =>
        submit(signed, {
          intent: canonical,
          attempt: beforeSubmit,
          networkPassphrase,
        })
      ),
      submitTimeoutMs,
      () =>
        new WalletAttemptError(
          'SUBMISSION_TIMEOUT',
          'Submission timed out; the transaction may have reached the network.'
        )
    );
  } catch (error) {
    const mapped = classifySubmissionError(error);
    if (mapped.kind === 'failed') {
      return manager.markFailed(intentId, mapped.code, errorMessage(error), {
        retryable: mapped.retryable,
      });
    }
    return manager.markUnknown(intentId, mapped.code, errorMessage(error), {
      txHash: mapped.txHash,
    });
  }

  return applySubmissionResult(manager, intentId, result);
}
