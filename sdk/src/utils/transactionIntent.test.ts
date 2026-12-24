import {
  TransactionIntentCoordinator,
  canonicalizeTransactionIntentValue,
  createTransactionIntentFromTransaction,
  createTransactionIntentKey,
} from './transactionIntent';

describe('TransactionIntentCoordinator', () => {
  it('shares one in-flight submission for semantically identical intents', async () => {
    const coordinator = new TransactionIntentCoordinator();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const task = async () => {
      calls += 1;
      await gate;
      return { hash: 'shared-hash', success: true };
    };
    const firstIntent = {
      contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      operation: 'deposit',
      signer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      args: { amountA: 10n, amountB: 20n, minShares: 1n },
    };
    const equivalentIntent = {
      contractId: firstIntent.contractId,
      operation: firstIntent.operation,
      signer: firstIntent.signer,
      args: { minShares: 1n, amountB: 20n, amountA: 10n },
    };

    const first = coordinator.run(firstIntent, task);
    const second = coordinator.run(equivalentIntent, task);

    expect(calls).toBe(1);
    expect(coordinator.inFlightCount).toBe(1);
    release();

    await expect(Promise.all([first, second])).resolves.toEqual([
      { hash: 'shared-hash', success: true },
      { hash: 'shared-hash', success: true },
    ]);
    expect(coordinator.inFlightCount).toBe(0);
  });

  it('runs independent intents concurrently', async () => {
    const coordinator = new TransactionIntentCoordinator();
    let firstCalls = 0;
    let secondCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = coordinator.run(
      { contractId: 'vault', operation: 'deposit', signer: 'G1', args: { amount: 1 } },
      async () => {
        firstCalls += 1;
        await gate;
        return 'first';
      },
    );
    const second = coordinator.run(
      { contractId: 'vault', operation: 'deposit', signer: 'G1', args: { amount: 2 } },
      async () => {
        secondCalls += 1;
        await gate;
        return 'second';
      },
    );

    expect(firstCalls).toBe(1);
    expect(secondCalls).toBe(1);
    expect(coordinator.inFlightCount).toBe(2);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
    expect(coordinator.inFlightCount).toBe(0);
  });

  it('clears a failed in-flight entry so a later submission can retry', async () => {
    const coordinator = new TransactionIntentCoordinator();
    const intent = { operation: 'deposit' };

    await expect(
      coordinator.run(intent, async () => {
        throw new Error('submission failed');
      }),
    ).rejects.toThrow('submission failed');

    expect(coordinator.inFlightCount).toBe(0);
    await expect(coordinator.run(intent, async () => 'retried')).resolves.toBe('retried');
  });
});

describe('transaction intent keys', () => {
  it('canonicalizes nested argument order and XDR values', () => {
    const first = createTransactionIntentKey({
      contractId: 'vault',
      operation: 'execute_rebalance',
      signer: 'G1',
      args: {
        proposal: {
          amount: 5n,
          metadata: new Map([
            ['b', 2],
            ['a', 1],
          ]),
        },
      },
    });
    const second = createTransactionIntentKey({
      contractId: 'vault',
      operation: 'execute_rebalance',
      signer: 'G1',
      args: {
        proposal: {
          metadata: new Map([
            ['a', 1],
            ['b', 2],
          ]),
          amount: 5n,
        },
      },
    });

    expect(first).toBe(second);
    expect(
      createTransactionIntentKey({
        contractId: 'vault',
        operation: 'execute_rebalance',
        signer: 'G1',
        args: { amount: 6n },
      }),
    ).not.toBe(first);
  });

  it('derives a stable intent from operation XDR rather than transaction envelopes', () => {
    const operation = { toXDR: () => 'same-operation-xdr' };
    const first = createTransactionIntentFromTransaction({
      source: 'GSAME',
      operations: [operation],
      toXDR: () => 'first-envelope',
    });
    const second = createTransactionIntentFromTransaction({
      source: 'GSAME',
      operations: [operation],
      toXDR: () => 'second-envelope',
    });

    expect(createTransactionIntentKey(first)).toBe(createTransactionIntentKey(second));
    expect(first.args).toEqual([{ $xdr: 'same-operation-xdr' }]);
  });

  it('handles circular values without recursing forever', () => {
    const value: Record<string, unknown> = { name: 'cycle' };
    value.self = value;

    expect(() => canonicalizeTransactionIntentValue(value)).not.toThrow();
    expect(canonicalizeTransactionIntentValue(value)).toEqual({
      $object: [
        ['name', 'cycle'],
        ['self', { $circular: true }],
      ],
    });
  });
});
