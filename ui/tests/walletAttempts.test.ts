import {
  WALLET_ATTEMPT_STORAGE_KEY,
  TransactionAttemptManager,
  WalletAttemptError,
  createMemoryAttemptStorage,
  describeAttempt,
  executeTransactionAttempt,
  intentFingerprint,
  normalizeTransactionIntent,
  sanitizeDiagnosticMessage,
  type ExecuteAttemptParams,
  type SubmitResult,
  type TransactionIntent,
  type WalletSigner,
} from '@/lib/wallet';
import {
  SorobanTxError,
  checkCanonicalTransactionStatus,
  createCanonicalStatusClient,
  normalizeTransactionHash,
} from '@/lib/sorobanTxHelpers';
import {
  TESTNET_ACCOUNT,
  TESTNET_CONTRACT,
  TESTNET_DESTINATION,
  TESTNET_PASSPHRASE,
  TESTNET_TX_HASH_FAILED,
  TESTNET_TX_HASH_SUCCESS,
  TESTNET_TX_HASH_UNKNOWN,
  TESTNET_USDC,
  createFixtureStatusClient,
  createTestnetPaymentIntent,
} from './fixtures/stellarTestnet';

type SubmitFn = ExecuteAttemptParams['submit'];

function createSigner(options: { account?: string; sign?: WalletSigner['sign'] } = {}) {
  const calls = { getPublicKey: 0, sign: 0 };
  const signer: WalletSigner = {
    async getPublicKey() {
      calls.getPublicKey += 1;
      return options.account ?? TESTNET_ACCOUNT;
    },
    async sign(intent, context) {
      calls.sign += 1;
      if (options.sign) return options.sign(intent, context);
      return 'signed-xdr-fixture';
    },
  };
  return { signer, calls };
}

function createSubmit(resultOrFn: SubmitResult | SubmitFn) {
  const calls = {
    submit: 0,
    signed: [] as unknown[],
    contexts: [] as Array<Parameters<SubmitFn>[1]>,
  };
  const submit: SubmitFn = async (signed, context) => {
    calls.submit += 1;
    calls.signed.push(signed);
    calls.contexts.push(context);
    return typeof resultOrFn === 'function' ? resultOrFn(signed, context) : resultOrFn;
  };
  return { submit, calls };
}

function getErrorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as WalletAttemptError).code;
  }
  return 'NO_ERROR';
}

describe('wallet transaction attempt lifecycle (#420)', () => {
  it('normalizes and persists a valid testnet payment intent by intent ID', () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage, now: () => 1_700_000_000_000 });
    const intent = createTestnetPaymentIntent({ amount: '0010000000' });

    const attempt = manager.startAttempt(intent);

    expect(attempt.state).toBe('preparation');
    expect(attempt.intent.amount).toBe('10000000');
    expect(attempt.txHash).toBeNull();
    expect(attempt.intentFingerprint).toBe(intentFingerprint(attempt.intent));

    const reopened = new TransactionAttemptManager({
      storage,
      now: () => 1_700_000_100_000,
    });
    expect(reopened.get(intent.intentId)?.state).toBe('preparation');
    expect(reopened.list()).toHaveLength(1);

    const raw = storage.getItem(WALLET_ATTEMPT_STORAGE_KEY) ?? '';
    expect(raw).toContain(intent.intentId);
    expect(raw).not.toContain('signed-xdr');
    expect(raw).not.toMatch(/S[A-Z2-7]{55}/);
  });

  it('accepts a valid contract destination for a testnet operation', () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent({ destination: TESTNET_CONTRACT });

    const attempt = manager.startAttempt(intent);

    expect(attempt.state).toBe('preparation');
    expect(attempt.intent.destination).toBe(TESTNET_CONTRACT);
  });

  it('executes preparation -> signing -> submission and resumes to confirmed without a second submission', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage, now: () => 1_700_000_000_000 });
    const intent = createTestnetPaymentIntent();
    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'pending',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_SUCCESS]: 'SUCCESS',
    });

    const submitted = await executeTransactionAttempt({
      manager,
      intent,
      displayedIntent: intent,
      signer,
      submit,
    });

    expect(submitted.state).toBe('submission');
    expect(submitted.txHash).toBe(TESTNET_TX_HASH_SUCCESS);
    expect(submitted.history.map((event) => event.state)).toEqual([
      'preparation',
      'signing',
      'submission',
    ]);
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);
    expect(submitCalls.contexts[0].networkPassphrase).toBe(TESTNET_PASSPHRASE);
    expect(submitCalls.contexts[0].intent.amount).toBe('10000000');
    expect(submitCalls.contexts[0].intent.destination).toBe(TESTNET_DESTINATION);

    const resumed = await manager.resumeAttempt(intent.intentId, statusClient);

    expect(resumed.canonicalStatus).toBe('SUCCESS');
    expect(resumed.changed).toBe(true);
    expect(resumed.attempt.state).toBe('confirmed');
    expect(resumed.attempt.lastCanonicalStatus).toBe('SUCCESS');
    expect(statusClient.calls).toEqual([TESTNET_TX_HASH_SUCCESS]);

    // Resume only performed a read-only status check.
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);
  });

  it('resumes a persisted submission after a tab close and corrects stale local state', async () => {
    const storage = createMemoryAttemptStorage();
    const firstManager = new TransactionAttemptManager({
      storage,
      now: () => 1_700_000_000_000,
    });
    const intent = createTestnetPaymentIntent({ intentId: 'pact-420-tab-close' });
    const { signer } = createSigner();
    const { submit } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });

    await executeTransactionAttempt({
      manager: firstManager,
      intent,
      displayedIntent: intent,
      signer,
      submit,
    });

    // Simulate a later tab opening the same local storage after the original
    // local state became stale.
    const laterManager = new TransactionAttemptManager({
      storage,
      now: () => 1_700_086_400_000,
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_SUCCESS]: 'SUCCESS',
    });

    const resumed = await laterManager.resumeAttempt(intent.intentId, statusClient);

    expect(resumed.attempt.state).toBe('confirmed');
    expect(resumed.attempt.txHash).toBe(TESTNET_TX_HASH_SUCCESS);
    expect(resumed.attempt.lastCheckedAt).toBe(new Date(1_700_086_400_000).toISOString());
    expect(statusClient.calls).toEqual([TESTNET_TX_HASH_SUCCESS]);
  });

  it('turns a canonical FAILED result into a non-retryable failure', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer } = createSigner();
    const { submit } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_FAILED,
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_FAILED]: 'FAILED',
    });

    await executeTransactionAttempt({ manager, intent, signer, submit });
    const resumed = await manager.resumeAttempt(intent.intentId, statusClient);

    expect(resumed.canonicalStatus).toBe('FAILED');
    expect(resumed.attempt.state).toBe('failed');
    expect(resumed.attempt.errorCode).toBe('TRANSACTION_FAILED');
    expect(resumed.attempt.retryable).toBe(false);
    expect(resumed.attempt.txHash).toBe(TESTNET_TX_HASH_FAILED);

    const second = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(second.canonicalStatus).toBe('NOT_CHECKED');
    expect(second.changed).toBe(false);
    expect(statusClient.calls).toHaveLength(1);

    const retryError = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit,
      retryFailed: true,
    }).catch((error: WalletAttemptError) => error);
    expect((retryError as WalletAttemptError).code).toBe('DUPLICATE_ATTEMPT');
  });

  it('keeps NOT_FOUND, provider errors and timeouts in unknown without resubmitting', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_UNKNOWN,
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_UNKNOWN]: 'NOT_FOUND',
    });

    await executeTransactionAttempt({ manager, intent, signer, submit });

    const notFound = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(notFound.canonicalStatus).toBe('NOT_FOUND');
    expect(notFound.attempt.state).toBe('unknown');
    expect(notFound.attempt.errorCode).toBe('CANONICAL_NOT_FOUND');
    expect(notFound.attempt.txHash).toBe(TESTNET_TX_HASH_UNKNOWN);
    expect(notFound.attempt.lastCanonicalStatus).toBe('NOT_FOUND');
    expect(notFound.attempt.retryable).toBe(false);

    statusClient.setResponse(TESTNET_TX_HASH_UNKNOWN, new Error('RPC unavailable'));
    const providerError = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(providerError.canonicalStatus).toBe('UNKNOWN');
    expect(providerError.attempt.state).toBe('unknown');
    expect(providerError.attempt.errorCode).toBe('CANONICAL_STATUS_UNAVAILABLE');
    expect(providerError.attempt.txHash).toBe(TESTNET_TX_HASH_UNKNOWN);

    statusClient.setHanging(TESTNET_TX_HASH_UNKNOWN);
    const timedOut = await manager.resumeAttempt(intent.intentId, statusClient, {
      timeoutMs: 15,
    });
    expect(timedOut.canonicalStatus).toBe('UNKNOWN');
    expect(timedOut.attempt.state).toBe('unknown');
    expect(timedOut.attempt.errorCode).toBe('CANONICAL_STATUS_TIMEOUT');

    statusClient.setResponse(TESTNET_TX_HASH_UNKNOWN, 'SUCCESS');
    const confirmed = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(confirmed.attempt.state).toBe('confirmed');
    expect(confirmed.attempt.errorCode).toBeNull();

    // No path requested a second signing or submission.
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);
  });

  it('resumes an interrupted preparation or signing attempt as a retryable local failure', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent({ intentId: 'pact-420-interrupted-prep' });
    manager.startAttempt(intent);
    const statusClient = createFixtureStatusClient({});

    const prepFailure = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(prepFailure.canonicalStatus).toBe('NOT_CHECKED');
    expect(prepFailure.attempt.state).toBe('failed');
    expect(prepFailure.attempt.errorCode).toBe('INTERRUPTED_BEFORE_SUBMISSION');
    expect(prepFailure.attempt.retryable).toBe(true);
    expect(statusClient.calls).toEqual([]);

    const signingIntent = createTestnetPaymentIntent({ intentId: 'pact-420-interrupted-sign' });
    manager.startAttempt(signingIntent);
    manager.markSigning(signingIntent.intentId);
    const signFailure = await manager.resumeAttempt(signingIntent.intentId, statusClient);
    expect(signFailure.attempt.state).toBe('failed');
    expect(signFailure.attempt.errorCode).toBe('INTERRUPTED_BEFORE_SUBMISSION');
    expect(signFailure.attempt.retryable).toBe(true);
    expect(statusClient.calls).toEqual([]);

    // Explicit retry is allowed only for this definitive local failure.
    const { signer } = createSigner();
    const { submit } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    const retried = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit,
      retryFailed: true,
    });
    expect(retried.attemptNumber).toBe(2);
    expect(retried.state).toBe('submission');
    expect(retried.history.some((event) => event.code === 'retry_started')).toBe(true);
  });

  it('refuses duplicate submission for an in-flight or confirmed intent', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'pending',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_SUCCESS]: 'SUCCESS',
    });

    await executeTransactionAttempt({ manager, intent, signer, submit });

    await expect(
      executeTransactionAttempt({ manager, intent, signer, submit })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ATTEMPT' });
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);

    await manager.resumeAttempt(intent.intentId, statusClient);
    await expect(
      executeTransactionAttempt({ manager, intent, signer, submit })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ATTEMPT' });
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);

    const duplicateHashError = getErrorCode(() => {
      const local = new TransactionAttemptManager({ storage: createMemoryAttemptStorage() });
      const localIntent = createTestnetPaymentIntent({ intentId: 'pact-420-duplicate-hash' });
      local.startAttempt(localIntent);
      local.markSigning(localIntent.intentId);
      local.markSubmission(localIntent.intentId, TESTNET_TX_HASH_SUCCESS);
      expect(local.markSubmission(localIntent.intentId, TESTNET_TX_HASH_SUCCESS).state).toBe(
        'submission'
      );
      local.markSubmission(localIntent.intentId, TESTNET_TX_HASH_UNKNOWN);
    });
    expect(duplicateHashError).toBe('DUPLICATE_SUBMISSION');

    const conflictError = getErrorCode(() => {
      manager.startAttempt(
        createTestnetPaymentIntent({
          destination: TESTNET_CONTRACT,
        }),
        { retryFailed: true }
      );
    });
    expect(conflictError).toBe('INTENT_CONFLICT');
  });

  it('handles wallet signing rejection without submitting and allows explicit retry', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const rejecting = createSigner({
      sign: async () => {
        throw new Error('User rejected the wallet request');
      },
    });
    const submitFixture = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });

    const failed = await executeTransactionAttempt({
      manager,
      intent,
      signer: rejecting.signer,
      submit: submitFixture.submit,
    });

    expect(failed.state).toBe('failed');
    expect(failed.errorCode).toBe('WALLET_REJECTED');
    expect(failed.retryable).toBe(true);
    expect(failed.txHash).toBeNull();
    expect(rejecting.calls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitFixture.calls.submit).toBe(0);

    await expect(
      executeTransactionAttempt({
        manager,
        intent,
        signer: rejecting.signer,
        submit: submitFixture.submit,
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ATTEMPT' });
    expect(rejecting.calls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitFixture.calls.submit).toBe(0);

    const retrySigner = createSigner();
    const retried = await executeTransactionAttempt({
      manager,
      intent,
      signer: retrySigner.signer,
      submit: submitFixture.submit,
      retryFailed: true,
    });
    expect(retried.attemptNumber).toBe(2);
    expect(retried.state).toBe('submission');
    expect(submitFixture.calls.submit).toBe(1);
  });

  it('fails closed when the wallet account differs from the canonical intent', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer, calls } = createSigner({ account: TESTNET_DESTINATION });
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });

    const failed = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit,
    });

    expect(failed.state).toBe('failed');
    expect(failed.errorCode).toBe('AUTHORIZATION_MISMATCH');
    expect(failed.retryable).toBe(false);
    expect(calls).toEqual({ getPublicKey: 1, sign: 0 });
    expect(submitCalls.submit).toBe(0);
  });

  it('rejects unsupported networks, assets, operations and malformed amounts before signing', async () => {
    const manager = new TransactionAttemptManager({ storage: createMemoryAttemptStorage() });

    expect(
      getErrorCode(() =>
        manager.startAttempt(createTestnetPaymentIntent({ network: 'futurenet' as never }))
      )
    ).toBe('UNSUPPORTED_NETWORK');

    expect(
      getErrorCode(() =>
        manager.startAttempt(
          createTestnetPaymentIntent({
            asset: { code: 'XLM', issuer: TESTNET_USDC.issuer },
          })
        )
      )
    ).toBe('UNSUPPORTED_ASSET');

    expect(
      getErrorCode(() =>
        manager.startAttempt(
          createTestnetPaymentIntent({
            asset: { code: 'USDC' },
          })
        )
      )
    ).toBe('UNSUPPORTED_ASSET');

    expect(
      getErrorCode(() =>
        manager.startAttempt(
          createTestnetPaymentIntent({
            asset: { code: 'TOO-LONG-ASSET-CODE' },
          })
        )
      )
    ).toBe('UNSUPPORTED_ASSET');

    expect(
      getErrorCode(() =>
        manager.startAttempt(createTestnetPaymentIntent({ operation: 'swap' as never }))
      )
    ).toBe('UNSUPPORTED_OPERATION');

    for (const amount of ['0', '-1', '1.5', '', '1e7']) {
      expect(
        getErrorCode(() => manager.startAttempt(createTestnetPaymentIntent({ amount })))
      ).toBe('INVALID_AMOUNT');
    }

    expect(
      getErrorCode(() =>
        manager.startAttempt(createTestnetPaymentIntent({ destination: 'not-an-address' }))
      )
    ).toBe('INVALID_DESTINATION');

    expect(manager.list()).toEqual([]);

    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    await expect(
      executeTransactionAttempt({
        manager,
        intent: createTestnetPaymentIntent({ network: 'futurenet' as never }),
        signer,
        submit,
      })
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_NETWORK' });
    expect(signerCalls).toEqual({ getPublicKey: 0, sign: 0 });
    expect(submitCalls.submit).toBe(0);
  });

  it.each([
    ['amount', { amount: '99999999' }],
    ['destination', { destination: TESTNET_CONTRACT }],
    ['asset', { asset: { code: 'XLM' } }],
    ['network', { network: 'mainnet' as const }],
  ])(
    'never signs or submits when the displayed %s differs from the canonical transaction',
    async (_field, mismatch) => {
      const storage = createMemoryAttemptStorage();
      const manager = new TransactionAttemptManager({ storage });
      const canonical = createTestnetPaymentIntent();
      const displayed = createTestnetPaymentIntent(mismatch as Partial<TransactionIntent>);
      const { signer, calls: signerCalls } = createSigner();
      const { submit, calls: submitCalls } = createSubmit({
        status: 'accepted',
        hash: TESTNET_TX_HASH_SUCCESS,
      });

      await expect(
        executeTransactionAttempt({
          manager,
          intent: canonical,
          displayedIntent: displayed,
          signer,
          submit,
        })
      ).rejects.toMatchObject({ code: 'INTENT_MISMATCH' });

      expect(manager.list()).toEqual([]);
      expect(storage.getItem(WALLET_ATTEMPT_STORAGE_KEY)).toBeNull();
      expect(signerCalls).toEqual({ getPublicKey: 0, sign: 0 });
      expect(submitCalls.submit).toBe(0);
    }
  );

  it('maps sequence and rejection failures to explicit failed attempts', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer } = createSigner();

    const rejectedSubmit = createSubmit({
      status: 'rejected',
      code: 'SEQUENCE_MISMATCH',
      message: 'tx_bad_seq',
      retryable: true,
    });
    const rejected = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit: rejectedSubmit.submit,
    });
    expect(rejected.state).toBe('failed');
    expect(rejected.errorCode).toBe('SEQUENCE_MISMATCH');
    expect(rejected.retryable).toBe(true);
    expect(rejected.txHash).toBeNull();
    expect(rejectedSubmit.calls.submit).toBe(1);

    const thrownSubmit = createSubmit(async () => {
      const error = new Error('transaction rejected: tx_bad_seq') as Error & { code: string };
      error.code = 'tx_bad_seq';
      throw error;
    });
    const thrown = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit: thrownSubmit.submit,
      retryFailed: true,
    });
    expect(thrown.attemptNumber).toBe(2);
    expect(thrown.state).toBe('failed');
    expect(thrown.errorCode).toBe('SEQUENCE_MISMATCH');
    expect(thrown.retryable).toBe(true);
    expect(thrownSubmit.calls.submit).toBe(1);

    const acceptedSubmit = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    const retried = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit: acceptedSubmit.submit,
      retryFailed: true,
    });
    expect(retried.attemptNumber).toBe(3);
    expect(retried.state).toBe('submission');
    expect(acceptedSubmit.calls.submit).toBe(1);
  });

  it('records ambiguous submission timeout as unknown and never resubmits automatically', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer } = createSigner();
    let submitCalls = 0;
    const submit: SubmitFn = async () => {
      submitCalls += 1;
      return await new Promise<SubmitResult>(() => {});
    };
    const statusClient = createFixtureStatusClient({});

    const timedOut = await executeTransactionAttempt({
      manager,
      intent,
      signer,
      submit,
      submitTimeoutMs: 15,
    });

    expect(timedOut.state).toBe('unknown');
    expect(timedOut.errorCode).toBe('SUBMISSION_TIMEOUT');
    expect(timedOut.txHash).toBeNull();
    expect(timedOut.retryable).toBe(false);
    expect(submitCalls).toBe(1);

    const resumed = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(resumed.canonicalStatus).toBe('UNKNOWN');
    expect(resumed.attempt.state).toBe('unknown');
    expect(resumed.attempt.errorCode).toBe('MISSING_TX_HASH');
    expect(submitCalls).toBe(1);
    expect(statusClient.calls).toEqual([]);

    await expect(
      executeTransactionAttempt({
        manager,
        intent,
        signer,
        submit,
        retryFailed: true,
      })
    ).rejects.toMatchObject({ code: 'DUPLICATE_ATTEMPT' });
    expect(submitCalls).toBe(1);
  });

  it('keeps an unknown submission with a hash resumable to confirmation', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'unknown',
      hash: TESTNET_TX_HASH_UNKNOWN,
      message: 'Connection reset after send; outcome unknown',
    });
    const statusClient = createFixtureStatusClient({
      [TESTNET_TX_HASH_UNKNOWN]: 'SUCCESS',
    });

    const unknown = await executeTransactionAttempt({ manager, intent, signer, submit });
    expect(unknown.state).toBe('unknown');
    expect(unknown.txHash).toBe(TESTNET_TX_HASH_UNKNOWN);
    expect(unknown.errorCode).toBe('SUBMISSION_UNKNOWN');

    const resumed = await manager.resumeAttempt(intent.intentId, statusClient);
    expect(resumed.attempt.state).toBe('confirmed');
    expect(resumed.canonicalStatus).toBe('SUCCESS');
    expect(signerCalls).toEqual({ getPublicKey: 1, sign: 1 });
    expect(submitCalls.submit).toBe(1);
  });

  it('fails closed on corrupt or unavailable attempt storage before signing', async () => {
    const corruptStorage = createMemoryAttemptStorage({
      [WALLET_ATTEMPT_STORAGE_KEY]: '{not-valid-json',
    });
    const corruptManager = new TransactionAttemptManager({ storage: corruptStorage });
    const intent = createTestnetPaymentIntent();
    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });

    await expect(
      executeTransactionAttempt({
        manager: corruptManager,
        intent,
        signer,
        submit,
      })
    ).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
    expect(signerCalls).toEqual({ getPublicKey: 0, sign: 0 });
    expect(submitCalls.submit).toBe(0);

    const unavailableStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const unavailableManager = new TransactionAttemptManager({
      storage: unavailableStorage,
    });
    await expect(
      executeTransactionAttempt({
        manager: unavailableManager,
        intent,
        signer,
        submit,
      })
    ).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(signerCalls).toEqual({ getPublicKey: 0, sign: 0 });
    expect(submitCalls.submit).toBe(0);
  });

  it('detects tampered stored attempts before signing or submitting', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();

    manager.startAttempt(intent);
    const raw = JSON.parse(storage.getItem(WALLET_ATTEMPT_STORAGE_KEY)!) as {
      version: number;
      attempts: Array<Record<string, unknown>>;
    };
    const tamperedIntent = raw.attempts[0].intent as Record<string, unknown>;
    tamperedIntent.amount = '99999999';
    storage.setItem(WALLET_ATTEMPT_STORAGE_KEY, JSON.stringify(raw));

    const { signer, calls: signerCalls } = createSigner();
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });
    const secondIntent = createTestnetPaymentIntent({ intentId: 'pact-420-tampered' });

    await expect(
      executeTransactionAttempt({
        manager,
        intent: secondIntent,
        signer,
        submit,
      })
    ).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' });
    expect(signerCalls).toEqual({ getPublicKey: 0, sign: 0 });
    expect(submitCalls.submit).toBe(0);
  });

  it('refuses to submit if the stored attempt changes during signing', async () => {
    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    const tamperSigner = createSigner({
      sign: async () => {
        const raw = JSON.parse(storage.getItem(WALLET_ATTEMPT_STORAGE_KEY)!) as {
          attempts: Array<Record<string, unknown>>;
        };
        raw.attempts[0].state = 'failed';
        storage.setItem(WALLET_ATTEMPT_STORAGE_KEY, JSON.stringify(raw));
        return 'signed-xdr-fixture';
      },
    });
    const { submit, calls: submitCalls } = createSubmit({
      status: 'accepted',
      hash: TESTNET_TX_HASH_SUCCESS,
    });

    await expect(
      executeTransactionAttempt({
        manager,
        intent,
        displayedIntent: intent,
        signer: tamperSigner.signer,
        submit,
      })
    ).rejects.toMatchObject({ code: 'INTENT_MISMATCH' });
    expect(submitCalls.submit).toBe(0);
  });

  it('redacts diagnostic messages and keeps private data out of attempt records', async () => {
    const secretSeed = `S${'A'.repeat(55)}`;
    const sanitized = sanitizeDiagnosticMessage(
      `wallet failed\nseed=${secretSeed} ${'A'.repeat(140)}`
    );

    expect(sanitized).not.toBeNull();
    expect(sanitized).not.toContain(secretSeed);
    expect(sanitized).toContain('[redacted-secret]');
    expect(sanitized).toContain('[redacted]');
    expect(sanitized).not.toMatch(/[\u0000-\u001f]/);

    const storage = createMemoryAttemptStorage();
    const manager = new TransactionAttemptManager({ storage });
    const intent = createTestnetPaymentIntent();
    manager.startAttempt(intent);
    manager.markSigning(intent.intentId);
    const failed = manager.markFailed(
      intent.intentId,
      'SIGNING_FAILED',
      `failed with seed=${secretSeed}`,
      { retryable: true }
    );

    expect(failed.errorMessage).toContain('[redacted-secret]');
    expect(storage.getItem(WALLET_ATTEMPT_STORAGE_KEY)).not.toContain(secretSeed);
    expect(describeAttempt(failed)).toContain(`intent=${intent.intentId}`);
    expect(describeAttempt(failed)).toContain('state=failed');
    expect(describeAttempt(failed)).not.toContain(secretSeed);
  });

  it('normalizes intents and fingerprints deterministically', () => {
    const canonical = normalizeTransactionIntent(
      createTestnetPaymentIntent({ amount: '0010000000' })
    );
    expect(canonical.asset).toEqual(TESTNET_USDC);
    expect(canonical.amount).toBe('10000000');
    expect(intentFingerprint(canonical)).toBe(intentFingerprint(createTestnetPaymentIntent()));
    expect(canonical.network).toBe('testnet');
    expect(TESTNET_ACCOUNT).not.toBe(TESTNET_DESTINATION);
  });
});

describe('canonical Soroban status helpers (#420)', () => {
  it('maps SUCCESS, FAILED and NOT_FOUND responses and normalizes hashes', async () => {
    const successClient = createCanonicalStatusClient({
      getTransaction: async () => ({ status: 'SUCCESS', resultXdr: 'result-xdr' }),
    });
    const failedClient = createCanonicalStatusClient({
      getTransaction: async () => ({ status: 'FAILED' }),
    });
    const missingClient = createCanonicalStatusClient({
      getTransaction: async () => null,
    });

    const success = await checkCanonicalTransactionStatus(
      successClient,
      TESTNET_TX_HASH_SUCCESS.toUpperCase()
    );
    expect(success).toEqual({
      status: 'SUCCESS',
      hash: TESTNET_TX_HASH_SUCCESS,
      resultXdr: 'result-xdr',
    });

    expect(
      (await checkCanonicalTransactionStatus(failedClient, TESTNET_TX_HASH_FAILED)).status
    ).toBe('FAILED');
    expect(
      (await checkCanonicalTransactionStatus(missingClient, TESTNET_TX_HASH_UNKNOWN)).status
    ).toBe('NOT_FOUND');
    expect(normalizeTransactionHash(` ${TESTNET_TX_HASH_SUCCESS.toUpperCase()} `)).toBe(
      TESTNET_TX_HASH_SUCCESS
    );
  });

  it('fails closed on invalid hashes, unknown statuses, provider errors and timeouts', async () => {
    const unknownStatusClient = createCanonicalStatusClient({
      getTransaction: async () => ({ status: 'PENDING' }),
    });
    const providerErrorClient = createCanonicalStatusClient({
      getTransaction: async () => {
        throw new Error('RPC down');
      },
    });
    const hangingClient = createCanonicalStatusClient({
      getTransaction: async () => await new Promise<never>(() => {}),
    });

    await expect(
      checkCanonicalTransactionStatus(unknownStatusClient, TESTNET_TX_HASH_SUCCESS)
    ).rejects.toMatchObject({ code: 'STATUS_UNAVAILABLE' });

    await expect(
      checkCanonicalTransactionStatus(providerErrorClient, TESTNET_TX_HASH_SUCCESS)
    ).rejects.toMatchObject({ code: 'STATUS_PROVIDER_ERROR' });

    await expect(
      checkCanonicalTransactionStatus(hangingClient, TESTNET_TX_HASH_SUCCESS, {
        timeoutMs: 15,
      })
    ).rejects.toMatchObject({ code: 'STATUS_TIMEOUT' });

    await expect(
      checkCanonicalTransactionStatus(unknownStatusClient, 'not-a-hash')
    ).rejects.toMatchObject({ code: 'INVALID_TX_HASH' });

    expect(() => normalizeTransactionHash('not-a-hash')).toThrow(SorobanTxError);
  });
});
