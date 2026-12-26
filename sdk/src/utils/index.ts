// Utility functions for the Stellar Liquidity Yield Engine SDK

export {
  checkRpcHealth,
  RpcHealthCheckError,
  ConfirmationTimeoutError,
  waitForTransaction,
  confirmTransactionWithResult,
  isConfirmationTimeoutError,
} from './transaction';
export type {
  RpcHealthCheckOptions,
  RpcHealthCheckReport,
  WaitForTransactionOptions,
  TransactionConfirmationResult,
} from './transaction';

export {
  TransactionIntentCoordinator,
  canonicalizeTransactionIntentValue,
  createTransactionIntentKey,
  createTransactionIntentFromTransaction,
} from './transactionIntent';
export type { TransactionIntent } from './transactionIntent';

export {
  buildTransactionResult,
  extractTransactionMetadata,
  xdrToBase64,
} from './transactionMetadata';
export type { BuildTransactionResultInput } from './transactionMetadata';

export {
  withRetry,
  createRetryWrapper,
  DEFAULT_RETRY_OPTIONS,
  RetryConfigurationError,
} from './retry';
export type { RetryOptions, RetryResult } from './retry';

export {
  RetryRpcServer,
  createRetryRpcServer,
  createRetryRpcServerFromUrl,
} from './retryRpc';
export type { RpcRetryOptions } from './retryRpc';

export {
  MAX_LEDGER_SEQUENCE,
  MIN_LEDGER_SEQUENCE,
  LedgerSequenceError,
  parseLedgerSequence,
  tryParseLedgerSequence,
  isLedgerSequence,
} from './ledgerSequence';
export type {
  LedgerSequenceErrorCode,
  LedgerSequenceParseResult,
  ParseLedgerSequenceOptions,
} from './ledgerSequence';

export {
  DEFAULT_CACHE_CAPACITY,
  BoundedCache,
} from './boundedCache';
export type {
  BoundedCacheEviction,
  BoundedCacheEvictionReason,
  BoundedCacheOptions,
  BoundedCacheStats,
} from './boundedCache';

export {
  WalletMismatchError,
  detectWalletMismatches,
  assertWalletMatches,
  readWalletContext,
  guardWalletSigner,
} from './walletGuard';
export type {
  GuardWalletSignerOptions,
  NetworkAwareSigner,
  WalletContext,
  WalletExpectation,
  WalletMismatch,
  WalletMismatchKind,
} from './walletGuard';

// Shared pagination iterator for contract query results (#419).
export {
  DEFAULT_QUERY_MAX_PAGES,
  DEFAULT_QUERY_MAX_PAGE_SIZE,
  DEFAULT_QUERY_PAGE_SIZE,
  PaginationError,
  collectItems,
  collectPages,
  paginateArray,
  paginateContractQuery,
  resolvePaginationOptions,
} from './paginate';
export type {
  CollectedPages,
  IteratedPage,
  PageCursor,
  PageRequest,
  PageResult,
  PaginateContractQueryOptions,
  PaginatedIterator,
  PaginationErrorCode,
  PaginationSummary,
} from './paginate';
// Public API surface exports are covered by regression tests that snapshot
// the exported symbol names, so accidental removals or renames across
// releases fail CI instead of silently breaking downstream consumers.
